'use strict';

const { randomUUID } = require('node:crypto');

const validRequestId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value);

function requestContext(req, res, next) {
  req.id = validRequestId(req.get('x-request-id')) ? req.get('x-request-id') : randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
}

module.exports = { requestContext };
