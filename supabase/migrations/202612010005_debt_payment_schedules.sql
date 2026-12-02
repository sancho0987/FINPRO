begin;

alter table public.expenses add column if not exists debt_due_date date;
alter table public.personal_debts add column if not exists due_date date;

create table if not exists public.personal_payment_schedules (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  entity_name text not null check (entity_name ~ '[^[:space:]]' and char_length(entity_name) <= 80),
  entity_key text generated always as (lower(trim(entity_name))) stored,
  cutoff_day smallint not null check (cutoff_day between 1 and 31),
  payment_day smallint not null check (payment_day between 1 and 31),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, entity_key)
);
create index if not exists personal_payment_schedules_user_entity_idx on public.personal_payment_schedules(user_id, entity_key);
alter table public.personal_payment_schedules enable row level security;
revoke all on public.personal_payment_schedules from public, anon, authenticated;
grant select, insert, update, delete on public.personal_payment_schedules to authenticated;
drop policy if exists personal_payment_schedules_read on public.personal_payment_schedules;
drop policy if exists personal_payment_schedules_write on public.personal_payment_schedules;
create policy personal_payment_schedules_read on public.personal_payment_schedules for select to authenticated using (user_id = (select auth.uid()));
create policy personal_payment_schedules_write on public.personal_payment_schedules for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

grant insert (debt_due_date), update (debt_due_date) on public.expenses to authenticated;
grant insert (due_date), update (due_date) on public.personal_debts to authenticated;
drop policy if exists personal_debts_update_due_date on public.personal_debts;
create policy personal_debts_update_due_date on public.personal_debts for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and (payment_method = 'credit' or expense_id is null));

create or replace view public.transactions with (security_invoker = true) as
  select id, household_id, category_id, family_member_id, created_by,
         'ingreso'::text as type, amount_cents, description, note, occurred_on as date,
         created_at, updated_at, personal_category, creator_name, payment_method, payment_entity, null::uuid as debt_id,
         null::date as debt_due_date
  from public.incomes
  union all
  select e.id, e.household_id, e.category_id, e.family_member_id, e.created_by,
         'gasto'::text as type, e.amount_cents, e.description, e.note, e.occurred_on as date,
         e.created_at, e.updated_at, e.personal_category, e.creator_name, e.payment_method, e.payment_entity, d.id,
         e.debt_due_date
  from public.expenses e
  left join public.personal_debts d on d.expense_id = e.id and d.user_id = e.created_by
    and e.household_id is null;

create or replace function finpro_private.sync_personal_expense_debt()
returns trigger language plpgsql security definer set search_path = '' as $$
declare paid bigint;
begin
  if tg_op = 'UPDATE' then
    select paid_amount_cents into paid from public.personal_debts where expense_id = new.id for update;
  end if;
  if coalesce(new.payment_method, '') not in ('credit', 'credit_card') then
    if paid > 0 then raise exception 'DEBT_HAS_PAYMENTS'; end if;
    if paid is not null then delete from public.personal_debts where expense_id = new.id; end if;
  elsif paid is null then
    insert into public.personal_debts (user_id, expense_id, payment_method, entity_name, description, original_amount_cents, occurred_on, note, due_date)
    values (new.created_by, new.id, new.payment_method, new.payment_entity, new.description, new.amount_cents, new.occurred_on, new.note, new.debt_due_date);
  else
    if new.amount_cents < paid then raise exception 'DEBT_AMOUNT_BELOW_PAID'; end if;
    update public.personal_debts set payment_method = new.payment_method, entity_name = new.payment_entity,
      description = new.description, original_amount_cents = new.amount_cents, occurred_on = new.occurred_on,
      note = new.note, due_date = new.debt_due_date, updated_at = now(),
      status = case when paid = 0 then 'pending' when paid = new.amount_cents then 'paid' else 'partial' end
    where expense_id = new.id;
  end if;
  return new;
end;
$$;
drop trigger if exists expenses_sync_personal_debt on public.expenses;
create trigger expenses_sync_personal_debt
  after insert or update of payment_method, payment_entity, amount_cents, description, occurred_on, note, debt_due_date on public.expenses
  for each row when (new.household_id is null) execute function finpro_private.sync_personal_expense_debt();

-- Preserve the old transaction RPC contract while exposing the optional due date.
create or replace function public.update_transaction(
  p_id uuid, p_household_id uuid, p_source_type text, p_type text, p_category_id uuid, p_family_member_id uuid,
  p_amount_cents bigint, p_description text, p_note text, p_occurred_on date, p_personal_category text,
  p_payment_method text, p_payment_entity text, p_set_payment_details boolean, p_debt_due_date date default null
) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.update_transaction(p_id, p_household_id, p_source_type, p_type, p_category_id, p_family_member_id,
    p_amount_cents, p_description, p_note, p_occurred_on, p_personal_category, p_payment_method, p_payment_entity, p_set_payment_details);
  if p_set_payment_details and p_type = 'gasto' then
    update public.expenses set debt_due_date = case when p_payment_method = 'credit' then p_debt_due_date else null end
      where id = p_id and household_id is null;
  end if;
end;
$$;
revoke all on function public.update_transaction(uuid, uuid, text, text, uuid, uuid, bigint, text, text, date, text, text, text, boolean, date)
  from public, anon, authenticated;
grant execute on function public.update_transaction(uuid, uuid, text, text, uuid, uuid, bigint, text, text, date, text, text, text, boolean, date)
  to authenticated;

notify pgrst, 'reload schema';
commit;
