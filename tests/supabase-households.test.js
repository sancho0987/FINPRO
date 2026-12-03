'use strict';
process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const express = require('express');
const request = require('supertest');
const { createHash } = require('node:crypto');
const { makeRouterHandlers } = require('../server/supabase/api');
const { errorHandler } = require('../server/middleware/errors');

test('atomic transaction migration preserves the movement ID and changes source table inside one function', () => {
  const sql = readFileSync('supabase/migrations/202611240006_atomic_transaction_update.sql', 'utf8');
  assert.match(sql, /insert into public\.incomes \(id, household_id, category_id, family_member_id, created_by/i);
  assert.match(sql, /insert into public\.expenses \(id, household_id, category_id, family_member_id, created_by/i);
  assert.match(sql, /movement_created_at := old_(income|expense)\.created_at/i);
  assert.match(sql, /occurred_on, created_at, updated_at\)/i);
  assert.match(sql, /delete from public\.expenses where id = p_id/i);
  assert.match(sql, /delete from public\.incomes where id = p_id/i);
  assert.match(sql, /for update/i);
  assert.match(sql, /grant execute on function public\.update_transaction/i);
});

test('role migration limits member movement writes and manager-only shared configuration', () => {
  const sql = readFileSync('supabase/migrations/202611240008_role_permissions.sql', 'utf8');
  assert.match(sql, /created_by = \(select auth\.uid\(\)\)/i);
  assert.match(sql, /create policy "categories_manage_admin"[\s\S]*can_manage_household/i);
  assert.match(sql, /actor_role = 'admin' and target_role = 'admin'/i);
  assert.match(sql, /only the owner can promote administrators/i);
});

test('household routes issue reusable short codes, send only digests to Supabase and map join errors', async () => {
  const home = 'e9fb906e-22ab-486a-a38c-7971d536a41f';
  const foreign = '8afb11db-a999-4cf8-bd85-924f41586836';
  const calls = [];
  const digest = (value) => createHash('sha256').update(value).digest('hex');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.householdId = home;
    req.user = { id: req.get('X-User') || 'user-1' };
    req.supabase = { rpc: async (name, args) => {
      calls.push([name, args]);
      if (name === 'household_overview') return { error: { code: 'PGRST202', message: 'Internal database details' } };
      if (name === 'create_household_invitation') return { data: { expiresAt: '2026-11-29T00:00:00Z', maxUses: 25 } };
      if (name === 'request_household_join' && args.p_code_hash !== calls[0][1].p_code_hash) return { error: { code: '22023' } };
      if (name === 'decide_household_join') return { error: { code: '42501' } };
      return { data: null };
    } };
    next();
  });
  makeRouterHandlers(app);
  app.use(errorHandler);
  const client = request(app);
  await client.post('/household/code').send({ expiresInHours: 0 }).expect(400);
  await client.delete('/household/membership').send({ householdId: foreign }).expect(409);
  await client.patch('/admin/users/other').send({ householdId: foreign, role: 'user' }).expect(409);
  assert.equal(calls.length, 0);
  const generated = await client.post('/household/code').send({}).expect(201);
  assert.match(generated.body.code, /^[A-HJ-NP-Z2-9]{10}$/);
  assert.deepEqual(calls[0], ['create_household_invitation', {
    p_household_id: home, p_code_hash: digest(generated.body.code), p_code: generated.body.code,
    p_lifetime_hours: 48, p_max_uses: 25,
  }]);
  await client.post('/household/requests').send({ code: generated.body.code.toLowerCase() }).expect(201, { status: 'pending' });
  await client.post('/household/requests').set('X-User', 'user-2').send({ code: generated.body.code }).expect(201, { status: 'pending' });
  assert.deepEqual(calls.slice(1, 3), [
    ['request_household_join', { p_code_hash: digest(generated.body.code) }],
    ['request_household_join', { p_code_hash: digest(generated.body.code) }],
  ]);
  await client.post('/household/requests').send({ code: '1'.repeat(10) }).expect(400);
  await client.delete('/household/code').expect(200, { ok: true });
  await client.post('/household/ownership').send({ householdId: home, newOwnerId: foreign }).expect(200, { ok: true });
  await client.post('/household/requests/2e4c352d-a753-49c1-a3bc-7b152d77d358').send({ accept: true }).expect(403);
  await client.post('/households/select').send({}).expect(404);
  const unavailable = await client.get('/household').expect(503);
  assert.equal(unavailable.body.error.code, 'HOUSEHOLD_SCHEMA_UNAVAILABLE');
  assert.doesNotMatch(unavailable.body.error.message, /Internal database details/);
});

