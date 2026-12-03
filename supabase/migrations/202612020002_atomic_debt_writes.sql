-- Keep legacy argument sets callable and give each one an unambiguous signature.
-- The core retains its row locks and movement authorization.
alter function public.update_transaction(uuid,uuid,text,text,uuid,uuid,bigint,text,text,date,text,text,text,boolean) set schema finpro_private;
alter function finpro_private.update_transaction(uuid,uuid,text,text,uuid,uuid,bigint,text,text,date,text,text,text,boolean) rename to update_transaction_core;
revoke all on function finpro_private.update_transaction_core(uuid,uuid,text,text,uuid,uuid,bigint,text,text,date,text,text,text,boolean) from public, anon, authenticated, service_role;

drop function public.update_transaction(uuid,uuid,text,text,uuid,uuid,bigint,text,text,date,text,text,text,boolean,date);
drop function public.update_transaction(uuid,uuid,text,text,uuid,uuid,bigint,text,text,date,text,text,text,boolean,date,smallint);

create function finpro_private.update_transaction_schedule(
  p_id uuid, p_household_id uuid, p_source_type text, p_type text, p_category_id uuid, p_family_member_id uuid,
  p_amount_cents bigint, p_description text, p_note text, p_occurred_on date, p_personal_category text,
  p_payment_method text, p_payment_entity text, p_set_payment_details boolean,
  p_debt_due_date date, p_debt_payment_day smallint, p_set_due_date boolean, p_set_payment_day boolean
)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if p_debt_payment_day is not null and p_debt_payment_day not between 1 and 31 then
    raise exception 'Invalid payment day' using errcode = '22023';
  end if;
  perform finpro_private.update_transaction_core(p_id, p_household_id, p_source_type, p_type, p_category_id, p_family_member_id,
    p_amount_cents, p_description, p_note, p_occurred_on, p_personal_category, p_payment_method, p_payment_entity, p_set_payment_details);
  if p_set_payment_details and p_type = 'gasto' then
    update public.expenses set
      debt_due_date = case when not p_set_due_date then debt_due_date when p_payment_method = 'credit' then p_debt_due_date end,
      debt_payment_day = case when not p_set_payment_day then debt_payment_day when p_payment_method = 'credit' then p_debt_payment_day end
    where id = p_id and household_id is null;
  end if;
end;
$$;
revoke all on function finpro_private.update_transaction_schedule(uuid,uuid,text,text,uuid,uuid,bigint,text,text,date,text,text,text,boolean,date,smallint,boolean,boolean)
  from public, anon, authenticated, service_role;

create function public.update_transaction(
  p_id uuid, p_household_id uuid, p_source_type text, p_type text, p_category_id uuid, p_family_member_id uuid,
  p_amount_cents bigint, p_description text, p_note text, p_occurred_on date, p_personal_category text,
  p_payment_method text default null, p_payment_entity text default null, p_set_payment_details boolean default false
)
returns void language sql security definer set search_path = '' as $$
  select finpro_private.update_transaction_core(p_id, p_household_id, p_source_type, p_type, p_category_id, p_family_member_id,
    p_amount_cents, p_description, p_note, p_occurred_on, p_personal_category, p_payment_method, p_payment_entity, p_set_payment_details);
$$;

create function public.update_transaction(
  p_id uuid, p_household_id uuid, p_source_type text, p_type text, p_category_id uuid, p_family_member_id uuid,
  p_amount_cents bigint, p_description text, p_note text, p_occurred_on date, p_personal_category text,
  p_payment_method text, p_payment_entity text, p_set_payment_details boolean, p_debt_due_date date
)
returns void language sql security definer set search_path = '' as $$
  select finpro_private.update_transaction_schedule(p_id, p_household_id, p_source_type, p_type, p_category_id, p_family_member_id,
    p_amount_cents, p_description, p_note, p_occurred_on, p_personal_category, p_payment_method, p_payment_entity, p_set_payment_details,
    p_debt_due_date, null::smallint, true, false);
$$;

create function public.update_transaction(
  p_id uuid, p_household_id uuid, p_source_type text, p_type text, p_category_id uuid, p_family_member_id uuid,
  p_amount_cents bigint, p_description text, p_note text, p_occurred_on date, p_personal_category text,
  p_payment_method text, p_payment_entity text, p_set_payment_details boolean, p_debt_payment_day smallint
)
returns void language sql security definer set search_path = '' as $$
  select finpro_private.update_transaction_schedule(p_id, p_household_id, p_source_type, p_type, p_category_id, p_family_member_id,
    p_amount_cents, p_description, p_note, p_occurred_on, p_personal_category, p_payment_method, p_payment_entity, p_set_payment_details,
    null::date, p_debt_payment_day, false, true);
$$;

