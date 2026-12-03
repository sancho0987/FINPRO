'use strict';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

test('Render builds the React artifact that contains the OAuth callback', () => {
  const blueprint = readFileSync('render.yaml', 'utf8');
  assert.match(blueprint, /buildCommand:\s*["']?npm ci --include=dev && npm --prefix client ci --include=dev && npm run build["']?/);
  assert.match(blueprint, /key:\s*GOOGLE_LOGIN_ENABLED[\s\S]*sync:\s*false/);
});
