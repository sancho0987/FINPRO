-- Read-only check for a restored copy with writes paused. Export the results
-- before 001 and after 002, before sign-ins or functional smoke tests.
-- Compare with the same PostgreSQL version and TimeZone. Columns added by
-- these migrations are omitted so every original field can be compared.
with source_rows(relation, row_key, original_values) as (
  select 'auth.users', id::text, to_jsonb(t) from auth.users t
  union all select 'auth.identities', id::text, to_jsonb(t) from auth.identities t
  union all select 'profiles', id::text, to_jsonb(t) from public.profiles t
  union all select 'households', id::text, to_jsonb(t) - 'archived_by' from public.households t
  union all select 'household_members', household_id::text || ':' || user_id::text, to_jsonb(t) from public.household_members t
  union all select 'family_members', id::text, to_jsonb(t) from public.family_members t
  union all select 'categories', id::text, to_jsonb(t) from public.categories t
  union all select 'budgets', id::text, to_jsonb(t) from public.budgets t
  union all select 'incomes', id::text, to_jsonb(t) - 'personal_category' - 'creator_name' from public.incomes t
  union all select 'expenses', id::text, to_jsonb(t) - 'personal_category' - 'creator_name' from public.expenses t
), hashes as (
  select relation, row_key, left(md5(row_key), 2) as bucket,
    encode(sha256(convert_to(original_values::text, 'UTF8')), 'hex') as row_hash
  from source_rows
)
select relation, bucket, count(*) as row_count,
  encode(sha256(convert_to(string_agg(row_hash, '' order by row_key collate "C"), 'UTF8')), 'hex') as original_data_digest
from hashes
group by relation, bucket
order by relation, bucket;
