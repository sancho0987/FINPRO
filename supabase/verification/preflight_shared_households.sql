-- Read-only inventory. Compare with migrations 001–008 and the avatar
-- migration before applying 202611270001 and 202611270002.
select to_regprocedure('public.household_overview()') is not null as household_rpc_installed,
  has_function_privilege('authenticated', to_regprocedure('public.household_overview()'), 'execute')
    as authenticated_can_execute_overview,
  to_regclass('public.household_invitations') is not null as invitation_table_exists,
  to_regnamespace('finpro_private') is not null as private_reset_schema_exists,
  to_regclass('finpro_private.household_wipe_uses') is not null as reset_receipt_table_exists,
  exists (select 1 from information_schema.columns where table_schema = 'public'
    and table_name = 'transactions' and column_name = 'personal_category') as personal_movements_installed;

-- A missing history entry does not rule out SQL applied through the editor.
-- If the history table exists, run the commented SELECT separately.
select current_setting('server_version') as server_version,
  current_setting('statement_timeout') as statement_timeout,
  current_setting('lock_timeout') as lock_timeout,
  to_regclass('supabase_migrations.schema_migrations') is not null as migration_history_exists,
  has_table_privilege(current_user, to_regclass('auth.sessions'), 'select') as migration_role_can_read_auth_sessions,
  has_table_privilege(current_user, to_regclass('auth.mfa_amr_claims'), 'select') as migration_role_can_read_auth_amr;
-- select version from supabase_migrations.schema_migrations order by version;

-- One row per signature, including missing routines and the legacy 009 names.
with expected(stage, signature) as (values
  ('base', 'public.is_household_member(uuid)'),
  ('base', 'public.can_manage_household(uuid)'),
  ('base', 'public.can_manage_user(uuid)'),
  ('base', 'public.handle_new_user()'),
  ('base', 'public.sync_auth_profile()'),
  ('base', 'public.delete_own_account()'),
  ('base_005', 'public.wipe_own_household()'),
  ('base_006', 'public.update_transaction(uuid,text,uuid,uuid,bigint,text,text,date)'),
  ('base_008', 'public.manage_household_member(uuid,uuid,text,boolean,boolean)'),
  ('households', 'public.household_overview()'),
  ('households', 'public.create_household(text)'),
  ('households', 'public.restore_household()'),
  ('households', 'public.rotate_household_code(uuid,text)'),
  ('households', 'public.request_household_join(text)'),
  ('households', 'public.decide_household_join(uuid,uuid,boolean)'),
  ('households', 'public.cancel_household_join()'),
  ('households', 'public.leave_household(uuid)'),
  ('households_internal', 'public.check_household_join(uuid,uuid)'),
  ('households_internal', 'public.can_request_household_join(uuid)'),
  ('households', 'public.wipe_own_household(uuid,uuid)'),
  ('earlier_draft', 'public.wipe_own_household(uuid)'),
  ('personal', 'public.can_edit_movement(uuid,uuid)'),
  ('personal_internal', 'public.set_movement_creator_name()'),
  ('personal', 'public.update_transaction(uuid,uuid,text,text,uuid,uuid,bigint,text,text,date,text)'),
  ('earlier_draft', 'public.update_transaction(uuid,text,uuid,uuid,bigint,text,text,date,text)'),
  ('deferred_009', 'public.create_household_invitation(uuid,text,text,text)'),
  ('deferred_009', 'public.accept_household_invitation(text)'),
  ('deferred_009', 'public.revoke_household_invitation(uuid,uuid)')
)
select stage, signature, f.oid is not null as object_exists,
  has_function_privilege('authenticated', f.oid, 'execute') as authenticated_can_execute,
  has_function_privilege('anon', f.oid, 'execute') as anon_can_execute,
  has_function_privilege('service_role', f.oid, 'execute') as service_role_can_execute,
  f.prosecdef as security_definer
from expected e left join pg_proc f on f.oid = to_regprocedure(e.signature)
order by stage, signature;

