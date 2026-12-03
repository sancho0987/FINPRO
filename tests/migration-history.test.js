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
  for (const file of [
    '202611260001_family_avatars.sql',
    '202611260002_transaction_page_rpc.sql',
    '202611260004_audit_logs.sql',
    '202611270001_shared_households.sql',
    '202611270002_personal_movements.sql',
    '202611270003_add_monthly_budget.sql',
    '202611300001_resilient_household_onboarding.sql',
    '202611300002_personal_finance.sql',
    '202611300003_household_assignment_members.sql',
    '202612010001_flexible_household_invitations.sql',
    '202612010002_household_contributions_and_recurring.sql',
    '202612010004_personal_debts_and_payment_methods.sql',
    '202612010005_debt_payment_schedules.sql',
    '202612010006_monthly_debt_payment_days.sql',
    '202612010007_payment_schedules_by_method.sql',
    '202612010008_debt_installments.sql',
    '202612020002_atomic_debt_writes.sql',
    '202612020003_consistent_debt_payments.sql',
    '202612020004_recurring_application_history.sql',
    '202612020005_household_rejoin.sql',
  ]) {
    assert.ok(files.includes(file), `Falta la migración ${file}`);
  }
});
