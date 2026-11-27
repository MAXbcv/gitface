'use strict';

const express = require('express');
const { getDb, setSetting } = require('../db/db');
const { config } = require('../config');
const { checkPageAccess, isMockMode } = require('../services/facebook');
const { isMockMode: fcmMock } = require('../services/fcm');
const { getActiveProvider } = require('../services/ai');
const {
  ALLOWED_SECRET_KEYS,
  listSecretsStatus,
  setSecret,
  deleteSecret,
} = require('../db/secrets');
const { isConfigured: secretsReady } = require('../utils/secretsCrypto');
const { asyncHandler } = require('../middleware/errors');

const router = express.Router();

const EDITABLE_KEYS = [
  'template_push',
  'template_release',
  'auto_publish',
  'max_attempts',
  'ai_enabled',
  'ai_require_approval',
  'ai_tone',
  'ai_language',
];

const BOOLEAN_KEYS = ['auto_publish', 'ai_enabled', 'ai_require_approval'];

// --- Clés & intégrations (Facebook, IA...) enregistrables depuis l'app ---

router.get(
  '/secrets',
  asyncHandler(async (req, res) => {
    res.json({ data: await listSecretsStatus(), ready: secretsReady() });
  })
);

async function writeSecret(key, value) {
  if (!ALLOWED_SECRET_KEYS.includes(key)) {
    const err = new Error(`Clé inconnue. Clés autorisées : ${ALLOWED_SECRET_KEYS.join(', ')}`);
    err.status = 400;
    throw err;
  }
  if (!value || !String(value).trim()) {
    const err = new Error('La valeur ne peut pas être vide.');
    err.status = 400;
    throw err;
  }
  try {
    await setSecret(key, String(value).trim());
  } catch (err) {
    err.status = 503;
    throw err;
  }
}

// Écriture d'une clé : PUT /secrets/:key { value }
router.put(
  '/secrets/:key',
  asyncHandler(async (req, res) => {
    const { key } = req.params;
    await writeSecret(key, (req.body || {}).value);
    res.json({ ok: true, key });
  })
);

// Écriture groupée : PUT /secrets { gemini_api_key: "...", groq_api_key: "..." }
router.put(
  '/secrets',
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const keys = Object.keys(body).filter((key) => ALLOWED_SECRET_KEYS.includes(key));
    if (!keys.length) {
      return res
        .status(400)
        .json({ error: `Aucune clé valide. Clés autorisées : ${ALLOWED_SECRET_KEYS.join(', ')}` });
    }
    for (const key of keys) {
      // eslint-disable-next-line no-await-in-loop
      await writeSecret(key, body[key]);
    }
    return res.json({ ok: true, keys });
  })
);

router.delete(
  '/secrets/:key',
  asyncHandler(async (req, res) => {
    const { key } = req.params;
    if (!ALLOWED_SECRET_KEYS.includes(key)) {
      return res
        .status(400)
        .json({ error: `Clé inconnue. Clés autorisées : ${ALLOWED_SECRET_KEYS.join(', ')}` });
    }
    await deleteSecret(key);
    return res.json({ ok: true, key });
  })
);

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const rows = await getDb()
      .prepare('SELECT key, value, updated_at FROM settings ORDER BY key ASC')
      .all();
    const data = Object.fromEntries(
      rows.filter((r) => !String(r.key).startsWith('secret:')).map((r) => [r.key, r.value])
    );
    const provider = await getActiveProvider();
    res.json({
      data,
      meta: {
        facebook_mock: await isMockMode(),
        fcm_mock: fcmMock(),
        env: config.env,
        graph_version: config.fbGraphVersion,
        database_driver: getDb().kind,
        ai_provider: provider
          ? { id: provider.id, nom: provider.nom, type: provider.type, modele: provider.modele }
          : null,
      },
    });
  })
);

const updateSettings = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const updated = {};
  for (const key of EDITABLE_KEYS) {
    if (body[key] !== undefined) {
      if (key === 'max_attempts' && (!Number.isInteger(Number(body[key])) || Number(body[key]) < 1)) {
        return res.status(400).json({ error: 'max_attempts doit être un entier >= 1.' });
      }
      if (BOOLEAN_KEYS.includes(key)) {
        const normalized = ['1', 'true', 'yes', 'on'].includes(String(body[key]).toLowerCase())
          ? '1'
          : '0';
        updated[key] = await setSetting(key, normalized);
        continue;
      }
      updated[key] = await setSetting(key, body[key]);
    }
  }
  if (!Object.keys(updated).length) {
    return res
      .status(400)
      .json({ error: `Aucun champ valide. Champs : ${EDITABLE_KEYS.join(', ')}` });
  }
  return res.json({ ok: true, data: updated });
});

router.patch('/', updateSettings);
router.put('/', updateSettings);

router.get(
  '/facebook-check',
  asyncHandler(async (req, res) => {
    try {
      const result = await checkPageAccess();
      res.json(result);
    } catch (err) {
      res.status(502).json({ ok: false, error: err.message });
    }
  })
);

module.exports = router;
