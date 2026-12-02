'use strict';

const express = require('express');
const path = require('node:path');
const { getDb } = require('../db/db');
const { getRepo, upsertRepo } = require('../services/publisher');
const { asyncHandler } = require('../middleware/errors');

const router = express.Router();
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;
const MAX_IMAGES_PER_REPO = 30;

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

function imageMetadata(row) {
  return {
    id: Number(row.id),
    repo_source: row.repo_source,
    file_name: row.file_name,
    content_type: row.content_type,
    file_size: Number(row.file_size),
    created_at: row.created_at,
  };
}

// Détecte le type réel de l'image depuis ses premiers octets (magic bytes),
// pour ne pas dépendre du Content-Type déclaré par le client (qui ment parfois).
function detectImageType(data) {
  if (!Buffer.isBuffer(data) || data.length < 8 || data.length > MAX_IMAGE_SIZE) return null;
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (data.length >= 12 && data.subarray(0, 4).toString('latin1') === 'RIFF' && data.subarray(8, 12).toString('latin1') === 'WEBP') {
    return 'image/webp';
  }
  if (data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46) return 'image/gif';
  return null;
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

router.get(
  '/:fullName/images',
  asyncHandler(async (req, res) => {
    const fullName = decodeURIComponent(req.params.fullName);
    if (!(await getRepo(fullName))) return res.status(404).json({ error: 'Dépôt introuvable' });
    const images = await getDb()
      .prepare(
        'SELECT id, repo_source, file_name, content_type, file_size, created_at FROM repo_images WHERE repo_source = ? ORDER BY created_at DESC, id DESC'
      )
      .all(fullName);
    return res.json({ data: images.map(imageMetadata), total: images.length });
  })
);

router.post(
  '/:fullName/images',
  express.raw({ type: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/octet-stream'], limit: MAX_IMAGE_SIZE }),
  asyncHandler(async (req, res) => {
    const db = getDb();
    const fullName = decodeURIComponent(req.params.fullName);
    if (!(await getRepo(fullName))) {
      const post = await db.prepare('SELECT id FROM posts WHERE repo_source = ? LIMIT 1').get(fullName);
      if (!post) return res.status(404).json({ error: 'Aucune publication trouvée pour ce dépôt.' });
      await upsertRepo(fullName);
    }

    const data = req.body;
    const contentType = detectImageType(data);
    if (!contentType) {
      return res.status(400).json({
        error: `Fichier invalide. Choisis une image JPG, PNG, WEBP ou GIF de moins de ${MAX_IMAGE_SIZE / 1024 / 1024} Mo.`,
      });
    }

    const count = await db
      .prepare('SELECT COUNT(*) AS total FROM repo_images WHERE repo_source = ?')
      .get(fullName);
    if (Number(count.total) >= MAX_IMAGES_PER_REPO) {
      return res.status(409).json({ error: `Un dépôt peut conserver au maximum ${MAX_IMAGES_PER_REPO} images.` });
    }

    let fileName = req.get('x-file-name') || 'image';
    try {
      fileName = decodeURIComponent(fileName);
    } catch {
      return res.status(400).json({ error: 'Nom de fichier invalide.' });
    }
    fileName = path.basename(fileName).replace(/[\u0000-\u001f]/g, '').slice(0, 255);
    if (!fileName) return res.status(400).json({ error: 'Nom de fichier invalide.' });

    const ts = new Date().toISOString();
    const result = await db
      .prepare(
        `INSERT INTO repo_images (repo_source, file_name, content_type, file_size, file_data, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(fullName, fileName, contentType, data.length, data, ts);
    const image = await db
      .prepare(
        'SELECT id, repo_source, file_name, content_type, file_size, created_at FROM repo_images WHERE id = ?'
      )
      .get(result.lastInsertRowid);
    return res.status(201).json(imageMetadata(image));
  })
);

router.get(
  '/:fullName/images/:imageId/content',
  asyncHandler(async (req, res) => {
    const fullName = decodeURIComponent(req.params.fullName);
    const imageId = Number(req.params.imageId);
    const image = await getDb()
      .prepare('SELECT content_type, file_data FROM repo_images WHERE id = ? AND repo_source = ?')
      .get(imageId, fullName);
    if (!image) return res.status(404).json({ error: 'Image introuvable' });
    return res
      .type(image.content_type)
      .set('Cache-Control', 'private, max-age=3600')
      .send(Buffer.from(image.file_data));
  })
);

router.delete(
  '/:fullName/images/:imageId',
  asyncHandler(async (req, res) => {
    const fullName = decodeURIComponent(req.params.fullName);
    const result = await getDb()
      .prepare('DELETE FROM repo_images WHERE id = ? AND repo_source = ?')
      .run(Number(req.params.imageId), fullName);
    if (!result.changes) return res.status(404).json({ error: 'Image introuvable' });
    return res.json({ ok: true });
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