with expected(stage, table_name, column_name) as (values
  ('base', 'profiles', 'email'), ('avatars', 'profiles', 'avatar'),
  ('avatars', 'family_members', 'avatar'), ('base_004', 'household_members', 'is_active'),
  ('households', 'households', 'archived_by'), ('households', 'household_invitations', 'code_hash'),
  ('households', 'household_invitations', 'status'), ('households', 'household_invitations', 'requested_by'),
  ('personal', 'incomes', 'personal_category'), ('personal', 'incomes', 'creator_name'),
  ('personal', 'expenses', 'personal_category'), ('personal', 'expenses', 'creator_name'),
  ('personal', 'transactions', 'personal_category'), ('personal', 'transactions', 'creator_name')
)
select e.stage, e.table_name, e.column_name, c.column_name is not null as object_exists,
  c.data_type, c.is_nullable
from expected e left join information_schema.columns c
  on c.table_schema = 'public' and c.table_name = e.table_name and c.column_name = e.column_name
order by e.stage, e.table_name, e.column_name;

select table_schema, table_name, column_name, data_type, udt_schema, udt_name, is_nullable, column_default
from information_schema.columns
where (table_schema = 'auth' and table_name = 'users'
  and column_name in ('id', 'email', 'email_confirmed_at', 'raw_user_meta_data'))
or (table_schema = 'auth' and table_name = 'sessions' and column_name in ('id', 'user_id', 'created_at', 'not_after'))
or (table_schema = 'auth' and table_name = 'mfa_amr_claims'
  and column_name in ('session_id', 'authentication_method', 'updated_at'))
or (table_schema = 'finpro_private' and table_name = 'household_wipe_uses')
or (table_schema = 'public' and table_name in (
  'profiles', 'households', 'household_members', 'household_invitations',
  'family_members', 'expenses', 'incomes', 'categories', 'budgets', 'transactions'
))
order by table_schema, table_name, ordinal_position;

select c.conrelid::regclass as relation, c.conname, c.contype as constraint_type,
  c.convalidated as validated, c.condeferrable as deferrable,
  pg_get_constraintdef(c.oid) as definition
from pg_constraint c
where c.conrelid in (
  to_regclass('auth.users'), to_regclass('auth.sessions'), to_regclass('auth.mfa_amr_claims'), to_regclass('public.profiles'),
  to_regclass('finpro_private.household_wipe_uses'),
  to_regclass('public.household_members'), to_regclass('public.households'),
  to_regclass('public.family_members'), to_regclass('public.categories'), to_regclass('public.budgets'),
  to_regclass('public.household_invitations'), to_regclass('public.expenses'), to_regclass('public.incomes')
)
order by c.conrelid::regclass::text, c.conname;

select schemaname, tablename, policyname, permissive, roles, cmd, qual, with_check
from pg_policies
where schemaname = 'public' and tablename in (
  'profiles', 'households', 'household_members', 'household_invitations',
  'family_members', 'expenses', 'incomes', 'categories', 'budgets'
)
order by tablename, policyname;

select n.nspname as schema_name, c.relname, c.relkind, c.relowner::regrole as owner, c.relrowsecurity, c.relforcerowsecurity, c.reloptions
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where (n.nspname = 'public' and c.relname in (
  'profiles', 'households', 'household_members', 'household_invitations',
  'family_members', 'expenses', 'incomes', 'categories', 'budgets', 'transactions'
)) or (n.nspname, c.relname) in (('auth', 'sessions'), ('auth', 'mfa_amr_claims'), ('finpro_private', 'household_wipe_uses'))
order by c.relname;

