'use strict';
process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { updateSupabaseTransaction } = require('../server/supabase/api');

const body = (overrides = {}) => ({
  type: 'ingreso',
  amount: 1234.56,
  description: 'Devolución',
  note: 'Ajuste',
  date: '2026-10-05',
  categoryId: 'income-cat',
  memberId: null,
  ...overrides,
});

test('Supabase usa la RPC atómica al cambiar de gasto a ingreso', async () => {
  const calls = [];
  const req = {
    householdId: 'house-1',
    supabase: {
      rpc: async (...args) => {
        calls.push(args);
        return { data: null, error: null };
      },
      from: () => {
        throw new Error('Un cambio de tipo no debe ejecutarse con escrituras separadas.');
      },
    },
  };

  await updateSupabaseTransaction(req, 'movement-1', body(), { type: 'gasto' });

  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'update_transaction');
  assert.deepEqual(calls[0][1], {
    p_id: 'movement-1',
    p_type: 'ingreso',
    p_category_id: 'income-cat',
    p_family_member_id: null,
    p_amount_cents: 123456,
    p_description: 'Devolución',
    p_note: 'Ajuste',
    p_occurred_on: '2026-10-05',
  });
});

test('Supabase usa la RPC atómica al cambiar de ingreso a gasto', async () => {
  let called = false;
  const req = {
    householdId: 'house-1',
    supabase: {
      rpc: async (name, args) => {
        called = true;
        assert.equal(name, 'update_transaction');
        assert.equal(args.p_type, 'gasto');
        return { data: null, error: null };
      },
      from: () => {
        throw new Error('Un cambio de tipo no debe ejecutarse con escrituras separadas.');
      },
    },
  };

  await updateSupabaseTransaction(req, 'movement-2', body({ type: 'gasto' }), { type: 'ingreso' });
  assert.equal(called, true);
});

test('Supabase conserva la actualización directa cuando el tipo no cambia', async () => {
  const writes = [];
  const query = { eq() { return this; }, select() { return this; }, async maybeSingle() { return { data: { id: 'movement-3' } }; } };
  const req = { householdId: 'house-1', supabase: {
    rpc: async () => { throw new Error('No debe llamar a la RPC si el tipo no cambia.'); },
    from: (table) => ({ update: (values) => { writes.push({ table, values }); return query; } }),
  } };

  await updateSupabaseTransaction(req, 'movement-3', body({ type: 'ingreso' }), { type: 'ingreso' });

  assert.equal(writes.length, 1);
  assert.equal(writes[0].table, 'incomes');
  assert.equal(writes[0].values.amount_cents, 123456);
  assert.equal(writes[0].values.category_id, 'income-cat');
});

test('Supabase conserva la categoría privada en un cambio atómico de tipo', async () => {
  const req = { householdId: null, supabase: {
    rpc: async (name, args) => {
      assert.equal(name, 'update_transaction');
      assert.equal(args.p_category_id, null);
      assert.equal(args.p_personal_category, 'Ahorro privado');
      assert.equal(args.p_household_id, null);
      assert.equal(args.p_source_type, 'gasto');
      return { data: null };
    },
  } };
  await updateSupabaseTransaction(req, 'movement-5',
    body({ categoryId: null, visibility: 'personal', personalCategory: 'Ahorro privado' }),
    { type: 'gasto', visibility: 'personal' });
});

test('Supabase envía la identidad del hogar y el tipo original en las ediciones compartidas', async () => {
  let args;
  const req = { householdId: 'house-1', supabase: { rpc: async (_name, data) => {
    args = data;
    return { data: null };
  } } };
  const existing = { type: 'gasto', visibility: 'shared', authorName: 'Titular' };
  await updateSupabaseTransaction(req, 'movement-6', body({ sourceType: 'gasto' }), existing);
  assert.equal(args.p_household_id, 'house-1');
  assert.equal(args.p_source_type, 'gasto');
  assert.equal(args.p_personal_category, null);
  args = null;
  await assert.rejects(updateSupabaseTransaction(req, 'movement-6', body({ sourceType: 'ingreso' }), existing),
    (error) => error.status === 409);
  assert.equal(args, null);
});

test('Supabase no reporta éxito si la RPC atómica devuelve error', async () => {
  const req = {
    householdId: 'house-1',
    supabase: {
      rpc: async () => ({ data: null, error: { code: '42501', message: 'denied' } }),
    },
  };

  await assert.rejects(
    updateSupabaseTransaction(req, 'movement-4', body(), { type: 'gasto' }),
    (error) => error.status === 403 && error.code === 'SUPABASE_DATA'
  );
});

test('Supabase actualiza el medio de una compra personal en la RPC y devuelve un conflicto de deuda legible', async () => {
  const req = { supabase: {
    rpc: async (name, args) => {
      assert.equal(name, 'update_transaction');
      assert.equal(args.p_household_id, null);
      assert.equal(args.p_source_type, 'gasto');
      assert.equal(args.p_payment_method, 'cash');
      assert.equal(args.p_payment_entity, null);
      assert.equal(args.p_set_payment_details, true);
      return { error: { code: 'P0001', message: 'DEBT_HAS_PAYMENTS' } };
    },
  } };
  await assert.rejects(updateSupabaseTransaction(req, 'movement-7',
    body({ visibility: 'personal', categoryId: null, paymentMethod: 'cash', paymentEntity: null }),
    { type: 'gasto', visibility: 'personal' }),
  (error) => error.status === 409 && /ya tiene abonos/.test(error.message));
});
