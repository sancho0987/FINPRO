begin;
set local lock_timeout = '5s';

-- Keep UNIQUE (user_id). A former solo household can be restored after leaving
-- a shared one. Archived households grant no membership or data access.
do $$
declare
  missing_rls text;
begin
  select string_agg(w.name, ', ' order by w.name) into missing_rls
  from (values ('profiles'), ('households'), ('household_members'), ('family_members'),
    ('categories'), ('budgets'), ('incomes'), ('expenses')) as w(name)
  left join pg_catalog.pg_class c on c.oid = to_regclass('public.' || w.name)
  where c.relrowsecurity is distinct from true;

  if missing_rls is not null then
    raise exception 'Expected existing FINPRO tables with RLS: %', missing_rls;
  end if;
  if to_regclass('public.household_invitations') is not null
    or to_regnamespace('finpro_private') is not null
    or to_regprocedure('public.household_overview()') is not null
    or to_regprocedure('public.wipe_own_household(uuid)') is not null
    or to_regprocedure('public.wipe_own_household(uuid,uuid)') is not null
    or to_regprocedure('public.create_household_invitation(uuid,text,text,text)') is not null
    or to_regprocedure('public.accept_household_invitation(text)') is not null
    or to_regprocedure('public.revoke_household_invitation(uuid,uuid)') is not null then
    raise exception 'Household invitation objects already exist; reconcile the installed version before applying';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public'
      and table_name = 'household_members' and column_name = 'is_active'
      and data_type = 'boolean' and is_nullable = 'NO')
    or (select count(*) from information_schema.columns where table_schema = 'public'
      and table_name in ('profiles', 'family_members') and column_name = 'avatar' and data_type = 'jsonb') <> 2
    or not exists (select 1 from pg_catalog.pg_class where oid = to_regclass('public.transactions')
      and relkind = 'v' and 'security_invoker=true' = any(reloptions))
    or to_regprocedure('public.is_household_member(uuid)') is null
    or to_regprocedure('public.can_manage_household(uuid)') is null
    or to_regprocedure('public.wipe_own_household()') is null
    or to_regprocedure('public.update_transaction(uuid,text,uuid,uuid,bigint,text,text,date)') is null
    or to_regprocedure('public.manage_household_member(uuid,uuid,text,boolean,boolean)') is null then
    raise exception 'FINPRO baseline differs from migrations 001–008 and family_avatars; run the read-only preflight';
  end if;
  if exists (
    select 1 from pg_catalog.pg_policy
    where polrelid = 'public.household_members'::regclass and polcmd <> 'r'
  ) then
    raise exception 'Direct membership writes must be disabled before enabling shared households; review migration 008';
  end if;
  if exists (
    select 1 from pg_catalog.pg_policies p
    where p.schemaname = 'public' and p.permissive = 'PERMISSIVE'
      and p.tablename in ('profiles', 'households', 'household_members', 'family_members', 'categories', 'budgets')
      and (p.roles <> array['authenticated'::name] or (p.tablename, p.policyname) not in (
        ('profiles', 'profiles_read_self'), ('profiles', 'profiles_update_self'),
        ('profiles', 'profiles_read_household_managers'), ('households', 'households_read_member'),
        ('households', 'households_update_managers'), ('household_members', 'household_members_read_group'),
        ('family_members', 'family_members_read_group'), ('family_members', 'family_members_manage_admin'),
        ('categories', 'categories_read_group'), ('categories', 'categories_manage_admin'),
        ('budgets', 'budgets_read_group'), ('budgets', 'budgets_manage_admin')
      ))
  ) then
    raise exception 'Unexpected permissive policies on household tables; review the preflight';
  end if;
  if not exists (
    select 1 from pg_catalog.pg_constraint c
    join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attname = 'user_id'
    where c.conrelid = 'public.household_members'::regclass
      and c.contype = 'u' and c.conkey = array[a.attnum] and not c.condeferrable
  ) then
    raise exception 'Expected an immediate UNIQUE (user_id) on household_members';
  end if;
  if exists (
    select 1 from (values
      ('on_auth_user_created', 'public.handle_new_user()'),
      ('sync_auth_profile_after_insert', 'public.sync_auth_profile()'),
      ('sync_auth_profile_after_email_update', 'public.sync_auth_profile()')
    ) as expected(trigger_name, function_signature)
    where not exists (
      select 1 from pg_catalog.pg_trigger t where t.tgrelid = 'auth.users'::regclass
        and t.tgname = expected.trigger_name and t.tgfoid = to_regprocedure(expected.function_signature)
        and t.tgenabled in ('O', 'A')
    )
  ) then
    raise exception 'Expected FINPRO signup and profile sync triggers; check migrations 001 and 003';
  end if;
  if (select count(*) from information_schema.columns
      where table_schema = 'auth' and table_name = 'sessions'
        and ((column_name in ('id', 'user_id') and data_type = 'uuid')
          or (column_name in ('created_at', 'not_after') and data_type = 'timestamp with time zone'))) <> 4
    or (select count(*) from information_schema.columns
      where table_schema = 'auth' and table_name = 'mfa_amr_claims'
        and ((column_name = 'session_id' and data_type = 'uuid')
          or (column_name = 'authentication_method' and data_type = 'text')
          or (column_name = 'updated_at' and data_type = 'timestamp with time zone'))) <> 3
    or not coalesce(has_table_privilege(current_user, to_regclass('auth.sessions'), 'SELECT'), false)
    or not coalesce(has_table_privilege(current_user, to_regclass('auth.mfa_amr_claims'), 'SELECT'), false) then
    raise exception 'Expected selectable Supabase Auth session and password method metadata for resets';
  end if;
