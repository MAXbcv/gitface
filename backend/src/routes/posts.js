'use strict';

const express = require('express');
const { getDb, nowIso, audit } = require('../db/db');
const {
  publishPost,
  approvePost,
  regeneratePost,
  serializePost,
} = require('../services/publisher');
const { truncate, MAX_MESSAGE_LENGTH } = require('../services/github');
const { asyncHandler } = require('../middleware/errors');

const router = express.Router();
const VALID_STATUSES = [
  'pending',
  'pending_approval',
  'publishing',
  'published',
  'failed',
  'cancelled',
];

function parsePagination(query) {
  const limit = Math.min(Math.max(Number.parseInt(query.limit, 10) || 50, 1), 200);
  const offset = Math.max(Number.parseInt(query.offset, 10) || 0, 0);
  return { limit, offset };
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const db = getDb();
    const { limit, offset } = parsePagination(req.query);
    const where = [];
    const params = [];

    if (req.query.statut || req.query.status) {
      const statut = req.query.statut || req.query.status;
      if (!VALID_STATUSES.includes(statut)) {
        return res
          .status(400)
          .json({ error: `Statut invalide. Valeurs : ${VALID_STATUSES.join(', ')}` });
      }
      where.push('statut = ?');
      params.push(statut);
    }
    if (req.query.repo) {
      where.push('repo_source = ?');
      params.push(req.query.repo);
    }
    if (req.query.event_type) {
      where.push('event_type = ?');
      params.push(req.query.event_type);
    }
    if (req.query.q) {
      where.push('(contenu LIKE ? OR repo_source LIKE ? OR title LIKE ?)');
      const term = `%${req.query.q}%`;
      params.push(term, term, term);
    }
    if (req.query.since) {
      where.push('created_at >= ?');
      params.push(req.query.since);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const order = req.query.order === 'asc' ? 'ASC' : 'DESC';

    const total = Number(
      (await db.prepare(`SELECT COUNT(*) AS n FROM posts ${whereSql}`).get(...params)).n
    );
    const rows = await db
      .prepare(
        `SELECT * FROM posts ${whereSql} ORDER BY created_at ${order}, id ${order} LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);

    return res.json({
      data: rows.map(serializePost),
      total,
      limit,
      offset,
      has_more: offset + rows.length < total,
    });
  })
);

router.get(
  '/stats',
  asyncHandler(async (req, res) => {
    const db = getDb();
    const byStatus = await db
      .prepare('SELECT statut, COUNT(*) AS n FROM posts GROUP BY statut')
      .all();
    const byRepo = await db
      .prepare(
        `SELECT repo_source, COUNT(*) AS total,
                SUM(CASE WHEN statut = 'published' THEN 1 ELSE 0 END) AS published,
                SUM(CASE WHEN statut = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM posts GROUP BY repo_source ORDER BY total DESC`
      )
      .all();

    // Cutoff calculé en JS pour rester portable SQLite / PostgreSQL.
    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const daily = await db
      .prepare(
        `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS total,
                SUM(CASE WHEN statut = 'published' THEN 1 ELSE 0 END) AS published,
                SUM(CASE WHEN statut = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM posts
         WHERE created_at >= ?
         GROUP BY substr(created_at, 1, 10) ORDER BY day ASC`
      )
      .all(cutoff);

    const counts = Object.fromEntries(VALID_STATUSES.map((s) => [s, 0]));
    byStatus.forEach((row) => {
      counts[row.statut] = Number(row.n);
    });
    const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
    const finished = counts.published + counts.failed;
    const successRate = finished ? Math.round((counts.published / finished) * 1000) / 10 : null;

    res.json({
      total,
      counts,
      success_rate: successRate,
      by_repo: byRepo.map((r) => ({
        repo_source: r.repo_source,
        total: Number(r.total),
        published: Number(r.published || 0),
        failed: Number(r.failed || 0),
      })),
      daily: daily.map((d) => ({
        day: d.day,
        total: Number(d.total),
        published: Number(d.published || 0),
        failed: Number(d.failed || 0),
      })),
    });
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const db = getDb();
    const post = await db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post introuvable' });

    const events = (await db
      .prepare('SELECT * FROM audit_log WHERE post_id = ? ORDER BY created_at ASC, id ASC')
      .all(post.id)).map((e) => ({ ...e, metadata: e.metadata ? JSON.parse(e.metadata) : null }));

    return res.json({ ...serializePost(post), events });
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const db = getDb();
    const { contenu, repo_source: repoSource, link, title } = req.body || {};
    if (!contenu || !String(contenu).trim()) {
      return res.status(400).json({ error: 'Le champ « contenu » est obligatoire.' });
    }
    if (String(contenu).length > MAX_MESSAGE_LENGTH) {
      return res.status(400).json({ error: `Le message dépasse ${MAX_MESSAGE_LENGTH} caractères.` });
    }

    const ts = nowIso();
    const result = await db
      .prepare(
        `INSERT INTO posts (repo_source, event_type, event_ref, title, contenu, link, statut,
           attempts, dedup_key, created_at, updated_at)
         VALUES (?, 'manual', NULL, ?, ?, ?, 'pending', 0, NULL, ?, ?)`
      )
      .run(repoSource || 'manuel', title || null, String(contenu).trim(), link || null, ts, ts);

    const post = await db.prepare('SELECT * FROM posts WHERE id = ?').get(result.lastInsertRowid);
    await audit(post.id, 'created', 'Post créé manuellement');
    return res.status(201).json(serializePost(post));
  })
);

router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const db = getDb();
    const post = await db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post introuvable' });
    if (!['pending', 'pending_approval', 'failed'].includes(post.statut)) {
      return res
        .status(409)
        .json({ error: `Impossible de modifier un post au statut « ${post.statut} ».` });
    }

    const { contenu, title } = req.body || {};
    if (contenu === undefined && title === undefined) {
      return res.status(400).json({ error: 'Aucun champ à modifier (contenu, title).' });
    }
    if (contenu !== undefined) {
      if (!String(contenu).trim()) return res.status(400).json({ error: 'Le contenu ne peut pas être vide.' });
      if (String(contenu).length > MAX_MESSAGE_LENGTH) {
        return res.status(400).json({ error: `Le message dépasse ${MAX_MESSAGE_LENGTH} caractères.` });
      }
    }

    const ts = nowIso();
    await db
      .prepare(
        `UPDATE posts SET contenu = COALESCE(?, contenu), title = COALESCE(?, title), updated_at = ?
         WHERE id = ?`
      )
      .run(contenu === undefined ? null : String(contenu).trim(), title ?? null, ts, post.id);

    await audit(post.id, 'edited', 'Contenu modifié avant publication');
    return res.json(serializePost(await db.prepare('SELECT * FROM posts WHERE id = ?').get(post.id)));
  })
);

router.post(
  '/:id/retry',
  asyncHandler(async (req, res) => {
    const db = getDb();
    const post = await db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post introuvable' });
    if (!['failed', 'pending', 'pending_approval'].includes(post.statut)) {
      return res
        .status(409)
        .json({ error: 'Seuls les posts échoués ou en attente peuvent être relancés.' });
    }

    const result = await publishPost(post.id);
    if (!result.ok) {
      return res.status(result.status || 500).json({ error: result.error, post: result.post });
    }
    return res.json({ ok: true, post: result.post, mocked: result.mocked });
  })
);

router.post(
  '/:id/approve',
  asyncHandler(async (req, res) => {
    const result = await approvePost(req.params.id);
    if (!result.ok) {
      return res.status(result.status || 500).json({ error: result.error, post: result.post });
    }
    return res.json({ ok: true, post: result.post, mocked: result.mocked });
  })
);

router.post(
  '/:id/regenerate',
  asyncHandler(async (req, res) => {
    const result = await regeneratePost(req.params.id);
    if (!result.ok) {
      return res.status(result.status || 500).json({ error: result.error, post: result.post });
    }
    return res.json({ ok: true, post: result.post, ai: result.ai });
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const db = getDb();
    const post = await db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post introuvable' });
    if (!['pending', 'pending_approval', 'failed'].includes(post.statut)) {
      return res
        .status(409)
        .json({ error: `Impossible d’annuler un post au statut « ${post.statut} ».` });
    }

    const ts = nowIso();
    await db.prepare("UPDATE posts SET statut = 'cancelled', updated_at = ? WHERE id = ?").run(ts, post.id);
    await audit(post.id, 'cancelled', 'Post annulé depuis l’application');
    return res.json(serializePost(await db.prepare('SELECT * FROM posts WHERE id = ?').get(post.id)));
  })
);

module.exports = router;
module.exports.VALID_STATUSES = VALID_STATUSES;
