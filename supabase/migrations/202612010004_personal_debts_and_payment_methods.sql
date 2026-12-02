alter table public.expenses
  add column payment_method text,
  add column payment_entity text,
  add constraint expenses_payment_details_check check (
    case when payment_method is null or payment_method = 'cash' then
      payment_entity is null and (payment_method is null or household_id is null)
    else household_id is null and payment_method in ('transfer', 'credit', 'credit_card')
      and payment_entity is not null and payment_entity ~ '[^[:space:]]'
      and char_length(payment_entity) <= 80 end
  );

alter table public.incomes
  add column payment_method text,
  add column payment_entity text,
  add constraint incomes_payment_details_check check (
    case when payment_method is null or payment_method = 'cash' then
      payment_entity is null and (payment_method is null or household_id is null)
    else household_id is null and payment_method = 'transfer'
      and payment_entity is not null and payment_entity ~ '[^[:space:]]'
      and char_length(payment_entity) <= 80 end
  );

grant insert (payment_method, payment_entity), update (payment_method, payment_entity)
  on public.expenses, public.incomes to authenticated;

create table public.personal_debts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  expense_id uuid unique references public.expenses(id) on delete cascade,
  payment_method text not null check (payment_method in ('credit', 'credit_card')),
  entity_name text not null check (entity_name ~ '[^[:space:]]' and char_length(entity_name) <= 80),
  description text not null,
  original_amount_cents bigint not null check (original_amount_cents > 0),
  paid_amount_cents bigint not null default 0 check (paid_amount_cents between 0 and original_amount_cents),
  status text not null default 'pending' check (status = case
    when paid_amount_cents = 0 then 'pending' when paid_amount_cents = original_amount_cents then 'paid' else 'partial' end),
  occurred_on date not null,
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, user_id)
);

create table public.personal_debt_payments (
  id uuid primary key default gen_random_uuid(),
  debt_id uuid not null,
  user_id uuid not null references public.profiles(id) on delete cascade,
  amount_cents bigint not null check (amount_cents > 0),
  paid_on date not null,
  payment_method text not null default 'transfer' check (payment_method in ('cash', 'transfer')),
  note text not null default '',
  created_at timestamptz not null default now(),
  foreign key (debt_id, user_id) references public.personal_debts(id, user_id) on delete cascade
);

create index personal_debts_user_date_idx on public.personal_debts(user_id, occurred_on desc, id desc);
create index personal_debt_payments_debt_date_idx on public.personal_debt_payments(debt_id, user_id, paid_on desc, created_at desc, id desc);
create index personal_debt_payments_user_idx on public.personal_debt_payments(user_id);

alter table public.personal_debts enable row level security;
alter table public.personal_debt_payments enable row level security;
revoke all on public.personal_debts, public.personal_debt_payments from public, anon, authenticated;
grant select on public.personal_debts, public.personal_debt_payments to authenticated;
grant insert (user_id, payment_method, entity_name, description, original_amount_cents, occurred_on, note)
  on public.personal_debts to authenticated;
grant delete on public.personal_debts to authenticated;

create policy personal_debts_read on public.personal_debts for select to authenticated
  using (user_id = (select auth.uid()));
create policy personal_debts_create_manual on public.personal_debts for insert to authenticated
  with check (user_id = (select auth.uid()) and expense_id is null
    and paid_amount_cents = 0 and status = 'pending');
create policy personal_debts_delete_manual on public.personal_debts for delete to authenticated
  using (user_id = (select auth.uid()) and expense_id is null);
create policy personal_debt_payments_read on public.personal_debt_payments for select to authenticated
  using (user_id = (select auth.uid()));

