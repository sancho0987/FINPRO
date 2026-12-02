'use strict';

process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = ':memory:';
process.env.BCRYPT_ROUNDS = '4';
process.env.PORT = '4173';
process.env.RATE_LIMIT_REDIS_URL = ' '; 

const { createApp } = require('../../server/app');
const auth = require('../../server/services/authService');

async function start() {
  const app = createApp();
  await auth.register(
    { name: 'Administración E2E', email: 'admin.e2e@example.test', password: 'Clave1234' },
    { ip: '127.0.0.1', userAgent: 'Playwright' },
    'admin'
  );
  app.listen(Number(process.env.PORT), '127.0.0.1');
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
