begin;
set local lock_timeout = '5s';
lock table public.incomes, public.expenses in access exclusive mode;

-- A second permissive policy could grant access independently of the new
-- movement policies. Stop before changing the tables if the baseline differs.
do $$
begin
  if to_regprocedure('public.household_overview()') is null then
    raise exception 'Apply 202611270001_shared_households before personal movements';
  end if;
  if to_regprocedure('public.wipe_own_household(uuid,uuid)') is null
    or to_regprocedure('public.wipe_own_household()') is not null
    or to_regprocedure('public.wipe_own_household(uuid)') is not null
    or to_regclass('finpro_private.household_wipe_uses') is null then
    raise exception 'Expected the updated household migration with a password-protected reset';
  end if;
  if exists (
    select 1 from pg_catalog.pg_trigger t
    where t.tgrelid in ('public.incomes'::regclass, 'public.expenses'::regclass)
      and not t.tgisinternal and t.tgenabled in ('O', 'A') and (t.tgtype & 16) <> 0
      and not coalesce(t.tgfoid in (
        to_regprocedure('public.prevent_movement_household_change()'),
        to_regprocedure('public.prevent_movement_attribution_change()')
      ), false)
  ) then
    raise exception 'Additional movement UPDATE triggers found; verify they will not change existing values during the backfill';
  end if;
  if exists (
    select 1 from pg_catalog.pg_policies
    where schemaname = 'public' and tablename in ('incomes', 'expenses')
      and permissive = 'PERMISSIVE'
      and (roles <> array['authenticated'::name] or policyname not in
        (tablename || '_read_group', tablename || '_insert_member',
          tablename || '_update_own_or_admin', tablename || '_delete_own_or_admin'))
  ) then
    raise exception 'Additional permissive movement policies found; review RLS before applying this migration';
  end if;
  if exists (
    select 1 from (
      values ('public.incomes'::regclass, 'incomes_household_id_fkey'),
             ('public.expenses'::regclass, 'expenses_household_id_fkey')
    ) as expected(relation_oid, constraint_name)
    where not exists (
      select 1 from pg_catalog.pg_constraint c
      where c.conrelid = expected.relation_oid and c.conname = expected.constraint_name
        and c.contype = 'f' and c.confrelid = 'public.households'::regclass and c.confdeltype = 'r'
        and c.convalidated
    )
  ) then
    raise exception 'Expected validated household foreign keys with ON DELETE RESTRICT; review migration 007';
  end if;
  if exists (
    select 1 from (
      select created_by from public.incomes union all select created_by from public.expenses
    ) m left join public.profiles p on p.id = m.created_by
    where nullif(trim(p.full_name), '') is null
  ) then
    raise exception 'Movement authors with missing profiles or blank names; reconcile source data before backfill';
  end if;
  -- Direct INSERTs depend on these validated references just as much as the
  -- RPC does. Separate FKs for category_id or family_member_id are insufficient.
  if exists (
    select 1
    from (values ('public.incomes'::regclass), ('public.expenses'::regclass)) movement(rel)
    cross join (values
      ('public.profiles'::regclass, array['created_by']::name[], array['id']::name[]),
      ('public.categories'::regclass, array['category_id', 'household_id']::name[], array['id', 'household_id']::name[]),
      ('public.family_members'::regclass, array['family_member_id', 'household_id']::name[], array['id', 'household_id']::name[])
    ) expected(reference_rel, source_columns, reference_columns)
    where not exists (
      select 1 from pg_catalog.pg_constraint c
      where c.contype = 'f' and c.convalidated and c.conrelid = movement.rel and c.confrelid = expected.reference_rel
        and case when c.confrelid = 'public.family_members'::regclass then
          -- Require the single-column delete action. A bare SET NULL would
          -- also clear household_id and could change the movement's scope.
          c.confdeltype = 'n' and c.confmatchtype = 's'
            and pg_catalog.pg_get_constraintdef(c.oid) ~ ' ON DELETE SET NULL [(](family_member_id|"family_member_id")[)]( |$)'
        else c.confdeltype in ('a', 'r') end
        and expected.source_columns = array(
          select a.attname from unnest(c.conkey) with ordinality k(attnum, pos)
          join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum order by k.pos
        )
        and expected.reference_columns = array(
          select a.attname from unnest(c.confkey) with ordinality k(attnum, pos)
          join pg_catalog.pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.attnum order by k.pos
        )
    )
  ) then
    raise exception 'Missing validated movement foreign keys for authors or household-scoped references; review the preflight';
  end if;
