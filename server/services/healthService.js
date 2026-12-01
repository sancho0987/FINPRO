'use strict';

const { getDb } = require('../db');
const { publicClient } = require('../supabase/client');
const { logger, requestLogContext } = require('../utils/logger');

async function checkSQLite() {
  getDb().prepare('SELECT 1 AS ok').get();
}

async function checkSupabase(client = publicClient()) {
  const result = await client.from('profiles').select('id').limit(0);
  // PostgreSQL can report that the anonymous role has no access to profiles.
  if (result.error && result.error.code !== '42501') throw result.error;
}

const makeHealthHandler =
  ({ database, check }) =>
  async (req, res) => {
    try {
      await check();
      res.json({ ok: true, name: 'finpro', database, time: new Date().toISOString() });
    } catch (err) {
      logger.error({ err, ...requestLogContext(req), database }, 'Health check database dependency failed');
      res.status(503).json({ ok: false, name: 'finpro', database, error: 'DATABASE_UNAVAILABLE' });
    }
  };

module.exports = { checkSQLite, checkSupabase, makeHealthHandler };