end;
$$;

-- Supabase projects may grant all privileges on public tables by default.
revoke insert, update, delete, truncate on public.household_members from public, anon, authenticated;

alter table public.households
  add column archived_by uuid unique references public.profiles(id) on delete set null;
revoke insert, update, delete, truncate on public.households from public, anon, authenticated;
grant update (name, currency, cutoff_day, alert_pct, ant_limit_cents)
  on public.households to authenticated;
revoke insert, update, delete, truncate on public.profiles from public, anon, authenticated;
revoke update (id, email, created_at, updated_at) on public.profiles from public, anon, authenticated;
grant update (full_name, avatar) on public.profiles to authenticated;
revoke truncate on public.family_members, public.categories, public.budgets, public.incomes, public.expenses
  from public, anon, authenticated;

-- Keep existing RLS predicates, with archived households excluded explicitly
-- even if a membership row was inserted by a privileged maintenance process.
create or replace function public.is_household_member(target_household uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.household_members m join public.households h on h.id = m.household_id
    where m.household_id = target_household and m.user_id = (select auth.uid())
      and m.is_active and h.archived_by is null
  );
$$;

create or replace function public.can_manage_household(target_household uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.household_members m join public.households h on h.id = m.household_id
    where m.household_id = target_household and m.user_id = (select auth.uid())
      and m.is_active and m.role in ('owner', 'admin') and h.archived_by is null
  );
$$;

create or replace function public.can_manage_user(target_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.household_members m
    where m.user_id = target_user and public.can_manage_household(m.household_id)
  );
$$;

-- New accounts can choose whether to create a home or request membership.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, case when char_length(trim(new.raw_user_meta_data ->> 'full_name')) >= 2
    then left(trim(new.raw_user_meta_data ->> 'full_name'), 80) else 'Usuario' end)
  on conflict (id) do nothing;
  return new;
end;
$$;

-- A one-use code becomes a request when redeemed. No direct table access is
-- required, including for managers. Only a digest of the random code is stored.
create table public.household_invitations (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  created_by uuid references public.profiles(id) on delete set null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  requested_by uuid references public.profiles(id) on delete set null,
  requested_at timestamptz,
  source_household_id uuid references public.households(id) on delete restrict,
  status text not null default 'open' check (status in ('open','revoked','pending','accepted','rejected','cancelled')),
  check (status <> 'pending' or requested_at is not null)
);
create unique index household_invitations_open_idx on public.household_invitations (household_id)
  where status = 'open';
