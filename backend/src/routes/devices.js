'use strict';

const express = require('express');
const { getDb, nowIso } = require('../db/db');
const { asyncHandler } = require('../middleware/errors');

const router = express.Router();

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const rows = await getDb()
      .prepare('SELECT * FROM devices ORDER BY last_seen_at DESC')
      .all();
    res.json({ data: rows, total: rows.length });
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const { token, platform, label } = req.body || {};
    if (!token || !String(token).trim()) {
      return res.status(400).json({ error: 'Le champ « token » est obligatoire.' });
    }
    const normalizedPlatform = ['ios', 'android', 'web'].includes(platform) ? platform : 'unknown';
    const ts = nowIso();
    const db = getDb();

    await db
      .prepare(
        `INSERT INTO devices (token, platform, label, enabled, created_at, last_seen_at)
         VALUES (?, ?, ?, 1, ?, ?)
         ON CONFLICT(token) DO UPDATE SET
           platform = excluded.platform,
           label = COALESCE(excluded.label, devices.label),
           enabled = 1,
           last_seen_at = excluded.last_seen_at`
      )
      .run(String(token).trim(), normalizedPlatform, label || null, ts, ts);

    const device = await db.prepare('SELECT * FROM devices WHERE token = ?').get(String(token).trim());
    res.status(201).json(device);
  })
);

router.delete(
  '/:token',
  asyncHandler(async (req, res) => {
    const result = await getDb()
      .prepare('DELETE FROM devices WHERE token = ?')
      .run(decodeURIComponent(req.params.token));
    if (!result.changes) return res.status(404).json({ error: 'Appareil introuvable' });
    return res.json({ ok: true });
  })
);

module.exports = router;