select p.oid::regprocedure as signature, p.proowner::regrole as owner, p.proargnames as parameter_names,
  pg_get_function_result(p.oid) as result_type, p.provolatile as volatility,
  p.prosecdef as security_definer, p.proconfig as function_settings,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated_can_execute,
  has_function_privilege('anon', p.oid, 'execute') as anon_can_execute,
  case when p.proname = 'wipe_own_household' then
    has_table_privilege(p.proowner, to_regclass('auth.sessions'), 'select') end as wipe_owner_can_read_auth_sessions,
  case when p.proname = 'wipe_own_household' then
    has_table_privilege(p.proowner, to_regclass('auth.mfa_amr_claims'), 'select') end as wipe_owner_can_read_auth_amr,
  pg_get_functiondef(p.oid) as definition
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where (n.nspname = 'auth' and p.proname = 'uid') or (n.nspname = 'public' and p.proname in (
  'handle_new_user', 'sync_auth_profile', 'is_household_member', 'can_manage_household',
  'can_manage_user', 'manage_household_member', 'wipe_own_household', 'update_transaction',
  'delete_own_account', 'household_overview', 'create_household', 'restore_household',
  'rotate_household_code', 'request_household_join', 'decide_household_join', 'cancel_household_join',
  'leave_household', 'create_household_invitation', 'accept_household_invitation', 'revoke_household_invitation',
  'check_household_join', 'can_request_household_join', 'can_edit_movement', 'set_movement_creator_name',
  'prevent_movement_household_change', 'prevent_movement_attribution_change'
))
order by p.proname, p.oid::regprocedure::text;

select n.nspname as schema_name, c.relname as table_name, t.tgname as trigger_name,
  t.tgenabled as enabled_state, pg_get_triggerdef(t.oid) as definition
from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
where not t.tgisinternal and ((n.nspname = 'auth' and c.relname = 'users')
  or (n.nspname = 'public' and c.relname in ('profiles', 'households', 'household_members',
    'family_members', 'categories', 'budgets', 'expenses', 'incomes', 'household_invitations')))
order by schema_name, table_name, trigger_name;

select schemaname, tablename, indexname, indexdef
from pg_indexes
where schemaname = 'public' and tablename in ('profiles', 'households', 'household_members',
  'family_members', 'categories', 'budgets', 'expenses', 'incomes', 'household_invitations')
order by tablename, indexname;

select c.relname as table_name, a.attname as column_name,
  has_column_privilege('authenticated', c.oid, a.attnum, 'insert') as authenticated_can_insert,
  has_column_privilege('authenticated', c.oid, a.attnum, 'update') as authenticated_can_update,
  has_column_privilege('anon', c.oid, a.attnum, 'update') as anon_can_update
from pg_class c join pg_namespace n on n.oid = c.relnamespace
join pg_attribute a on a.attrelid = c.oid
where n.nspname = 'public' and c.relname in ('profiles', 'incomes', 'expenses', 'households')
  and a.attnum > 0 and not a.attisdropped
order by table_name, a.attnum;

-- Objects with names that planned DDL will use, even if their existing
-- definition or owning table differs.
select c.oid::regclass as object_name, c.relkind, c.relowner::regrole as owner
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in (
  'households_archived_by_key', 'household_invitations', 'household_invitations_pkey',
  'household_invitations_code_hash_key', 'household_invitations_open_idx',
  'household_invitations_pending_idx', 'household_invitations_requests_idx',
  'household_invitations_requester_idx', 'incomes_personal_date_idx', 'expenses_personal_date_idx'
)
order by c.relname;

-- Catalog dependencies that can prevent DROP FUNCTION without CASCADE.
-- Application calls and names inside PL/pgSQL text also require manual review.
with legacy(signature) as (values
  ('public.wipe_own_household()'),
  ('public.update_transaction(uuid,text,uuid,uuid,bigint,text,text,date)')
)
select l.signature, d.deptype as dependency_type,
  pg_describe_object(d.classid, d.objid, d.objsubid) as dependent_object
from legacy l join pg_depend d on d.refclassid = 'pg_catalog.pg_proc'::regclass
  and d.refobjid = to_regprocedure(l.signature)
order by l.signature, dependent_object;

-- Inbound foreign keys may block a type change or cascade deletes from
-- the source table when update_transaction moves a row to the other table.
select k.conrelid::regclass as referencing_table, k.confrelid::regclass as referenced_table,
  k.conname, k.convalidated as validated, pg_get_constraintdef(k.oid) as definition
