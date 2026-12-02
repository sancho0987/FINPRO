begin;

-- A linked assignment profile mirrors its account avatar. The trigger runs as
-- the migration owner so a household member can update their own profile
-- without receiving direct UPDATE rights on family_members.
create or replace function public.sync_linked_member_avatar()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.family_members
     set avatar = new.avatar
   where account_id = new.id
     and avatar is distinct from new.avatar;
  return new;
end;
$$;

drop trigger if exists sync_linked_member_avatar_on_profile on public.profiles;
create trigger sync_linked_member_avatar_on_profile
  after update of avatar on public.profiles
  for each row when (old.avatar is distinct from new.avatar)
  execute function public.sync_linked_member_avatar();

-- Repair rows created before the trigger. Re-running this remains a no-op
-- once each linked member already has the avatar from its account profile.
update public.family_members f
   set avatar = p.avatar
  from public.profiles p
 where f.account_id = p.id
   and f.avatar is distinct from p.avatar;

-- Account avatars take precedence whenever an assignment profile is linked.
-- Keep the assignment avatar as a legacy fallback only while the account has
-- not selected one yet.
create or replace function public.get_household_assignment_members(p_household_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_household_member(p_household_id) then
    raise exception 'Active household membership required' using errcode = '42501';
  end if;

  insert into public.family_members (household_id, name, avatar, account_id, account_generated)
  select m.household_id, p.full_name, p.avatar, m.user_id, true
    from public.household_members m
    join public.profiles p on p.id = m.user_id
    where m.household_id = p_household_id and m.is_active
      and not exists (
        select from public.family_members f
        where f.household_id = m.household_id and f.account_id = m.user_id
      )
    order by m.user_id
    for key share of m
  on conflict (household_id, account_id) do nothing;

  return coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'id', f.id, 'name', f.name, 'role', f.role, 'emoji', f.emoji,
        'color', f.color,
        'avatar', case when f.account_id is not null then coalesce(nullif(p.avatar, '{}'::jsonb), f.avatar) else f.avatar end,
        'accountId', f.account_id,
        'accountName', case when m.is_active then p.full_name end,
        'accountGenerated', f.account_generated,
        'assignable', f.account_id is null or coalesce(m.is_active, false)
      ) order by f.created_at, f.id
    )
    from public.family_members f
    left join public.household_members m on m.household_id = f.household_id and m.user_id = f.account_id
    left join public.profiles p on p.id = m.user_id
    where f.household_id = p_household_id and public.is_household_member(p_household_id)
  ), '[]'::jsonb);
end;
$$;

-- When a manual assignment becomes linked, retain its avatar only if the
-- account profile is still empty; otherwise immediately use the profile's.
create or replace function public.link_household_assignment_member(p_household_id uuid, p_profile_id uuid, p_account_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  target public.family_members%rowtype;
  linked public.family_members%rowtype;
begin
  if not public.can_manage_household(p_household_id) then
    raise exception 'Household manager required' using errcode = '42501';
  end if;

  perform 1 from public.household_members
    where household_id = p_household_id and user_id in ((select auth.uid()), p_account_id)
    order by user_id for update;
  if not public.can_manage_household(p_household_id) then
    raise exception 'Household manager required' using errcode = '42501';
  end if;
  if not exists (select from public.household_members
    where household_id = p_household_id and user_id = p_account_id and is_active) then
    raise exception 'Active account not found in household' using errcode = 'P0002';
  end if;

  select * into target from public.family_members
    where household_id = p_household_id and id = p_profile_id for update;
  if not found then
    raise exception 'Assignment profile not found' using errcode = 'P0002';
  end if;
  if target.account_id = p_account_id then return target.id; end if;
  if target.account_id is not null then
    raise exception 'Profile already linked' using errcode = '23505';
  end if;

  select * into linked from public.family_members
    where household_id = p_household_id and account_id = p_account_id for update;
  if found then
    if not linked.account_generated then
      raise exception 'Account already linked' using errcode = '23505';
    end if;
    update public.incomes set family_member_id = target.id
      where household_id = p_household_id and family_member_id = linked.id;
    update public.expenses set family_member_id = target.id
      where household_id = p_household_id and family_member_id = linked.id;
    delete from public.family_members where id = linked.id;
  end if;

  update public.family_members f
     set account_id = p_account_id,
         account_generated = false,
         avatar = coalesce(nullif(p.avatar, '{}'::jsonb), f.avatar)
    from public.profiles p
   where f.id = target.id and p.id = p_account_id;
  return target.id;
end;
$$;

revoke all on function public.get_household_assignment_members(uuid),
  public.link_household_assignment_member(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_household_assignment_members(uuid),
  public.link_household_assignment_member(uuid, uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
