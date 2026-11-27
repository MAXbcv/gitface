'use strict';

const express = require('express');
const { getDb, getDbKind, getDriverName } = require('../db/db');
const { config } = require('../config');
const { isMockMode } = require('../services/facebook');
const { isMockMode: fcmMock } = require('../services/fcm');
const { asyncHandler } = require('../middleware/errors');

const router = express.Router();
const startedAt = Date.now();

router.get(
  '/',
  asyncHandler(async (req, res) => {
    let database = { ok: true, kind: getDbKind(), driver: getDriverName() };
    try {
      await getDb().prepare('SELECT 1 AS ok').get();
    } catch (err) {
      database = { ok: false, kind: getDbKind(), driver: getDriverName(), error: err.message };
    }

    res.json({
      ok: database.ok,
      env: config.env,
      version: require('../../package.json').version,
      uptime_seconds: Math.round((Date.now() - startedAt) / 1000),
      integrations: {
        facebook: (await isMockMode()) ? 'mock' : 'live',
        fcm: fcmMock() ? 'mock' : 'live',
        github_signature: Boolean(config.githubWebhookSecret),
        ai: config.aiEnabled ? 'enabled' : 'disabled',
      },
      database,
    });
  })
);

module.exports = router;