end;
$$;

-- A null household identifies a personal movement independent of membership.
-- Personal rows have a local category label and no shared foreign references.
create function public.can_edit_movement(p_household uuid, p_creator uuid)
returns boolean language sql stable set search_path = '' as $$
  select case when p_household is null then p_creator = (select auth.uid())
    else public.is_household_member(p_household)
      and (p_creator = (select auth.uid()) or public.can_manage_household(p_household))
    end;
$$;
revoke all on function public.can_edit_movement(uuid, uuid) from public, anon;
grant execute on function public.can_edit_movement(uuid, uuid) to authenticated;

create function public.set_movement_creator_name()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.creator_name is null then
    select full_name into new.creator_name from public.profiles where id = new.created_by;
  end if;
  if nullif(trim(new.creator_name), '') is null then
    raise exception 'Movement requires an attributable profile' using errcode = '23503';
  end if;
  return new;
end;
$$;
revoke all on function public.set_movement_creator_name() from public, anon, authenticated;

alter table public.incomes
  alter column household_id drop not null,
  alter column category_id drop not null,
  add column personal_category text,
  add column creator_name text,
  add constraint incomes_scope_check check (
    (household_id is not null and category_id is not null and personal_category is null)
    or (household_id is null and category_id is null and family_member_id is null
      and (personal_category is null or char_length(personal_category) <= 60))
  );
update public.incomes m set creator_name = p.full_name from public.profiles p where p.id = m.created_by;
alter table public.incomes alter column creator_name set not null;

-- Column grants prevent callers from spoofing the author display name or
-- changing a movement's identity. The existing household/creator triggers remain.
revoke insert, update, truncate on public.incomes from public, anon, authenticated;
revoke insert (id, created_at, updated_at, creator_name),
  update (id, household_id, created_by, created_at, creator_name) on public.incomes from public, anon, authenticated;
grant insert (household_id, category_id, family_member_id, created_by, amount_cents,
  description, note, occurred_on, personal_category) on public.incomes to authenticated;
grant update (category_id, family_member_id, amount_cents, description, note, occurred_on,
  updated_at, personal_category) on public.incomes to authenticated;
create trigger incomes_set_creator_name before insert on public.incomes
  for each row execute function public.set_movement_creator_name();
create index incomes_personal_date_idx on public.incomes (created_by, occurred_on desc) where household_id is null;

drop policy "incomes_read_group" on public.incomes;
drop policy "incomes_insert_member" on public.incomes;
drop policy "incomes_update_own_or_admin" on public.incomes;
drop policy "incomes_delete_own_or_admin" on public.incomes;
create policy "incomes_read_visible" on public.incomes for select to authenticated
  using ((household_id is null and created_by = (select auth.uid()))
    or public.is_household_member(household_id));
create policy "incomes_insert_visible" on public.incomes for insert to authenticated
  with check (created_by = (select auth.uid()) and (household_id is null or public.is_household_member(household_id)));
create policy "incomes_update_visible" on public.incomes for update to authenticated
  using (public.can_edit_movement(household_id, created_by))
  with check (public.can_edit_movement(household_id, created_by));
create policy "incomes_delete_visible" on public.incomes for delete to authenticated
  using (public.can_edit_movement(household_id, created_by));

alter table public.expenses
  alter column household_id drop not null,
  alter column category_id drop not null,
  add column personal_category text,
  add column creator_name text,
  add constraint expenses_scope_check check (
    (household_id is not null and category_id is not null and personal_category is null)
    or (household_id is null and category_id is null and family_member_id is null
      and (personal_category is null or char_length(personal_category) <= 60))
  );
update public.expenses m set creator_name = p.full_name from public.profiles p where p.id = m.created_by;
alter table public.expenses alter column creator_name set not null;

