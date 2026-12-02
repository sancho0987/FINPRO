'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { calculateHouseholdSettlement } = require('../server/services/householdSettlement');
const { isRecurringAppliedForPeriod } = require('../server/services/recurringExpenses');
const S = require('../server/validators/schemas');

const accounts = [
  { userId: 'ana', name: 'Ana' }, { userId: 'bruno', name: 'Bruno' }, { userId: 'camila', name: 'Camila' },
];

test('la liquidación equitativa conserva todos los centavos y cierra los saldos', () => {
  const result = calculateHouseholdSettlement([{ amount_cents: 100, created_by: 'ana' }], accounts, 'equal');
  assert.deepEqual(result.members.map(({ userId, expectedCents, netCents }) => [userId, expectedCents, netCents]), [
    ['ana', 34, 66], ['bruno', 33, -33], ['camila', 33, -33],
  ]);
  assert.equal(result.members.reduce((sum, member) => sum + member.expectedCents, 0), 100);
  assert.equal(result.members.reduce((sum, member) => sum + member.netCents, 0), 0);
  assert.equal(result.transfers.reduce((sum, transfer) => sum + transfer.cents, 0), 66);
});

test('la liquidación por porcentajes y el redondeo no pierden un centavo', () => {
  const shares = accounts.map((account, index) => ({ ...account, sharePct: [33.33, 33.33, 33.34][index] }));
  const result = calculateHouseholdSettlement([{ amount_cents: 101, created_by: 'bruno' }], shares, 'custom');
  assert.deepEqual(result.members.map(({ expectedCents }) => expectedCents).reduce((sum, cents) => sum + cents, 0), 101);
  assert.equal(result.members.reduce((sum, member) => sum + member.netCents, 0), 0);
  assert.ok(result.transfers.every((transfer) => transfer.cents > 0));
});

test('un gasto fijo solo se aplica una vez por período y la RPC queda bloqueada', () => {
  const rule = { lastAppliedPeriod: null }; let inserts = 0;
  const apply = (period) => {
    if (isRecurringAppliedForPeriod(rule.lastAppliedPeriod, period)) return false;
    inserts++; rule.lastAppliedPeriod = period; return true;
  };
  assert.equal(apply('2026-12-01'), true);
  assert.equal(apply('2026-12-01'), false);
  assert.equal(inserts, 1);
  const migration = readFileSync('supabase/migrations/202612010002_household_contributions_and_recurring.sql', 'utf8');
  assert.match(migration, /last_applied_period = p_period_start/i);
  assert.match(migration, /for update/i);
  assert.match(migration, /if item\.last_applied_period = p_period_start then/i);
});

test('el período de gastos fijos acepta parámetros de URL numéricos', () => {
  assert.deepEqual(S.recurringPeriod.parse({ year: '2026', month: '11' }), { year: 2026, month: 11 });
});