create unique index household_invitations_pending_idx on public.household_invitations (requested_by)
  where status = 'pending';
create index household_invitations_requests_idx on public.household_invitations (household_id, status);
create index household_invitations_requester_idx on public.household_invitations (requested_by, requested_at desc);
alter table public.household_invitations enable row level security;
revoke all on public.household_invitations from public, anon, authenticated;

-- Membership writers take the same lock before checking membership or role.
-- A profile and its household membership can never be switched independently.
create function public.create_household(p_name text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  home uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if exists (select 1 from public.household_members where user_id = actor)
     or exists (select 1 from public.households where archived_by = actor) then
    raise exception 'Membership or archived household already exists' using errcode = '23505';
  end if;
  if p_name is null or char_length(trim(p_name)) not between 1 and 100 then
    raise exception 'Invalid household name' using errcode = '22023';
  end if;

  insert into public.households (name) values (trim(p_name)) returning id into home;
  insert into public.household_members (household_id, user_id, role) values (home, actor, 'owner');
  insert into public.categories (household_id, name, emoji, color, is_ant, sort_order) values
    (home, 'Alimentación', '🍽️', '#4fd1a5', false, 0),
    (home, 'Transporte', '🚌', '#6b9fff', false, 1),
    (home, 'Vivienda', '🏠', '#a78bfa', false, 2),
    (home, 'Salud', '💊', '#f07070', false, 3),
    (home, 'Educación', '📚', '#f0b84a', false, 4),
    (home, 'Entretenimiento', '🎬', '#f472b6', false, 5),
    (home, 'Gastos Hormiga', '🐜', '#94a3b8', true, 6),
    (home, 'Otros', '📦', '#64748b', false, 7),
    (home, 'Ingresos', '💰', '#34d399', false, 8);
  update public.household_invitations set status = 'cancelled' where requested_by = actor and status = 'pending';
  return home;
end;
$$;

create function public.restore_household()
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
  select id into home from public.households where archived_by = actor for update;
  if home is null then raise exception 'Archived household not found' using errcode = 'P0002'; end if;
  if exists (select 1 from public.household_members where household_id = home) then
    raise exception 'Archived household unexpectedly has memberships' using errcode = '23505';
  end if;
  update public.households set archived_by = null where id = home;
  insert into public.household_members (household_id, user_id, role) values (home, actor, 'owner');
  update public.household_invitations set status = 'cancelled' where requested_by = actor and status = 'pending';
  return home;
end;
$$;

create function public.rotate_household_code(p_household_id uuid, p_code_hash text)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  expiration timestamptz := statement_timestamp() + interval '24 hours';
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

-- Existing owners may join from a solo household. The move only happens on
-- approval and keeps the previous household and all its data for restoration.
create function public.can_request_household_join(p_user uuid)
returns boolean language sql stable set search_path = '' as $$
  select p_user is not null
    and not exists (select 1 from public.households where archived_by = p_user)
    and not exists (
      select 1 from public.household_members m join public.households h on h.id = m.household_id
      where m.user_id = p_user and (not m.is_active or m.role <> 'owner' or h.archived_by is not null
        or exists (select 1 from public.household_members others
          where others.household_id = m.household_id and others.user_id <> p_user))
    );
$$;

create function public.check_household_join(p_user uuid, p_target uuid)
returns uuid language plpgsql set search_path = '' as $$
declare
  mine public.household_members%rowtype;
begin
  select * into mine from public.household_members where user_id = p_user;
  if not public.can_request_household_join(p_user) or mine.household_id is not distinct from p_target then
    raise exception 'Account has an incompatible membership or archived household' using errcode = '23505';
  end if;
  return mine.household_id;
end;
$$;

create function public.request_household_join(p_code_hash text)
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
  select * into invitation from public.household_invitations where code_hash = p_code_hash;
  if not found or invitation.status <> 'open' or invitation.expires_at <= clock_timestamp() then
    raise exception 'Invalid, expired or used code' using errcode = '22023';
  end if;
  source_home := public.check_household_join(actor, invitation.household_id);
  update public.household_invitations set status = 'pending', requested_by = actor,
      requested_at = clock_timestamp(), source_household_id = source_home
    where id = invitation.id;
end;
$$;

create function public.decide_household_join(p_household_id uuid, p_request_id uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  invitation public.household_invitations%rowtype;
  source_home uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  if not public.can_manage_household(p_household_id) then
    raise exception 'Household manager required' using errcode = '42501';
  end if;
  select * into invitation from public.household_invitations
    where id = p_request_id and household_id = p_household_id and status = 'pending' and requested_by is not null;
  if not found then raise exception 'Pending request not found' using errcode = 'P0002'; end if;
  if p_accept is distinct from true then
    update public.household_invitations set status = 'rejected' where id = invitation.id;
    return;
  end if;

  source_home := public.check_household_join(invitation.requested_by, p_household_id);
  if source_home is distinct from invitation.source_household_id then
    raise exception 'Current membership changed after requesting' using errcode = '23505';
  end if;
  if source_home is not null then
    update public.households set archived_by = invitation.requested_by where id = source_home;
    update public.household_invitations set status = 'revoked' where household_id = source_home and status = 'open';
    update public.household_invitations set status = 'rejected' where household_id = source_home and status = 'pending';
    delete from public.household_members where user_id = invitation.requested_by;
  end if;
  insert into public.household_members (household_id, user_id, role)
    values (p_household_id, invitation.requested_by, 'member');
  update public.household_invitations set status = 'accepted' where id = invitation.id;
end;
$$;

create function public.cancel_household_join()
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  update public.household_invitations set status = 'cancelled'
    where requested_by = auth.uid() and status = 'pending';
  if not found then raise exception 'Pending request not found' using errcode = 'P0002'; end if;
end;
$$;

create function public.leave_household(p_household_id uuid)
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
    elsif exists (select 1 from public.household_members where household_id = p_household_id and user_id <> actor)
        or exists (select 1 from public.households where archived_by = actor) then
      raise exception 'An active administrator is required to take ownership' using errcode = '55000';
    else
      update public.households set archived_by = actor where id = p_household_id;
      update public.household_invitations set status = 'revoked' where household_id = p_household_id and status = 'open';
      update public.household_invitations set status = 'rejected' where household_id = p_household_id and status = 'pending';
    end if;
  end if;
  delete from public.household_members where user_id = actor;
  update public.household_invitations set status = 'cancelled' where requested_by = actor and status = 'pending';
end;
$$;

create function public.household_overview()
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
    'requestStatus', (select status from public.household_invitations where requested_by = actor
      order by requested_at desc, id desc limit 1),
    'codeExpiresAt', case when manager then (
      select expires_at from public.household_invitations where household_id = home and status = 'open'
        and expires_at > statement_timestamp()
      ) end,
    'members', coalesce((select jsonb_agg(
      jsonb_build_object('id', p.id, 'name', p.full_name, 'avatar', p.avatar, 'role', m.role, 'active', m.is_active)
      order by m.joined_at, m.user_id) from public.household_members m join public.profiles p on p.id = m.user_id
      where m.household_id = home and (m.is_active or manager)), '[]'::jsonb),
    'requests', case when manager then coalesce((select jsonb_agg(
      jsonb_build_object('id', i.id, 'name', p.full_name, 'avatar', p.avatar) order by i.requested_at, i.id)
      from public.household_invitations i join public.profiles p on p.id = i.requested_by
      where i.household_id = home and i.status = 'pending'), '[]'::jsonb) else '[]'::jsonb end
  );
end;
$$;

revoke all on function public.check_household_join(uuid, uuid), public.can_request_household_join(uuid)
  from public, anon, authenticated;
revoke all on function public.create_household(text), public.restore_household(),
  public.rotate_household_code(uuid, text), public.request_household_join(text),
  public.decide_household_join(uuid, uuid, boolean), public.cancel_household_join(),
  public.leave_household(uuid), public.household_overview() from public, anon, authenticated;
grant execute on function public.create_household(text), public.restore_household(),
  public.rotate_household_code(uuid, text), public.request_household_join(text),
  public.decide_household_join(uuid, uuid, boolean), public.cancel_household_join(),
  public.leave_household(uuid), public.household_overview() to authenticated;

-- Keep the existing role matrix and account protections under the same
-- membership lock. An account with no membership can still delete itself.
create or replace function public.manage_household_member(
  p_household_id uuid,
  p_user_id uuid,
  p_role text default null,
  p_is_active boolean default null,
  p_remove boolean default false
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  actor_role text;
  target_role text;
begin
  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  select role into actor_role from public.household_members
    where household_id = p_household_id and user_id = actor and is_active
    for update;
  if actor_role is null or actor_role not in ('owner', 'admin') then
    raise exception 'Household manager required' using errcode = '42501';
  end if;
  if p_user_id = actor then
    raise exception 'Managers cannot change their own membership here' using errcode = '42501';
  end if;

  select role into target_role from public.household_members
    where household_id = p_household_id and user_id = p_user_id
    for update;
  if target_role is null then
    raise exception 'Household member not found' using errcode = 'P0002';
  end if;
  if target_role = 'owner' then
    raise exception 'Ownership transfer must use a dedicated flow' using errcode = '42501';
  end if;
  if actor_role = 'admin' and target_role = 'admin' then
    raise exception 'Only the owner can manage administrators' using errcode = '42501';
  end if;
  if actor_role = 'admin' and p_role = 'admin' then
    raise exception 'Only the owner can promote administrators' using errcode = '42501';
  end if;
  if p_role is not null and p_role not in ('admin', 'member') then
    raise exception 'Invalid household role' using errcode = '22023';
  end if;
  if p_remove then
    delete from public.household_members
      where household_id = p_household_id and user_id = p_user_id;
    return;
  end if;
  if p_role is null and p_is_active is null then
    raise exception 'No membership changes supplied' using errcode = '22023';
  end if;

  update public.household_members set
    role = coalesce(p_role, role),
    is_active = coalesce(p_is_active, is_active)
  where household_id = p_household_id and user_id = p_user_id;
end;
$$;

revoke all on function public.manage_household_member(uuid, uuid, text, boolean, boolean) from public, anon, authenticated;
grant execute on function public.manage_household_member(uuid, uuid, text, boolean, boolean) to authenticated;

create or replace function public.delete_own_account()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  current_household uuid;
  current_role text;
  next_owner uuid;
begin
  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if exists (select 1 from public.incomes where created_by = actor)
     or exists (select 1 from public.expenses where created_by = actor) then
    raise exception 'Account has attributed movements' using errcode = '55000';
  end if;

  select household_id, role into current_household, current_role
    from public.household_members
    where user_id = actor and is_active
    for update;
  if exists (select 1 from public.households where archived_by = actor) then
    raise exception 'Archived household must be restored before deleting the account' using errcode = '55000';
  end if;
  if current_household is null then
    if exists (select 1 from public.household_members where user_id = actor) then
      raise exception 'Inactive household membership' using errcode = '55000';
    end if;
    update public.household_invitations set status = 'cancelled' where requested_by = actor and status = 'pending';
    delete from auth.users where id = actor;
    return;
  end if;

  select user_id into next_owner from public.household_members
    where household_id = current_household and user_id <> actor and is_active
    order by case when role = 'admin' then 0 else 1 end, joined_at, user_id
    limit 1 for update;

  if next_owner is null then
    raise exception 'Last active household member cannot leave without a successor' using errcode = '55000';
  end if;

  if current_role = 'owner' then
    update public.household_members set role = 'owner'
      where household_id = current_household and user_id = next_owner;
  end if;

  update public.household_invitations set status = 'cancelled' where requested_by = actor and status = 'pending';
  delete from auth.users where id = actor;
end;
$$;

revoke all on function public.delete_own_account() from public, anon, authenticated;
grant execute on function public.delete_own_account() to authenticated;

-- Keep one successful reset per fresh password session. This receipt stores
-- no credentials and is inaccessible to PostgREST's client roles.
create schema finpro_private;
revoke all on schema finpro_private from public, anon, authenticated, service_role;
create table finpro_private.household_wipe_uses (
  session_id uuid primary key,
  used_at timestamptz not null default clock_timestamp()
);
alter table finpro_private.household_wipe_uses enable row level security;
revoke all on finpro_private.household_wipe_uses from public, anon, authenticated, service_role;

-- PostgREST verifies the token signature before passing its claims to SQL.
-- A refreshed old token, OTP session, or already used session cannot authorize a reset.
drop function public.wipe_own_household();
create function public.wipe_own_household(p_household_id uuid, p_reauth_session_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  checked_at timestamptz;
  current_household uuid;
begin
  if actor is null or p_reauth_session_id is null
      or claims ->> 'session_id' is distinct from p_reauth_session_id::text then
    raise exception 'A fresh password session is required' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(214358113, 1);
  select household_id into current_household
    from public.household_members
    where household_id = p_household_id and user_id = actor and is_active and role in ('owner', 'admin')
    for update;

  if current_household is null or not public.can_manage_household(current_household) then
    raise exception 'Household manager required' using errcode = '42501';
  end if;
  checked_at := clock_timestamp();
  if not exists (
    select 1 from auth.sessions s join auth.mfa_amr_claims method on method.session_id = s.id
    where s.id = p_reauth_session_id and s.user_id = actor
      and s.created_at between checked_at - interval '2 minutes' and checked_at + interval '5 seconds'
      and (s.not_after is null or s.not_after > checked_at)
      and method.authentication_method = 'password'
      and method.updated_at between checked_at - interval '2 minutes' and checked_at + interval '5 seconds'
  ) or not exists (
    select 1 from jsonb_array_elements(
      case when jsonb_typeof(claims -> 'amr') = 'array' then claims -> 'amr' else '[]'::jsonb end
    ) as entry(value)
    where entry.value ->> 'method' = 'password' and case
      when jsonb_typeof(entry.value -> 'timestamp') = 'number' then
        (entry.value ->> 'timestamp')::numeric between
          extract(epoch from checked_at - interval '2 minutes') and extract(epoch from checked_at + interval '5 seconds')
      else false end
  ) then
    raise exception 'A fresh password session is required' using errcode = '42501';
  end if;
  insert into finpro_private.household_wipe_uses (session_id) values (p_reauth_session_id)
    on conflict do nothing;
  if not found then raise exception 'Password authorization has already been used' using errcode = '42501'; end if;

  delete from public.expenses where household_id = current_household;
  delete from public.incomes where household_id = current_household;
  delete from public.budgets where household_id = current_household;
  delete from public.family_members where household_id = current_household;
  delete from public.categories where household_id = current_household;

  insert into public.categories (household_id, name, emoji, color, is_ant, sort_order) values
    (current_household, 'Alimentación', '🍽️', '#4fd1a5', false, 0),
    (current_household, 'Transporte', '🚌', '#6b9fff', false, 1),
    (current_household, 'Vivienda', '🏠', '#a78bfa', false, 2),
    (current_household, 'Salud', '💊', '#f07070', false, 3),
    (current_household, 'Educación', '📚', '#f0b84a', false, 4),
    (current_household, 'Entretenimiento', '🎬', '#f472b6', false, 5),
    (current_household, 'Ropa', '👗', '#38bdf8', false, 6),
    (current_household, 'Servicios', '💡', '#fb923c', false, 7),
    (current_household, 'Gastos Hormiga', '🐜', '#94a3b8', true, 8),
    (current_household, 'Otros', '📦', '#64748b', false, 9),
    (current_household, 'Ingresos', '💰', '#34d399', false, 10);

  update public.households
    set name = 'Mi Familia', currency = 'COP', cutoff_day = 1, alert_pct = 80, ant_limit_cents = 3000000
    where id = current_household;
end;
$$;

revoke all on function public.wipe_own_household(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.wipe_own_household(uuid, uuid) to authenticated;

-- PostgreSQL delivers this notification only when the transaction commits.
notify pgrst, 'reload schema';
commit;
