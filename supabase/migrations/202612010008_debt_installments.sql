begin;

alter table public.expenses add column if not exists installment_count smallint not null default 1 check (installment_count between 1 and 360);
alter table public.personal_debts add column if not exists installment_count smallint not null default 1 check (installment_count between 1 and 360);
alter table public.personal_debts add column if not exists first_due_on date;

create table if not exists public.personal_debt_installments (
  id uuid primary key default gen_random_uuid(),
  debt_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  installment_number smallint not null check (installment_number > 0),
  due_on date not null,
  amount_cents bigint not null check (amount_cents > 0),
  paid_amount_cents bigint not null default 0 check (paid_amount_cents between 0 and amount_cents),
  status text not null default 'pending' check (status in ('pending', 'partial', 'paid')),
  unique (debt_id, installment_number),
  foreign key (debt_id, user_id) references public.personal_debts(id, user_id) on delete cascade
);
create table if not exists public.personal_debt_payment_allocations (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references public.personal_debt_payments(id) on delete cascade,
  installment_id uuid not null references public.personal_debt_installments(id) on delete cascade,
  amount_cents bigint not null check (amount_cents > 0),
  unique (payment_id, installment_id)
);
create index if not exists personal_debt_installments_due_idx on public.personal_debt_installments(user_id, due_on, debt_id);
create index if not exists personal_debt_payment_allocations_payment_idx on public.personal_debt_payment_allocations(payment_id);

alter table public.personal_debt_installments enable row level security;
alter table public.personal_debt_payment_allocations enable row level security;
revoke all on public.personal_debt_installments, public.personal_debt_payment_allocations from public, anon, authenticated;
grant select on public.personal_debt_installments, public.personal_debt_payment_allocations to authenticated;
create policy personal_debt_installments_read on public.personal_debt_installments for select to authenticated
  using (user_id = (select auth.uid()));
create policy personal_debt_allocations_read on public.personal_debt_payment_allocations for select to authenticated
  using (exists (select 1 from public.personal_debt_payments p where p.id = payment_id and p.user_id = (select auth.uid())));

-- Las deudas anteriores se representan como una sola cuota para no modificar su saldo ni historial.
insert into public.personal_debt_installments (debt_id, user_id, installment_number, due_on, amount_cents, paid_amount_cents, status)
select id, user_id, 1, coalesce(due_date, occurred_on), original_amount_cents, paid_amount_cents, status
from public.personal_debts
on conflict (debt_id, installment_number) do nothing;

grant insert (installment_count), update (installment_count) on public.expenses to authenticated;

create or replace function public.configure_personal_debt_installments(p_debt_id uuid, p_plan jsonb)
returns public.personal_debts language plpgsql security definer set search_path = '' as $$
declare actor uuid := (select auth.uid()); debt public.personal_debts%rowtype; planned bigint;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into debt from public.personal_debts where id = p_debt_id and user_id = actor for update;
  if not found then raise exception 'DEBT_NOT_FOUND' using errcode = 'P0002'; end if;
  if debt.paid_amount_cents > 0 then raise exception 'DEBT_HAS_PAYMENTS'; end if;
  if jsonb_typeof(p_plan) <> 'array' or jsonb_array_length(p_plan) not between 1 and 360 then
    raise exception 'Invalid installment plan' using errcode = '22023';
  end if;
  select coalesce(sum((item->>'amountCents')::bigint), 0) into planned from jsonb_array_elements(p_plan) item;
  if planned <> debt.original_amount_cents then raise exception 'Invalid installment total' using errcode = '22023'; end if;
  delete from public.personal_debt_installments where debt_id = debt.id;
  insert into public.personal_debt_installments (debt_id, user_id, installment_number, due_on, amount_cents)
  select debt.id, actor, (item->>'installmentNumber')::smallint, (item->>'dueOn')::date, (item->>'amountCents')::bigint
  from jsonb_array_elements(p_plan) item;
  update public.personal_debts set installment_count = jsonb_array_length(p_plan),
    first_due_on = (p_plan->0->>'dueOn')::date, updated_at = now() where id = debt.id returning * into debt;
  return debt;
end;
$$;

