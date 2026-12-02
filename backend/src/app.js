'use strict';

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');

const { config } = require('./config');
const { requireApiSecret } = require('./middleware/auth');
const { notFound, errorHandler } = require('./middleware/errors');
const { createLogger } = require('./utils/logger');

const webhookRouter = require('./routes/webhook');
const healthRouter = require('./routes/health');
const postsRouter = require('./routes/posts');
const settingsRouter = require('./routes/settings');
const reposRouter = require('./routes/repos');
const devicesRouter = require('./routes/devices');
const aiProvidersRouter = require('./routes/aiProviders');

const log = createLogger('app');

function buildApp() {
  const app = express();

  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  app.use(helmet({ crossOriginResourcePolicy: false }));

  const origins = config.corsOrigins.includes('*') ? true : config.corsOrigins;
  app.use(
    cors({
      origin: origins,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Hub-Signature-256', 'X-File-Name'],
    })
  );

  if (config.env !== 'test') {
    app.use(
      morgan(config.env === 'production' ? 'combined' : 'dev', {
        skip: (req) => req.path === '/health',
      })
    );
  }

  // --- Webhook GitHub -----------------------------------------------------
  // Monté AVANT express.json() : il a besoin du corps brut pour vérifier la
  // signature HMAC SHA-256. Il applique lui-même express.raw().
  app.use('/api/webhook', webhookRouter);
  app.use('/webhook', webhookRouter);

  // --- Parsers JSON pour le reste de l'API --------------------------------
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false }));

  // --- Santé (public, sans authentification) ------------------------------
  app.use('/api/health', healthRouter);
  app.use('/health', healthRouter);

  // --- API mobile protégée par Bearer APP_API_SECRET ----------------------
  const api = express.Router();
  api.use(requireApiSecret);
  api.use('/posts', postsRouter);
  api.use('/settings', settingsRouter);
  api.use('/repos', reposRouter);
  api.use('/devices', devicesRouter);
  api.use('/ai-providers', aiProvidersRouter);

  app.use('/api', api);
  // Alias sans préfixe /api pour faciliter les tests et les intégrations.
  app.use('/posts', requireApiSecret, postsRouter);
  app.use('/settings', requireApiSecret, settingsRouter);
  app.use('/repos', requireApiSecret, reposRouter);
  app.use('/devices', requireApiSecret, devicesRouter);
  app.use('/ai-providers', requireApiSecret, aiProvidersRouter);

  app.get('/', (req, res) => {
    res.json({
      name: 'GitHub → Facebook AutoPublisher',
      version: require('../package.json').version,
      docs: '/api/health',
      endpoints: {
        health: '/api/health',
        webhook: '/api/webhook',
        posts: '/api/posts',
        settings: '/api/settings',
        repos: '/api/repos',
        devices: '/api/devices',
        ai_providers: '/api/ai-providers',
      },
    });
  });

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

module.exports = { buildApp };
