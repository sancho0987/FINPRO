'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { request, app } = require('./helpers');
const { checkSupabase, makeHealthHandler } = require('../server/services/healthService');

test('health verifica la base SQLite y devuelve un identificador de petición', async () => {
  const res = await request(app).get('/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.database, 'sqlite');
  assert.ok(res.headers['x-request-id']);
});

test('health devuelve 503 cuando su dependencia de base de datos falla', async () => {
  const server = express();
  server.get('/health', makeHealthHandler({ database: 'supabase', check: async () => Promise.reject(new Error('offline')) }));
  const res = await request(server).get('/health');
  assert.equal(res.status, 503);
  assert.equal(res.body.error, 'DATABASE_UNAVAILABLE');
  assert.equal(res.body.database, 'supabase');
});

test('la comprobación de Supabase propaga fallos de la consulta ligera', async () => {
  const client = {
    from: () => ({
      select: () => ({ limit: async () => ({ error: new Error('database unavailable') }) }),
    }),
  };
  await assert.rejects(() => checkSupabase(client), /database unavailable/);
});
