begin;

create table public.personal_finance_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  monthly_budget_cents bigint not null default 0 check (monthly_budget_cents between 0 and 99999999999900),
  ant_limit_cents bigint not null default 3000000 check (ant_limit_cents between 0 and 99999999999900),
  category_budgets jsonb not null default '[]'::jsonb
    check (jsonb_typeof(category_budgets) = 'array' and jsonb_array_length(category_budgets) <= 200)
);

alter table public.personal_finance_settings enable row level security;
revoke all on public.personal_finance_settings from public, anon, authenticated;
grant select, insert, update on public.personal_finance_settings to authenticated;
create policy personal_finance_read on public.personal_finance_settings
  for select to authenticated using (user_id = (select auth.uid()));
create policy personal_finance_insert on public.personal_finance_settings
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy personal_finance_update on public.personal_finance_settings
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- The monthly budget was added after the household column grants were set.
-- The existing households_update_managers policy still controls which rows can be updated.
grant update (monthly_budget_cents) on public.households to authenticated;

notify pgrst, 'reload schema';
commit;
