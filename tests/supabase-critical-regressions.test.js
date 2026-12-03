'use strict';
process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const express = require('express');
const request = require('supertest');
const config = require('../server/config');
const { register } = require('../server/supabase/auth');
const { errorHandler } = require('../server/middleware/errors');
const { makeRouterHandlers, budgetTotals, categoriesFor, pageTransactions, settingsDto } = require('../server/supabase/api');

test('el editor de presupuesto personal informa si falta la tabla y exige confirmar la fila guardada', async () => {
  const app = express();
  const missingTable = { code: 'PGRST205', message: "Could not find the table 'public.personal_finance_settings' in the schema cache" };
  let error = missingTable;
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 'own-account' };
    req.supabase = {
      from(table) {
        assert.equal(table, 'personal_finance_settings');
        return {
          select: () => ({ eq: (_key, userId) => {
            assert.equal(userId, req.user.id);
            return { maybeSingle: async () => ({ data: null, error }) };
          } }),
          upsert(values) {
            assert.equal(values.user_id, req.user.id);
            return { select: () => ({ single: async () => ({ data: null, error }) }) };
          },
        };
      },
    };
    next();
  });
  makeRouterHandlers(app);
  app.use(errorHandler);
  const client = request(app);
  const budget = { monthlyBudget: 100, antLimit: 50, categoryBudgets: [] };
  const read = await client.get('/personal-finance').expect(503);
  const write = await client.put('/personal-finance').send(budget).expect(503);
  assert.equal(read.body.error.code, 'DATABASE_MIGRATION_REQUIRED');
  assert.equal(write.body.error.code, 'DATABASE_MIGRATION_REQUIRED');
  error = { code: 'PGRST204', message: "Could not find the 'category_budgets' column in the schema cache" };
  const incomplete = await client.put('/personal-finance').send(budget).expect(503);
  assert.equal(incomplete.body.error.code, 'DATABASE_MIGRATION_REQUIRED');
  error = null;
  const unconfigured = await client.get('/personal-finance').expect(200);
  assert.equal(unconfigured.body.settings.monthlyBudget, 0);
  const unconfirmed = await client.put('/personal-finance').send(budget).expect(502);
  assert.equal(unconfirmed.body.error.code, 'PERSONAL_FINANCE_WRITE');
});

test('Supabase respeta el cierre de registro antes de llamar al proveedor de identidad', async (t) => {
  const originalAllowRegistration = config.allowRegistration;
  const originalFetch = globalThis.fetch;
  t.after(() => {
    config.allowRegistration = originalAllowRegistration;
    globalThis.fetch = originalFetch;
  });
  config.allowRegistration = false;
  globalThis.fetch = async () => {
    throw new Error('No debe llamar a Supabase si el registro está cerrado.');
  };

  await assert.rejects(
    register({ valid: { body: { name: 'Ana', email: 'ana@example.com', password: 'Clave1234' } } }, {}),
    (error) => error.status === 403 && error.code === 'FORBIDDEN'
  );
});

test('Supabase guarda y expone el presupuesto mensual global sin cambiar el contrato de settings', async () => {
  const app = express();
  let changes;
  app.use(express.json());
  app.use((req, _res, next) => {
    req.householdId = 'household-1';
    req.membershipRole = 'owner';
    req.supabase = {
      from: (table) => {
        assert.equal(table, 'households');
        return {
          update: (values) => {
            changes = values;
            return {
              eq: () => ({
                select: () => ({
                  single: async () => ({
                    data: { id: 'household-1', ...values },
                    error: null,
                  }),
                }),
              }),
            };
          },
        };
      },
      rpc: async (name, params) => {
        assert.equal(name, 'record_audit_event');
        assert.equal(params.p_action, 'settings.update');
        return { data: null, error: null };
      },
    };
    next();
  });
  makeRouterHandlers(app);

  const res = await request(app).put('/settings').send({
    householdName: 'Casa',
    currency: 'COP',
    cutoffDay: 1,
    alertPct: 80,
    antLimit: 30000,
    monthlyBudget: 1250000,
  });

  assert.equal(res.status, 200);
  assert.equal(changes.monthly_budget_cents, 125000000);
  assert.equal(res.body.settings.monthlyBudget, 1250000);
  assert.deepEqual(settingsDto({ name: 'Casa', currency: 'COP', cutoff_day: 1, alert_pct: 80, ant_limit_cents: 3000000, monthly_budget_cents: 125000000 }), {
    householdName: 'Casa',
    currency: 'COP',
    cutoffDay: 1,
    alertPct: 80,
    antLimit: 30000,
    monthlyBudget: 1250000,
  });
});

