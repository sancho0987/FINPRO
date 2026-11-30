-- Run this entire script once in the Supabase SQL Editor after taking a backup.
-- It is idempotent, keeps RLS enabled, and repairs every Auth user without a
-- household_members row (including nicolasandresrojas1804@gmail.com if present).
begin;

create or replace function public.provision_household_for_user(
  p_user_id uuid,
  p_email text,
  p_metadata jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing_household uuid;
  new_household uuid;
  display_name text;
begin
  if p_user_id is null then
    raise exception 'User ID is required' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_user_id::text, 0));

  select household_id into existing_household
    from public.household_members where user_id = p_user_id for update;
  if found then return existing_household; end if;

  display_name := pg_catalog.left(coalesce(
    nullif(pg_catalog.btrim(p_metadata ->> 'full_name'), ''),
    nullif(pg_catalog.split_part(coalesce(p_email, ''), '@', 1), ''),
    'Usuario'
  ), 80);
  if pg_catalog.char_length(pg_catalog.btrim(display_name)) < 2 then display_name := 'Usuario'; end if;

  insert into public.profiles (id, full_name, email)
  values (p_user_id, display_name, p_email)
  on conflict (id) do update set email = coalesce(excluded.email, public.profiles.email);
  insert into public.households (name) values (display_name || ' — Mi Familia') returning id into new_household;
  insert into public.household_members (household_id, user_id, role, is_active)
  values (new_household, p_user_id, 'owner', true);
  insert into public.categories (household_id, name, emoji, color, is_ant, sort_order) values
    (new_household, 'Alimentación', '🍽️', '#4fd1a5', false, 0),
    (new_household, 'Transporte', '🚌', '#6b9fff', false, 1),
    (new_household, 'Vivienda', '🏠', '#a78bfa', false, 2),
    (new_household, 'Salud', '💊', '#f07070', false, 3),
    (new_household, 'Educación', '📚', '#f0b84a', false, 4),
    (new_household, 'Entretenimiento', '🎬', '#f472b6', false, 5),
    (new_household, 'Gastos Hormiga', '🐜', '#94a3b8', true, 6),
    (new_household, 'Otros', '📦', '#64748b', false, 7),
    (new_household, 'Ingresos', '💰', '#34d399', false, 8)
  on conflict (household_id, name) do nothing;
  return new_household;
end;
$$;

create or replace function public.provision_current_household()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  actor_email text;
  actor_metadata jsonb;
  existing_household uuid;
  existing_is_active boolean;
  new_household uuid;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select household_id, is_active into existing_household, existing_is_active
    from public.household_members where user_id = actor for update;
  if found then
    return jsonb_build_object('status', case when existing_is_active then 'already_member' else 'inactive' end, 'household_id', existing_household);
  end if;
  select email, raw_user_meta_data into actor_email, actor_metadata from auth.users where id = actor;
  if not found then raise exception 'Authenticated user was not found' using errcode = '42501'; end if;
  new_household := public.provision_household_for_user(actor, actor_email, actor_metadata);
  return jsonb_build_object('status', 'provisioned', 'household_id', new_household);
end;
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.provision_household_for_user(new.id, new.email, new.raw_user_meta_data);
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute procedure public.handle_new_user();

revoke all on function public.provision_household_for_user(uuid, text, jsonb) from public;
revoke all on function public.handle_new_user() from public;
revoke all on function public.provision_current_household() from public;
grant execute on function public.provision_current_household() to authenticated;

do $$
declare
  orphan record;
  repaired_count integer := 0;
begin
  for orphan in
    select u.id, u.email, u.raw_user_meta_data
      from auth.users u
      where not exists (select 1 from public.household_members hm where hm.user_id = u.id)
  loop
    perform public.provision_household_for_user(orphan.id, orphan.email, orphan.raw_user_meta_data);
    repaired_count := repaired_count + 1;
  end loop;
  raise notice 'FINPRO repaired % orphaned household memberships.', repaired_count;
end;
$$;

commit;

-- Verification: the target email should show an active owner membership.
select u.email, p.full_name, hm.role, hm.is_active, h.name as household_name,
       (select count(*) from public.categories c where c.household_id = hm.household_id) as categories
from auth.users u
left join public.profiles p on p.id = u.id
left join public.household_members hm on hm.user_id = u.id
left join public.households h on h.id = hm.household_id
where lower(u.email) = 'nicolasandresrojas1804@gmail.com';
