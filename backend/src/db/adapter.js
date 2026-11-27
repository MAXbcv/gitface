'use strict';

/**
 * Adaptateur de base de données unifié (SQLite / PostgreSQL).
 *
 * Le reste de l'application ne connaît qu'une seule API, volontairement
 * asynchrone pour fonctionner avec les deux moteurs :
 *
 *   const db = await openDatabase(url);
 *   await db.exec(sql);
 *   await db.prepare(sql).run(...params)  -> { changes, lastInsertRowid }
 *   await db.prepare(sql).get(...params)  -> ligne | null
 *   await db.prepare(sql).all(...params)  -> lignes[]
 *   await db.close()
 *
 * Le moteur est choisi automatiquement selon le préfixe de DATABASE_URL :
 *   - postgres:// ou postgresql://  -> driver `pg`
 *   - tout le reste (fichier .db, :memory:) -> SQLite
 *
 * SQLite utilise better-sqlite3 s'il est disponible, sinon le module natif
 * `node:sqlite` (Node >= 22.5). Les deux exposent la même API synchrone, que
 * l'on enveloppe dans des promesses.
 */

const { isPostgres } = require('../config');

// ---------------------------------------------------------------------------
// SQLite
// ---------------------------------------------------------------------------

function loadSqliteDriver() {
  try {
    // eslint-disable-next-line global-require, import/no-extraneous-dependencies
    const BetterSqlite3 = require('better-sqlite3');
    const probe = new BetterSqlite3(':memory:');
    probe.close();
    return { name: 'better-sqlite3', Database: BetterSqlite3 };
  } catch (err) {
    try {
      // eslint-disable-next-line global-require
      const { DatabaseSync } = require('node:sqlite');
      return { name: 'node:sqlite', Database: DatabaseSync };
    } catch (err2) {
      const error = new Error(
        'Aucun driver SQLite disponible. Installez better-sqlite3 (npm install better-sqlite3) ' +
          'ou utilisez Node.js >= 22.5 qui embarque node:sqlite.'
      );
      error.cause = err2;
      throw error;
    }
  }
}

function openSqlite(filename) {
  const driver = loadSqliteDriver();
  const raw = new driver.Database(filename);

  if (driver.name === 'better-sqlite3') {
    raw.pragma('journal_mode = WAL');
    raw.pragma('foreign_keys = ON');
    raw.pragma('busy_timeout = 5000');
  } else {
    raw.exec('PRAGMA journal_mode = WAL');
    raw.exec('PRAGMA foreign_keys = ON');
    raw.exec('PRAGMA busy_timeout = 5000');
  }

  function prepare(sql) {
    const stmt = raw.prepare(sql);
    return {
      async run(...params) {
        const info = stmt.run(...params);
        return {
          changes: Number(info.changes ?? 0),
          lastInsertRowid: info.lastInsertRowid ?? null,
        };
      },
      async get(...params) {
        return stmt.get(...params) ?? null;
      },
      async all(...params) {
        return stmt.all(...params);
      },
    };
  }

  return {
    kind: 'sqlite',
    driver: driver.name,
    prepare,
    async exec(sql) {
      raw.exec(sql);
    },
    async close() {
      raw.close();
    },
  };
}

// ---------------------------------------------------------------------------
// PostgreSQL
// ---------------------------------------------------------------------------

/** Convertit les placeholders `?` en `$1, $2…` (hors chaînes littérales). */
function toPgPlaceholders(sql) {
  let index = 0;
  let inSingle = false;
  let out = '';
  for (let i = 0; i < sql.length; i += 1) {
    const char = sql[i];
    if (char === "'") {
      if (inSingle && sql[i + 1] === "'") {
        out += "''";
        i += 1;
        continue;
      }
      inSingle = !inSingle;
      out += char;
      continue;
    }
    if (char === '?' && !inSingle) {
      index += 1;
      out += `$${index}`;
      continue;
    }
    out += char;
  }
  return out;
}

function openPostgres(url) {
  // eslint-disable-next-line global-require, import/no-extraneous-dependencies
  const { Pool } = require('pg');

  const needsSsl =
    /sslmode=require/i.test(url) ||
    process.env.DATABASE_SSL === 'true' ||
    process.env.PGSSLMODE === 'require';

  const pool = new Pool({
    connectionString: url,
    max: Number.parseInt(process.env.PG_POOL_MAX || '5', 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
  });

  function prepare(sql) {
    const isInsert = /^\s*insert\s/i.test(sql);
    const hasReturning = /\breturning\b/i.test(sql);
    let finalSql = toPgPlaceholders(sql);
    if (isInsert && !hasReturning) finalSql = `${finalSql} RETURNING *`;

    return {
      async run(...params) {
        const result = await pool.query(finalSql, params);
        const row = result.rows && result.rows[0];
        return {
          changes: Number(result.rowCount ?? 0),
          lastInsertRowid: row && row.id !== undefined ? row.id : null,
        };
      },
      async get(...params) {
        const result = await pool.query(finalSql, params);
        return result.rows[0] ?? null;
      },
      async all(...params) {
        const result = await pool.query(finalSql, params);
        return result.rows;
      },
    };
  }

  return {
    kind: 'postgres',
    driver: 'pg',
    prepare,
    async exec(sql) {
      await pool.query(sql);
    },
    async close() {
      await pool.end();
    },
  };
}

// ---------------------------------------------------------------------------
// Schéma
// ---------------------------------------------------------------------------

/** Traduit le schéma SQLite portable vers la syntaxe PostgreSQL. */
function translateSchemaForPostgres(sql) {
  return sql.replace(/INTEGER\s+PRIMARY\s+KEY\s+AUTOINCREMENT/gi, 'SERIAL PRIMARY KEY');
}

async function applySchema(db, schemaSql) {
  const sql = db.kind === 'postgres' ? translateSchemaForPostgres(schemaSql) : schemaSql;
  await db.exec(sql);
}

// ---------------------------------------------------------------------------
// Point d'entrée
// ---------------------------------------------------------------------------

async function openDatabase(url) {
  if (isPostgres(url)) {
    const db = openPostgres(url);
    await db.exec('SELECT 1');
    return db;
  }
  return openSqlite(url);
}

module.exports = {
  openDatabase,
  loadSqliteDriver,
  translateSchemaForPostgres,
  applySchema,
  toPgPlaceholders,
};
