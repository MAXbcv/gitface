'use strict';

const fs = require('fs');
const path = require('path');
const { openDatabase, applySchema } = require('./adapter');
const { config, ensureDataDir } = require('../config');

const DEFAULT_PUSH_TEMPLATE = [
  '🚀 Nouvelle mise à jour sur {{repo}}',
  '',
  '{{commit_summary}}',
  '',
  'Branche : {{branch}} · par {{pusher}}',
  '{{url}}',
].join('\n');

const DEFAULT_RELEASE_TEMPLATE = [
  '🎉 {{release}} est disponible sur {{repo}} !',
  '',
  '{{release_notes}}',
  '',
  '{{url}}',
].join('\n');

const DEFAULT_SETTINGS = {
  template_push: DEFAULT_PUSH_TEMPLATE,
  template_release: DEFAULT_RELEASE_TEMPLATE,
  auto_publish: config.autoPublish ? '1' : '0',
  max_attempts: String(config.maxPublishAttempts),
  ai_enabled: config.aiEnabled ? '1' : '0',
  ai_require_approval: config.aiRequireApproval ? '1' : '0',
  ai_tone: 'enthousiaste mais professionnel',
  ai_language: 'français',
};

let state = null;

function nowIso() {
  return new Date().toISOString();
}

function getDb() {
  if (!state) throw new Error('Base de données non initialisée : appelez initDb() d’abord.');
  return state.db;
}

function getDriverName() {
  return state ? state.driver : null;
}

function getDbKind() {
  return state ? state.kind : null;
}

async function initDb(options = {}) {
  const filename = options.filename || config.databaseUrl;
  if (state) {
    if (state.filename === filename) return state.db;
    await closeDb();
  }

  ensureDataDir();

  const db = await openDatabase(filename);
  const schemaPath = path.join(__dirname, 'schema.sql');
  await applySchema(db, fs.readFileSync(schemaPath, 'utf8'));
  await ensureColumn(db, 'posts', 'image_url');
  await ensureColumn(db, 'posts', 'include_event_image', 'INTEGER NOT NULL DEFAULT 1');

  state = { db, driver: db.driver, kind: db.kind, filename };
  await seedDefaults(db);
  return db;
}

async function ensureColumn(db, table, column, definition = 'TEXT') {
  try {
    await db.prepare(`SELECT ${column} FROM ${table} LIMIT 0`).all();
  } catch {
    await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

async function seedDefaults(db) {
  const ts = nowIso();
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    // eslint-disable-next-line no-await-in-loop
    await db
      .prepare(
        'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING'
      )
      .run(key, value, ts);
  }
}

async function closeDb() {
  if (!state) return;
  const current = state;
  state = null;
  try {
    await current.db.close();
  } catch {
    // fermeture best-effort
  }
}

async function resetDb() {
  const db = getDb();
  for (const table of [
    'audit_log',
    'post_images',
    'posts',
    'repo_images',
    'devices',
    'deliveries',
    'repos',
    'ai_providers',
    'settings',
  ]) {
    // eslint-disable-next-line no-await-in-loop
    await db.exec(`DELETE FROM ${table}`);
  }
  await seedDefaults(db);
}

async function getSetting(key, fallback = null) {
  const row = await getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

async function setSetting(key, value) {
  await getDb()
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(key, String(value), nowIso());
  return getSetting(key);
}

async function getBoolSetting(key, fallback = false) {
  const value = await getSetting(key);
  if (value === null || value === undefined) return fallback;
  return value === '1' || value === 'true';
}

async function audit(postId, type, message, metadata) {
  await getDb()
    .prepare(
      'INSERT INTO audit_log (post_id, type, message, metadata, created_at) VALUES (?, ?, ?, ?, ?)'
    )
    .run(postId ?? null, type, message ?? null, metadata ? JSON.stringify(metadata) : null, nowIso());
}

module.exports = {
  initDb,
  getDb,
  closeDb,
  resetDb,
  nowIso,
  getSetting,
  getBoolSetting,
  setSetting,
  audit,
  getDriverName,
  getDbKind,
  DEFAULT_SETTINGS,
  DEFAULT_PUSH_TEMPLATE,
  DEFAULT_RELEASE_TEMPLATE,
};
