'use strict';
// This runner creates an in-memory PostgreSQL database. It has no connection
// string, client credentials, or option to run against an external database.
const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');

const load = process.argv[2] ? createRequire(path.resolve(process.argv[2], 'package.json')) : require;
const { PGlite } = load('@electric-sql/pglite');
const { pgcrypto } = load('@electric-sql/pglite/contrib/pgcrypto');
const migrations = path.join(__dirname, '../migrations');
const household = '202611270001_shared_households.sql';
const personal = '202611270002_personal_movements.sql';
const migration = (name) => readFileSync(path.join(migrations, name), 'utf8');
const verification = (name) => readFileSync(path.join(__dirname, name), 'utf8');

async function verify() {
  const db = new PGlite({ extensions: { pgcrypto } });
  try {
    const { rows: [server] } = await db.query('show server_version');
    console.log(`PostgreSQL ${server.server_version}`);
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, email_confirmed_at timestamptz);
      create table auth.sessions (id uuid primary key, user_id uuid not null references auth.users(id),
        created_at timestamptz, not_after timestamptz);
      create table auth.mfa_amr_claims (id uuid primary key, session_id uuid not null references auth.sessions(id),
        authentication_method text not null, created_at timestamptz not null, updated_at timestamptz not null);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant usage on schema auth to authenticated, anon;
      alter default privileges in schema public grant all on tables to anon, authenticated;
      alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    `);
    const baseline = readdirSync(migrations).filter((file) => file < household && file.endsWith('.sql')).sort();
    for (const file of baseline) await db.exec(migration(file));
    await db.exec(`
      insert into auth.users values
        ('250fb354-6d41-4fd0-a774-dac27c9f12b0', 'legacy@example.test', '{"full_name":"Legado"}', now());
      update public.profiles set avatar='{"preset":"fox"}' where email='legacy@example.test';
      insert into public.family_members (household_id, name, avatar)
        select household_id, 'Familiar anterior', '{"preset":"owl"}' from public.household_members;
      insert into public.budgets (household_id, category_id, period_start, amount_cents)
        select household_id, id, current_date, 12345 from public.categories where name='Otros';
      insert into public.expenses (household_id, category_id, family_member_id, created_by, amount_cents, description, occurred_on)
        select c.household_id, c.id, f.id, m.user_id, 3200, 'Gasto anterior', current_date
        from public.household_members m join public.categories c using (household_id)
        join public.family_members f using (household_id) where c.name='Otros';
      insert into public.incomes (household_id, category_id, created_by, amount_cents, description, occurred_on)
        select c.household_id, c.id, m.user_id, 8200, 'Ingreso anterior', current_date
        from public.household_members m join public.categories c using (household_id) where c.name='Ingresos';
    `);
    const tables = ['profiles', 'households', 'household_members', 'family_members', 'categories', 'budgets', 'incomes', 'expenses'];
    const snapshot = async () => {
      const values = [];
      for (const table of tables) {
        const { rows } = await db.query(`select to_jsonb(t) - array['archived_by','personal_category','creator_name'] as row
          from public.${table} t order by 1`);
        values.push(rows);
      }
      return values;
    };
    const before = await snapshot();
    const preflight = async () => (await db.exec(verification('preflight_shared_households.sql')))[0].rows[0];

    assert.equal((await preflight()).household_rpc_installed, false);
    await db.exec(migration(household));
    assert.deepEqual(await snapshot(), before);
    assert.equal((await preflight()).authenticated_can_execute_overview, true);
    assert.equal((await preflight()).personal_movements_installed, false);
    console.log('PASS baseline upgrade preserves the original rows');

    await db.exec('create policy unexpected_read on public.expenses for select to authenticated using (true)');
    await assert.rejects(db.exec(migration(personal)), /Additional permissive movement policies/);
    await db.exec('rollback; drop policy unexpected_read on public.expenses');
    assert.equal((await preflight()).personal_movements_installed, false);
    console.log('PASS policy drift aborts the migration');

    await db.exec(`
      alter table public.expenses drop constraint expenses_created_by_fkey;
      alter table public.expenses disable trigger expenses_prevent_attribution_change;
      update public.expenses set created_by = '2fe1b136-e2eb-43a8-81aa-8086b34f34cc'
        where description = 'Gasto anterior';
    `);
    await assert.rejects(db.exec(migration(personal)), /Movement authors with missing profiles or blank names/);
    await db.exec(`
      rollback;
      update public.expenses set created_by = '250fb354-6d41-4fd0-a774-dac27c9f12b0'
        where description = 'Gasto anterior';
      alter table public.expenses enable trigger expenses_prevent_attribution_change;
      alter table public.expenses add constraint expenses_created_by_fkey
        foreign key (created_by) references public.profiles(id);
    `);
    assert.equal((await preflight()).personal_movements_installed, false);
    console.log('PASS missing authors abort the backfill without partial changes');

    const familyForeignKey = (action) => `
      alter table public.expenses drop constraint expenses_family_member_id_household_id_fkey;
      alter table public.expenses add constraint expenses_family_member_id_household_id_fkey
        foreign key (family_member_id, household_id) references public.family_members(id, household_id) ${action};
    `;
    for (const invalidAction of ['on delete set null', 'on delete set null (household_id)',
      'match full on delete set null (family_member_id)']) {
      await db.exec(familyForeignKey(invalidAction));
      await assert.rejects(db.exec(migration(personal)), /Missing validated movement foreign keys/);
      await db.exec('rollback');
      assert.equal((await preflight()).personal_movements_installed, false);
    }
    await db.exec(familyForeignKey('on delete set null (family_member_id)'));
    console.log('PASS unsafe family foreign keys abort the migration');

    await db.exec(migration(personal));
    assert.deepEqual(await snapshot(), before);
    const { rows } = await db.query('select creator_name from public.transactions order by id');
    assert.deepEqual(rows, [{ creator_name: 'Legado' }, { creator_name: 'Legado' }]);
    console.log('PASS backfill fills both author names and preserves every original value');

    await db.exec(verification('shared_households_test.sql'));
    assert.equal((await preflight()).personal_movements_installed, true);
    assert.deepEqual(await snapshot(), before);
    console.log('PASS household, RLS and reset scenarios; all scenario fixtures rolled back');
  } finally {
    await db.close();
  }
}

verify().catch((error) => {
  console.error(error.message, error.where || '');
  process.exitCode = 1;
});
