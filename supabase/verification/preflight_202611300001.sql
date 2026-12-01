-- Read-only check for the personal budget schema, permissions, and policies.
select to_regclass('public.personal_finance_settings') is not null as personal_budget_table_exists,
  coalesce(c.relrowsecurity, false) as private_row_policies_enabled,
  coalesce(has_table_privilege('authenticated', c.oid, 'SELECT'), false) as account_role_can_read,
  coalesce(has_table_privilege('authenticated', c.oid, 'INSERT'), false) as account_role_can_insert,
  coalesce(has_table_privilege('authenticated', c.oid, 'UPDATE'), false) as account_role_can_update,
  coalesce(has_table_privilege('anon', c.oid, 'SELECT'), false) as anonymous_can_read
from (select to_regclass('public.personal_finance_settings') as relation) as target
left join pg_catalog.pg_class c on c.oid = target.relation;

select column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'public' and table_name = 'personal_finance_settings'
order by ordinal_position;

select policyname, cmd, roles, qual, with_check
from pg_catalog.pg_policies
where schemaname = 'public' and tablename = 'personal_finance_settings'
order by cmd;

select exists (
  select 1 from pg_catalog.pg_attribute
  where attrelid = to_regclass('public.households')
    and attname = 'monthly_budget_cents' and not attisdropped
    and has_column_privilege('authenticated', attrelid, attnum, 'UPDATE')
) as household_monthly_budget_grant_present;