create or replace function public.record_personal_debt_payment(
  p_debt_id uuid, p_amount_cents bigint, p_paid_on date, p_payment_method text default 'transfer', p_note text default '', p_full boolean default false
) returns public.personal_debts language plpgsql security definer set search_path = '' as $$
declare actor uuid := (select auth.uid()); debt public.personal_debts%rowtype; payment_id uuid; remaining bigint; left_to_apply bigint; installment public.personal_debt_installments%rowtype; applied bigint;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into debt from public.personal_debts where id = p_debt_id and user_id = actor for update;
  if not found then raise exception 'DEBT_NOT_FOUND' using errcode = 'P0002'; end if;
  remaining := debt.original_amount_cents - debt.paid_amount_cents;
  if p_amount_cents is null or p_amount_cents <= 0 or p_amount_cents > remaining then raise exception 'DEBT_PAYMENT_EXCEEDS_BALANCE'; end if;
  if p_full and p_amount_cents <> remaining then raise exception 'DEBT_BALANCE_CHANGED'; end if;
  insert into public.personal_debt_payments (debt_id, user_id, amount_cents, paid_on, payment_method, note)
    values (debt.id, actor, p_amount_cents, p_paid_on, p_payment_method, coalesce(p_note, '')) returning id into payment_id;
  left_to_apply := p_amount_cents;
  for installment in select * from public.personal_debt_installments where debt_id = debt.id and paid_amount_cents < amount_cents order by due_on, installment_number for update loop
    applied := least(left_to_apply, installment.amount_cents - installment.paid_amount_cents);
    update public.personal_debt_installments set paid_amount_cents = paid_amount_cents + applied,
      status = case when paid_amount_cents + applied = amount_cents then 'paid' else 'partial' end where id = installment.id;
    insert into public.personal_debt_payment_allocations (payment_id, installment_id, amount_cents) values (payment_id, installment.id, applied);
    left_to_apply := left_to_apply - applied; exit when left_to_apply = 0;
  end loop;
  update public.personal_debts set paid_amount_cents = paid_amount_cents + p_amount_cents, updated_at = now(),
    status = case when paid_amount_cents + p_amount_cents = original_amount_cents then 'paid' else 'partial' end
    where id = debt.id returning * into debt;
  return debt;
end;
$$;
revoke all on function public.configure_personal_debt_installments(uuid, jsonb), public.record_personal_debt_payment(uuid, bigint, date, text, text, boolean) from public, anon, authenticated;
grant execute on function public.configure_personal_debt_installments(uuid, jsonb), public.record_personal_debt_payment(uuid, bigint, date, text, text, boolean) to authenticated;

create or replace function public.delete_personal_debt_payment(p_debt_id uuid, p_payment_id uuid)
returns public.personal_debts language plpgsql security definer set search_path = '' as $$
declare actor uuid := (select auth.uid()); debt public.personal_debts%rowtype; removed bigint; paid bigint; left_to_apply bigint; installment public.personal_debt_installments%rowtype; applied bigint;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select * into debt from public.personal_debts where id = p_debt_id and user_id = actor for update;
  if not found then raise exception 'DEBT_NOT_FOUND' using errcode = 'P0002'; end if;
  delete from public.personal_debt_payments where id = p_payment_id and debt_id = debt.id and user_id = actor returning amount_cents into removed;
  if not found then raise exception 'DEBT_PAYMENT_NOT_FOUND' using errcode = 'P0002'; end if;
  paid := debt.paid_amount_cents - removed; left_to_apply := paid;
  for installment in select * from public.personal_debt_installments where debt_id = debt.id order by due_on, installment_number for update loop
    applied := least(left_to_apply, installment.amount_cents);
    update public.personal_debt_installments set paid_amount_cents = applied,
      status = case when applied = 0 then 'pending' when applied = installment.amount_cents then 'paid' else 'partial' end where id = installment.id;
    left_to_apply := left_to_apply - applied;
  end loop;
  update public.personal_debts set paid_amount_cents = paid, updated_at = now(),
    status = case when paid = 0 then 'pending' when paid = original_amount_cents then 'paid' else 'partial' end
    where id = debt.id returning * into debt;
  return debt;
end;
$$;
revoke all on function public.delete_personal_debt_payment(uuid, uuid) from public, anon, authenticated;
grant execute on function public.delete_personal_debt_payment(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
