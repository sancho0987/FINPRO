'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { newUser, newAdmin, categoryId } = require('./helpers');
const auditLogs = require('../server/models/auditLogs');

test('audita cambios de configuración y eliminaciones de movimientos', async () => {
  const user = await newUser();
  await user.a.put('/api/settings').send({ householdName: 'Casa auditada', currency: 'COP', cutoffDay: 1, alertPct: 80, antLimit: 0, monthlyBudget: 500000 });
  const categoryIdValue = await categoryId(user.a);
  const created = await user.a.post('/api/transactions').send({
    type: 'gasto',
    amount: 1000,
    description: 'Movimiento auditado',
    note: '',
    date: '2026-11-28',
    categoryId: categoryIdValue,
  });
  assert.equal(created.status, 201);
  assert.equal((await user.a.delete(`/api/transactions/${created.body.transaction.id}`)).status, 200);

  const events = auditLogs.listByUser(user.user.id);
  assert.ok(events.some((event) => event.action === 'settings.update' && event.targetType === 'settings'));
  assert.ok(events.some((event) => event.action === 'transaction.delete' && event.targetId === String(created.body.transaction.id)));
});

test('audita los cambios de rol efectuados por un administrador', async () => {
  const admin = await newAdmin();
  const user = await newUser();
  const res = await admin.a.patch(`/api/admin/users/${user.user.id}`).send({ role: 'admin' });
  assert.equal(res.status, 200);
  const event = auditLogs.listByUser(admin.user.id).find((item) => item.action === 'admin.user.role.update' && item.targetId === String(user.user.id));
  assert.ok(event);
  assert.equal(event.targetType, 'user');
});

test('la migración de auditoría Supabase habilita RLS y escribe por RPC controlada', () => {
  const migration = fs.readFileSync('supabase/migrations/202611260004_audit_logs.sql', 'utf8');
  assert.match(migration, /alter table public\.audit_logs enable row level security/i);
  assert.match(migration, /create or replace function public\.record_audit_event/i);
  assert.match(migration, /grant execute on function public\.record_audit_event/i);
});
