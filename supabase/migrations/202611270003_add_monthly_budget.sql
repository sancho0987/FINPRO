begin;

-- Keep Supabase settings aligned with the existing SQLite monthly budget.
-- Zero means that the current period uses the sum of category budgets instead.
alter table public.households
  add column if not exists monthly_budget_cents bigint not null default 0
  check (monthly_budget_cents >= 0);

-- Preserve the household reset authorization and reset the global budget with the other settings.
create or replace function public.wipe_own_household(p_household_id uuid, p_reauth_session_id uuid)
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
    set name = 'Mi Familia', currency = 'COP', cutoff_day = 1, alert_pct = 80, ant_limit_cents = 3000000, monthly_budget_cents = 0
    where id = current_household;
end;
$$;

revoke all on function public.wipe_own_household(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.wipe_own_household(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
