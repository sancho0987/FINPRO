'use strict';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

const callback = readFileSync('client/public/oauth-callback.js', 'utf8');
const page = readFileSync('client/public/oauth-callback.html', 'utf8');
const authPage = readFileSync('client/src/components/AuthPage.tsx', 'utf8');

test('OAuth callback exchanges fragment tokens with the CSRF-protected endpoint and clears history', () => {
  assert.match(page, /<script src="\/oauth-callback\.js" defer><\/script>/);
  assert.match(callback, /new URLSearchParams\(window\.location\.hash\.slice\(1\)\)/);
  assert.match(callback, /window\.history\.replaceState/);
  assert.match(callback, /\/api\/auth\/oauth\/google\/complete/);
  assert.match(callback, /'X-Requested-With': 'FINPRO'/);
  assert.match(callback, /credentials: 'same-origin'/);
  assert.match(callback, /window\.location\.replace/);
  assert.match(callback, /data\?\.error\?\.message/);
  assert.match(callback, /safeCode/);
  assert.doesNotMatch(callback, /localStorage|sessionStorage/);
});

test('React only exposes Google login when the public configuration enables it', () => {
  assert.match(authPage, /api\s*\.\s*get<PublicConfig>\('\/api\/public-config'/);
  assert.match(authPage, /googleLoginEnabled === true/);
  assert.match(authPage, /Continuar con Google/);
  assert.match(authPage, /oauth-separator/);
  assert.match(authPage, /\/api\/auth\/oauth\/google\?next=/);
});
