'use strict';

const pino = require('pino');

const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  base: { service: 'finpro' },
  redact: ['req.headers.authorization', 'req.headers.cookie', 'password', 'token', '*.password', '*.token'],
});

const requestLogContext = (req) => ({
  requestId: req.id,
  method: req.method,
  path: req.originalUrl?.split('?')[0],
  remoteAddress: req.ip,
});

module.exports = { logger, requestLogContext };
