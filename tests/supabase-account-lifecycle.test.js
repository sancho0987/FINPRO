'use strict';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const config = require('../server/config');
const { register, resendConfirmation, completeEmailConfirmation, beginRecoverySession, finishRecovery, RECOVERY_COOKIE } = require('../server/supabase/auth');

function response() {
  return {
    cookies: [],
    cleared: [],
    cookie(name, value, options) {
      this.cookies.push({ name, value, options });
      return this;
    },
    clearCookie(name, options) {
      this.cleared.push({ name, options });
      return this;
    },
    status() {
      return this;
    },
    json(value) {
      this.body = value;
      return this;
    },
  };
}

test('registro y reenvío usan el callback seguro de confirmación', async (t) => {
  const original = { fetch: globalThis.fetch, url: config.supabaseUrl, appUrl: config.appUrl, allowRegistration: config.allowRegistration };
  const requests = [];
  t.after(() => {
    globalThis.fetch = original.fetch;
    config.supabaseUrl = original.url;
    config.appUrl = original.appUrl;
    config.allowRegistration = original.allowRegistration;
  });
  config.supabaseUrl = 'https://project.supabase.co';
  config.appUrl = 'https://finpro.example';
  config.allowRegistration = true;
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    return { ok: true, status: 200, json: async () => ({ user: { id: 'user-1', email: 'ana@example.test', user_metadata: {} } }) };
  };

  await register({ valid: { body: { name: 'Ana', email: 'ana@example.test', password: 'Clave1234' } } }, response());
  await resendConfirmation({ valid: { body: { email: 'ana@example.test' } } }, response());

  assert.match(requests[0].url, /auth-callback\.html%3Ftype%3Dsignup/);
  assert.match(requests[1].url, /\/auth\/v1\/resend\?redirect_to=https%3A%2F%2Ffinpro\.example%2Fauth-callback\.html%3Ftype%3Dsignup$/);
  assert.deepEqual(JSON.parse(requests[1].options.body), { email: 'ana@example.test', type: 'signup' });
});

test('los callbacks intercambian los fragmentos por cookies HTTP-only y eliminan la sesión de recuperación al finalizar', async (t) => {
  const original = { fetch: globalThis.fetch, url: config.supabaseUrl };
  t.after(() => {
    globalThis.fetch = original.fetch;
    config.supabaseUrl = original.url;
  });
  config.supabaseUrl = 'https://project.supabase.co';
  globalThis.fetch = async (_url, options) => {
    if (options.method === 'GET') return { ok: true, status: 200, json: async () => ({ id: 'user-1', email_confirmed_at: '2026-01-01T00:00:00Z' }) };
    return { ok: true, status: 200, json: async () => ({ id: 'user-1' }) };
  };

  const confirmation = response();
  await completeEmailConfirmation({ valid: { body: { accessToken: 'a'.repeat(30), refreshToken: 'r'.repeat(8) } } }, confirmation);
  assert.deepEqual(confirmation.body, { ok: true, next: '/dashboard' });
  assert.ok(confirmation.cookies.some((entry) => entry.name === 'finpro_sb_at' && entry.options.httpOnly));

  const recovery = response();
  await beginRecoverySession({ valid: { body: { accessToken: 'a'.repeat(30), refreshToken: 'r'.repeat(8) } } }, recovery);
  assert.equal(recovery.body.next, '/reset?recovery=1');
  assert.deepEqual(
    recovery.cookies.map((entry) => entry.name),
    [RECOVERY_COOKIE]
  );

  const finish = response();
  await finishRecovery({ cookies: { [RECOVERY_COOKIE]: 'a'.repeat(30) }, valid: { body: { password: 'ClaveNueva123' } } }, finish);
  assert.equal(finish.body.ok, true);
  assert.ok(finish.cleared.some((entry) => entry.name === RECOVERY_COOKIE));
  assert.ok(finish.cleared.some((entry) => entry.name === 'finpro_sb_at'));
});

test('el callback de correo limpia el fragmento y no almacena tokens en el navegador', () => {
  const callback = readFileSync('client/public/auth-callback.js', 'utf8');
  const page = readFileSync('client/public/auth-callback.html', 'utf8');
  assert.match(page, /<script src="\/auth-callback\.js" defer><\/script>/);
  assert.match(callback, /window\.history\.replaceState/);
  assert.match(callback, /\/api\/auth\/confirm-email\/complete/);
  assert.match(callback, /\/api\/auth\/recovery\/complete/);
  assert.match(callback, /'X-Requested-With': 'FINPRO'/);
  assert.doesNotMatch(callback, /localStorage|sessionStorage/);
});
