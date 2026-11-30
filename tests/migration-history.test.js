'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const migrationDir = path.join(__dirname, '..', 'supabase', 'migrations');

test('el historial de migraciones Supabase tiene versiones únicas y ordenadas', () => {
  const files = fs
    .readdirSync(migrationDir)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const versions = files.map((file) => {
    const match = /^(\d{12})_[a-z0-9_]+\.sql$/i.exec(file);
    assert.ok(match, `Nombre de migración inválido: ${file}`);
    return match[1];
  });

  assert.equal(new Set(versions).size, versions.length, 'Hay versiones de migración duplicadas.');
  assert.deepEqual(files.slice(-5), [
    '202611260001_add_monthly_budget.sql',
    '202611260002_transaction_page_rpc.sql',
    '202611260003_family_avatars.sql',
    '202611260004_audit_logs.sql',
    '202611300001_resilient_household_onboarding.sql',
  ]);
});
