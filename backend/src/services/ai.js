'use strict';

const { getDb, nowIso, getSetting } = require('../db/db');
const { getSecret } = require('../db/secrets');
const { encrypt, decrypt, isConfigured, mask } = require('../utils/secretsCrypto');
const { config } = require('../config');
const { createLogger } = require('../utils/logger');
const { truncate } = require('./github');

const log = createLogger('ai');

/**
 * Presets de fournisseurs. Les quatre premiers sont utilisables gratuitement
 * (sans carte bancaire) et servent de valeurs par défaut. Anthropic et OpenAI
 * sont présents pour le choix explicite de l'utilisateur, avec un avertissement.
 */
const PRESETS = [
  {
    id: 'gemini',
    nom: 'Google Gemini (gratuit)',
    type: 'openai_compatible',
    base_url: 'https://generativelanguage.googleapis.com/v1beta/openai',
    modele: 'gemini-2.0-flash',
    secret_key: 'gemini_api_key',
    env_key: 'geminiApiKey',
    free: true,
    description: 'API gratuite, gros quota, sans carte bancaire. Recommandé par défaut.',
  },
  {
    id: 'groq',
    nom: 'Groq (gratuit)',
    type: 'openai_compatible',
    base_url: 'https://api.groq.com/openai/v1',
    modele: 'llama-3.3-70b-versatile',
    secret_key: 'groq_api_key',
    env_key: 'groqApiKey',
    free: true,
    description: 'Très rapide, quota quotidien gratuit, sans carte bancaire.',
  },
  {
    id: 'openrouter',
    nom: 'OpenRouter (modèles :free)',
    type: 'openai_compatible',
    base_url: 'https://openrouter.ai/api/v1',
    modele: 'openrouter/free',
    secret_key: 'openrouter_api_key',
    env_key: 'openrouterApiKey',
    free: true,
    description:
      'Routage automatique vers un modèle gratuit disponible. Évite les modèles « :free » retirés.',
  },
  {
    id: 'mistral',
    nom: 'Mistral AI',
    type: 'openai_compatible',
    base_url: 'https://api.mistral.ai/v1',
    modele: 'mistral-small-latest',
    secret_key: 'mistral_api_key',
    env_key: 'mistralApiKey',
    free: false,
    description: 'Palier gratuit limité (expérimentation).',
  },
  {
    id: 'anthropic',
    nom: 'Anthropic Claude',
    type: 'anthropic',
    base_url: 'https://api.anthropic.com',
    modele: 'claude-sonnet-4-5',
    secret_key: 'anthropic_api_key',
    env_key: 'anthropicApiKey',
    free: false,
    mcp: true,
    description:
      'Payant après le crédit d’essai. Seul fournisseur compatible avec les serveurs MCP natifs.',
  },
  {
    id: 'openai',
    nom: 'OpenAI',
    type: 'openai_compatible',
    base_url: 'https://api.openai.com/v1',
    modele: 'gpt-4o-mini',
    secret_key: 'openai_api_key',
    env_key: 'openaiApiKey',
    free: false,
    description: 'Payant, pas de palier gratuit permanent.',
  },
];

const VALID_TYPES = ['anthropic', 'openai_compatible'];

function getPreset(id) {
  return PRESETS.find((p) => p.id === id) || null;
}

function presetForProvider(provider) {
  if (!provider) return null;
  return (
    PRESETS.find((p) => p.base_url === provider.base_url) ||
    PRESETS.find((p) => p.type === provider.type && p.nom === provider.nom) ||
    null
  );
}

/** Résout la clé API : clé chiffrée du fournisseur, puis secret global, puis .env. */
async function resolveApiKey(provider) {
  if (!provider) return null;
  if (provider.api_key) {
    try {
      return decrypt(provider.api_key);
    } catch {
      // clé de chiffrement changée : on tente les fallbacks ci-dessous
    }
  }
  const preset = presetForProvider(provider);
  if (preset) {
    const secret = await getSecret(preset.secret_key);
    if (secret) return secret;
    if (config[preset.env_key]) return config[preset.env_key];
  }
  return null;
}

