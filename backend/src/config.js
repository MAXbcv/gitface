'use strict';

const path = require('path');
const fs = require('fs');

require('dotenv').config();

function bool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

const rootDir = path.resolve(__dirname, '..');

const config = {
  env: process.env.NODE_ENV || 'development',
  port: int(process.env.PORT, 3000),
  rootDir,
  // SQLite : chemin de fichier (.db) ou :memory: — Postgres : postgres:// ou postgresql://
  databaseUrl: process.env.DATABASE_URL || path.join(rootDir, 'data', 'app.db'),
  databaseSsl: bool(process.env.DATABASE_SSL, false),

  // GitHub
  githubWebhookSecret: process.env.GITHUB_WEBHOOK_SECRET || '',
  githubToken: process.env.GITHUB_TOKEN || '',

  // Facebook
  fbPageId: process.env.FB_PAGE_ID || '',
  fbPageAccessToken: process.env.FB_PAGE_ACCESS_TOKEN || '',
  fbGraphVersion: process.env.FB_GRAPH_VERSION || 'v27.0',
  fbMock: bool(process.env.FB_MOCK, false),

  // Firebase Cloud Messaging
  fcmServiceAccountPath: process.env.FCM_SERVICE_ACCOUNT_PATH || '',
  fcmProjectId: process.env.FCM_PROJECT_ID || '',
  fcmMock: bool(process.env.FCM_MOCK, false),

  // API mobile
  appApiSecret: process.env.APP_API_SECRET || '',
  settingsEncryptionKey: process.env.SETTINGS_ENCRYPTION_KEY || '',
  corsOrigins: (process.env.CORS_ORIGINS || '*')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  // IA — fournisseurs gratuits par défaut (Gemini / Groq)
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  groqApiKey: process.env.GROQ_API_KEY || '',
  openrouterApiKey: process.env.OPENROUTER_API_KEY || '',
  mistralApiKey: process.env.MISTRAL_API_KEY || '',
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
  openaiApiKey: process.env.OPENAI_API_KEY || '',
  aiDefaultProvider: process.env.AI_DEFAULT_PROVIDER || 'gemini',
  aiEnabled: bool(process.env.AI_ENABLED, true),
  aiRequireApproval: bool(process.env.AI_REQUIRE_APPROVAL, true),
  aiTimeoutMs: int(process.env.AI_TIMEOUT_MS, 30000),
  aiMaxTokens: int(process.env.AI_MAX_TOKENS, 500),

  // Comportement
  autoPublish: bool(process.env.AUTO_PUBLISH, true),
  maxPublishAttempts: int(process.env.MAX_PUBLISH_ATTEMPTS, 3),
  requestTimeoutMs: int(process.env.REQUEST_TIMEOUT_MS, 15000),
  logLevel: process.env.LOG_LEVEL || 'info',
  trustProxy: bool(process.env.TRUST_PROXY, true),
};

function isPostgres(url = config.databaseUrl) {
  return /^postgres(ql)?:\/\//i.test(String(url || ''));
}

function assertProductionConfig() {
  const missing = [];
  if (!config.githubWebhookSecret) missing.push('GITHUB_WEBHOOK_SECRET');
  if (!config.appApiSecret || config.appApiSecret.length < 32) {
    missing.push('APP_API_SECRET (32 caractères minimum)');
  }
  if (!config.fbMock && !config.fbPageAccessToken) missing.push('FB_PAGE_ACCESS_TOKEN');
  if (!config.fbMock && !config.fbPageId) missing.push('FB_PAGE_ID');
  if (config.fbMock && config.env === 'production') missing.push('FB_MOCK=false');
  if (config.settingsEncryptionKey && config.settingsEncryptionKey.length !== 64) {
    missing.push(
      'SETTINGS_ENCRYPTION_KEY (doit faire 64 caractères hexadécimaux, généré avec openssl rand -hex 32)'
    );
  }
  if (missing.length) {
    const message = `Configuration manquante en production : ${missing.join(', ')}`;
    if (config.env === 'production') throw new Error(message);
    // eslint-disable-next-line no-console
    console.warn(`[config] ${message} (mode développement : valeurs de démonstration utilisées)`);
  }
}

function ensureDataDir() {
  if (isPostgres()) return;
  if (config.databaseUrl === ':memory:' || config.databaseUrl.startsWith('file:')) return;
  const dir = path.dirname(config.databaseUrl);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

module.exports = { config, bool, int, assertProductionConfig, ensureDataDir, isPostgres };