-- Column grants prevent callers from spoofing the author display name or
-- changing a movement's identity. The existing household/creator triggers remain.
revoke insert, update, truncate on public.expenses from public, anon, authenticated;
revoke insert (id, created_at, updated_at, creator_name),
  update (id, household_id, created_by, created_at, creator_name) on public.expenses from public, anon, authenticated;
grant insert (household_id, category_id, family_member_id, created_by, amount_cents,
  description, note, occurred_on, personal_category) on public.expenses to authenticated;
grant update (category_id, family_member_id, amount_cents, description, note, occurred_on,
  updated_at, personal_category) on public.expenses to authenticated;
create trigger expenses_set_creator_name before insert on public.expenses
  for each row execute function public.set_movement_creator_name();
create index expenses_personal_date_idx on public.expenses (created_by, occurred_on desc) where household_id is null;

drop policy "expenses_read_group" on public.expenses;
drop policy "expenses_insert_member" on public.expenses;
drop policy "expenses_update_own_or_admin" on public.expenses;
drop policy "expenses_delete_own_or_admin" on public.expenses;
create policy "expenses_read_visible" on public.expenses for select to authenticated
  using ((household_id is null and created_by = (select auth.uid()))
    or public.is_household_member(household_id));
create policy "expenses_insert_visible" on public.expenses for insert to authenticated
  with check (created_by = (select auth.uid()) and (household_id is null or public.is_household_member(household_id)));
create policy "expenses_update_visible" on public.expenses for update to authenticated
  using (public.can_edit_movement(household_id, created_by))
  with check (public.can_edit_movement(household_id, created_by));
create policy "expenses_delete_visible" on public.expenses for delete to authenticated
  using (public.can_edit_movement(household_id, created_by));

create or replace view public.transactions with (security_invoker = true) as
  select id, household_id, category_id, family_member_id, created_by,
         'ingreso'::text as type, amount_cents, description, note, occurred_on as date,
         created_at, updated_at, personal_category, creator_name
  from public.incomes
  union all
  select id, household_id, category_id, family_member_id, created_by,
         'gasto'::text as type, amount_cents, description, note, occurred_on as date,
         created_at, updated_at, personal_category, creator_name
  from public.expenses;

-- Remove the old SECURITY DEFINER implementation, which had no personal scope.
drop function public.update_transaction(uuid, text, uuid, uuid, bigint, text, text, date);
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
  p_personal_category text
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

  if p_source_type = p_type and p_type = 'ingreso' then
    update public.incomes set
      category_id = p_category_id,
      family_member_id = p_family_member_id,
      amount_cents = p_amount_cents,
      description = p_description,
      note = coalesce(p_note, ''),
      occurred_on = p_occurred_on,
      personal_category = p_personal_category,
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
      updated_at = now()
    where id = p_id;
  elsif p_type = 'ingreso' then
    insert into public.incomes (id, household_id, category_id, family_member_id, created_by,
      amount_cents, description, note, occurred_on, created_at, updated_at, personal_category, creator_name)
    values (p_id, movement_household, p_category_id, p_family_member_id, movement_creator,
      p_amount_cents, p_description, coalesce(p_note, ''), p_occurred_on, movement_created_at, now(), p_personal_category, author_name);
    delete from public.expenses where id = p_id;
  else
    insert into public.expenses (id, household_id, category_id, family_member_id, created_by,
      amount_cents, description, note, occurred_on, created_at, updated_at, personal_category, creator_name)
    values (p_id, movement_household, p_category_id, p_family_member_id, movement_creator,
      p_amount_cents, p_description, coalesce(p_note, ''), p_occurred_on, movement_created_at, now(), p_personal_category, author_name);
    delete from public.incomes where id = p_id;
  end if;
end;
$$;

revoke all on function public.update_transaction(uuid, uuid, text, text, uuid, uuid, bigint, text, text, date, text)
  from public, anon, authenticated;
grant execute on function public.update_transaction(uuid, uuid, text, text, uuid, uuid, bigint, text, text, date, text)
  to authenticated;

notify pgrst, 'reload schema';
commit;
