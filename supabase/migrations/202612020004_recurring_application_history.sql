create table public.recurring_expense_applications (
  recurring_id uuid not null references public.recurring_expenses(id) on delete cascade,
  period_month date not null,
  period_start date not null,
  expense_id uuid references public.expenses(id) on delete set null,
  primary key (recurring_id, period_month),
  check (period_month = pg_catalog.make_date(
    extract(year from period_start)::integer, extract(month from period_start)::integer, 1))
);
alter table public.recurring_expense_applications enable row level security;
revoke all on public.recurring_expense_applications from public, anon, authenticated;
grant select on public.recurring_expense_applications to authenticated;
create policy recurring_expense_applications_read on public.recurring_expense_applications for select to authenticated
  using (exists (
    select 1 from public.recurring_expenses rule where rule.id = recurring_id and public.is_household_member(rule.household_id)
  ));

-- The previous schema identifies only the last applied period, without a reliable expense ID.
insert into public.recurring_expense_applications(recurring_id, period_month, period_start)
select id, make_date(extract(year from last_applied_period)::integer, extract(month from last_applied_period)::integer, 1),
  last_applied_period
from public.recurring_expenses where last_applied_period is not null;

alter table public.audit_logs drop constraint audit_logs_action_check;
alter table public.audit_logs add constraint audit_logs_action_check
  check (action in ('settings.update', 'transaction.delete', 'admin.user.role.update', 'admin.user.status.update',
    'admin.member.remove', 'data.wipe', 'household.contributions.update', 'recurring.create', 'recurring.update',
    'recurring.delete', 'recurring.apply'));

create or replace function public.record_audit_event(p_action text, p_target_type text, p_target_id uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  current_household uuid;
begin
  select household_id into current_household
  from public.household_members where user_id = actor and is_active for share;
  if current_household is null then raise exception 'Active household membership required' using errcode = '42501'; end if;
  if p_action not in ('settings.update', 'transaction.delete', 'admin.user.role.update', 'admin.user.status.update',
    'admin.member.remove', 'data.wipe', 'household.contributions.update', 'recurring.create', 'recurring.update',
    'recurring.delete') then
    raise exception 'Unsupported audit action' using errcode = '22023';
  end if;
  if p_action in ('household.contributions.update', 'recurring.create', 'recurring.update', 'recurring.delete')
    and not public.can_manage_household(current_household) then
    raise exception 'Household manager required' using errcode = '42501';
  end if;
  insert into public.audit_logs (user_id, household_id, action, target_type, target_id)
    values (actor, current_household, p_action, p_target_type, p_target_id);
end;
$$;

create or replace function public.apply_recurring_expense(
  p_household_id uuid, p_recurring_id uuid, p_period_start date, p_occurred_on date
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  item public.recurring_expenses%rowtype;
  cutoff smallint;
  month_start date;
  expected_date date;
  movement_id uuid;
begin
  perform 1 from public.household_members where household_id = p_household_id and user_id = actor and is_active for share;
  if not found or not public.can_manage_household(p_household_id) then
    raise exception 'Household manager required' using errcode = '42501';
  end if;
  select cutoff_day into cutoff from public.households where id = p_household_id;
  if p_period_start is null or extract(day from p_period_start) <> cutoff then
    raise exception 'Invalid recurring period' using errcode = '22023';
  end if;
  select * into item from public.recurring_expenses
    where id = p_recurring_id and household_id = p_household_id and is_active for update;
  if not found then raise exception 'Recurring expense not found' using errcode = 'P0002'; end if;
  month_start := make_date(extract(year from p_period_start)::integer, extract(month from p_period_start)::integer, 1);
  if exists (select 1 from public.recurring_expense_applications
    where recurring_id = item.id and period_month = month_start) then
    return jsonb_build_object('applied', false);
  end if;
  expected_date := (month_start + case when item.due_day < cutoff then interval '1 month' else interval '0 month' end)::date + (item.due_day - 1);
  if p_occurred_on is distinct from expected_date then
    raise exception 'Invalid recurring date' using errcode = '22023';
  end if;

  insert into public.expenses (household_id, category_id, family_member_id, created_by, amount_cents, description, note, occurred_on)
    values (item.household_id, item.category_id, item.family_member_id, actor, item.amount_cents,
      item.description, 'Gasto fijo registrado desde la regla recurrente.', expected_date)
    returning id into movement_id;
  insert into public.recurring_expense_applications(recurring_id, period_month, period_start, expense_id)
    values (item.id, month_start, p_period_start, movement_id);
  update public.recurring_expenses set last_applied_period = greatest(last_applied_period, p_period_start), updated_at = now()
    where id = item.id;
  insert into public.audit_logs (user_id, household_id, action, target_type, target_id)
    values (actor, item.household_id, 'recurring.apply', 'recurring_expense', item.id);
  return jsonb_build_object('applied', true, 'expenseId', movement_id);
end;
$$;

notify pgrst, 'reload schema';
