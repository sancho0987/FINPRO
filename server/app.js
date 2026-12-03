'use strict';
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const config = require('./config');
const { getDb } = require('./db');
const { helmetMw, csrfGuard, apiLimiter } = require('./middleware/security');
const { pageAuth } = require('./middleware/auth');
const { notFoundApi, errorHandler } = require('./middleware/errors');
const { requestContext } = require('./middleware/requestContext');
const sessions = require('./models/sessions');
const routes = require('./routes');

function createApp() {
  if (!config.useSupabase) {
    getDb(); // abre la base local y ejecuta migraciones pendientes
    sessions.purgeExpired();
  }

  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  app.use(helmetMw());
  app.use(express.json({ limit: '50kb' }));
  app.use(cookieParser());
  app.use(requestContext);

  // ── API ──
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', apiLimiter, csrfGuard, config.useSupabase ? require('./routes/supabase') : routes, notFoundApi);

  // ── Librerías del frontend servidas localmente (sin CDN) ──
  const nm = path.join(config.root, 'node_modules');
  app.use('/vendor/chart', express.static(path.join(nm, 'chart.js', 'dist'), { index: false, maxAge: '7d' }));
  app.use('/vendor/fonts/sora', express.static(path.join(nm, '@fontsource', 'sora'), { index: false, maxAge: '30d' }));
  app.use('/vendor/fonts/dm-mono', express.static(path.join(nm, '@fontsource', 'dm-mono'), { index: false, maxAge: '30d' }));

  // ── Cliente React ──
  // Vite writes the only browser application to client/dist. Static OAuth is
  // kept as a small token-safe handoff page inside client/public.
  const clientIndex = path.join(config.clientDistDir, 'index.html');
  app.get('/', (_req, res) => res.redirect('/dashboard'));
  app.get('/app', pageAuth(), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(clientIndex);
  });
  for (const [legacy, canonical] of [['/login.html', '/login'], ['/register.html', '/register'], ['/forgot.html', '/forgot'], ['/reset.html', '/reset']]) {
    app.get(legacy, (req, res) => {
      const queryStart = req.originalUrl.indexOf('?');
      res.redirect(308, canonical + (queryStart < 0 ? '' : req.originalUrl.slice(queryStart)));
    });
  }
  app.get('/oauth-callback.html', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.sendFile(path.join(config.clientDistDir, 'oauth-callback.html'));
  });
  // Se usa desde los correos de Auth, que se abren fuera del origen de FINPRO.
  // Limitamos la excepción de CORP a este único recurso público de marca.
  app.get('/finpro-logo.png', (_req, res, next) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.sendFile(path.join(config.clientDistDir, 'finpro-logo.png'), (error) => {
      if (error) next(error);
    });
  });

  app.use(express.static(config.clientDistDir, { index: false, maxAge: config.isProd ? '1h' : 0 }));
  app.use((req, res, next) => {
    if (!['GET', 'HEAD'].includes(req.method)) return next();
    res.setHeader('Cache-Control', 'no-store');
    return res.sendFile(clientIndex);
  });
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
