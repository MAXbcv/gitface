'use strict';

const express = require('express');
const { getDb } = require('../db/db');
const { getRepo, upsertRepo } = require('../services/publisher');
const { asyncHandler } = require('../middleware/errors');

const router = express.Router();

function serializeRepo(row) {
  if (!row) return null;
  return {
    ...row,
    auto_publish: Boolean(row.auto_publish),
    enabled: Boolean(row.enabled),
    // Ne jamais exposer le token dédié au dépôt.
    access_token: row.access_token ? '••••' : null,
    has_access_token: Boolean(row.access_token),
  };
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const rows = await getDb().prepare('SELECT * FROM repos ORDER BY full_name ASC').all();
    res.json({ data: rows.map(serializeRepo), total: rows.length });
  })
);

router.get(
  '/:fullName',
  asyncHandler(async (req, res) => {
    const repo = await getRepo(decodeURIComponent(req.params.fullName));
    if (!repo) return res.status(404).json({ error: 'Dépôt introuvable' });
    return res.json(serializeRepo(repo));
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    if (!body.full_name || !/^[^/\s]+\/[^/\s]+$/.test(String(body.full_name))) {
      return res.status(400).json({ error: 'full_name doit respecter le format owner/repo.' });
    }
    const existing = await getRepo(String(body.full_name));
    const repo = await upsertRepo(String(body.full_name), body);
    res.status(existing ? 200 : 201).json(serializeRepo(repo));
  })
);

router.patch(
  '/:fullName',
  asyncHandler(async (req, res) => {
    const fullName = decodeURIComponent(req.params.fullName);
    const existing = await getRepo(fullName);
    if (!existing) return res.status(404).json({ error: 'Dépôt introuvable' });
    const repo = await upsertRepo(fullName, req.body || {});
    return res.json(serializeRepo(repo));
  })
);

router.delete(
  '/:fullName',
  asyncHandler(async (req, res) => {
    const result = await getDb()
      .prepare('DELETE FROM repos WHERE full_name = ?')
      .run(decodeURIComponent(req.params.fullName));
    if (!result.changes) return res.status(404).json({ error: 'Dépôt introuvable' });
    return res.json({ ok: true });
  })
);

module.exports = router;
