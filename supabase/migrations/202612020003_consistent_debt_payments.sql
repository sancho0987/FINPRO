create or replace function public.record_personal_card_payment(
  p_entity_name text, p_amount_cents bigint, p_paid_on date, p_payment_method text default 'transfer', p_note text default '', p_full boolean default false
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  debt_ids uuid[];
  total_remaining numeric;
  total_applied numeric := 0;
  target record;
  allocation record;
  payment_id uuid;
  debt public.personal_debts%rowtype;
  affected jsonb := '[]'::jsonb;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_paid_on is null or p_payment_method is null or p_payment_method not in ('cash','transfer')
    or char_length(coalesce(p_note,'')) > 300 then
    raise exception 'Invalid payment details' using errcode = '22023';
  end if;

  -- Individual payments, reversals and purchases lock the same debt row.
  -- Order all locks first and use their post-lock balances for the full-payment check.
  select array_agg(locked.id), coalesce(sum(locked.remaining), 0) into debt_ids, total_remaining
  from (
    select id, original_amount_cents - paid_amount_cents as remaining from public.personal_debts
    where user_id = actor and payment_method = 'credit_card'
      and lower(btrim(entity_name) collate pg_catalog.pg_c_utf8) = lower(btrim(p_entity_name) collate pg_catalog.pg_c_utf8)
      and paid_amount_cents < original_amount_cents
    order by id for update
  ) locked;

  if p_amount_cents is null or p_amount_cents <= 0 or p_amount_cents > total_remaining then
    raise exception 'DEBT_PAYMENT_EXCEEDS_BALANCE';
  end if;
  if p_full and p_amount_cents <> total_remaining then raise exception 'DEBT_BALANCE_CHANGED'; end if;

  for target in
    with candidates as (
      select d.id as debt_id, d.occurred_on, i.id as installment_id, i.installment_number,
        i.due_on, i.amount_cents - i.paid_amount_cents as pending
      from public.personal_debts d join public.personal_debt_installments i on i.debt_id = d.id and i.user_id = actor
      where d.id = any(debt_ids) and i.paid_amount_cents < i.amount_cents
      union all
      select d.id, d.occurred_on, null::uuid, 1, coalesce(d.first_due_on, d.due_date, d.occurred_on),
        d.original_amount_cents - d.paid_amount_cents
      from public.personal_debts d where d.id = any(debt_ids) and not exists (
        select 1 from public.personal_debt_installments i where i.debt_id = d.id and i.paid_amount_cents < i.amount_cents
      )
    ), ordered as (
      select *, coalesce(sum(pending) over (
        order by due_on, occurred_on, debt_id, installment_number rows between unbounded preceding and 1 preceding
      ), 0) as previous
      from candidates
    ), portions as (
      select *, least(pending, greatest(0, p_amount_cents - previous))::bigint as paid from ordered
    )
    select debt_id, sum(paid)::bigint as amount,
      jsonb_agg(jsonb_build_object('installment', installment_id, 'amount', paid))
        filter (where installment_id is not null) as allocations
    from portions where paid > 0 group by debt_id order by debt_id
  loop
    if not exists (select 1 from public.personal_debts
      where id = target.debt_id and original_amount_cents - paid_amount_cents >= target.amount) then
      raise exception 'DEBT_BALANCE_CHANGED';
    end if;
    insert into public.personal_debt_payments (debt_id, user_id, amount_cents, paid_on, payment_method, note)
      values (target.debt_id, actor, target.amount, p_paid_on, p_payment_method, coalesce(p_note, '')) returning id into payment_id;
    for allocation in select * from jsonb_to_recordset(target.allocations) as x(installment uuid, amount bigint)
    loop
      update public.personal_debt_installments set paid_amount_cents = paid_amount_cents + allocation.amount,
        status = case when paid_amount_cents + allocation.amount = amount_cents then 'paid' else 'partial' end
        where id = allocation.installment;
      insert into public.personal_debt_payment_allocations (payment_id, installment_id, amount_cents)
        values (payment_id, allocation.installment, allocation.amount);
    end loop;
    update public.personal_debts set paid_amount_cents = paid_amount_cents + target.amount, updated_at = now(),
      status = case when paid_amount_cents + target.amount = original_amount_cents then 'paid' else 'partial' end
      where id = target.debt_id and user_id = actor returning * into debt;
    affected := affected || jsonb_build_array(to_jsonb(debt));
    total_applied := total_applied + target.amount;
  end loop;
  if total_applied <> p_amount_cents then raise exception 'DEBT_PAYMENT_EXCEEDS_BALANCE'; end if;
  return jsonb_build_object('amountCents', p_amount_cents, 'debts', affected);
end;
$$;

create or replace function public.delete_personal_debt_payment(p_debt_id uuid, p_payment_id uuid)
returns public.personal_debts language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  debt public.personal_debts%rowtype;
  removed bigint;
  paid bigint;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into debt from public.personal_debts where id = p_debt_id and user_id = actor for update;
  if not found then raise exception 'DEBT_NOT_FOUND' using errcode = 'P0002'; end if;
  delete from public.personal_debt_payments where id = p_payment_id and debt_id = debt.id and user_id = actor returning amount_cents into removed;
  if not found then raise exception 'DEBT_PAYMENT_NOT_FOUND' using errcode = 'P0002'; end if;
  paid := debt.paid_amount_cents - removed;

  -- Replay surviving payments in booking order against earliest installments.
  delete from public.personal_debt_payment_allocations where installment_id in (
    select id from public.personal_debt_installments where debt_id = debt.id and user_id = actor
  );
  with payment_ranges as (
    select id, amount_cents, sum(amount_cents) over (order by created_at, id) as ends
    from public.personal_debt_payments where debt_id = debt.id and user_id = actor
  ), installment_ranges as (
    select id, amount_cents, sum(amount_cents) over (order by due_on, installment_number) as ends
    from public.personal_debt_installments where debt_id = debt.id and user_id = actor
  )
  insert into public.personal_debt_payment_allocations (payment_id, installment_id, amount_cents)
  select p.id, i.id, least(p.ends, i.ends) - greatest(p.ends - p.amount_cents, i.ends - i.amount_cents)
  from payment_ranges p join installment_ranges i on
    p.ends > i.ends - i.amount_cents and i.ends > p.ends - p.amount_cents;

  with allocations as (
    select i.id, coalesce(sum(a.amount_cents), 0)::bigint as cents
    from public.personal_debt_installments i
    left join public.personal_debt_payment_allocations a on a.installment_id = i.id
    where i.debt_id = debt.id and i.user_id = actor group by i.id
  )
  update public.personal_debt_installments i set paid_amount_cents = a.cents,
    status = case when a.cents = 0 then 'pending' when a.cents = i.amount_cents then 'paid' else 'partial' end
  from allocations a where i.id = a.id;

  update public.personal_debts set paid_amount_cents = paid, updated_at = now(),
    status = case when paid = 0 then 'pending' when paid = original_amount_cents then 'paid' else 'partial' end
  where id = debt.id returning * into debt;
  return debt;
end;
$$;

notify pgrst, 'reload schema';