from pg_constraint k
where k.contype = 'f' and k.confrelid in (
  to_regclass('auth.users'), to_regclass('public.profiles'), to_regclass('public.households'),
  to_regclass('public.household_members'), to_regclass('public.incomes'), to_regclass('public.expenses')
)
order by k.confrelid::regclass::text, k.conrelid::regclass::text, k.conname;

select pg_get_viewdef(c.oid) as transactions_definition
from pg_class c where c.oid = to_regclass('public.transactions') and c.relkind = 'v';

select rolname, rolsuper, rolbypassrls
from pg_roles where rolname in ('anon', 'authenticated', 'authenticator', 'service_role')
order by rolname;

select c.oid::regclass as relation, r.rolname,
  has_schema_privilege(r.oid, n.oid, 'usage') as can_use_schema,
  has_table_privilege(r.oid, c.oid, 'select') as can_select,
  has_table_privilege(r.oid, c.oid, 'insert') as can_insert,
  has_table_privilege(r.oid, c.oid, 'update') as can_update,
  has_table_privilege(r.oid, c.oid, 'delete') as can_delete,
  has_table_privilege(r.oid, c.oid, 'truncate') as can_truncate
from pg_class c join pg_namespace n on n.oid = c.relnamespace
cross join pg_roles r
where r.rolname in ('anon', 'authenticated', 'authenticator', 'service_role')
  and ((n.nspname = 'public' and c.relname in ('profiles', 'households', 'household_members', 'family_members', 'categories',
    'budgets', 'incomes', 'expenses', 'transactions', 'household_invitations'))
  or (n.nspname, c.relname) in (('auth', 'sessions'), ('auth', 'mfa_amr_claims'), ('finpro_private', 'household_wipe_uses')))
order by c.relname, r.rolname;

-- Estimate the work and detect locks held at the time of inspection.
-- These queries report no session text, user records, or exact row counts.
select relname, n_live_tup as estimated_live_rows, n_dead_tup as estimated_dead_rows,
  pg_total_relation_size(relid) as total_bytes
from pg_stat_user_tables
where schemaname = 'public' and relname in ('households', 'profiles', 'household_members', 'incomes', 'expenses')
order by relname;

select l.relation::regclass as relation, l.mode, l.granted, a.state,
  statement_timestamp() - a.xact_start as transaction_age
from pg_locks l left join pg_stat_activity a on a.pid = l.pid
where l.locktype = 'relation'
  and l.database = (select oid from pg_database where datname = current_database())
  and l.pid is distinct from pg_backend_pid()
  and l.relation in (
    to_regclass('public.households'), to_regclass('public.profiles'), to_regclass('public.household_members'),
    to_regclass('public.incomes'), to_regclass('public.expenses'), to_regclass('public.transactions')
  )
order by l.relation::regclass::text, l.granted, l.mode;

-- The following aggregates scan application tables. Prefer a restored copy,
-- or a low-traffic window, and do not export individual account records.
select count(*) as users_with_multiple_memberships
from (select user_id from public.household_members group by user_id having count(*) > 1) duplicates;

-- Counts only. A nonzero result requires manual reconciliation before backfill.
select 'incomes' as source, count(*) as movements_without_valid_author
from public.incomes m left join public.profiles p on p.id = m.created_by
where nullif(trim(p.full_name), '') is null
union all
select 'expenses', count(*)
from public.expenses m left join public.profiles p on p.id = m.created_by
where nullif(trim(p.full_name), '') is null;

select count(*) as duplicate_movement_ids_between_tables
from public.incomes i join public.expenses e on e.id = i.id;

with owners as (
  select h.id, count(*) filter (where m.is_active and m.role = 'owner') as active_owners
  from public.households h left join public.household_members m on m.household_id = h.id
  group by h.id
)
select count(*) filter (where active_owners = 0) as households_without_active_owner,
  count(*) filter (where active_owners > 1) as households_with_multiple_active_owners
from owners;
