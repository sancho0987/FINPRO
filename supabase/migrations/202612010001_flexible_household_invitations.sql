begin;
set local lock_timeout = '5s';

-- An invitation remains an active, revocable link. Join attempts live in a
-- separate table so one shared link can have several pending requests.
alter table public.household_invitations
  add column if not exists code_plaintext text,
  add column if not exists max_uses integer not null default 25,
  add column if not exists use_count integer not null default 0;

alter table public.household_invitations
  drop constraint if exists household_invitations_max_uses_check,
  drop constraint if exists household_invitations_use_count_check,
  add constraint household_invitations_max_uses_check check (max_uses between 1 and 100),
  add constraint household_invitations_use_count_check check (use_count >= 0 and use_count <= max_uses),
  add constraint household_invitations_code_plaintext_check check (
    code_plaintext is null or code_plaintext ~ '^[A-HJ-NP-Z2-9]{8,10}$'
  );

create table if not exists public.household_invitation_requests (
  id uuid primary key default gen_random_uuid(),
  invitation_id uuid not null references public.household_invitations(id) on delete cascade,
  household_id uuid not null references public.households(id) on delete cascade,
  requested_by uuid not null references public.profiles(id) on delete cascade,
  requested_at timestamptz not null default clock_timestamp(),
  source_household_id uuid references public.households(id) on delete restrict,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected', 'cancelled')),
  decided_at timestamptz
);
create unique index if not exists household_invitation_requests_pending_user_idx
  on public.household_invitation_requests (requested_by) where status = 'pending';
create index if not exists household_invitation_requests_household_idx
  on public.household_invitation_requests (household_id, status, requested_at, id);
alter table public.household_invitation_requests enable row level security;
revoke all on public.household_invitation_requests from public, anon, authenticated;

-- Preserve requests created by the one-use implementation before turning the
-- original invitation back into a reusable active link.
insert into public.household_invitation_requests (
  invitation_id, household_id, requested_by, requested_at, source_household_id, status
)
select id, household_id, requested_by, coalesce(requested_at, created_at), source_household_id, 'pending'
from public.household_invitations
where status = 'pending' and requested_by is not null
on conflict do nothing;

update public.household_invitations i
set status = 'open', requested_by = null, requested_at = null, source_household_id = null,
    use_count = greatest(i.use_count, coalesce((
      select count(*)::integer from public.household_invitation_requests r where r.invitation_id = i.id
    ), 0))
where i.status = 'pending';

create or replace function public.can_request_household_join(p_user uuid)
returns boolean language sql stable set search_path = '' as $$
  select p_user is not null
    and not exists (
      select 1
      from public.household_members m join public.households h on h.id = m.household_id
      where m.user_id = p_user
        and m.is_active
        and (m.role <> 'owner' or h.archived_by is not null
          or exists (select 1 from public.household_members others
            where others.household_id = m.household_id and others.user_id <> p_user and others.is_active))
    );
$$;

create or replace function public.check_household_join(p_user uuid, p_target uuid)
returns uuid language plpgsql set search_path = '' as $$
declare
  mine public.household_members%rowtype;
begin
  select * into mine from public.household_members where user_id = p_user;
  if not public.can_request_household_join(p_user) or mine.household_id is not distinct from p_target then
    raise exception 'Account has an incompatible active membership' using errcode = '23505';
  end if;
  return case when mine.is_active then mine.household_id else null end;
end;
$$;

