'use strict';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const config = require('../server/config');
const { beginGoogle, completeGoogle, decodeOAuthState, GOOGLE_OAUTH_COOKIE, oauthAppUrl, safeNext } = require('../server/supabase/auth');

const makeResponse = () => ({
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
  redirect(url) {
    this.redirected = url;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

test('Google OAuth conserva un destino local y usa estado ligado a una cookie httpOnly', () => {
  const original = { enabled: config.googleLoginEnabled, url: config.supabaseUrl, appUrl: config.appUrl };
  try {
    config.googleLoginEnabled = true;
    config.supabaseUrl = 'https://project.supabase.co';
    config.appUrl = 'https://finpro.example';
    const res = makeResponse();
    beginGoogle({ query: { next: '/app#/gastos' } }, res);

    const stateCookie = res.cookies.find((entry) => entry.name === GOOGLE_OAUTH_COOKIE);
    const state = decodeOAuthState(stateCookie.value);
    const authorize = new URL(res.redirected);
    const callback = new URL(authorize.searchParams.get('redirect_to'));
    assert.equal(authorize.origin, 'https://project.supabase.co');
    assert.equal(authorize.searchParams.get('provider'), 'google');
    assert.equal(callback.origin, 'https://finpro.example');
    assert.equal(callback.pathname, '/oauth-callback.html');
    assert.equal(callback.searchParams.get('state'), state.state);
    assert.equal(state.next, '/app#/gastos');
    assert.equal(stateCookie.options.httpOnly, true);
    assert.equal(stateCookie.options.sameSite, 'lax');
  } finally {
    config.googleLoginEnabled = original.enabled;
    config.supabaseUrl = original.url;
    config.appUrl = original.appUrl;
  }
});

test('Google OAuth conserva el enlace de invitación relativo completo', () => {
  const target = '/familia?invite=ABCDEFGHJK';
  const original = { enabled: config.googleLoginEnabled, url: config.supabaseUrl, appUrl: config.appUrl };
  try {
    config.googleLoginEnabled = true;
    config.supabaseUrl = 'https://project.supabase.co';
    config.appUrl = 'https://finpro.example';
    const res = makeResponse();
    beginGoogle({ query: { next: target } }, res);
    const saved = decodeOAuthState(res.cookies.find((entry) => entry.name === GOOGLE_OAUTH_COOKIE).value);
    assert.equal(safeNext(target), target);
    assert.equal(saved?.next, target);
    assert.match(saved?.state || '', /^.{20,}$/);
  } finally {
    config.googleLoginEnabled = original.enabled;
    config.supabaseUrl = original.url;
    config.appUrl = original.appUrl;
  }
});

test('OAuth local follows the Vite host while production remains tied to APP_URL', () => {
  const original = { appUrl: config.appUrl, isProd: config.isProd };
  try {
    config.appUrl = 'http://localhost:3000';
    config.isProd = false;
    assert.equal(oauthAppUrl({ get: (name) => (name === 'host' ? 'localhost:5173' : undefined) }), 'http://localhost:5173');
    assert.equal(oauthAppUrl({ get: () => 'attacker.example' }), 'http://localhost:3000');
    config.isProd = true;
    assert.equal(oauthAppUrl({ get: () => 'localhost:5173' }), 'http://localhost:3000');
  } finally {
    config.appUrl = original.appUrl;
    config.isProd = original.isProd;
  }
});

test('Google OAuth rechaza destinos externos y completa solo si el estado coincide', async (t) => {
  const originalFetch = globalThis.fetch;
  const original = { url: config.supabaseUrl, enabled: config.googleLoginEnabled };
  t.after(() => {
    globalThis.fetch = originalFetch;
    config.googleLoginEnabled = original.enabled;
    config.supabaseUrl = original.url;
  });
  config.supabaseUrl = 'https://project.supabase.co';
  config.googleLoginEnabled = true;
  const cookie = Buffer.from(JSON.stringify({ state: 'a'.repeat(32), next: safeNext('https://attacker.example') })).toString('base64url');
  const res = makeResponse();
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ id: 'user-1', email: 'google@example.test' }) });

  await completeGoogle(
    { cookies: { [GOOGLE_OAUTH_COOKIE]: cookie }, valid: { body: { state: 'a'.repeat(32), accessToken: 'x'.repeat(30), refreshToken: 'y'.repeat(30) } } },
    res
  );
  assert.deepEqual(res.body, { ok: true, next: '/app' });
  assert.ok(res.cookies.some((entry) => entry.name === 'finpro_sb_at'));
  assert.ok(res.cookies.some((entry) => entry.name === 'finpro_sb_rt'));
  assert.deepEqual(
    res.cleared.map((entry) => entry.name),
    [GOOGLE_OAUTH_COOKIE]
  );
});

test('Google OAuth no acepta una respuesta cuando el estado no coincide', async (t) => {
  const wasEnabled = config.googleLoginEnabled;
  t.after(() => { config.googleLoginEnabled = wasEnabled; });
  config.googleLoginEnabled = true;
  const cookie = Buffer.from(JSON.stringify({ state: 'a'.repeat(32), next: '/app' })).toString('base64url');
  await assert.rejects(
    completeGoogle(
      { cookies: { [GOOGLE_OAUTH_COOKIE]: cookie }, valid: { body: { state: 'b'.repeat(32), accessToken: 'x'.repeat(30), refreshToken: 'y'.repeat(30) } } },
      makeResponse()
    ),
    (error) => error.status === 403 && /validar/.test(error.message)
  );
});

test('Google OAuth accepts opaque refresh tokens that are shorter than a JWT', () => {
  const router = readFileSync('server/routes/supabase.js', 'utf8');
  assert.match(router, /refreshToken:\s*z\.string\(\)\.min\(1\)\.max\(4096\)/);
  assert.doesNotMatch(router, /refreshToken:\s*z\.string\(\)\.min\(20\)/);
});