function normalizeBaseUrl(baseUrl) {
  return String(baseUrl || '').trim().replace(/\/+$/, '');
}

function sanitizeMcpServers(list, existing = []) {
  if (!Array.isArray(list)) return [];
  const byUrl = new Map((existing || []).map((s) => [s.url, s]));
  return list
    .filter((s) => s && s.url)
    .map((s) => {
      const previous = byUrl.get(s.url);
      let token = s.token;
      // Le client renvoie un token masqué : on conserve alors l'ancien.
      if ((!token || String(token).startsWith('••••')) && previous?.token) {
        token = previous.token;
      }
      return {
        name: String(s.name || 'mcp').trim(),
        url: String(s.url).trim(),
        token: token ? String(token) : '',
      };
    });
}

function parseMcpServers(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Vue publique : jamais de clé en clair, tokens MCP masqués. */
async function serializeProvider(row) {
  if (!row) return null;
  const key = await resolveApiKey(row);
  const mcpServers = parseMcpServers(row.mcp_servers).map((s) => ({
    name: s.name,
    url: s.url,
    token_set: Boolean(s.token),
    token: s.token ? mask(s.token) : '',
  }));
  return {
    id: row.id,
    nom: row.nom,
    type: row.type,
    base_url: row.base_url,
    modele: row.modele,
    mcp_servers: mcpServers,
    actif: Boolean(row.actif),
    has_key: Boolean(key),
    key_preview: key ? mask(key) : null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function listProviders() {
  const rows = await getDb().prepare('SELECT * FROM ai_providers ORDER BY actif DESC, id ASC').all();
  const result = [];
  for (const row of rows) {
    // eslint-disable-next-line no-await-in-loop
    result.push(await serializeProvider(row));
  }
  return result;
}

async function getProvider(id) {
  return getDb().prepare('SELECT * FROM ai_providers WHERE id = ?').get(id);
}

async function getActiveProvider() {
  return (
    (await getDb().prepare('SELECT * FROM ai_providers WHERE actif = 1 ORDER BY id ASC LIMIT 1').get()) ||
    null
  );
}

async function deactivateAll() {
  await getDb().prepare('UPDATE ai_providers SET actif = 0, updated_at = ? WHERE actif = 1').run(nowIso());
}

function validateProviderInput(input, { partial = false } = {}) {
  const errors = [];
  if (!partial || input.nom !== undefined) {
    if (!input.nom || !String(input.nom).trim()) errors.push('Le nom est obligatoire.');
  }
  if (!partial || input.type !== undefined) {
    if (!VALID_TYPES.includes(input.type)) {
      errors.push(`Le type doit être l’un de : ${VALID_TYPES.join(', ')}.`);
    }
  }
  if (!partial || input.base_url !== undefined) {
    if (!input.base_url || !/^https?:\/\//i.test(String(input.base_url))) {
      errors.push('base_url doit être une URL http(s) valide.');
    }
  }
  if (!partial || input.modele !== undefined) {
    if (!input.modele || !String(input.modele).trim()) errors.push('Le modèle est obligatoire.');
  }
  if (input.mcp_servers !== undefined && !Array.isArray(input.mcp_servers)) {
    errors.push('mcp_servers doit être un tableau.');
  }
  return errors;
}

async function createProvider(input) {
  const errors = validateProviderInput(input);
  if (errors.length) {
    const err = new Error(errors.join(' '));
    err.status = 400;
    throw err;
  }

  let encryptedKey = null;
  if (input.api_key && String(input.api_key).trim()) {
    if (!isConfigured()) {
      const err = new Error(
        'SETTINGS_ENCRYPTION_KEY n’est pas configuré : impossible de stocker une clé API chiffrée.'
      );
      err.status = 503;
      throw err;
    }
    encryptedKey = encrypt(String(input.api_key).trim());
  }

  const mcpServers =
    input.type === 'anthropic' ? sanitizeMcpServers(input.mcp_servers, []) : [];
  const ts = nowIso();
  const wantsActive = input.actif === undefined ? true : Boolean(input.actif);
  if (wantsActive) await deactivateAll();

  const result = await getDb()
    .prepare(
      `INSERT INTO ai_providers (nom, type, base_url, api_key, modele, mcp_servers, actif, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      String(input.nom).trim(),
      input.type,
      normalizeBaseUrl(input.base_url),
      encryptedKey,
      String(input.modele).trim(),
      mcpServers.length ? JSON.stringify(mcpServers) : null,
      wantsActive ? 1 : 0,
      ts,
      ts
    );

  return serializeProvider(await getProvider(result.lastInsertRowid));
}

async function updateProvider(id, input) {
  const existing = await getProvider(id);
  if (!existing) {
    const err = new Error('Fournisseur introuvable.');
    err.status = 404;
    throw err;
  }
  const errors = validateProviderInput(input, { partial: true });
  if (errors.length) {
    const err = new Error(errors.join(' '));
    err.status = 400;
    throw err;
  }

  const nextType = input.type ?? existing.type;
  let apiKey = existing.api_key;
  if (input.api_key !== undefined) {
    if (input.api_key === null || input.api_key === '') {
      apiKey = null;
    } else if (String(input.api_key).startsWith('••••')) {
      // valeur masquée renvoyée par le client : on ne change rien
    } else {
      if (!isConfigured()) {
        const err = new Error(
          'SETTINGS_ENCRYPTION_KEY n’est pas configuré : impossible de stocker une clé API chiffrée.'
        );
        err.status = 503;
        throw err;
      }
      apiKey = encrypt(String(input.api_key).trim());
    }
  }

  let mcpRaw = existing.mcp_servers;
  if (input.mcp_servers !== undefined) {
    if (nextType !== 'anthropic') {
      mcpRaw = null;
    } else {
      const merged = sanitizeMcpServers(input.mcp_servers, parseMcpServers(existing.mcp_servers));
      mcpRaw = merged.length ? JSON.stringify(merged) : null;
    }
  }

  if (input.actif === true) await deactivateAll();

  await getDb()
    .prepare(
      `UPDATE ai_providers SET
         nom = ?, type = ?, base_url = ?, api_key = ?, modele = ?, mcp_servers = ?,
         actif = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(
      input.nom !== undefined ? String(input.nom).trim() : existing.nom,
      nextType,
      input.base_url !== undefined ? normalizeBaseUrl(input.base_url) : existing.base_url,
      apiKey,
      input.modele !== undefined ? String(input.modele).trim() : existing.modele,
      mcpRaw,
      input.actif !== undefined ? (input.actif ? 1 : 0) : existing.actif,
      nowIso(),
      id
    );

  return serializeProvider(await getProvider(id));
}

async function deleteProvider(id) {
  const existing = await getProvider(id);
  if (!existing) {
    const err = new Error('Fournisseur introuvable.');
    err.status = 404;
    throw err;
  }
  await getDb().prepare('DELETE FROM ai_providers WHERE id = ?').run(id);
  return true;
}

/**
 * Crée un fournisseur par défaut au premier démarrage : le premier preset
 * gratuit dont une clé est disponible (Gemini, Groq, OpenRouter, Mistral).
 * Sinon crée une entrée Gemini active à compléter depuis l'app.
 */
async function ensureDefaultProvider() {
  const count = Number(
    (await getDb().prepare('SELECT COUNT(*) AS n FROM ai_providers').get()).n
  );
  if (count > 0) return null;

  for (const preset of PRESETS.filter((p) => p.free)) {
    // eslint-disable-next-line no-await-in-loop
    const secret = await getSecret(preset.secret_key);
    // eslint-disable-next-line no-await-in-loop
    if (secret || config[preset.env_key]) {
      // eslint-disable-next-line no-await-in-loop
      return createProvider({
        nom: preset.nom,
        type: preset.type,
        base_url: preset.base_url,
        modele: preset.modele,
        actif: true,
      });
    }
  }

  return createProvider({
    nom: PRESETS[0].nom,
    type: PRESETS[0].type,
    base_url: PRESETS[0].base_url,
    modele: PRESETS[0].modele,
    actif: true,
  });
}

function buildPrompt({ repo, eventType, title, branch, commitMessages, files, releaseNotes, currentContent, tone, language }) {
  const lines = [
    'Tu rédiges un post façon storytelling, dans le style des publications LinkedIn : on raconte une petite histoire (contexte / défi / avancée), pas une simple annonce plate.',
    `Projet : ${repo || 'inconnu'}`,
    `Type d'événement : ${eventType === 'release' ? 'nouvelle release' : 'push / mise à jour'}`,
  ];
  if (title) lines.push(`Titre : ${title}`);
  if (branch) lines.push(`Branche ou version : ${branch}`);
  if (commitMessages?.length) lines.push(`Messages de commit :\n- ${commitMessages.join('\n- ')}`);
  if (files?.length) lines.push(`Fichiers modifiés : ${files.slice(0, 40).join(', ')}`);
  if (releaseNotes) lines.push(`Notes de version : ${truncate(releaseNotes, 1200)}`);
  if (currentContent) lines.push(`Brouillon actuel (à améliorer) :\n${truncate(currentContent, 1200)}`);
  lines.push(
    '',
    `Écris en ${language || 'français'}, ton ${tone || 'enthousiaste mais professionnel'}.`,
    "Structure façon post LinkedIn, en 4 blocs séparés par un retour à la ligne :",
    "1. Une accroche courte (1 phrase qui donne envie de lire la suite).",
    "2. Un court passage qui pose le contexte ou le défi (pourquoi ce changement).",
    "3. Un court passage sur ce qui a été fait, en termes simples et concrets.",
    "4. Une phrase de clôture (ce que ça change concrètement, ou une ouverture).",
    '6 à 9 phrases au total maximum, réparties sur ces 4 blocs. Pas de jargon technique inutile, pas de liste à puces visibles, pas de titre en majuscules.',
    'Tu peux terminer par au maximum 3 hashtags pertinents, sur leur propre ligne.',
    'Réponds uniquement avec le texte du post, sans guillemets ni explication.'
  );
  return lines.join('\n');
}

async function callOpenAICompatible(provider, apiKey, prompt) {
  const url = `${normalizeBaseUrl(provider.base_url)}/chat/completions`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...(provider.base_url.includes('openrouter.ai')
        ? { 'HTTP-Referer': 'https://github.com/autopublisher', 'X-Title': 'AutoPublisher' }
        : {}),
    },
    body: JSON.stringify({
      model: provider.modele,
      messages: [
        {
          role: 'system',
          content:
            'Tu es un rédacteur de communication produit. Tu écris des posts sociaux concis, clairs et naturels.',
        },
        { role: 'user', content: prompt },
      ],
      max_tokens: config.aiMaxTokens,
      temperature: 0.7,
    }),
    signal: AbortSignal.timeout(config.aiTimeoutMs),
  });

  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!response.ok || json.error) {
    const message = json.error?.message || json.raw || `HTTP ${response.status}`;
    const err = new Error(`Fournisseur IA : ${truncate(message, 400)}`);
    err.status = response.status;
    throw err;
  }
  const choice = json.choices?.[0];
  const message = choice?.message;
  const rawContent = message?.content ?? message?.output_text;
  let content = '';
  if (typeof rawContent === 'string') {
    content = rawContent;
  } else if (Array.isArray(rawContent)) {
    content = rawContent
      .filter((part) => part && (part.type === 'text' || part.type === 'output_text'))
      .map((part) => part.text || '')
      .join('\n');
  }
  if (content.trim()) return content.trim();

  const details = [
    `modèle ${json.model || provider.modele}`,
    `fin ${choice?.finish_reason || 'inconnue'}`,
    `message ${message ? Object.keys(message).join(', ') || 'sans champ' : 'absent'}`,
  ];
  if (message?.refusal) details.push('réponse refusée');
  throw new Error(`Réponse IA sans texte exploitable (${details.join(' ; ')}).`);
}

