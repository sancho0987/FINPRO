begin;

alter table public.expenses add column if not exists debt_payment_day smallint check (debt_payment_day between 1 and 31);
alter table public.personal_debts add column if not exists payment_day smallint check (payment_day between 1 and 31);
update public.expenses set debt_payment_day = extract(day from debt_due_date)::smallint
  where debt_payment_day is null and debt_due_date is not null;
update public.personal_debts set payment_day = extract(day from due_date)::smallint
  where payment_day is null and due_date is not null;

grant insert (debt_payment_day), update (debt_payment_day) on public.expenses to authenticated;
grant insert (payment_day), update (payment_day) on public.personal_debts to authenticated;

create or replace view public.transactions with (security_invoker = true) as
  select id, household_id, category_id, family_member_id, created_by,
         'ingreso'::text as type, amount_cents, description, note, occurred_on as date,
         created_at, updated_at, personal_category, creator_name, payment_method, payment_entity, null::uuid as debt_id,
         null::date as debt_due_date, null::smallint as debt_payment_day
  from public.incomes
  union all
  select e.id, e.household_id, e.category_id, e.family_member_id, e.created_by,
         'gasto'::text as type, e.amount_cents, e.description, e.note, e.occurred_on as date,
         e.created_at, e.updated_at, e.personal_category, e.creator_name, e.payment_method, e.payment_entity, d.id,
         e.debt_due_date, e.debt_payment_day
  from public.expenses e
  left join public.personal_debts d on d.expense_id = e.id and d.user_id = e.created_by and e.household_id is null;

create or replace function finpro_private.sync_personal_expense_debt()
returns trigger language plpgsql security definer set search_path = '' as $$
declare paid bigint;
begin
  if tg_op = 'UPDATE' then select paid_amount_cents into paid from public.personal_debts where expense_id = new.id for update; end if;
  if coalesce(new.payment_method, '') not in ('credit', 'credit_card') then
    if paid > 0 then raise exception 'DEBT_HAS_PAYMENTS'; end if;
    if paid is not null then delete from public.personal_debts where expense_id = new.id; end if;
  elsif paid is null then
    insert into public.personal_debts (user_id, expense_id, payment_method, entity_name, description, original_amount_cents, occurred_on, note, payment_day)
    values (new.created_by, new.id, new.payment_method, new.payment_entity, new.description, new.amount_cents, new.occurred_on, new.note, new.debt_payment_day);
  else
    if new.amount_cents < paid then raise exception 'DEBT_AMOUNT_BELOW_PAID'; end if;
    update public.personal_debts set payment_method = new.payment_method, entity_name = new.payment_entity,
      description = new.description, original_amount_cents = new.amount_cents, occurred_on = new.occurred_on,
      note = new.note, payment_day = new.debt_payment_day, updated_at = now(),
      status = case when paid = 0 then 'pending' when paid = new.amount_cents then 'paid' else 'partial' end
    where expense_id = new.id;
  end if;
  return new;
end;
$$;
drop trigger if exists expenses_sync_personal_debt on public.expenses;
create trigger expenses_sync_personal_debt
  after insert or update of payment_method, payment_entity, amount_cents, description, occurred_on, note, debt_due_date, debt_payment_day on public.expenses
  for each row when (new.household_id is null) execute function finpro_private.sync_personal_expense_debt();

create or replace function public.update_transaction(
  p_id uuid, p_household_id uuid, p_source_type text, p_type text, p_category_id uuid, p_family_member_id uuid,
  p_amount_cents bigint, p_description text, p_note text, p_occurred_on date, p_personal_category text,
  p_payment_method text, p_payment_entity text, p_set_payment_details boolean,
  p_debt_due_date date default null, p_debt_payment_day smallint default null
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_debt_payment_day is not null and p_debt_payment_day not between 1 and 31 then
    raise exception 'Invalid payment day' using errcode = '22023';
  end if;
  perform public.update_transaction(p_id, p_household_id, p_source_type, p_type, p_category_id, p_family_member_id,
    p_amount_cents, p_description, p_note, p_occurred_on, p_personal_category, p_payment_method, p_payment_entity,
    p_set_payment_details, p_debt_due_date);
  if p_set_payment_details and p_type = 'gasto' then
    update public.expenses set debt_payment_day = case when p_payment_method = 'credit' then p_debt_payment_day else null end
      where id = p_id and household_id is null;
  end if;
end;
$$;
revoke all on function public.update_transaction(uuid, uuid, text, text, uuid, uuid, bigint, text, text, date, text, text, text, boolean, date, smallint)
  from public, anon, authenticated;
grant execute on function public.update_transaction(uuid, uuid, text, text, uuid, uuid, bigint, text, text, date, text, text, text, boolean, date, smallint)
  to authenticated;

notify pgrst, 'reload schema';
commit;
