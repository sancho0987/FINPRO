'use strict';

const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  {
    ignores: [
      'node_modules/**',
      'client/dist/**',
      'test-results/**',
      'playwright-report/**',
      'data/**',
      'legacy/**',
      'FINPRO.html',
    ],
  },
  js.configs.recommended,
  {
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['server/**/*.js', 'tests/**/*.js', 'supabase/verification/*.cjs', 'eslint.config.js', 'playwright.config.js'],
    languageOptions: { globals: globals.node },
    rules: { 'no-console': 'off' },
  },
  {
    files: ['supabase/verification/run_households_browser_local.cjs'],
    languageOptions: { globals: { window: 'readonly', document: 'readonly', getComputedStyle: 'readonly', MouseEvent: 'readonly' } },
  },
  {
    files: ['client/src/legacy/**/*.{js,mjs}', 'client/public/**/*.js'],
    languageOptions: { globals: { ...globals.browser, Chart: 'readonly' } },
  },
];
