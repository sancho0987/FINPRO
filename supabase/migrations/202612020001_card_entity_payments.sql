begin;

create or replace function public.record_personal_card_payment(
  p_entity_name text, p_amount_cents bigint, p_paid_on date, p_payment_method text default 'transfer', p_note text default '', p_full boolean default false
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  total_remaining bigint;
  left_to_apply bigint;
  target record;
  applied bigint;
  payment_id uuid;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_entity_name is null or btrim(p_entity_name) = '' then raise exception 'DEBT_NOT_FOUND' using errcode = 'P0002'; end if;
  select coalesce(sum(original_amount_cents - paid_amount_cents), 0) into total_remaining
  from public.personal_debts
  where user_id = actor and payment_method = 'credit_card' and lower(btrim(entity_name)) = lower(btrim(p_entity_name));
  if p_amount_cents is null or p_amount_cents <= 0 or p_amount_cents > total_remaining then raise exception 'DEBT_PAYMENT_EXCEEDS_BALANCE'; end if;
  if p_full and p_amount_cents <> total_remaining then raise exception 'DEBT_BALANCE_CHANGED'; end if;

  left_to_apply := p_amount_cents;
  for target in
    select i.id as installment_id, i.debt_id, i.amount_cents, i.paid_amount_cents, d.original_amount_cents, d.paid_amount_cents
    from public.personal_debt_installments i
    join public.personal_debts d on d.id = i.debt_id and d.user_id = i.user_id
    where d.user_id = actor and d.payment_method = 'credit_card' and lower(btrim(d.entity_name)) = lower(btrim(p_entity_name))
      and i.paid_amount_cents < i.amount_cents
    order by i.due_on, d.occurred_on, i.debt_id, i.installment_number
    for update of i, d
  loop
    exit when left_to_apply = 0;
    applied := least(left_to_apply, target.amount_cents - target.paid_amount_cents);
    insert into public.personal_debt_payments (debt_id, user_id, amount_cents, paid_on, payment_method, note)
      values (target.debt_id, actor, applied, p_paid_on, p_payment_method, coalesce(p_note, '')) returning id into payment_id;
    update public.personal_debt_installments set paid_amount_cents = paid_amount_cents + applied,
      status = case when paid_amount_cents + applied = amount_cents then 'paid' else 'partial' end where id = target.installment_id;
    insert into public.personal_debt_payment_allocations (payment_id, installment_id, amount_cents) values (payment_id, target.installment_id, applied);
    update public.personal_debts set paid_amount_cents = paid_amount_cents + applied, updated_at = now(),
      status = case when paid_amount_cents + applied = original_amount_cents then 'paid' else 'partial' end
      where id = target.debt_id and user_id = actor;
    left_to_apply := left_to_apply - applied;
  end loop;
  if left_to_apply <> 0 then raise exception 'DEBT_PAYMENT_EXCEEDS_BALANCE'; end if;
  return jsonb_build_object('amountCents', p_amount_cents);
end;
$$;

revoke all on function public.record_personal_card_payment(text, bigint, date, text, text, boolean) from public, anon, authenticated;
grant execute on function public.record_personal_card_payment(text, bigint, date, text, text, boolean) to authenticated;
notify pgrst, 'reload schema';
commit;
