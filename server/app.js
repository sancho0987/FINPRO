'use strict';
const path = require('path');
const fs = require('fs');
const express = require('express');
const cookieParser = require('cookie-parser');
const config = require('./config');
const { getDb } = require('./db');
const { helmetMw, csrfGuard, apiLimiter } = require('./middleware/security');
const { pageAuth, redirectIfLoggedIn } = require('./middleware/auth');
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
  const clientDir = path.join(config.root, 'client', 'dist');
  const clientIndex = path.join(clientDir, 'index.html');
  // Fuera de pruebas, un build presente siempre es la SPA activa. Esto hace que
  // `npm run build && npm start` funcione también cuando NODE_ENV no fue definido.
  const hasClientBuild = !config.isTest && fs.existsSync(clientIndex);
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

  // ── Páginas ──
  app.get('/', (req, res) => res.redirect('/app'));
  app.get('/app', pageAuth(), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(hasClientBuild ? clientIndex : path.join(config.publicDir, 'app.html'));
  });
  app.get('/login', redirectIfLoggedIn, (req, res) => res.sendFile(hasClientBuild ? clientIndex : path.join(config.publicDir, 'login.html')));
  app.get('/register', redirectIfLoggedIn, (req, res) => res.sendFile(hasClientBuild ? clientIndex : path.join(config.publicDir, 'register.html')));
  app.get('/forgot', (req, res) => res.sendFile(hasClientBuild ? clientIndex : path.join(config.publicDir, 'forgot.html')));
  app.get('/reset', (req, res) => res.sendFile(hasClientBuild ? clientIndex : path.join(config.publicDir, 'reset.html')));
  // Compatibilidad con enlaces históricos: cuando React está construido, las
  // rutas .html también entregan la SPA, evitando dos interfaces distintas.
  app.get('/login.html', redirectIfLoggedIn, (req, res) => res.sendFile(hasClientBuild ? clientIndex : path.join(config.publicDir, 'login.html')));
  app.get('/register.html', redirectIfLoggedIn, (req, res) => res.sendFile(hasClientBuild ? clientIndex : path.join(config.publicDir, 'register.html')));
  app.get('/forgot.html', (req, res) => res.sendFile(hasClientBuild ? clientIndex : path.join(config.publicDir, 'forgot.html')));
  app.get('/reset.html', (req, res) => res.sendFile(hasClientBuild ? clientIndex : path.join(config.publicDir, 'reset.html')));

  if (hasClientBuild) app.use(express.static(clientDir, { index: false, maxAge: '1h' }));
  if (fs.existsSync(config.publicDir)) {
    app.use(express.static(config.publicDir, { index: false, maxAge: config.isProd ? '1h' : 0, extensions: ['html'] }));
  }

  // El fallback se limita a navegación HTML: los estáticos y la API conservan sus 404.
  if (hasClientBuild) {
    app.get(/.*/, (req, res, next) => {
      if (!req.accepts('html') || path.extname(req.path)) return next();
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(clientIndex);
    });
  }

  app.use((_req, res) => res.status(404).type('text').send('No encontrado.'));
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