test('Supabase permite guardar la configuración básica mientras falta la columna mensual', async () => {
  const app = express();
  const writes = [];
  app.use(express.json());
  app.use((req, _res, next) => {
    req.householdId = 'household-1';
    req.membershipRole = 'owner';
    req.supabase = {
      from: () => ({
        update: (values) => ({
          eq: () => ({
            select: () => ({
              single: async () => {
                writes.push(values);
                return 'monthly_budget_cents' in values
                  ? { data: null, error: { code: 'PGRST204', message: "Could not find the 'monthly_budget_cents' column of 'households' in the schema cache" } }
                  : { data: { id: 'household-1', ...values }, error: null };
              },
            }),
          }),
        }),
      }),
      rpc: async (name, params) => {
        assert.equal(name, 'record_audit_event');
        assert.equal(params.p_action, 'settings.update');
        return { data: null, error: null };
      },
    };
    next();
  });
  makeRouterHandlers(app);

  const res = await request(app).put('/settings').send({
    householdName: 'Casa',
    currency: 'COP',
    cutoffDay: 1,
    alertPct: 80,
    antLimit: 30000,
    monthlyBudget: 0,
  });

  assert.equal(res.status, 200);
  assert.equal(writes.length, 2);
  assert.equal('monthly_budget_cents' in writes[1], false);
  assert.equal(res.body.settings.monthlyBudget, 0);
});

test('Supabase informa claramente cuando se intenta guardar un presupuesto global sin su migración', async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.householdId = 'household-1';
    req.membershipRole = 'owner';
    req.supabase = {
      from: () => ({
        update: () => ({
          eq: () => ({
            select: () => ({
              single: async () => ({
                data: null,
                error: { code: 'PGRST204', message: "Could not find the 'monthly_budget_cents' column of 'households' in the schema cache" },
              }),
            }),
          }),
        }),
      }),
    };
    next();
  });
  makeRouterHandlers(app);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: { code: err.code, message: err.message } }));

  const res = await request(app).put('/settings').send({
    householdName: 'Casa',
    currency: 'COP',
    cutoffDay: 1,
    alertPct: 80,
    antLimit: 30000,
    monthlyBudget: 1,
  });

  assert.equal(res.status, 503);
  assert.equal(res.body.error.code, 'DATABASE_MIGRATION_REQUIRED');
});

test('Supabase usa el presupuesto global cuando existe y conserva el total por categorías como fallback', () => {
  assert.deepEqual(budgetTotals({ monthly_budget_cents: 0 }, 80000000), {
    monthlyBudgetCents: 0,
    categoryBudgetCents: 80000000,
    budgetTotalCents: 80000000,
  });
  assert.deepEqual(budgetTotals({ monthly_budget_cents: 125000000 }, 80000000), {
    monthlyBudgetCents: 125000000,
    categoryBudgetCents: 80000000,
    budgetTotalCents: 125000000,
  });
});

test('las categorías heredan el último presupuesto cuando el período no tiene filas propias', async () => {
  const records = {
    categories: [{ id: 'food', household_id: 'home', name: 'Alimentación', emoji: '🍽️', color: '#4fd1a5', is_ant: false, sort_order: 0 }],
    budgets: [
      { household_id: 'home', category_id: 'food', amount_cents: 275000, period_start: '2026-11-01' },
      { household_id: 'home', category_id: 'food', amount_cents: 0, period_start: '2027-01-01' },
    ],
  };
  const request = {
    householdId: 'home',
    supabase: {
      from(table) {
        let rows = records[table];
        return {
          select() { return this; },
          eq(key, value) { rows = rows.filter((row) => row[key] === value); return this; },
          lte(key, value) { rows = rows.filter((row) => row[key] <= value); return this; },
          order(key, options = {}) { rows = [...rows].sort((a, b) => options.ascending === false ? String(b[key]).localeCompare(String(a[key])) : String(a[key]).localeCompare(String(b[key]))); return this; },
          then(resolve) { resolve({ data: rows, error: null }); },
        };
      },
    },
  };
  const inherited = await categoriesFor(request, '2026-12-01');
  assert.equal(inherited[0].budget, 2750);
  const explicit = await categoriesFor(request, '2027-01-01');
  assert.equal(explicit[0].budget, 0);
});