/** Transforme [{name,url,token}] en paramètre `mcp_servers` de l'API Claude. */
function toAnthropicMcpServers(list) {
  return (list || [])
    .filter((s) => s && s.url)
    .map((s) => ({
      type: 'url',
      name: s.name || 'mcp',
      url: s.url,
      ...(s.token ? { authorization_token: s.token } : {}),
    }));
}

async function callAnthropic(provider, apiKey, prompt) {
  const base = normalizeBaseUrl(provider.base_url || 'https://api.anthropic.com');
  const url = base.endsWith('/v1') ? `${base}/messages` : `${base}/v1/messages`;
  const mcpServers = toAnthropicMcpServers(parseMcpServers(provider.mcp_servers));

  const body = {
    model: provider.modele,
    max_tokens: config.aiMaxTokens,
    system:
      'Tu es un rédacteur de communication produit. Tu écris des posts sociaux concis, clairs et naturels.',
    messages: [{ role: 'user', content: prompt }],
  };
  if (mcpServers.length) body.mcp_servers = mcpServers;

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      ...(mcpServers.length ? { 'anthropic-beta': 'mcp-client-2025-04-04' } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(config.aiTimeoutMs),
  });

  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!response.ok || json.error) {
    const message = json.error?.message || json.raw || `HTTP ${response.status}`;
    const err = new Error(`Anthropic : ${truncate(message, 400)}`);
    err.status = response.status;
    throw err;
  }
  const blocks = Array.isArray(json.content) ? json.content : [];
  const content = blocks
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
  if (!content) throw new Error('Réponse Anthropic vide ou inattendue.');
  return content;
}

