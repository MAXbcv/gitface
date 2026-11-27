'use strict';

/**
 * Exporte toute la base vers un fichier JSON portable (SQLite -> Postgres, etc.).
 *
 * Usage :
 *   npm run db:export -- --out backup.json
 *   DATABASE_URL=./data/app.db npm run db:export -- --out backup.json
 */
const fs = require('fs');
const path = require('path');
const { initDb, closeDb, getDb, getDbKind, getDriverName } = require('../db/db');
const { createLogger } = require('../utils/logger');

const log = createLogger('db:export');

const TABLES = ['settings', 'repos', 'posts', 'devices', 'deliveries', 'ai_providers', 'audit_log'];

function parseArgs(argv) {
  const args = { out: 'backup.json' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out' || argv[i] === '-o') args.out = argv[i + 1];
    else if (argv[i].startsWith('--out=')) args.out = argv[i].slice('--out='.length);
  }
  return args;
}

async function main() {
  const { out } = parseArgs(process.argv.slice(2));
  await initDb();
  const db = getDb();

  const payload = {
    format: 'gh-fb-autopublisher-export',
    version: 1,
    exported_at: new Date().toISOString(),
    source: { kind: getDbKind(), driver: getDriverName() },
    tables: {},
  };

  for (const table of TABLES) {
    // eslint-disable-next-line no-await-in-loop
    const rows = await db.prepare(`SELECT * FROM ${table}`).all();
    payload.tables[table] = rows;
    log.info(`Table exportée : ${table}`, { rows: rows.length });
  }

  const target = path.resolve(process.cwd(), out);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(payload, null, 2));
  log.info('Export terminé', { file: target, tables: TABLES.length });

  await closeDb();
}

main().catch(async (err) => {
  log.error('Export échoué', { error: err.message, stack: err.stack });
  await closeDb().catch(() => {});
  process.exit(1);
});
