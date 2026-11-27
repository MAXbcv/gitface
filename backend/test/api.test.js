'use strict';

/**
 * Tests d'intégration du backend.
 * Exécution : npm test
 */

process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = ':memory:';
process.env.APP_API_SECRET = 'test-api-secret-0123456789abcdef';
process.env.SETTINGS_ENCRYPTION_KEY = 'a'.repeat(64);
process.env.GITHUB_WEBHOOK_SECRET = 'test-webhook-secret';
process.env.FB_MOCK = 'true';
process.env.FCM_MOCK = 'true';
process.env.AI_ENABLED = 'false';
process.env.LOG_LEVEL = 'silent';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const { initDb, closeDb, getDb, setSetting } = require('../src/db/db');
const { buildApp } = require('../src/app');
const { toPgPlaceholders, translateSchemaForPostgres } = require('../src/db/adapter');
const { toAnthropicMcpServers, parseMcpServers } = require('../src/services/ai');

const AUTH = { Authorization: `Bearer ${process.env.APP_API_SECRET}` };
let server;
let baseUrl;

function sign(body) {
  return `sha256=${crypto.createHmac('sha256', process.env.GITHUB_WEBHOOK_SECRET).update(body).digest('hex')}`;
}

async function api(path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...AUTH, ...(options.headers || {}) },
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, body: json };
}

async function waitFor(fn, { timeout = 3000, interval = 50 } = {}) {
  const started = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - started > timeout) throw new Error('Délai dépassé en attendant une condition');
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, interval));
  }
}

function pushPayload(after = 'abc123') {
  return {
    ref: 'refs/heads/main',
    before: '000000',
    after,
    repository: { full_name: 'acme/demo', html_url: 'https://github.com/acme/demo' },
    pusher: { name: 'Alice' },
    head_commit: { id: after, message: 'feat: ajoute la génération IA', url: 'https://github.com/acme/demo/commit/x' },
    commits: [
      {
        message: 'feat: ajoute la génération IA\n\nDétails du commit',
        author: { name: 'Alice' },
        added: ['src/services/ai.js'],
        modified: ['src/app.js'],
        removed: [],
      },
    ],
  };
}

