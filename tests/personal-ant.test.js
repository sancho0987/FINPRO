'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { personalSummary, defaults } = require('../server/services/personalFinance');

test('el resumen personal cuenta solo gastos guardados como Gastos Hormiga', () => {
  const period = { from: '2026-12-01', to: '2026-12-31', year: 2026, month: 11 };
  const rows = [
    { type: 'gasto', amount_cents: 1000000, personal_category: 'Alimentación', date: '2026-12-02' },
    { type: 'gasto', amount_cents: 2000000, personal_category: 'Gastos Hormiga', date: '2026-12-02' },
    { type: 'ingreso', amount_cents: 500000, personal_category: 'Gastos Hormiga', date: '2026-12-02' },
  ];
  for (const antLimit of [0, 15000, 50000]) {
    const summary = personalSummary(period, '2026-12-02', rows, { ...defaults, antLimit });
    assert.equal(summary.antTotal, 20000);
    assert.equal(summary.antCount, 1);
  }
});