/**
 * Génère une description de post. Renvoie { ok, text, provider, model, error }.
 * N'explose jamais : en cas d'échec, l'appelant retombe sur le template.
 */
async function generateDescription(input = {}) {
  const enabled = (await getSetting('ai_enabled', config.aiEnabled ? '1' : '0')) === '1';
  if (!enabled) return { ok: false, skipped: true, error: 'Génération IA désactivée.' };

  const provider = await getActiveProvider();
  if (!provider) return { ok: false, skipped: true, error: 'Aucun fournisseur IA configuré.' };

  const apiKey = await resolveApiKey(provider);
  if (!apiKey) {
    return {
      ok: false,
      skipped: true,
      error: `Aucune clé API pour « ${provider.nom} ». Ajoutez-la dans Réglages → Fournisseurs IA.`,
    };
  }

  const tone = await getSetting('ai_tone', 'enthousiaste mais professionnel');
  const language = await getSetting('ai_language', 'français');
  const prompt = buildPrompt({ ...input, tone, language });

  try {
    const text =
      provider.type === 'anthropic'
        ? await callAnthropic(provider, apiKey, prompt)
        : await callOpenAICompatible(provider, apiKey, prompt);
    const clean = truncate(
      String(text)
        .replace(/^["“]|["”]$/g, '')
        .trim(),
      4000
    );
    log.info('Description générée', { provider: provider.nom, model: provider.modele, length: clean.length });
    return { ok: true, text: clean, provider: provider.nom, model: provider.modele };
  } catch (err) {
    log.warn('Échec de la génération IA', {
      provider: provider.nom,
      error: err.message,
      status: err.status,
    });
    return { ok: false, error: err.message, provider: provider.nom, model: provider.modele };
  }
}

async function testProvider(id) {
  const provider = await getProvider(id);
  if (!provider) {
    const err = new Error('Fournisseur introuvable.');
    err.status = 404;
    throw err;
  }
  const apiKey = await resolveApiKey(provider);
  if (!apiKey) {
    const err = new Error('Aucune clé API disponible pour ce fournisseur.');
    err.status = 400;
    throw err;
  }
  const prompt =
    'Écris une phrase de test courte (10 mots maximum) pour vérifier que la génération fonctionne.';
  const started = Date.now();
  const text =
    provider.type === 'anthropic'
      ? await callAnthropic(provider, apiKey, prompt)
      : await callOpenAICompatible(provider, apiKey, prompt);
  return { ok: true, text, latency_ms: Date.now() - started, provider: provider.nom, model: provider.modele };
}

module.exports = {
  PRESETS,
  VALID_TYPES,
  getPreset,
  listProviders,
  getProvider,
  getActiveProvider,
  createProvider,
  updateProvider,
  deleteProvider,
  ensureDefaultProvider,
  generateDescription,
  testProvider,
  resolveApiKey,
  toAnthropicMcpServers,
  parseMcpServers,
  buildPrompt,
  callOpenAICompatible,
};
