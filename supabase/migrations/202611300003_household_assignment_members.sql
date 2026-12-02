begin;

alter table public.family_members
  add column account_id uuid references public.profiles(id) on delete set null,
  add column account_generated boolean not null default false,
  add constraint family_members_household_account_key unique (household_id, account_id);

-- Only the RPCs below may establish or replace an account link.
revoke insert, update on public.family_members from public, anon, authenticated;
grant insert (id, household_id, name, role, emoji, color, created_at, avatar),
  update (name, role, emoji, color, avatar)
  on public.family_members to authenticated;

create policy family_members_keep_linked on public.family_members
  as restrictive for delete to authenticated using (account_id is null);

-- Materialize a real assignment profile for each active account. This also
-- recreates account profiles after an authorized reset of the household.
create function public.get_household_assignment_members(p_household_id uuid)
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
        'color', f.color, 'avatar', f.avatar, 'accountId', f.account_id,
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

-- A manager explicitly identifies the person. Keep the existing profile,
-- preserve its assigned movements, and fold only a generated profile into it.
create function public.link_household_assignment_member(p_household_id uuid, p_profile_id uuid, p_account_id uuid)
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
  update public.family_members set account_id = p_account_id, account_generated = false where id = target.id;
  return target.id;
end;
$$;

revoke all on function public.get_household_assignment_members(uuid),
  public.link_household_assignment_member(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.get_household_assignment_members(uuid),
  public.link_household_assignment_member(uuid, uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
