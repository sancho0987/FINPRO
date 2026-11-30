'use strict';

const fs = require('node:fs');
const path = require('node:path');

const databasePath = path.join(__dirname, '..', '..', 'data', 'e2e.db');
for (const suffix of ['', '-wal', '-shm']) {
  const target = databasePath + suffix;
  if (fs.existsSync(target)) fs.unlinkSync(target);
}

// La SPA construida se sirve durante las pruebas de navegador. No usamos NODE_ENV=test
// porque ese modo omite intencionalmente los archivos estáticos del cliente.
process.env.NODE_ENV = 'development';
process.env.DATABASE_PATH = databasePath;
process.env.BCRYPT_ROUNDS = '4';
process.env.PORT = '4173';
// Evita que las credenciales locales de .env conecten la suite a Supabase.
process.env.SUPABASE_URL = '';
process.env.SUPABASE_ANON_KEY = '';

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
