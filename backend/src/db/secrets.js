'use strict';

const { getDb, getSetting, setSetting } = require('./db');
const { encrypt, decrypt, isConfigured, mask } = require('../utils/secretsCrypto');

/**
 * Clés secrètes que l'application mobile peut enregistrer directement
 * (écran Réglages → Clés & intégrations). Stockées chiffrées dans la table
 * `settings` existante, sous la forme `secret:<clé>` — aucune migration de
 * schéma nécessaire.
 */
const ALLOWED_SECRET_KEYS = [
  'fb_page_id',
  'fb_page_access_token',
  'gemini_api_key',
  'groq_api_key',
  'openrouter_api_key',
  'mistral_api_key',
  'anthropic_api_key',
  'openai_api_key',
  'ai_provider',
];

const LABELS = {
  fb_page_id: 'Identifiant de la Page Facebook',
  fb_page_access_token: 'Token d’accès de la Page Facebook',
  gemini_api_key: 'Clé API Google Gemini (gratuit)',
  groq_api_key: 'Clé API Groq (gratuit)',
  openrouter_api_key: 'Clé API OpenRouter (modèles :free)',
  mistral_api_key: 'Clé API Mistral',
  anthropic_api_key: 'Clé API Anthropic (Claude — payant après crédit d’essai)',
  openai_api_key: 'Clé API OpenAI (payant)',
  ai_provider: 'Fournisseur IA actif (ancien réglage, remplacé par la table ai_providers)',
};

function secretDbKey(key) {
  return `secret:${key}`;
}

/**
 * Lit un secret déchiffré. Renvoie null si absent, non autorisé, ou si le
 * déchiffrement échoue (ex: clé de chiffrement changée depuis). N'explose
 * jamais : le code appelant doit pouvoir retomber sur le .env sans crash.
 */
async function getSecret(key) {
  if (!ALLOWED_SECRET_KEYS.includes(key)) return null;
  let raw;
  try {
    raw = await getSetting(secretDbKey(key));
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    return decrypt(raw);
  } catch {
    return null;
  }
}

async function setSecret(key, value) {
  if (!ALLOWED_SECRET_KEYS.includes(key)) {
    throw new Error(`Clé inconnue : ${key}. Clés autorisées : ${ALLOWED_SECRET_KEYS.join(', ')}`);
  }
  if (!isConfigured()) {
    throw new Error(
      "SETTINGS_ENCRYPTION_KEY n'est pas configuré côté serveur : impossible d'enregistrer des clés " +
        'depuis l’application tant que cette variable n’est pas définie (voir docs/DEPLOYMENT.md).'
    );
  }
  await setSetting(secretDbKey(key), encrypt(String(value)));
  return true;
}

async function deleteSecret(key) {
  if (!ALLOWED_SECRET_KEYS.includes(key)) return false;
  await getDb().prepare('DELETE FROM settings WHERE key = ?').run(secretDbKey(key));
  return true;
}

/** Statut de chaque clé pour l'écran Réglages : jamais la valeur en clair. */
async function listSecretsStatus() {
  const result = [];
  for (const key of ALLOWED_SECRET_KEYS) {
    // eslint-disable-next-line no-await-in-loop
    const raw = await getSetting(secretDbKey(key));
    if (!raw) {
      result.push({ key, label: LABELS[key], configured: false, preview: null });
      continue;
    }
    try {
      result.push({ key, label: LABELS[key], configured: true, preview: mask(decrypt(raw)) });
    } catch {
      result.push({ key, label: LABELS[key], configured: true, preview: '••••' });
    }
  }
  return result;
}

module.exports = { ALLOWED_SECRET_KEYS, LABELS, getSecret, setSecret, deleteSecret, listSecretsStatus };
