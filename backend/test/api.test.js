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
const {
  PRESETS,
  callOpenAICompatible,
  toAnthropicMcpServers,
  parseMcpServers,
} = require('../src/services/ai');
const { eventImageUrl, findRepositoryImage } = require('../src/services/github');
const { publishToPage } = require('../src/services/facebook');
const { config } = require('../src/config');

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
  for (; ;) {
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
        added: ['src/services/ai.js', 'captures/demo.png'],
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
  assert.equal(PRESETS.find((preset) => preset.id === 'openrouter').modele, 'openrouter/free');
});

test('OpenRouter : extrait le texte des blocs de contenu compatibles', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () =>
    new Response(
      JSON.stringify({
        model: 'openrouter/free',
        choices: [
          {
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: 'Nouvelle mise à jour publiée.' }],
            },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );

  try {
    const text = await callOpenAICompatible(
      {
        base_url: 'https://openrouter.ai/api/v1',
        modele: 'openrouter/free',
      },
      'openrouter-test-key',
      'Écris une publication de test.'
    );
    assert.equal(text, 'Nouvelle mise à jour publiée.');
  } finally {
    global.fetch = originalFetch;
  }
});

test('OpenRouter : explique une réponse HTTP réussie mais sans texte', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () =>
    new Response(
      JSON.stringify({
        model: 'recursive/flint-v1.0:free',
        choices: [
          {
            finish_reason: 'length',
            message: { role: 'assistant', reasoning: 'raisonnement masqué' },
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );

  try {
    await assert.rejects(
      callOpenAICompatible(
        {
          base_url: 'https://openrouter.ai/api/v1',
          modele: 'openrouter/free',
        },
        'openrouter-test-key',
        'Écris une publication de test.'
      ),
      /modèle recursive\/flint-v1\.0:free ; fin length ; message role, reasoning/
    );
  } finally {
    global.fetch = originalFetch;
  }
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

test('image GitHub : sélectionne les captures publiques du push et ignore les dépôts privés', () => {
  const payload = pushPayload('image-commit');
  assert.equal(
    eventImageUrl('push', payload),
    'https://raw.githubusercontent.com/acme/demo/image-commit/captures/demo.png'
  );
  payload.repository.private = true;
  assert.equal(eventImageUrl('push', payload), null);
  assert.equal(
    eventImageUrl('release', {
      repository: { full_name: 'acme/demo', private: false },
      release: {
        assets: [
          {
            name: 'capture.png',
            content_type: 'image/png',
            browser_download_url: 'https://github.com/acme/demo/releases/download/v1/capture.png',
          },
        ],
      },
    }),
    'https://github.com/acme/demo/releases/download/v1/capture.png'
  );
});

test('image GitHub : recherche une image existante dans le dépôt public', async () => {
  const originalFetch = global.fetch;
  let requestedUrl;
  let requestedAuth;
  global.fetch = async (url, options) => {
    requestedUrl = String(url);
    requestedAuth = options.headers.Authorization;
    return new Response(
      JSON.stringify({
        tree: [
          { type: 'blob', path: 'mobile/assets/icon.png', size: 1200 },
          { type: 'blob', path: 'docs/capture-demo.jpg', size: 2400 },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  try {
    const image = await findRepositoryImage('acme/demo', 'abc123', { token: 'github-test-token' });
    assert.equal(
      image,
      'https://raw.githubusercontent.com/acme/demo/abc123/docs/capture-demo.jpg'
    );
    assert.match(requestedUrl, /\/repos\/acme\/demo\/git\/trees\/abc123\?recursive=1$/);
    assert.equal(requestedAuth, 'Bearer github-test-token');
  } finally {
    global.fetch = originalFetch;
  }
});

test('Facebook : joint plusieurs photos à une publication et conserve son ID', async () => {
  const originalFetch = global.fetch;
  const originalMock = config.fbMock;
  const originalPageId = config.fbPageId;
  const originalToken = config.fbPageAccessToken;
  const requests = [];
  config.fbMock = false;
  config.fbPageId = 'test-page';
  config.fbPageAccessToken = 'test-page-token';
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), body: options.body });
    const photoIndex = requests.length;
    return new Response(
      JSON.stringify(String(url).endsWith('/photos') ? { id: `photo-${photoIndex}` } : { id: 'page-post-id' }),
      {
      status: 200,
      headers: { 'content-type': 'application/json' },
      }
    );
  };

  try {
    const result = await publishToPage({
      message: 'Essai image',
      link: 'https://github.com/acme/demo',
      images: [
        { url: 'https://raw.githubusercontent.com/acme/demo/main/capture.png' },
        { data: Buffer.from([0xff, 0xd8, 0xff]), fileName: 'upload.jpg', contentType: 'image/jpeg' },
      ],
    });
    assert.equal(requests.length, 3);
    assert.match(requests[0].url, /\/test-page\/photos$/);
    assert.equal(requests[0].body.get('url'), 'https://raw.githubusercontent.com/acme/demo/main/capture.png');
    assert.equal(requests[0].body.get('published'), 'false');
    assert.equal(requests[1].body.get('source').name, 'upload.jpg');
    assert.match(requests[2].url, /\/test-page\/feed$/);
    assert.equal(
      requests[2].body.get('message'),
      'Essai image\n\nhttps://github.com/acme/demo'
    );
    assert.equal(requests[2].body.get('attached_media[0]'), JSON.stringify({ media_fbid: 'photo-1' }));
    assert.equal(requests[2].body.get('attached_media[1]'), JSON.stringify({ media_fbid: 'photo-2' }));
    assert.equal(result.id, 'page-post-id');
    assert.equal(result.mocked, false);
  } finally {
    global.fetch = originalFetch;
    config.fbMock = originalMock;
    config.fbPageId = originalPageId;
    config.fbPageAccessToken = originalToken;
  }
});

test('galerie dépôt : importe, liste et sélectionne une image pour un post', async () => {
  const createdRepo = await api('/api/repos', {
    method: 'POST',
    body: JSON.stringify({ full_name: 'acme/image-demo' }),
  });
  assert.equal(createdRepo.status, 201);

  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]);
  const uploaded = await api('/api/repos/acme%2Fimage-demo/images', {
    method: 'POST',
    headers: { 'Content-Type': 'image/png', 'X-File-Name': 'capture.png' },
    body: png,
  });
  assert.equal(uploaded.status, 201);
  assert.equal(uploaded.body.file_name, 'capture.png');
  assert.equal(uploaded.body.file_size, png.length);

  const imageResponse = await fetch(
    `${baseUrl}/api/repos/acme%2Fimage-demo/images/${uploaded.body.id}/content`,
    { headers: AUTH }
  );
  assert.equal(imageResponse.status, 200);
  assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), png);

  const post = await api('/api/posts', {
    method: 'POST',
    body: JSON.stringify({ repo_source: 'acme/image-demo', contenu: 'Publication test' }),
  });
  const selection = await api(`/api/posts/${post.body.id}/images`, {
    method: 'PUT',
    body: JSON.stringify({ image_ids: [uploaded.body.id], include_event_image: false }),
  });
  assert.equal(selection.status, 200);
  const detail = await api(`/api/posts/${post.body.id}`);
  assert.equal(detail.body.images.length, 1);
  assert.equal(detail.body.images[0].file_name, 'capture.png');

  const invalid = await api(`/api/posts/${post.body.id}/images`, {
    method: 'PUT',
    body: JSON.stringify({ image_ids: [999999], include_event_image: false }),
  });
  assert.equal(invalid.status, 400);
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
  assert.equal(
    post.image_url,
    'https://raw.githubusercontent.com/acme/demo/auto-1/captures/demo.png'
  );

  // Rejeu de la même livraison : idempotent.
  const replay = await postWebhook(pushPayload('auto-1'), { delivery });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.duplicate, true);
});

test('webhook : un dépôt privé n’associe pas d’image GitHub non publique', async () => {
  await setSetting('ai_enabled', '0');
  await setSetting('ai_require_approval', '1');
  await setSetting('auto_publish', '1');
  const payload = pushPayload('fallback-image');
  payload.repository.full_name = 'acme/fallback';
  payload.repository.private = true;
  payload.commits[0].added = ['src/new-file.js'];
  const res = await postWebhook(payload);
  assert.equal(res.status, 202);

  const post = await waitFor(async () => {
    const row = await getDb()
      .prepare('SELECT * FROM posts WHERE dedup_key = ?')
      .get('push:acme/fallback:fallback-image');
    return row && row.statut === 'pending_approval' ? row : null;
  });
  assert.equal(post.image_url, null);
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
// Republication
// ---------------------------------------------------------------------------

test('republication : images modifiables après publication + republication (nouveau / remplacement)', async () => {
  await setSetting('ai_enabled', '0');
  await setSetting('ai_require_approval', '0');
  await setSetting('auto_publish', '1');

  const createdRepo = await api('/api/repos', {
    method: 'POST',
    body: JSON.stringify({ full_name: 'acme/republish-demo' }),
  });
  assert.equal(createdRepo.status, 201);

  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 7, 7]);
  const uploaded = await api('/api/repos/acme%2Frepublish-demo/images', {
    method: 'POST',
    headers: { 'Content-Type': 'image/png', 'X-File-Name': 'shot.png' },
    body: png,
  });
  assert.equal(uploaded.status, 201);

  const post = await api('/api/posts', {
    method: 'POST',
    body: JSON.stringify({ repo_source: 'acme/republish-demo', contenu: 'À republier' }),
  });
  assert.equal(post.status, 201);

  const approved = await api(`/api/posts/${post.body.id}/approve`, { method: 'POST' });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.post.statut, 'published');
  const firstFbId = approved.body.post.fb_post_id;
  assert.ok(firstFbId);

  // Les images restent modifiables après publication (préparation de la republication).
  const setImages = await api(`/api/posts/${post.body.id}/images`, {
    method: 'PUT',
    body: JSON.stringify({ image_ids: [uploaded.body.id], include_event_image: false }),
  });
  assert.equal(setImages.status, 200);

  // Republication « nouveau post » : nouveau fb_post_id, le post reste publié.
  const asNew = await api(`/api/posts/${post.body.id}/republish`, {
    method: 'POST',
    body: JSON.stringify({ mode: 'new' }),
  });
  assert.equal(asNew.status, 200);
  assert.equal(asNew.body.mode, 'new');
  assert.equal(asNew.body.post.statut, 'published');
  assert.ok(asNew.body.post.fb_post_id);
  assert.notEqual(asNew.body.post.fb_post_id, firstFbId);

  // Republication « remplacement » : l'ancienne publication est supprimée puis recréée.
  const replaced = await api(`/api/posts/${post.body.id}/republish`, {
    method: 'POST',
    body: JSON.stringify({ mode: 'replace' }),
  });
  assert.equal(replaced.status, 200);
  assert.equal(replaced.body.mode, 'replace');
  assert.equal(replaced.body.post.statut, 'published');
  assert.ok(replaced.body.post.fb_post_id);

  // Republication refusée sur un post non publié.
  const pending = await api('/api/posts', {
    method: 'POST',
    body: JSON.stringify({ repo_source: 'acme/republish-demo', contenu: 'Encore en attente' }),
  });
  const refused = await api(`/api/posts/${pending.body.id}/republish`, {
    method: 'POST',
    body: JSON.stringify({ mode: 'new' }),
  });
  assert.equal(refused.status, 409);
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
