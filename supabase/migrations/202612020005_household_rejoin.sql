begin;
set local lock_timeout = '5s';

-- Older sessions could provision a new solo home after leaving a shared home
-- even when the original home was already archived. Preserve both on rejoin.
alter table public.households drop constraint households_archived_by_key;
create index households_archived_by_idx on public.households (archived_by, created_at, id)
  where archived_by is not null;

-- The deployed API still expects the original zero-argument RPC to return
-- an active membership. The updated API opts in to the no-household state.
create function public.provision_current_household(p_preserve_household_state boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  if p_preserve_household_state
    and not exists (select 1 from public.household_members where user_id = actor)
    and (exists (select 1 from public.households where archived_by = actor)
      or exists (select 1 from public.household_invitation_requests where requested_by = actor and status = 'pending')) then
    return jsonb_build_object('status', 'without_household', 'household_id', null);
  end if;

  return public.provision_current_household();
end;
$$;

create function public.restore_household(p_household_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  home uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if exists (select 1 from public.household_members where user_id = actor) then
    raise exception 'Membership already exists' using errcode = '23505';
  end if;
  select id into home from public.households
    where archived_by = actor and (p_household_id is null or id = p_household_id)
    order by created_at, id limit 1 for update;
  if home is null then raise exception 'Archived household not found' using errcode = 'P0002'; end if;
  if exists (select 1 from public.household_members where household_id = home) then
    raise exception 'Archived household unexpectedly has memberships' using errcode = '23505';
  end if;
  update public.households set archived_by = null where id = home;
  insert into public.household_members (household_id, user_id, role) values (home, actor, 'owner');
  update public.household_invitation_requests set status = 'cancelled', decided_at = clock_timestamp()
    where requested_by = actor and status = 'pending';
  return home;
end;
$$;

-- Keep the original RPC signature available for deployed clients.
create or replace function public.restore_household()
returns uuid language sql security invoker set search_path = '' as $$
  select public.restore_household(null::uuid);
$$;

create or replace function public.leave_household(p_household_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  my_role text;
  successor uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  select role into my_role from public.household_members
    where user_id = actor and household_id = p_household_id and is_active;
  if not found then raise exception 'Active membership required' using errcode = '42501'; end if;
  if my_role = 'owner' then
    select user_id into successor from public.household_members
      where household_id = p_household_id and is_active and user_id <> actor and role = 'admin'
      order by joined_at, user_id limit 1;
    if successor is not null then
      update public.household_members set role = 'owner' where user_id = successor;
    elsif exists (select 1 from public.household_members where household_id = p_household_id and user_id <> actor) then
      raise exception 'An active administrator is required to take ownership' using errcode = '55000';
    else
      update public.households set archived_by = actor where id = p_household_id;
      update public.household_invitations set status = 'revoked' where household_id = p_household_id and status = 'open';
      update public.household_invitation_requests set status = 'rejected', decided_at = clock_timestamp()
        where household_id = p_household_id and status = 'pending';
    end if;
  end if;
  delete from public.household_members where user_id = actor;
  update public.household_invitation_requests set status = 'cancelled', decided_at = clock_timestamp()
    where requested_by = actor and status = 'pending';
end;
$$;

create or replace function public.household_overview()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  mine public.household_members%rowtype;
  home uuid;
  manager boolean;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into mine from public.household_members where user_id = actor;
  home := case when mine.is_active then mine.household_id end;
  manager := coalesce(mine.is_active and mine.role in ('owner', 'admin'), false);
  return jsonb_build_object(
    'id', home,
    'name', (select name from public.households where id = home),
    'role', case when mine.is_active then mine.role end,
    'inactive', coalesce(not mine.is_active, false),
    'archived', exists (select 1 from public.households where archived_by = actor),
    'archivedHomes', case when home is null then coalesce((
      select jsonb_agg(jsonb_build_object('id', h.id, 'name', h.name, 'createdAt', h.created_at) order by h.created_at, h.id)
      from public.households h where h.archived_by = actor
    ), '[]'::jsonb) else '[]'::jsonb end,
    'canRequest', public.can_request_household_join(actor),
    'requestStatus', (select status from public.household_invitation_requests where requested_by = actor
      order by requested_at desc, id desc limit 1),
    'codeExpiresAt', case when manager then (
      select expires_at from public.household_invitations where household_id = home and status = 'open'
        and expires_at > statement_timestamp() order by created_at desc limit 1
      ) end,
    'activeInvite', case when manager then (
      select jsonb_build_object(
        'code', i.code_plaintext, 'expiresAt', i.expires_at, 'uses', i.use_count, 'maxUses', i.max_uses,
        'pendingRequests', (select count(*) from public.household_invitation_requests r where r.invitation_id = i.id and r.status = 'pending')
      ) from public.household_invitations i
      where i.household_id = home and i.status = 'open' and i.expires_at > statement_timestamp()
      order by i.created_at desc limit 1
    ) end,
    'members', coalesce((select jsonb_agg(
      jsonb_build_object('id', p.id, 'name', p.full_name, 'avatar', p.avatar, 'role', m.role, 'active', m.is_active)
      order by m.joined_at, m.user_id) from public.household_members m join public.profiles p on p.id = m.user_id
      where m.household_id = home and (m.is_active or manager)), '[]'::jsonb),
    'requests', case when manager then coalesce((select jsonb_agg(
      jsonb_build_object('id', r.id, 'name', p.full_name, 'avatar', p.avatar) order by r.requested_at, r.id)
      from public.household_invitation_requests r join public.profiles p on p.id = r.requested_by
      where r.household_id = home and r.status = 'pending'), '[]'::jsonb) else '[]'::jsonb end
  );
end;
$$;

revoke all on function public.restore_household(uuid) from public, anon, authenticated, service_role;
revoke all on function public.provision_current_household(boolean) from public, anon, authenticated, service_role;
grant execute on function public.restore_household(uuid) to authenticated;
grant execute on function public.provision_current_household(boolean) to authenticated;

notify pgrst, 'reload schema';
commit;
