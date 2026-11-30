'use strict';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

test('Vite keeps the local OAuth origin stable and proxies the API to Express', () => {
  const vite = readFileSync('client/vite.config.ts', 'utf8');
  assert.match(vite, /port:\s*5173/);
  assert.match(vite, /strictPort:\s*true/);
  assert.match(vite, /target:\s*'http:\/\/localhost:3000'/);
  assert.match(vite, /changeOrigin:\s*false/);
});

test('the sample local environment uses Vite as the OAuth callback origin', () => {
  const example = readFileSync('.env.example', 'utf8');
  assert.match(example, /^APP_URL=http:\/\/localhost:5173$/m);
});
