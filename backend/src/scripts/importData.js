'use strict';

/**
 * Importe un fichier JSON produit par db:export dans la base ciblée.
 * Permet une migration sans perte SQLite <-> PostgreSQL.
 *
 * Usage :
 *   npm run db:import -- --in backup.json --truncate
 *   DATABASE_URL=postgres://... npm run db:import -- --in backup.json --truncate
 */
const fs = require('fs');
const path = require('path');
const { initDb, closeDb, getDb, getDbKind, getDriverName } = require('../db/db');
const { createLogger } = require('../utils/logger');

const log = createLogger('db:import');

const TABLES = ['settings', 'repos', 'posts', 'devices', 'deliveries', 'ai_providers', 'audit_log'];
const DELETE_ORDER = [...TABLES].reverse();

function parseArgs(argv) {
  const args = { in: 'backup.json', truncate: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--in' || argv[i] === '-i') args.in = argv[i + 1];
    else if (argv[i].startsWith('--in=')) args.in = argv[i].slice('--in='.length);
    else if (argv[i] === '--truncate') args.truncate = true;
  }
  return args;
}

async function resetSequences(db) {
  if (db.kind !== 'postgres') return;
  for (const table of ['repos', 'posts', 'devices', 'ai_providers', 'audit_log']) {
    try {
      // eslint-disable-next-line no-await-in-loop
      await db.exec(
        `SELECT setval(pg_get_serial_sequence('${table}', 'id'),
          COALESCE((SELECT MAX(id) FROM ${table}), 1),
          (SELECT COUNT(*) > 0 FROM ${table}))`
      );
    } catch (err) {
      log.warn(`Réinitialisation de séquence ignorée pour ${table}`, { error: err.message });
    }
  }
}

async function main() {
  const { in: input, truncate } = parseArgs(process.argv.slice(2));
  const source = path.resolve(process.cwd(), input);
  if (!fs.existsSync(source)) throw new Error(`Fichier introuvable : ${source}`);

  const payload = JSON.parse(fs.readFileSync(source, 'utf8'));
  if (payload.format !== 'gh-fb-autopublisher-export') {
    throw new Error('Format de fichier non reconnu (attendu : gh-fb-autopublisher-export).');
  }

  await initDb();
  const db = getDb();
  log.info('Base cible', { kind: getDbKind(), driver: getDriverName() });

  if (truncate) {
    for (const table of DELETE_ORDER) {
      // eslint-disable-next-line no-await-in-loop
      await db.exec(`DELETE FROM ${table}`);
    }
    log.info('Tables vidées avant import');
  }

  const counts = {};
  for (const table of TABLES) {
    const rows = payload.tables?.[table] || [];
    counts[table] = 0;
    for (const row of rows) {
      const columns = Object.keys(row);
      if (!columns.length) continue;
      const placeholders = columns.map(() => '?').join(', ');
      const values = columns.map((c) => row[c]);
      // eslint-disable-next-line no-await-in-loop
      await db
        .prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders})`)
        .run(...values);
      counts[table] += 1;
    }
    log.info(`Table importée : ${table}`, { rows: counts[table] });
  }

  await resetSequences(db);
  log.info('Import terminé', { counts });
  await closeDb();
}

main().catch(async (err) => {
  log.error('Import échoué', { error: err.message, stack: err.stack });
  await closeDb().catch(() => {});
  process.exit(1);
});
