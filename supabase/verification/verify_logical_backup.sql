-- Outputs deterministic aggregate evidence to the caller, never individual rows.
set local timezone = 'UTC';
set local search_path = pg_catalog;

select format(
  $sql$select %L, bucket, count(*), encode(sha256(convert_to(string_agg(digest, '' order by digest collate "C"), 'UTF8')), 'hex')
       from (select left(digest, 2) as bucket, digest
             from (select encode(sha256(convert_to(to_jsonb(t)::text, 'UTF8')), 'hex') as digest from %I.%I t) source_rows) hashed
       group by bucket order by bucket$sql$,
  n.nspname || '.' || c.relname, n.nspname, c.relname)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('auth','public') and c.relkind = 'r'
order by n.nspname, c.relname
\gexec

with objects as (
  select 'table' as kind, n.nspname || '.' || c.relname as name,
    jsonb_build_array(c.relkind, pg_get_userbyid(c.relowner), c.relrowsecurity, c.relforcerowsecurity,
      c.reloptions, array(select acl::text from unnest(c.relacl) acl order by acl::text collate "C"),
      case when c.relkind in ('v','m') then pg_get_viewdef(c.oid) end) as definition
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('auth','public') and c.relkind in ('r','p','v','m','S')
  union all
  select 'column', n.nspname || '.' || c.relname || '.' || a.attname,
    jsonb_build_array(format_type(a.atttypid,a.atttypmod), a.attnotnull, a.attidentity, a.attgenerated,
      array(select acl::text from unnest(a.attacl) acl order by acl::text collate "C"), pg_get_expr(d.adbin,d.adrelid))
  from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
  where n.nspname in ('auth','public') and c.relkind in ('r','p','v','m') and a.attnum > 0 and not a.attisdropped
  union all
  select 'routine', p.oid::regprocedure::text,
    jsonb_build_array(pg_get_userbyid(p.proowner),
      array(select acl::text from unnest(p.proacl) acl order by acl::text collate "C"), pg_get_functiondef(p.oid))
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('auth','public') and p.prokind in ('f','p','w')
  and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
  union all
  select 'constraint', c.oid::regclass::text || '.' || k.conname,
    jsonb_build_array(k.convalidated, pg_get_constraintdef(k.oid))
  from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('auth','public')
  union all
  select 'policy', schemaname || '.' || tablename || '.' || policyname,
    jsonb_build_array(permissive, roles, cmd, qual, with_check)
  from pg_policies where schemaname in ('auth','public')
  union all
  select 'trigger', c.oid::regclass::text || '.' || t.tgname,
    jsonb_build_array(t.tgenabled, pg_get_triggerdef(t.oid))
  from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('auth','public') and not t.tgisinternal
  union all
  select 'index', schemaname || '.' || indexname, to_jsonb(indexdef)
  from pg_indexes where schemaname in ('auth','public')
  union all
  select 'schema', nspname, jsonb_build_array(pg_get_userbyid(nspowner),
    array(select acl::text from unnest(nspacl) acl order by acl::text collate "C"))
  from pg_namespace where nspname in ('auth','public')
  union all
  select 'default_acl', n.nspname || '.' || pg_get_userbyid(d.defaclrole) || '.' || d.defaclobjtype::text,
    to_jsonb(array(select acl::text from unnest(d.defaclacl) acl order by acl::text collate "C"))
  from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace
  where n.nspname in ('auth','public')
)
select 'catalog', kind, name, encode(sha256(convert_to(definition::text, 'UTF8')), 'hex')
from objects order by kind, name collate "C";

select 'auth_counts', count(*), count(encrypted_password) filter (where encrypted_password <> ''),
  (select count(*) from auth.identities)
from auth.users;