async function postWebhook(payload, { delivery = crypto.randomUUID(), signature } = {}) {
  const body = JSON.stringify(payload);
  const res = await fetch(`${baseUrl}/api/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-GitHub-Event': 'push',
      'X-GitHub-Delivery': delivery,
      'X-Hub-Signature-256': signature || sign(body),
    },
    body,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test.before(async () => {
  await initDb();
  const app = buildApp();
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await closeDb();
});

// ---------------------------------------------------------------------------
// Santé & authentification
// ---------------------------------------------------------------------------

test('GET /api/health est public et expose le moteur de base', async () => {
  const res = await fetch(`${baseUrl}/api/health`);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.database.kind, 'sqlite');
  assert.ok(['better-sqlite3', 'node:sqlite'].includes(body.database.driver));
});

test('les routes protégées exigent un Bearer valide', async () => {
  const without = await fetch(`${baseUrl}/api/posts`);
  assert.equal(without.status, 401);

  const wrong = await fetch(`${baseUrl}/api/posts`, { headers: { Authorization: 'Bearer nope' } });
  assert.equal(wrong.status, 401);

  const ok = await api('/api/posts');
  assert.equal(ok.status, 200);
  assert.ok(Array.isArray(ok.body.data));
});

// ---------------------------------------------------------------------------
// Réglages & secrets
// ---------------------------------------------------------------------------

test('GET/PUT /api/settings', async () => {
  const initial = await api('/api/settings');
  assert.equal(initial.status, 200);
  assert.ok(initial.body.data.template_push);

  const updated = await api('/api/settings', {
    method: 'PUT',
    body: JSON.stringify({ auto_publish: false, ai_tone: 'sobre' }),
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.auto_publish, '0');
  assert.equal(updated.body.data.ai_tone, 'sobre');

  await setSetting('auto_publish', '1');
});

test('les secrets sont chiffrés, listés puis supprimables', async () => {
  const put = await api('/api/settings/secrets', {
    method: 'PUT',
    body: JSON.stringify({ gemini_api_key: 'AIza-test-123' }),
  });
  assert.equal(put.status, 200);

  const list = await api('/api/settings/secrets');
  assert.equal(list.status, 200);
  assert.equal(list.body.ready, true);
  const gemini = list.body.data.find((s) => s.key === 'gemini_api_key');
  assert.ok(gemini);
  assert.equal(gemini.configured, true);
  assert.ok(!JSON.stringify(list.body).includes('AIza-test-123'), 'la clé ne doit jamais être renvoyée en clair');

  const del = await api('/api/settings/secrets/gemini_api_key', { method: 'DELETE' });
  assert.equal(del.status, 200);
});

// ---------------------------------------------------------------------------
// Fournisseurs IA & MCP
// ---------------------------------------------------------------------------

test('GET /api/ai-providers/presets expose les fournisseurs gratuits', async () => {
  const res = await api('/api/ai-providers/presets');
  assert.equal(res.status, 200);
  const ids = res.body.data.map((p) => p.id);
  assert.ok(ids.includes('gemini'));
  assert.ok(ids.includes('groq'));
  const gemini = res.body.data.find((p) => p.id === 'gemini');
  assert.equal(gemini.free, true);
  assert.equal(gemini.type, 'openai_compatible');
});

test('CRUD fournisseur IA avec clé et serveurs MCP masqués', async () => {
  const created = await api('/api/ai-providers', {
    method: 'POST',
    body: JSON.stringify({
      nom: 'Claude test',
      type: 'anthropic',
      base_url: 'https://api.anthropic.com',
      modele: 'claude-sonnet-4-5',
      api_key: 'sk-ant-secret-value',
      actif: true,
      mcp_servers: [{ name: 'docs', url: 'https://mcp.example.com/sse', token: 'tok-secret' }],
    }),
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.nom, 'Claude test');
  assert.equal(created.body.actif, true);
  assert.ok(!JSON.stringify(created.body).includes('sk-ant-secret-value'));
  assert.ok(!JSON.stringify(created.body).includes('tok-secret'));
  assert.equal(created.body.mcp_servers[0].token_set, true);

  const list = await api('/api/ai-providers');
  assert.equal(list.status, 200);
  assert.ok(list.body.data.some((p) => p.id === created.body.id));

  // PATCH en renvoyant le token masqué : il doit être conservé.
  const patched = await api(`/api/ai-providers/${created.body.id}`, {
    method: 'PATCH',
    body: JSON.stringify({
      modele: 'claude-sonnet-4-5',
      mcp_servers: [{ name: 'docs', url: 'https://mcp.example.com/sse', token: created.body.mcp_servers[0].token }],
    }),
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.mcp_servers[0].token_set, true);

  const del = await api(`/api/ai-providers/${created.body.id}`, { method: 'DELETE' });
  assert.equal(del.status, 200);
});

test('transformation MCP vers le format Anthropic', () => {
  const servers = toAnthropicMcpServers([
    { name: 'docs', url: 'https://mcp.example.com/sse', token: 'abc' },
    { name: 'sans-token', url: 'https://mcp2.example.com/sse', token: '' },
  ]);
  assert.deepEqual(servers[0], {
    type: 'url',
    name: 'docs',
    url: 'https://mcp.example.com/sse',
    authorization_token: 'abc',
  });
  assert.equal(servers[1].authorization_token, undefined);
  assert.deepEqual(parseMcpServers(JSON.stringify([{ name: 'x', url: 'u' }])), [{ name: 'x', url: 'u' }]);
});

// ---------------------------------------------------------------------------
// Webhook & publication
// ---------------------------------------------------------------------------

test('webhook : signature invalide rejetée', async () => {
  const res = await postWebhook(pushPayload('bad-sig'), { signature: 'sha256=deadbeef' });
  assert.equal(res.status, 401);
});

test('webhook : publication automatique en mode mock', async () => {
  await setSetting('ai_enabled', '0');
  await setSetting('ai_require_approval', '0');
  await setSetting('auto_publish', '1');

  const delivery = crypto.randomUUID();
  const res = await postWebhook(pushPayload('auto-1'), { delivery });
  assert.equal(res.status, 202);
  assert.equal(res.body.created, true);

  const post = await waitFor(async () => {
    const row = await getDb().prepare('SELECT * FROM posts WHERE dedup_key = ?').get('push:acme/demo:auto-1');
    return row && row.statut === 'published' ? row : null;
  });
  assert.equal(post.statut, 'published');
  assert.ok(post.fb_post_id);
  assert.match(post.contenu, /acme\/demo/);

  // Rejeu de la même livraison : idempotent.
  const replay = await postWebhook(pushPayload('auto-1'), { delivery });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.duplicate, true);
});

test('webhook : mise en attente puis approbation manuelle', async () => {
  await setSetting('ai_enabled', '0');
  await setSetting('ai_require_approval', '1');
  await setSetting('auto_publish', '1');

  const res = await postWebhook(pushPayload('approval-1'));
  assert.equal(res.status, 202);

  const pending = await waitFor(async () => {
    const row = await getDb().prepare('SELECT * FROM posts WHERE dedup_key = ?').get('push:acme/demo:approval-1');
    return row && row.statut === 'pending_approval' ? row : null;
  });

  const approved = await api(`/api/posts/${pending.id}/approve`, { method: 'POST' });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.post.statut, 'published');
});

test('régénération IA sans fournisseur disponible renvoie une erreur explicite', async () => {
  await setSetting('ai_enabled', '1');
  const ts = new Date().toISOString();
  const inserted = await getDb()
    .prepare(
      `INSERT INTO posts (repo_source, event_type, event_ref, title, contenu, link, statut,
         attempts, dedup_key, created_at, updated_at)
       VALUES (?, 'push', 'main', 'acme/demo · main', 'Brouillon', 'https://example.com',
         'pending', 0, ?, ?, ?)`
    )
    .run('acme/demo', 'push:acme/demo:regen-test', ts, ts);
  const res = await api(`/api/posts/${inserted.lastInsertRowid}/regenerate`, { method: 'POST' });
  assert.equal(res.status, 502);
  assert.ok(res.body.error);
  await setSetting('ai_enabled', '0');
});

// ---------------------------------------------------------------------------
// Portabilité
// ---------------------------------------------------------------------------

test('traduction des placeholders et du schéma pour PostgreSQL', () => {
  assert.equal(
    toPgPlaceholders("SELECT * FROM posts WHERE id = ? AND statut = 'a?b' AND repo = ?"),
    "SELECT * FROM posts WHERE id = $1 AND statut = 'a?b' AND repo = $2"
  );
  assert.match(
    translateSchemaForPostgres('CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, x TEXT)'),
    /SERIAL PRIMARY KEY/
  );
});
