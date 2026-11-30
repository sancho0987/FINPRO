'use strict';
const config = require('./config');
const { createApp } = require('./app');
const { closeDb } = require('./db');
const sessions = require('./models/sessions');
const { logger } = require('./utils/logger');

const app = createApp();
const server = app.listen(config.port, () => {
  logger.info({ url: config.appUrl, environment: config.nodeEnv, database: config.useSupabase ? 'supabase' : 'sqlite' }, 'FINPRO started');
  if (!config.smtp.enabled && !config.useSupabase) logger.warn('SMTP is not configured; reset links are logged locally.');
});

const purge = config.useSupabase ? null : setInterval(() => sessions.purgeExpired(), 60 * 60 * 1000);
if (purge) purge.unref();

function shutdown() {
  server.close(() => {
    if (!config.useSupabase) closeDb();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception');
  shutdown();
});
process.on('unhandledRejection', (err) => {
  logger.fatal({ err }, 'Unhandled rejection');
  shutdown();
});