create or replace view public.transactions with (security_invoker = true) as
  select id, household_id, category_id, family_member_id, created_by,
         'ingreso'::text as type, amount_cents, description, note, occurred_on as date,
         created_at, updated_at, personal_category, creator_name, payment_method, payment_entity, null::uuid as debt_id
  from public.incomes
  union all
  select e.id, e.household_id, e.category_id, e.family_member_id, e.created_by,
         'gasto'::text as type, e.amount_cents, e.description, e.note, e.occurred_on as date,
         e.created_at, e.updated_at, e.personal_category, e.creator_name, e.payment_method, e.payment_entity, d.id
  from public.expenses e
  left join public.personal_debts d on d.expense_id = e.id and d.user_id = e.created_by
    and e.household_id is null;

create function finpro_private.sync_personal_expense_debt()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  paid bigint;
begin
  if tg_op = 'UPDATE' then
    select paid_amount_cents into paid from public.personal_debts where expense_id = new.id for update;
  end if;

  if coalesce(new.payment_method, '') not in ('credit', 'credit_card') then
    if paid > 0 then raise exception 'DEBT_HAS_PAYMENTS'; end if;
    if paid is not null then delete from public.personal_debts where expense_id = new.id; end if;
  elsif paid is null then
    insert into public.personal_debts (user_id, expense_id, payment_method, entity_name, description,
      original_amount_cents, occurred_on, note)
    values (new.created_by, new.id, new.payment_method, new.payment_entity, new.description,
      new.amount_cents, new.occurred_on, new.note);
  else
    if new.amount_cents < paid then raise exception 'DEBT_AMOUNT_BELOW_PAID'; end if;
    update public.personal_debts set payment_method = new.payment_method, entity_name = new.payment_entity,
      description = new.description, original_amount_cents = new.amount_cents, occurred_on = new.occurred_on,
      note = new.note, updated_at = now(),
      status = case when paid = 0 then 'pending' when paid = new.amount_cents then 'paid' else 'partial' end
    where expense_id = new.id;
  end if;
  return new;
end;
$$;
revoke all on function finpro_private.sync_personal_expense_debt() from public, anon, authenticated, service_role;

create trigger expenses_sync_personal_debt
  after insert or update of payment_method, payment_entity, amount_cents, description, occurred_on, note on public.expenses
  for each row when (new.household_id is null) execute function finpro_private.sync_personal_expense_debt();

create function public.record_personal_debt_payment(
  p_debt_id uuid, p_amount_cents bigint, p_paid_on date, p_payment_method text default 'transfer',
  p_note text default '', p_full boolean default false
)
returns public.personal_debts language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  debt public.personal_debts%rowtype;
  remaining bigint;
  paid bigint;
begin
  if actor is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if p_amount_cents is null or p_amount_cents <= 0 or p_paid_on is null
    or p_payment_method is null or p_payment_method not in ('cash', 'transfer')
    or char_length(coalesce(p_note, '')) > 300 then
    raise exception 'Invalid payment' using errcode = '22023';
  end if;
  select * into debt from public.personal_debts where id = p_debt_id and user_id = actor for update;
  if not found then raise exception 'DEBT_NOT_FOUND' using errcode = 'P0002'; end if;

  remaining := debt.original_amount_cents - debt.paid_amount_cents;
  if p_full and p_amount_cents <> remaining then raise exception 'DEBT_BALANCE_CHANGED'; end if;
  if p_amount_cents > remaining then raise exception 'DEBT_PAYMENT_EXCEEDS_BALANCE'; end if;
  paid := debt.paid_amount_cents + p_amount_cents;

  insert into public.personal_debt_payments (debt_id, user_id, amount_cents, paid_on, payment_method, note)
    values (debt.id, actor, p_amount_cents, p_paid_on, p_payment_method, coalesce(p_note, ''));
  update public.personal_debts set paid_amount_cents = paid, updated_at = now(),
    status = case when paid = debt.original_amount_cents then 'paid' else 'partial' end
    where id = debt.id returning * into debt;
  return debt;
end;
$$;