test('flexible invitation migration keeps links reusable and membership changes behind locked RPCs', () => {
  const sql = readFileSync('supabase/migrations/202612010001_flexible_household_invitations.sql', 'utf8');
  assert.match(sql, /create table if not exists public\.household_invitation_requests/i);
  assert.match(sql, /household_invitation_requests_pending_user_idx/i);
  assert.match(sql, /use_count = use_count \+ 1/i);
  assert.match(sql, /create or replace function public\.transfer_household_ownership/i);
  assert.match(sql, /pg_advisory_xact_lock\(214358113, 1\)/i);
  assert.match(sql, /alter table public\.household_invitation_requests enable row level security/i);
  assert.match(sql, /revoke all on public\.household_invitation_requests from public, anon, authenticated/i); 
});

test('the production membership key remains unique per user', () => {
  const sql = readFileSync('supabase/migrations/202611240001_initial_schema.sql', 'utf8');
  const roleAndSafetyMigrations = [
    'supabase/migrations/202611240006_atomic_transaction_update.sql',
    'supabase/migrations/202611240007_preserve_movements_on_account_delete.sql',
    'supabase/migrations/202611240008_role_permissions.sql',
    'supabase/migrations/202611270001_shared_households.sql',
  ].map((file) => readFileSync(file, 'utf8')).join('\n');
  assert.match(sql, /unique \(user_id\)/i);
  assert.doesNotMatch(roleAndSafetyMigrations, /drop constraint household_members_user_id_key/i);
});

test('household reset binds the confirmation to the same account and household', async (t) => {
  const home = 'e9fb906e-22ab-486a-a38c-7971d536a41f';
  const foreign = '8afb11db-a999-4cf8-bd85-924f41586836';
  const calls = [];
  const revoked = [];
  const sessionId = '5ef37611-4324-4ef1-a997-0faa9d837e53';
  const freshToken = `test.${Buffer.from(JSON.stringify({ session_id: sessionId })).toString('base64url')}.test`;
  let verifiedUser = 'account';
  let returnedToken = freshToken;
  const auth = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.endsWith('/logout?scope=local')) {
      revoked.push(options.headers.Authorization);
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ user: { id: verifiedUser }, access_token: returnedToken }));
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.householdId = home;
    req.membershipRole = req.get('X-Role') || 'owner';
    req.user = { id: 'account', email: 'account@example.test' };
    req.supabase = { rpc: async () => { throw new Error('Reset must never use the original browser session'); } };
    next();
  });
  makeRouterHandlers(app, { createSessionClient: (token) => {
    assert.equal(token, freshToken);
    return { rpc: async (name, args) => { calls.push([name, args]); return { data: null }; } };
  } });
  app.use(errorHandler);
  const client = request(app);
  const password = 'clave-simulada';
  await client.post('/data/wipe').send({ password }).expect(400);
  await client.post('/data/wipe').send({ householdId: foreign, password }).expect(409);
  await client.post('/data/wipe').set('X-Role', 'member').send({ householdId: home, password }).expect(403);
  assert.equal(auth.mock.callCount(), 0);
  verifiedUser = 'other';
  await client.post('/data/wipe').send({ householdId: home, password }).expect(403);
  assert.deepEqual(calls, []);
  verifiedUser = 'account';
  returnedToken = 'malformed-token';
  await client.post('/data/wipe').send({ householdId: home, password }).expect(403);
  assert.deepEqual(calls, []);
  returnedToken = freshToken;
  await client.post('/data/wipe').send({ householdId: home, password }).expect(200, { ok: true });
  assert.deepEqual(calls, [['wipe_own_household', { p_household_id: home, p_reauth_session_id: sessionId }]]);
  assert.deepEqual(revoked, ['Bearer malformed-token', `Bearer ${freshToken}`]);
});