create function public.update_transaction(
  p_id uuid, p_household_id uuid, p_source_type text, p_type text, p_category_id uuid, p_family_member_id uuid,
  p_amount_cents bigint, p_description text, p_note text, p_occurred_on date, p_personal_category text,
  p_payment_method text, p_payment_entity text, p_set_payment_details boolean, p_debt_due_date date, p_debt_payment_day smallint
)
returns void language sql security definer set search_path = '' as $$
  select finpro_private.update_transaction_schedule(p_id, p_household_id, p_source_type, p_type, p_category_id, p_family_member_id,
    p_amount_cents, p_description, p_note, p_occurred_on, p_personal_category, p_payment_method, p_payment_entity, p_set_payment_details,
    p_debt_due_date, p_debt_payment_day, true, true);
$$;

revoke all on function public.update_transaction(uuid,uuid,text,text,uuid,uuid,bigint,text,text,date,text,text,text,boolean),
  public.update_transaction(uuid,uuid,text,text,uuid,uuid,bigint,text,text,date,text,text,text,boolean,date),
  public.update_transaction(uuid,uuid,text,text,uuid,uuid,bigint,text,text,date,text,text,text,boolean,smallint),
  public.update_transaction(uuid,uuid,text,text,uuid,uuid,bigint,text,text,date,text,text,text,boolean,date,smallint) from public, anon, authenticated;
grant execute on function public.update_transaction(uuid,uuid,text,text,uuid,uuid,bigint,text,text,date,text,text,text,boolean),
  public.update_transaction(uuid,uuid,text,text,uuid,uuid,bigint,text,text,date,text,text,text,boolean,date),
  public.update_transaction(uuid,uuid,text,text,uuid,uuid,bigint,text,text,date,text,text,text,boolean,smallint),
  public.update_transaction(uuid,uuid,text,text,uuid,uuid,bigint,text,text,date,text,text,text,boolean,date,smallint) to authenticated;

create or replace view public.transactions with (security_invoker = true) as
  select id, household_id, category_id, family_member_id, created_by,
         'ingreso'::text as type, amount_cents, description, note, occurred_on as date,
         created_at, updated_at, personal_category, creator_name, payment_method, payment_entity, null::uuid as debt_id,
         null::date as debt_due_date, null::smallint as debt_payment_day,
         null::smallint as installment_count, null::date as first_installment_due_on
  from public.incomes
  union all
  select e.id, e.household_id, e.category_id, e.family_member_id, e.created_by,
         'gasto'::text as type, e.amount_cents, e.description, e.note, e.occurred_on as date,
         e.created_at, e.updated_at, e.personal_category, e.creator_name, e.payment_method, e.payment_entity, d.id,
         e.debt_due_date, e.debt_payment_day, d.installment_count, d.first_due_on
  from public.expenses e
  left join public.personal_debts d on d.expense_id = e.id and d.user_id = e.created_by
    and e.household_id is null;