create function public.delete_personal_debt_payment(p_debt_id uuid, p_payment_id uuid)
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

  delete from public.personal_debt_payments where id = p_payment_id and debt_id = debt.id and user_id = actor
    returning amount_cents into removed;
  if not found then raise exception 'DEBT_PAYMENT_NOT_FOUND' using errcode = 'P0002'; end if;
  paid := debt.paid_amount_cents - removed;
  update public.personal_debts set paid_amount_cents = paid, updated_at = now(),
    status = case when paid = 0 then 'pending' else 'partial' end
    where id = debt.id returning * into debt;
  return debt;
end;
$$;

revoke all on function public.record_personal_debt_payment(uuid, bigint, date, text, text, boolean),
  public.delete_personal_debt_payment(uuid, uuid) from public, anon, authenticated;
grant execute on function public.record_personal_debt_payment(uuid, bigint, date, text, text, boolean),
  public.delete_personal_debt_payment(uuid, uuid) to authenticated;

create function public.get_personal_payment_entities()
returns text[] language sql stable security invoker set search_path = '' as $$
  select coalesce(array_agg(name), array[]::text[]) from (
    select payment_entity as name from public.expenses
    where created_by = (select auth.uid()) and household_id is null and payment_entity is not null
    union
    select payment_entity from public.incomes
    where created_by = (select auth.uid()) and household_id is null and payment_entity is not null
    union
    select entity_name from public.personal_debts where user_id = (select auth.uid())
  ) entities;
$$;
revoke all on function public.get_personal_payment_entities() from public, anon, authenticated;
grant execute on function public.get_personal_payment_entities() to authenticated;

