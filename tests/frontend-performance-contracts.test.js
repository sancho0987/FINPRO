'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

const source = (file) => readFileSync(file, 'utf8');

test('el cliente HTTP conserva AbortError y transmite AbortSignal a fetch', () => {
  const api = source('client/src/api.ts');
  assert.match(api, /signal\?: AbortSignal/);
  assert.match(api, /signal: options\.signal/);
  assert.match(api, /\.name === 'AbortError'/);
});

test('el hook React cancela la carga anterior y anuncia el estado de carga', () => {
  const hook = source('client/src/hooks/useApi.ts');
  assert.match(hook, /new AbortController\(\)/);
  assert.match(hook, /load\(controller\.signal\)/);
  assert.match(hook, /return \(\) => controller\.abort\(\)/);
  assert.match(hook, /controller\.signal\.aborted/);
  assert.match(source('client/src/pages/DashboardPage.tsx'), /role="status"/);
});

test('las páginas de datos React reciben la señal de cancelación y el backend conserva CATEGORY_IN_USE', () => {
  for (const file of [
    'client/src/pages/DashboardPage.tsx',
    'client/src/pages/TransactionsPage.tsx',
    'client/src/pages/FamilyPage.tsx',
    'client/src/pages/ReportsPage.tsx',
    'client/src/pages/UsersPage.tsx',
  ]) {
    assert.match(source(file), /\(signal\)\s*=>/);
    assert.match(source(file), /\{ signal \}/);
  }
  assert.match(source('server/supabase/api.js'), /new AppError\(409, 'CATEGORY_IN_USE'/);
});
