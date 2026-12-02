begin;

-- The configured mode lives on the household; account members optionally carry
-- a custom share. Null shares deliberately mean "complete the remaining part
-- equally" in the API's exact-cent allocation.
alter table public.households
  add column if not exists contribution_mode text not null default 'equal'
    check (contribution_mode in ('equal', 'custom'));
alter table public.household_members
  add column if not exists share_pct numeric(5,2)
    check (share_pct is null or (share_pct >= 0 and share_pct <= 100));

create table if not exists public.recurring_expenses (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households(id) on delete cascade,
  category_id uuid not null,
  family_member_id uuid,
  description text not null check (char_length(trim(description)) between 1 and 120),
  amount_cents bigint not null check (amount_cents > 0),
  due_day smallint not null check (due_day between 1 and 28),
  is_active boolean not null default true,
  last_applied_period date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (category_id, household_id) references public.categories(id, household_id) on delete cascade,
  foreign key (family_member_id, household_id) references public.family_members(id, household_id) on delete set null (family_member_id)
);
create index if not exists recurring_expenses_household_idx on public.recurring_expenses (household_id, is_active, due_day);

alter table public.recurring_expenses enable row level security;
revoke all on table public.recurring_expenses from public, anon;
revoke truncate on table public.recurring_expenses from authenticated;
grant select, insert, update, delete on table public.recurring_expenses to authenticated;
create policy recurring_expenses_read_members on public.recurring_expenses for select to authenticated
  using (public.is_household_member(household_id));
create policy recurring_expenses_manage_managers on public.recurring_expenses for all to authenticated
  using (public.can_manage_household(household_id))
  with check (public.can_manage_household(household_id));
create or replace function public.set_household_contribution_rules(
  p_household_id uuid, p_mode text, p_shares jsonb
) returns void language plpgsql security definer set search_path = '' as $$
declare
  total_pct numeric;
  invalid_count integer;
begin
  if p_mode not in ('equal', 'custom') or jsonb_typeof(p_shares) <> 'array' then
    raise exception 'Invalid contribution configuration' using errcode = '22023';
  end if;
  if not public.can_manage_household(p_household_id) then
    raise exception 'Household manager required' using errcode = '42501';
  end if;
  perform 1 from public.household_members where household_id = p_household_id for update;
  if not public.can_manage_household(p_household_id) then
    raise exception 'Household manager required' using errcode = '42501';
  end if;
  select count(*) into invalid_count
  from jsonb_to_recordset(p_shares) as value(user_id uuid, share_pct numeric)
  where share_pct is not null and (share_pct < 0 or share_pct > 100);
  if invalid_count > 0 then raise exception 'Invalid contribution share' using errcode = '22023'; end if;
  select coalesce(sum(coalesce(value.share_pct, 0)), 0) into total_pct
  from jsonb_to_recordset(p_shares) as value(user_id uuid, share_pct numeric);
  if total_pct > 100 then raise exception 'Contribution shares exceed 100%%' using errcode = '22023'; end if;
  if exists (
    select from jsonb_to_recordset(p_shares) as value(user_id uuid, share_pct numeric)
    left join public.household_members m on m.household_id = p_household_id and m.user_id = value.user_id and m.is_active
    where m.user_id is null
  ) then raise exception 'Unknown active household account' using errcode = '23503'; end if;

  update public.households set contribution_mode = p_mode where id = p_household_id;
  update public.household_members set share_pct = null where household_id = p_household_id;
  update public.household_members m set share_pct = source.share_pct
  from jsonb_to_recordset(p_shares) as source(user_id uuid, share_pct numeric)
  where p_mode = 'custom' and m.household_id = p_household_id and m.user_id = source.user_id;
end;
$$;

-- Profile rows are intentionally self-readable only. Expose just the display
-- fields needed for household settlement through a membership-checked RPC.
create or replace function public.get_household_contribution_accounts(p_household_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_household_member(p_household_id) then
    raise exception 'Active household membership required' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
    'userId', m.user_id, 'name', p.full_name, 'avatar', p.avatar, 'sharePct', m.share_pct
  ) order by p.full_name, m.user_id)
  from public.household_members m join public.profiles p on p.id = m.user_id
  where m.household_id = p_household_id and m.is_active), '[]'::jsonb);
end;
$$;

create or replace function public.apply_recurring_expense(
  p_household_id uuid, p_recurring_id uuid, p_period_start date, p_occurred_on date
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  item public.recurring_expenses%rowtype;
  expense_id uuid;
begin
  if not public.can_manage_household(p_household_id) then
    raise exception 'Household manager required' using errcode = '42501';
  end if;
  select * into item from public.recurring_expenses
    where id = p_recurring_id and household_id = p_household_id and is_active for update;
  if not found then raise exception 'Recurring expense not found' using errcode = 'P0002'; end if;
  if item.last_applied_period = p_period_start then
    return jsonb_build_object('applied', false);
  end if;
  insert into public.expenses (household_id, category_id, family_member_id, created_by, amount_cents, description, note, occurred_on)
  values (item.household_id, item.category_id, item.family_member_id, (select auth.uid()), item.amount_cents,
    item.description, 'Gasto fijo registrado desde la regla recurrente.', p_occurred_on)
  returning id into expense_id;
  update public.recurring_expenses set last_applied_period = p_period_start, updated_at = now() where id = item.id;
  return jsonb_build_object('applied', true, 'expenseId', expense_id);
end;
$$;

revoke all on function public.set_household_contribution_rules(uuid, text, jsonb),
  public.get_household_contribution_accounts(uuid), public.apply_recurring_expense(uuid, uuid, date, date) from public, anon;
grant execute on function public.set_household_contribution_rules(uuid, text, jsonb),
  public.get_household_contribution_accounts(uuid), public.apply_recurring_expense(uuid, uuid, date, date) to authenticated;

notify pgrst, 'reload schema';
commit;