test('un integrante no puede editar presupuestos del hogar', async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.householdId = 'home';
    req.membershipRole = 'member';
    next();
  });
  makeRouterHandlers(app);
  const res = await request(app).put('/categories/budgets').send({
    budgets: [{ id: 'd2f0a9ed-aaee-4f4c-9df5-49c94bb21fcb', budget: 100 }], year: 2026, month: 11,
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'FORBIDDEN');
});

test('La lista Supabase delega filtros, orden, paginación y totales a la RPC de base de datos', async () => {
  let rpcCall;
  const settingsQuery = {
    select: () => ({
      eq: () => ({
        single: async () => ({
          data: {
            name: 'Casa',
            currency: 'COP',
            cutoff_day: 1,
            alert_pct: 80,
            ant_limit_cents: 0,
            monthly_budget_cents: 0,
          },
          error: null,
        }),
      }),
    }),
  };
  const req = {
    householdId: 'household-1',
    supabase: {
      from: (table) => {
        assert.equal(table, 'households');
        return settingsQuery;
      },
      rpc: async (...args) => {
        rpcCall = args;
        return { data: { items: [], total: 42, income_cents: 500000, expense_cents: 125000 }, error: null };
      },
    },
  };

  const page = await pageTransactions(req, {
    from: '2026-01-01',
    to: '2026-01-31',
    type: 'gasto',
    categoryId: 'category-1',
    memberId: 'none',
    q: 'mercado',
    minAmount: 10,
    maxAmount: 500,
    sort: 'amount',
    dir: 'asc',
    page: 3,
    limit: 15,
  });

  assert.equal(rpcCall[0], 'get_transactions_page');
  assert.deepEqual(rpcCall[1], {
    p_household_id: 'household-1',
    p_from: '2026-01-01',
    p_to: '2026-01-31',
    p_type: 'gasto',
    p_category_id: 'category-1',
    p_member_id: null,
    p_unassigned: true,
    p_query: 'mercado',
    p_min_amount_cents: 1000,
    p_max_amount_cents: 50000,
    p_sort: 'amount',
    p_desc: false,
    p_limit: 15,
    p_offset: 30,
  });
  assert.deepEqual(page, {
    items: [],
    total: 42,
    page: 3,
    limit: 15,
    pages: 3,
    totals: { income: 5000, expense: 1250 },
  });
});

test('La lista Supabase conserva la carga cuando la migración de la RPC aún no se ha publicado', async () => {
  let transactionReads = 0;
  const settingsQuery = {
    select: () => ({
      eq: () => ({
        single: async () => ({
          data: {
            name: 'Casa',
            currency: 'COP',
            cutoff_day: 1,
            alert_pct: 80,
            ant_limit_cents: 0,
            monthly_budget_cents: 0,
          },
          error: null,
        }),
      }),
    }),
  };
  const transactionQuery = {
    eq() {
      return this;
    },
    order() {
      return this;
    },
    range() {
      return this;
    },
    then(resolve, reject) {
      return Promise.resolve({ data: [], error: null }).then(resolve, reject);
    },
  };
  const req = {
    householdId: 'household-1',
    supabase: {
      rpc: async () => ({ error: { code: 'PGRST202', message: 'Could not find the function public.get_transactions_page in the schema cache' } }),
      from: (table) => {
        if (table === 'households') return settingsQuery;
        if (table === 'transactions') {
          transactionReads++;
          return { select: () => transactionQuery };
        }
        throw new Error(`Consulta no esperada: ${table}`);
      },
    },
  };

  const page = await pageTransactions(req, { page: 1, limit: 20, sort: 'date', dir: 'desc' });

  assert.equal(transactionReads, 1);
  assert.deepEqual(page, {
    items: [],
    total: 0,
    page: 1,
    limit: 20,
    pages: 1,
    totals: { income: 0, expense: 0 },
  });
});