-- The default arguments preserve callers that omit payment details.
drop function public.update_transaction(uuid, uuid, text, text, uuid, uuid, bigint, text, text, date, text);
create function public.update_transaction(
  p_id uuid,
  p_household_id uuid,
  p_source_type text,
  p_type text,
  p_category_id uuid,
  p_family_member_id uuid,
  p_amount_cents bigint,
  p_description text,
  p_note text,
  p_occurred_on date,
  p_personal_category text,
  p_payment_method text default null,
  p_payment_entity text default null,
  p_set_payment_details boolean default false
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := (select auth.uid());
  movement_household uuid;
  movement_creator uuid;
  movement_created_at timestamptz;
  author_name text;
  old_income public.incomes%rowtype;
  old_expense public.expenses%rowtype;
  selected_method text;
  selected_entity text;
  debt_paid bigint;
begin
  if actor is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_id::text, 0));
  if p_type is null or p_type not in ('ingreso', 'gasto')
     or p_source_type is null or p_source_type not in ('ingreso', 'gasto') then
    raise exception 'Invalid movement type' using errcode = '22023';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'Amount must be positive' using errcode = '22023';
  end if;
  if p_description is null or char_length(trim(p_description)) not between 1 and 180 then
    raise exception 'Invalid description' using errcode = '22023';
  end if;
  if char_length(coalesce(p_note, '')) > 1000 or p_occurred_on is null then
    raise exception 'Invalid movement details' using errcode = '22023';
  end if;
  if p_household_id is not null then
    -- Hold the actor's membership while editing so revocation or a role change
    -- cannot overtake the authorization check inside this definer function.
    perform 1 from public.household_members
      where household_id = p_household_id and user_id = actor and is_active
      for share;
    if not found then raise exception 'Movement not found' using errcode = 'P0002'; end if;
  end if;

  if p_source_type = 'ingreso' then
    select * into old_income from public.incomes where id = p_id
      and household_id is not distinct from p_household_id and public.can_edit_movement(household_id, created_by) for update;
    if not found then raise exception 'Movement not found' using errcode = 'P0002'; end if;
    movement_household := old_income.household_id;
    movement_creator := old_income.created_by;
    movement_created_at := old_income.created_at;
    author_name := old_income.creator_name;
  else
    select * into old_expense from public.expenses where id = p_id
      and household_id is not distinct from p_household_id and public.can_edit_movement(household_id, created_by) for update;
    if not found then
      raise exception 'Movement not found' using errcode = 'P0002';
    end if;
    movement_household := old_expense.household_id;
    movement_creator := old_expense.created_by;
    movement_created_at := old_expense.created_at;
    author_name := old_expense.creator_name;
  end if;

  if movement_household is null then
    if p_category_id is not null or p_family_member_id is not null then
      raise exception 'A personal movement cannot reference the household' using errcode = '22023';
    end if;
  elsif p_personal_category is not null or not exists (
    select 1 from public.categories
    where id = p_category_id and household_id = movement_household
  ) then
    raise exception 'Category does not belong to the household' using errcode = '23503';
  end if;
  if p_family_member_id is not null and not exists (
    select 1 from public.family_members
    where id = p_family_member_id and household_id = movement_household
  ) then
    raise exception 'Family member does not belong to the household' using errcode = '23503';
  end if;

  if p_set_payment_details or p_payment_method is not null or p_payment_entity is not null then
    selected_method := p_payment_method;
    if selected_method is not null and selected_method <> 'cash' then
      selected_entity := nullif(trim(p_payment_entity), '');
    end if;
  elsif p_source_type = 'ingreso' then
    selected_method := old_income.payment_method;
    selected_entity := old_income.payment_entity;
  elsif p_type = 'gasto' or old_expense.payment_method in ('cash', 'transfer') then
    selected_method := old_expense.payment_method;
    selected_entity := old_expense.payment_entity;
  end if;

  -- A type conversion deletes the old expense. Lock its debt before the
  -- conversion so it obeys the same rules as editing the payment method.
  if movement_household is null and p_source_type = 'gasto' and p_type = 'ingreso' then
    select paid_amount_cents into debt_paid from public.personal_debts where expense_id = p_id for update;
    if debt_paid > 0 then raise exception 'DEBT_HAS_PAYMENTS'; end if;
  end if;

  if p_source_type = p_type and p_type = 'ingreso' then
    update public.incomes set
      category_id = p_category_id,
      family_member_id = p_family_member_id,
      amount_cents = p_amount_cents,
      description = p_description,
      note = coalesce(p_note, ''),
      occurred_on = p_occurred_on,
      personal_category = p_personal_category,
      payment_method = selected_method,
      payment_entity = selected_entity,
      updated_at = now()
    where id = p_id;
  elsif p_source_type = p_type then
    update public.expenses set
      category_id = p_category_id,
      family_member_id = p_family_member_id,
      amount_cents = p_amount_cents,
      description = p_description,
      note = coalesce(p_note, ''),
      occurred_on = p_occurred_on,
      personal_category = p_personal_category,
      payment_method = selected_method,
      payment_entity = selected_entity,
      updated_at = now()
    where id = p_id;
  elsif p_type = 'ingreso' then
    insert into public.incomes (id, household_id, category_id, family_member_id, created_by,
      amount_cents, description, note, occurred_on, created_at, updated_at, personal_category, creator_name, payment_method, payment_entity)
    values (p_id, movement_household, p_category_id, p_family_member_id, movement_creator,
      p_amount_cents, p_description, coalesce(p_note, ''), p_occurred_on, movement_created_at, now(), p_personal_category, author_name,
      selected_method, selected_entity);
    delete from public.expenses where id = p_id;
  else
    insert into public.expenses (id, household_id, category_id, family_member_id, created_by,
      amount_cents, description, note, occurred_on, created_at, updated_at, personal_category, creator_name, payment_method, payment_entity)
    values (p_id, movement_household, p_category_id, p_family_member_id, movement_creator,
      p_amount_cents, p_description, coalesce(p_note, ''), p_occurred_on, movement_created_at, now(), p_personal_category, author_name,
      selected_method, selected_entity);
    delete from public.incomes where id = p_id;
  end if;
end;
$$;

revoke all on function public.update_transaction(uuid, uuid, text, text, uuid, uuid, bigint, text, text, date, text, text, text, boolean)
  from public, anon, authenticated;
grant execute on function public.update_transaction(uuid, uuid, text, text, uuid, uuid, bigint, text, text, date, text, text, text, boolean)
  to authenticated;

notify pgrst, 'reload schema';