create function finpro_private.save_debt_schedule(p_actor uuid, p_entity text, p_method text, p_schedule jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if p_schedule is null then return; end if;
  insert into public.personal_payment_schedules (user_id, entity_name, payment_method, cutoff_day, payment_day)
  values (p_actor, p_entity, p_method, (p_schedule->>'cutoffDay')::smallint, (p_schedule->>'paymentDay')::smallint)
  on conflict (user_id, entity_key, payment_method) do update set
    entity_name = excluded.entity_name, cutoff_day = excluded.cutoff_day, payment_day = excluded.payment_day, updated_at = now();
end;
$$;
revoke all on function finpro_private.save_debt_schedule(uuid,text,text,jsonb) from public, anon, authenticated;

create or replace function public.configure_personal_debt_installments(p_debt_id uuid, p_plan jsonb)
returns public.personal_debts language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  debt public.personal_debts%rowtype;
  plan_count integer;
  total bigint;
  valid boolean;
  stored_plan jsonb;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into debt from public.personal_debts where id = p_debt_id and user_id = actor for update;
  if not found then raise exception 'DEBT_NOT_FOUND' using errcode = 'P0002'; end if;
  if p_plan is null then
    if debt.first_due_on is not null then raise exception 'DEBT_BALANCE_CHANGED'; end if;
    update public.personal_debt_installments set amount_cents = debt.original_amount_cents, status = debt.status
    where debt_id = debt.id and installment_number = 1 and amount_cents <> debt.original_amount_cents;
    return debt;
  end if;
  if jsonb_typeof(p_plan) is distinct from 'array' then raise exception 'Invalid installment plan' using errcode = '22023'; end if;
  plan_count := jsonb_array_length(p_plan);
  if plan_count not between 1 and 360 then raise exception 'Invalid installment plan' using errcode = '22023'; end if;
  select coalesce(sum(cents), 0), bool_and(coalesce(number = position and cents > 0 and due is not null, false))
    into total, valid
  from (
    select (item->>'amountCents')::bigint as cents, (item->>'installmentNumber')::smallint as number,
      (item->>'dueOn')::date as due, position
    from jsonb_array_elements(p_plan) with ordinality as entries(item, position)
  ) planned;
  if not valid or total <> debt.original_amount_cents then
    raise exception 'Invalid installment total or entries' using errcode = '22023';
  end if;
  select jsonb_agg(jsonb_build_object('installmentNumber', installment_number, 'dueOn', due_on, 'amountCents', amount_cents)
    order by installment_number) into stored_plan
  from public.personal_debt_installments where debt_id = debt.id;
  if debt.first_due_on is not null and stored_plan = p_plan then return debt; end if;
  if debt.paid_amount_cents > 0 then raise exception 'DEBT_HAS_PAYMENTS'; end if;
  delete from public.personal_debt_installments where debt_id = debt.id;
  insert into public.personal_debt_installments (debt_id, user_id, installment_number, due_on, amount_cents)
    select debt.id, actor, (item->>'installmentNumber')::smallint, (item->>'dueOn')::date, (item->>'amountCents')::bigint
    from jsonb_array_elements(p_plan) item;
  update public.personal_debts set installment_count = plan_count, first_due_on = (p_plan->0->>'dueOn')::date,
    updated_at = now() where id = debt.id returning * into debt;
  return debt;
end;
$$;

create function public.save_personal_debt_purchase(
  p_id uuid, p_source_type text, p_type text, p_amount_cents bigint, p_description text, p_note text, p_occurred_on date,
  p_personal_category text, p_payment_method text, p_payment_entity text, p_set_payment_details boolean,
  p_payment_day smallint, p_plan jsonb, p_schedule jsonb
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  movement_id uuid := p_id;
  debt public.personal_debts%rowtype;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_id is null then
    if p_type is distinct from 'gasto' or p_payment_method is null or p_payment_method not in ('credit','credit_card') then
      raise exception 'A credit purchase is required' using errcode = '22023';
    end if;
    insert into public.expenses (created_by, amount_cents, description, note, occurred_on, personal_category,
      payment_method, payment_entity, debt_payment_day)
    values (actor, p_amount_cents, p_description, coalesce(p_note, ''), p_occurred_on, p_personal_category,
      p_payment_method, p_payment_entity, case when p_payment_method = 'credit' then p_payment_day end)
    returning id into movement_id;
  else
    perform finpro_private.update_transaction_schedule(p_id, null::uuid, p_source_type, p_type, null::uuid, null::uuid, p_amount_cents,
      p_description, p_note, p_occurred_on, p_personal_category, p_payment_method, p_payment_entity, p_set_payment_details,
      null::date, p_payment_day, false, true);
  end if;
  select * into debt from public.personal_debts where expense_id = movement_id and user_id = actor for update;
  if found then
    perform public.configure_personal_debt_installments(debt.id, p_plan);
    perform finpro_private.save_debt_schedule(actor, debt.entity_name, debt.payment_method, p_schedule);
  elsif p_plan is not null or p_schedule is not null then
    raise exception 'DEBT_NOT_FOUND' using errcode = 'P0002';
  end if;
  return movement_id;
end;
$$;

create function public.create_personal_manual_debt(
  p_description text, p_entity_name text, p_payment_method text, p_amount_cents bigint, p_occurred_on date,
  p_note text, p_payment_day smallint, p_plan jsonb, p_schedule jsonb
)
returns public.personal_debts language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  debt public.personal_debts%rowtype;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  insert into public.personal_debts (user_id, description, entity_name, payment_method, original_amount_cents,
    occurred_on, note, payment_day)
  values (actor, p_description, p_entity_name, p_payment_method, p_amount_cents, p_occurred_on, coalesce(p_note, ''), p_payment_day)
  returning * into debt;
  if p_plan is not null then select * into debt from public.configure_personal_debt_installments(debt.id, p_plan); end if;
  perform finpro_private.save_debt_schedule(actor, debt.entity_name, debt.payment_method, p_schedule);
  return debt;
end;
$$;

revoke all on function public.save_personal_debt_purchase(uuid,text,text,bigint,text,text,date,text,text,text,boolean,smallint,jsonb,jsonb),
  public.create_personal_manual_debt(text,text,text,bigint,date,text,smallint,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.save_personal_debt_purchase(uuid,text,text,bigint,text,text,date,text,text,text,boolean,smallint,jsonb,jsonb),
  public.create_personal_manual_debt(text,text,text,bigint,date,text,smallint,jsonb,jsonb) to authenticated;

notify pgrst, 'reload schema';