test('Supabase conserva la lectura privada antes de migrar las deudas', async () => {
  const reads = [];
  const user = { id: 'cuenta-propia' };
  const row = { id: 'movimiento', created_by: user.id, household_id: null, type: 'gasto', amount_cents: 2500 };
  const req = { user, supabase: { from(table) {
    if (table === 'personal_finance_settings') {
      return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) };
    }
    if (table === 'profiles') return { select: () => ({ in: async () => ({ data: [] }) }) };
    assert.equal(table, 'transactions');
    const filters = [];
    reads.push(filters);
    return {
      select() { return this; },
      order() { return this; },
      range() { return this; },
      is(key, value) { filters.push([key, value]); return this; },
      eq(key, value) { filters.push([key, value]); return this; },
      then(resolve) {
        return Promise.resolve(filters.some(([key]) => key === 'debt_id')
          ? { error: { code: '42703', message: 'column transactions.debt_id does not exist' } }
          : { data: [row] }).then(resolve);
      },
    };
  } } };
  const result = await pageTransactions(req, { visibility: 'personal', type: 'gasto' });
  assert.equal(result.total, 1);
  assert.equal(result.totals.expense, 25);
  assert.deepEqual(reads, [
    [['household_id', null], ['created_by', user.id], ['debt_id', null], ['type', 'gasto']],
    [['household_id', null], ['created_by', user.id], ['type', 'gasto']],
  ]);
});

test('La migración mensual es aditiva y reinicia el presupuesto global al borrar datos', () => {
  const sql = readFileSync('supabase/migrations/202611270003_add_monthly_budget.sql', 'utf8');
  assert.match(sql, /add column if not exists monthly_budget_cents bigint not null default 0/i);
  assert.match(sql, /monthly_budget_cents >= 0/i);
  assert.match(sql, /monthly_budget_cents = 0/i);
  assert.match(sql, /grant execute on function public\.wipe_own_household\(uuid, uuid\) to authenticated/i);
});

test('La migración de movimientos conserva RLS y limita los argumentos de paginación', () => {
  const sql = readFileSync('supabase/migrations/202611260002_transaction_page_rpc.sql', 'utf8');
  assert.match(sql, /from public\.transactions t/i);
  assert.match(sql, /security invoker/i);
  assert.doesNotMatch(sql, /security definer/i);
  assert.match(sql, /limit least\(greatest\(coalesce\(p_limit, 20\), 1\), 100\)/i);
  assert.match(sql, /grant execute on function public\.get_transactions_page/i);
});

test('Supabase guarda ingresos personales sin columnas exclusivas de gastos', async () => {
  const app = express();
  let persisted;
  let seq = 0;
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = { id: 'propietario' };
    req.supabase = {
      from(table) {
        switch (table) {
          case 'incomes':
            return { insert(values) {
              assert.equal(Object.hasOwn(values, 'debt_payment_day'), false);
              assert.equal(Object.hasOwn(values, 'installment_count'), false);
              persisted = { ...values, id: String(++seq), type: 'ingreso', date: values.occurred_on };
              return { select: () => ({ single: async () => ({ data: { id: persisted.id } }) }) };
            } };
          case 'transactions': {
            const builder = { eq() { return this; }, is() { return this; }, maybeSingle: async () => ({ data: persisted }) };
            return { select: () => builder };
          }
          case 'personal_finance_settings':
            return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) };
          case 'profiles':
            return { select: () => ({ in: async () => ({ data: [{ id: 'propietario', full_name: 'Nombre actualizado' }] }) }) };
          default:
            assert.fail('Tabla inesperada: ' + table);
        }
      },
    };
    next();
  });
  makeRouterHandlers(app);
  app.use(errorHandler);
  for (const [paymentMethod, paymentEntity] of [['cash', null], ['transfer', 'Nequi']]) {
    const response = await request(app).post('/transactions').send({
      type: 'ingreso', visibility: 'personal', amount: 42.15, description: 'Ingreso sintético', date: '2026-12-02',
      paymentMethod, paymentEntity,
    }).expect(201);
    assert.equal(response.body.transaction.paymentMethod, paymentMethod);
    assert.equal(response.body.transaction.paymentEntity, paymentEntity);
    assert.equal(persisted.amount_cents, 4215);
  }
});