test('shared totals exclude the viewer’s private rows and people without a home can use their private history', async () => {
  const date = '2026-11-27';
  const category = 'fb09308f-0c39-42f4-b46d-34f6ca714ea1';
  let inserted;
  const records = {
    profiles: [{ id: 'account', full_name: 'Cuenta actualizada', avatar: {} }, { id: 'other', full_name: 'Nombre actualizado', avatar: {} }],
    households: [{ id: 'home', name: 'Casa', currency: 'COP', cutoff_day: 1, alert_pct: 80, ant_limit_cents: 500 }],
    categories: [{ id: category, household_id: 'home', name: 'Alimentación' }],
    transactions: [
      { id: 'shared', household_id: 'home', category_id: category, created_by: 'other', creator_name: 'Otra persona',
        type: 'gasto', amount_cents: 1000, description: 'Compra familiar', date },
      { id: 'personal', household_id: null, personal_category: 'Personal', created_by: 'account', creator_name: 'Cuenta',
        type: 'gasto', amount_cents: 5000, description: 'Compra privada', date },
      { id: 'personal-debt', debt_id: 'debt-1', household_id: null, personal_category: 'Personal', created_by: 'account', creator_name: 'Cuenta',
        type: 'gasto', amount_cents: 30000, description: 'Compra financiada', date },
      { id: 'foreign', household_id: 'foreign-home', category_id: category, created_by: 'other', creator_name: 'Otra persona',
        type: 'gasto', amount_cents: 4000, description: 'Compra de otro hogar', date },
    ],
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.householdId = req.get('X-No-Household') ? null : 'home';
    req.membershipRole = req.householdId ? 'member' : null;
    req.user = { id: 'account', email: 'test@example.test' };
    req.supabase = {
      rpc: async (name) => {
        assert.ok(['get_transactions_page', 'get_household_assignment_members', 'get_household_contribution_accounts'].includes(name));
        return { error: { code: 'PGRST202', message: 'get_transactions_page is missing from the schema cache' } };
      },
      from(table) {
        let rows = records[table] || [];
        let selected;
        return {
          select(fields) { selected = fields; return this; },
          eq(key, value) { rows = rows.filter((row) => row[key] === value); return this; },
          is(key, value) { rows = rows.filter((row) => value === null ? row[key] == null : row[key] === value); return this; },
          or() { return this; },
          in(key, values) { rows = rows.filter((row) => values.includes(row[key])); return this; },
          gte(key, value) { rows = rows.filter((row) => row[key] >= value); return this; },
          lte(key, value) { rows = rows.filter((row) => row[key] <= value); return this; },
          order() { return this; },
          range() { return this; },
          limit() { return this; },
          insert(data) {
            inserted = data;
            const row = { ...data, id: 'legacy-insert', type: 'gasto', date: data.occurred_on };
            records.transactions.push(row);
            rows = [row];
            return this;
          },
          async single() { return { data: rows[0] }; },
          async maybeSingle() { return { data: rows[0] || null }; },
          then(resolve) {
            if (table === 'transactions' && selected === 'id,personal_category' && req.get('X-Legacy-Schema')) {
              return resolve({ error: { code: '42703' } });
            }
            resolve({ data: rows, count: rows.length });
          },
        };
      },
    };
    next();
  });
  makeRouterHandlers(app);
  app.use(errorHandler);
  const client = request(app);
  const shared = await client.get('/transactions').expect(200);
  assert.deepEqual(shared.body.items.map((row) => [row.id, row.canEdit, row.authorName]), [['shared', false, 'Nombre actualizado']]);
  const summary = await client.get('/reports/summary').query({ year: 2026, month: 10 }).expect(200);
  assert.equal(summary.body.spent, 10);
  assert.equal(summary.body.txCount, 1);
  await client.get('/reports/family').query({ year: 2026, month: 10, householdId: '8bc467e2-e337-4d29-b882-71886b99dcd9' }).expect(409);
  const family = await client.get('/reports/family').query({ year: 2026, month: 10 }).expect(200);
  assert.deepEqual(family.body.movements, [{
    id: 'shared', type: 'gasto', cents: 1000, description: 'Compra familiar', note: '', date,
    categoryId: category, authorId: 'other', authorName: 'Nombre actualizado', canDelete: false,
    canEdit: false,
  }]);
  assert.deepEqual(family.body.period, { from: '2026-11-01', to: '2026-11-30', year: 2026, month: 10 });
  await client.get('/reports/family').set('X-No-Household', '1').query({ year: 2026, month: 10 }).expect(409);
  const privateHistory = await client.get('/transactions').set('X-No-Household', '1').query({ visibility: 'personal' }).expect(200);
  assert.deepEqual(privateHistory.body.items.map((row) => [row.id, row.canEdit, row.category.name]), [['personal', true, 'Personal']]);
  const bootstrap = await client.get('/bootstrap').set('X-No-Household', '1').expect(200);
  assert.equal(bootstrap.body.householdId, null);
  assert.equal(bootstrap.body.sharedHouseholds, true);
  assert.equal(bootstrap.body.personalMovements, true);
  await client.get('/reports/summary').set('X-No-Household', '1').query({ year: 2026, month: 10 }).expect(409);
  const privateSummary = await client.get('/reports/summary').set('X-No-Household', '1')
    .query({ year: 2026, month: 10, visibility: 'personal' }).expect(200);
  assert.equal(privateSummary.body.spent, 50);
  assert.equal(privateSummary.body.txCount, 1);
  assert.equal(privateSummary.body.antTotal, 0);
  assert.equal(privateHistory.body.items[0].isAnt, false);
  assert.deepEqual(privateSummary.body.byCategory.map((row) => row.name), ['Personal']);
  const csv = await client.get('/transactions/export.csv').expect(200);
  assert.match(csv.text, /Compra familiar/);
  assert.doesNotMatch(csv.text, /Compra privada/);
  const legacyBootstrap = await client.get('/bootstrap').set('X-Legacy-Schema', '1').expect(200);
  assert.equal(legacyBootstrap.body.personalMovements, false);
  assert.equal(legacyBootstrap.body.hasTransactions, true);
  const legacyExpense = { type: 'gasto', categoryId: category, amount: 15, description: 'Compra en esquema anterior', note: '', date };
  const unavailable = await client.post('/transactions').set('X-Legacy-Schema', '1').send(legacyExpense).expect(503);
  assert.equal(unavailable.body.error.code, 'DATABASE_MIGRATION_REQUIRED');
  assert.equal(inserted, undefined);
  await client.post('/transactions').set('X-Legacy-Schema', '1').send({ ...legacyExpense, memberId: null }).expect(201);
  assert.equal(inserted.household_id, 'home');
  assert.equal(inserted.family_member_id, null);
  assert.equal(Object.hasOwn(inserted, 'personal_category'), false);
});

test('account deletion preserves household data when there is no active successor', () => {
  const sql = readFileSync('supabase/migrations/202611240007_preserve_movements_on_account_delete.sql', 'utf8');
  assert.match(sql, /where user_id = actor and is_active[\s\S]*for update/i);
  assert.match(sql, /exists \(select 1 from public\.incomes where created_by = actor\)/i);
  assert.match(sql, /on delete restrict/i);
  assert.match(sql, /last active household member cannot leave without a successor/i);
  assert.match(sql, /if next_owner is null then[\s\S]*raise exception[\s\S]*end if/i);
  assert.doesNotMatch(sql, /delete from public\.households/i);
});