create or replace function public.create_household_invitation(
  p_household_id uuid,
  p_code_hash text,
  p_code text,
  p_lifetime_hours integer default 48,
  p_max_uses integer default 25
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  expiration timestamptz;
begin
  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  if not public.can_manage_household(p_household_id) then
    raise exception 'Household manager required' using errcode = '42501';
  end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$'
      or p_code is null or p_code !~ '^[A-HJ-NP-Z2-9]{8,10}$'
      or coalesce(p_lifetime_hours, 48) not between 1 and 168
      or coalesce(p_max_uses, 25) not between 1 and 100 then
    raise exception 'Invalid invitation settings' using errcode = '22023';
  end if;
  expiration := statement_timestamp() + make_interval(hours => p_lifetime_hours);
  update public.household_invitations set status = 'revoked'
    where household_id = p_household_id and status = 'open';
  insert into public.household_invitations (
    household_id, code_hash, code_plaintext, created_by, expires_at, max_uses, use_count
  ) values (p_household_id, p_code_hash, p_code, auth.uid(), expiration, p_max_uses, 0);
  return jsonb_build_object('code', p_code, 'expiresAt', expiration, 'maxUses', p_max_uses);
end;
$$;

-- Keep the older RPC callable for rolling deployments. New server code uses
-- create_household_invitation so the manager can recover the active link.
create or replace function public.rotate_household_code(p_household_id uuid, p_code_hash text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare expiration timestamptz := statement_timestamp() + interval '48 hours';
begin
  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  if not public.can_manage_household(p_household_id) then
    raise exception 'Household manager required' using errcode = '42501';
  end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid code digest' using errcode = '22023';
  end if;
  update public.household_invitations set status = 'revoked'
    where household_id = p_household_id and status = 'open';
  insert into public.household_invitations (household_id, code_hash, created_by, expires_at)
    values (p_household_id, p_code_hash, auth.uid(), expiration);
  return expiration;
end;
$$;

create or replace function public.revoke_household_invitation(p_household_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  if not public.can_manage_household(p_household_id) then
    raise exception 'Household manager required' using errcode = '42501';
  end if;
  update public.household_invitations set status = 'revoked'
    where household_id = p_household_id and status = 'open';
  if not found then raise exception 'Active invitation not found' using errcode = 'P0002'; end if;
end;
$$;

create or replace function public.request_household_join(p_code_hash text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  invitation public.household_invitations%rowtype;
  source_home uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  if actor is null or not exists (select 1 from auth.users where id = actor and email_confirmed_at is not null) then
    raise exception 'Confirmed account required' using errcode = '42501';
  end if;
  select * into invitation from public.household_invitations
    where code_hash = p_code_hash and status = 'open' and expires_at > clock_timestamp()
    for update;
  if not found or invitation.use_count >= invitation.max_uses then
    raise exception 'Invalid, expired or exhausted code' using errcode = '22023';
  end if;
  if exists (select 1 from public.household_invitation_requests where requested_by = actor and status = 'pending') then
    raise exception 'A join request is already pending' using errcode = '23505';
  end if;
  source_home := public.check_household_join(actor, invitation.household_id);
  insert into public.household_invitation_requests (invitation_id, household_id, requested_by, source_household_id)
    values (invitation.id, invitation.household_id, actor, source_home);
  update public.household_invitations set use_count = use_count + 1 where id = invitation.id;
end;
$$;

create or replace function public.decide_household_join(p_household_id uuid, p_request_id uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  request_row public.household_invitation_requests%rowtype;
  source_home uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  if not public.can_manage_household(p_household_id) then
    raise exception 'Household manager required' using errcode = '42501';
  end if;
  select * into request_row from public.household_invitation_requests
    where id = p_request_id and household_id = p_household_id and status = 'pending'
    for update;
  if not found then raise exception 'Pending request not found' using errcode = 'P0002'; end if;
  if p_accept is distinct from true then
    update public.household_invitation_requests set status = 'rejected', decided_at = clock_timestamp() where id = request_row.id;
    return;
  end if;
  source_home := public.check_household_join(request_row.requested_by, p_household_id);
  if source_home is distinct from request_row.source_household_id then
    raise exception 'Current membership changed after requesting' using errcode = '23505';
  end if;
  if source_home is not null then
    update public.households set archived_by = request_row.requested_by where id = source_home;
    update public.household_invitations set status = 'revoked' where household_id = source_home and status = 'open';
    update public.household_invitation_requests set status = 'rejected', decided_at = clock_timestamp()
      where household_id = source_home and status = 'pending';
    delete from public.household_members where user_id = request_row.requested_by;
  else
    -- An inactive membership grants no access and must not block a new
    -- household. It is removed only after the manager accepts the request.
    delete from public.household_members where user_id = request_row.requested_by and not is_active;
  end if;
  insert into public.household_members (household_id, user_id, role)
    values (p_household_id, request_row.requested_by, 'member');
  update public.household_invitation_requests set status = 'accepted', decided_at = clock_timestamp() where id = request_row.id;
end;
$$;

create or replace function public.cancel_household_join()
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  update public.household_invitation_requests set status = 'cancelled', decided_at = clock_timestamp()
    where requested_by = auth.uid() and status = 'pending';
  if not found then raise exception 'Pending request not found' using errcode = 'P0002'; end if;
end;
$$;

create or replace function public.transfer_household_ownership(p_household_id uuid, p_new_owner_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
begin
  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  if actor is null or actor = p_new_owner_id or not exists (
    select 1 from public.household_members
    where household_id = p_household_id and user_id = actor and role = 'owner' and is_active
  ) then
    raise exception 'Only the active owner can transfer ownership' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.household_members
    where household_id = p_household_id and user_id = p_new_owner_id and is_active
    for update
  ) then
    raise exception 'New owner must be an active household member' using errcode = 'P0002';
  end if;
  update public.household_members set role = 'admin'
    where household_id = p_household_id and user_id = actor;
  update public.household_members set role = 'owner'
    where household_id = p_household_id and user_id = p_new_owner_id;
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

revoke all on function public.create_household_invitation(uuid, text, text, integer, integer),
  public.revoke_household_invitation(uuid), public.transfer_household_ownership(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.create_household_invitation(uuid, text, text, integer, integer),
  public.revoke_household_invitation(uuid), public.transfer_household_ownership(uuid, uuid)
  to authenticated;

notify pgrst, 'reload schema';
commit;
