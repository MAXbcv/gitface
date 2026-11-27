'use strict';

const express = require('express');
const { config } = require('../config');
const { getDb, nowIso, audit } = require('../db/db');
const { verifyGithubSignature } = require('../utils/security');
const { parseGithubEvent } = require('../services/github');
const { createPostFromEvent, generateAndPublish, notifyStatus } = require('../services/publisher');
const { createLogger } = require('../utils/logger');

const log = createLogger('webhook');
const router = express.Router();

router.get('/', (req, res) => {
  res.json({
    ok: true,
    message: 'Webhook GitHub prêt. Configurez un webhook POST sur cette URL.',
    events: ['push', 'release', 'ping'],
  });
});

router.post('/', express.raw({ type: '*/*', limit: '2mb' }), async (req, res, next) => {
  try {
    const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
    const signature = req.get('x-hub-signature-256');
    const eventName = req.get('x-github-event') || 'unknown';
    const deliveryId = req.get('x-github-delivery') || null;

    if (config.githubWebhookSecret) {
      if (!verifyGithubSignature(rawBody, signature, config.githubWebhookSecret)) {
        log.warn('Signature de webhook invalide', { event: eventName, deliveryId });
        return res.status(401).json({ error: 'Signature GitHub invalide.' });
      }
    } else if (config.env === 'production') {
      return res.status(500).json({ error: 'GITHUB_WEBHOOK_SECRET non configuré.' });
    } else {
      log.warn('Webhook reçu sans vérification de signature (développement).');
    }

    let payload;
    try {
      payload = JSON.parse(rawBody.toString('utf8') || '{}');
    } catch {
      return res.status(400).json({ error: 'Payload JSON invalide.' });
    }

    const db = getDb();

    if (deliveryId) {
      const existing = await db.prepare('SELECT id FROM deliveries WHERE id = ?').get(deliveryId);
      if (existing) {
        log.info('Livraison déjà traitée', { deliveryId, event: eventName });
        return res.status(200).json({ ok: true, duplicate: true });
      }
      await db
        .prepare('INSERT INTO deliveries (id, event, repo, received_at) VALUES (?, ?, ?, ?)')
        .run(deliveryId, eventName, payload.repository?.full_name || null, nowIso());
    }

    const event = parseGithubEvent(eventName, payload);

    if (!event) {
      return res.status(400).json({ error: 'Payload non exploitable.' });
    }

    if (event.kind === 'ping') {
      log.info('Ping GitHub reçu', { repo: event.repo });
      return res.status(200).json({ ok: true, pong: true, repo: event.repo });
    }

    if (event.kind === 'ignored') {
      log.info('Événement ignoré', { event: eventName, reason: event.reason });
      return res.status(200).json({ ok: true, ignored: true, reason: event.reason });
    }

    const { created, post, reason, autoPublish, context } = await createPostFromEvent(event);

    if (!created) {
      log.info('Aucun post créé', { reason, postId: post?.id });
      return res.status(200).json({ ok: true, created: false, reason, post });
    }

    await audit(post.id, 'webhook', `Webhook ${eventName} reçu`, { deliveryId, repo: event.repo });

    // Réponse immédiate à GitHub (timeout de 10 s) ; génération IA + publication
    // en arrière-plan.
    res.status(202).json({ ok: true, created: true, autoPublish, post });

    setImmediate(async () => {
      try {
        await generateAndPublish(post.id, context);
      } catch (err) {
        log.error('Erreur de génération/publication en arrière-plan', {
          postId: post.id,
          error: err.message,
        });
        await notifyStatus(post, { manual: true }).catch(() => {});
      }
    });

    return undefined;
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
