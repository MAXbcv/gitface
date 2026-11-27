'use strict';

/**
 * Initialise la base de données et crée le fournisseur IA par défaut.
 * Usage : npm run seed
 */
const { initDb, closeDb, getDbKind, getDriverName } = require('./db');
const { ensureDefaultProvider, listProviders } = require('../services/ai');
const { createLogger } = require('../utils/logger');

const log = createLogger('seed');

async function main() {
  await initDb();
  log.info('Base initialisée', { kind: getDbKind(), driver: getDriverName() });

  const created = await ensureDefaultProvider();
  if (created) log.info('Fournisseur IA par défaut créé', { nom: created.nom, modele: created.modele });

  const providers = await listProviders();
  log.info('Fournisseurs IA configurés', { total: providers.length });

  await closeDb();
}

main().catch(async (err) => {
  log.error('Seed échoué', { error: err.message, stack: err.stack });
  await closeDb().catch(() => {});
  process.exit(1);
});
