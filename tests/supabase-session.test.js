'use strict';
const assert = require('node:assert/strict');
const { test, mock } = require('node:test');
const client = require('../server/supabase/client');
let provider;
mock.method(client, 'createSupabase', () => ({ auth: provider }));
const { loadSupabaseSession, ACCESS_COOKIE, REFRESH_COOKIE } = require('../server/supabase/session');

const request = { cookies: { [ACCESS_COOKIE]: 'synthetic-access', [REFRESH_COOKIE]: 'synthetic-refresh' } };

test('fallo transitorio al verificar la sesión conserva ambas cookies', async () => {
  provider = {
    getUser: async () => ({ error: { status: 503 } }),
    refreshSession: async () => assert.fail('La caída de Auth no debe rotar la sesión'),
  };
  await assert.rejects(loadSupabaseSession(request, { clearCookie: () => assert.fail('Se borró una cookie') }),
    { status: 503, code: 'SESSION_PROVIDER_UNAVAILABLE' });
});

test('fallo transitorio al renovar la sesión se puede reintentar', async () => {
  provider = {
    getUser: async () => ({ error: { status: 401 } }),
    refreshSession: async () => ({ error: { status: 429 } }),
  };
  await assert.rejects(loadSupabaseSession(request, { clearCookie: () => assert.fail('Se borró una cookie') }),
    { status: 503, code: 'SESSION_PROVIDER_UNAVAILABLE' });
});

test('renovación inválida elimina ambas cookies', async () => {
  provider = {
    getUser: async () => ({ error: { status: 401 } }),
    refreshSession: async () => ({ error: { status: 400, code: 'refresh_token_not_found' } }),
  };
  const cleared = [];
  assert.equal(await loadSupabaseSession(request, { clearCookie: (name) => cleared.push(name) }), null);
  assert.deepEqual(cleared, [ACCESS_COOKIE, REFRESH_COOKIE]);
});
