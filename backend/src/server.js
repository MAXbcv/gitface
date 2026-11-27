'use strict';

const { buildApp } = require('./app');
const { config, assertProductionConfig } = require('./config');
const { initDb, closeDb, getDbKind, getDriverName } = require('./db/db');
const { ensureDefaultProvider } = require('./services/ai');
const { processPending } = require('./services/publisher');
const { createLogger } = require('./utils/logger');

const log = createLogger('server');

async function start() {
  assertProductionConfig();

  await initDb();
  log.info('Base de données initialisée', {
    kind: getDbKind(),
    driver: getDriverName(),
    url: getDbKind() === 'postgres' ? '(postgres)' : config.databaseUrl,
  });

  const provider = await ensureDefaultProvider();
  if (provider) {
    log.info('Fournisseur IA actif', { nom: provider.nom, modele: provider.modele, type: provider.type });
  } else {
    log.warn('Aucun fournisseur IA configuré : les descriptions utiliseront le gabarit (template).');
  }

  const app = buildApp();
  const server = app.listen(config.port, () => {
    log.info(`Serveur démarré sur le port ${config.port}`, {
      env: config.env,
      webhook: `http://localhost:${config.port}/api/webhook`,
      health: `http://localhost:${config.port}/api/health`,
    });
  });

  // Reprise des publications en attente (ex. après redémarrage).
  const intervalMs = Math.max(Number(process.env.PENDING_SWEEP_MS) || 60000, 10000);
  const sweeper = setInterval(() => {
    processPending().catch((err) => log.error('Balayage des posts en attente échoué', { error: err.message }));
  }, intervalMs);
  if (sweeper.unref) sweeper.unref();

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info('Arrêt demandé', { signal });
    clearInterval(sweeper);
    server.close(async () => {
      await closeDb();
      log.info('Arrêt terminé');
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    log.error('Promesse rejetée non gérée', { reason: reason instanceof Error ? reason.message : String(reason) });
  });

  return server;
}

if (require.main === module) {
  start().catch((err) => {
    log.error('Échec du démarrage', { error: err.message, stack: err.stack });
    process.exit(1);
  });
}

module.exports = { start };
