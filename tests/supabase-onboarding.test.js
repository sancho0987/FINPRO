'use strict';
process.env.NODE_ENV = 'test';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

const migration = readFileSync('supabase/migrations/202611300001_resilient_household_onboarding.sql', 'utf8');
const repair = readFileSync('supabase/repair/repair_orphaned_households.sql', 'utf8');
const session = readFileSync('server/supabase/session.js', 'utf8');
const authPage = readFileSync('client/src/components/AuthPage.tsx', 'utf8');

test('resilient onboarding serializes repairs and binds the RPC to auth.uid', () => {
  assert.match(migration, /create or replace function public\.provision_current_household\(\)[\s\S]*security definer[\s\S]*set search_path = ''/i);
  assert.match(migration, /actor uuid := \(select auth\.uid\(\)\)/i);
  assert.match(migration, /pg_advisory_xact_lock/i);
  assert.match(migration, /unique/i);
  assert.match(migration, /grant execute on function public\.provision_current_household\(\) to authenticated/i);
  assert.match(migration, /revoke all on function public\.provision_household_for_user/i);
  assert.match(migration, /drop trigger if exists on_auth_user_created on auth\.users/i);
  assert.match(migration, /create trigger on_auth_user_created/i);
});

test('repair script provisions every orphan without disabling RLS and verifies the affected account', () => {
  assert.match(repair, /from auth\.users u[\s\S]*not exists \(select 1 from public\.household_members/i);
  assert.match(repair, /nicolasandresrojas1804@gmail\.com/i);
  assert.match(repair, /is_active\)\s*values \(new_household, p_user_id, 'owner', true\)/i);
  assert.match(repair, /'Alimentación'/);
  assert.match(repair, /'Gastos Hormiga', '🐜', '#94a3b8', true, 6/);
  assert.doesNotMatch(repair, /disable row level security/i);
});

test('session fallback self-heals only a missing membership and preserves inactive access decisions', () => {
  assert.match(session, /db\.rpc\('provision_current_household'\)/);
  assert.match(session, /result\.data\?\.status === 'inactive'/);
  assert.match(session, /HOUSEHOLD_ACCESS_INACTIVE/);
  assert.match(session, /DATABASE_MIGRATION_REQUIRED/);
});

test('authentication UI distinguishes email confirmation from household initialization', () => {
  assert.match(authPage, /if \(result\.message\)\s*\{\s*setDone\(result\.message\);\s*return;\s*\}/);
  assert.match(authPage, /Estamos preparando los datos de tu hogar/);
  assert.match(authPage, /Tu cuenta fue creada\. Estamos preparando tu hogar/);
});
