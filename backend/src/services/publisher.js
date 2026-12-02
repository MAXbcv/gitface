'use strict';

const { getDb, nowIso, getSetting, getBoolSetting, audit } = require('../db/db');
const { config } = require('../config');
const { publishToPage, deleteFromPage, FacebookError } = require('./facebook');
const { sendPush } = require('./fcm');
const { buildPostContent, findRepositoryImage, truncate } = require('./github');
const { generateDescription } = require('./ai');
const { createLogger } = require('../utils/logger');

const log = createLogger('publisher');

const PUBLISHABLE_STATUSES = ['pending', 'pending_approval', 'failed'];

async function getRepo(fullName) {
  if (!fullName) return null;
  return (await getDb().prepare('SELECT * FROM repos WHERE full_name = ?').get(fullName)) || null;
}

async function upsertRepo(fullName, data = {}) {
  const db = getDb();
  const existing = await getRepo(fullName);
  const ts = nowIso();
  if (existing) {
    await db
      .prepare(
        `UPDATE repos SET
           display_name = COALESCE(?, display_name),
           page_id = COALESCE(?, page_id),
           access_token = COALESCE(?, access_token),
           template_push = COALESCE(?, template_push),
           template_release = COALESCE(?, template_release),
           auto_publish = COALESCE(?, auto_publish),
           enabled = COALESCE(?, enabled),
           updated_at = ?
         WHERE full_name = ?`
      )
      .run(
        data.display_name ?? null,
        data.page_id ?? null,
        data.access_token ?? null,
        data.template_push ?? null,
        data.template_release ?? null,
        data.auto_publish === undefined ? null : data.auto_publish ? 1 : 0,
        data.enabled === undefined ? null : data.enabled ? 1 : 0,
        ts,
        fullName
      );
    return getRepo(fullName);
  }

  await db
    .prepare(
      `INSERT INTO repos (full_name, display_name, page_id, access_token, template_push,
         template_release, auto_publish, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      fullName,
      data.display_name || fullName,
      data.page_id || null,
      data.access_token || null,
      data.template_push || null,
      data.template_release || null,
      data.auto_publish === undefined ? 1 : data.auto_publish ? 1 : 0,
      data.enabled === undefined ? 1 : data.enabled ? 1 : 0,
      ts,
      ts
    );
  return getRepo(fullName);
}

async function resolveTemplate(repo, eventType) {
  if (eventType === 'release') {
    return repo?.template_release || (await getSetting('template_release'));
  }
  return repo?.template_push || (await getSetting('template_push'));
}

function serializePost(row) {
  if (!row) return null;
  return {
    ...row,
    attempts: Number(row.attempts || 0),
    ai_provider: row.ai_provider || null,
    ai_model: row.ai_model || null,
    include_event_image: Boolean(Number(row.include_event_image ?? 1)),
  };
}

/**
 * Crée un post à partir d'un événement GitHub normalisé.
 * Retourne { created, post, reason, autoPublish, context }.
 */
async function createPostFromEvent(event) {
  const db = getDb();
  const repo = (await getRepo(event.repo)) || (await upsertRepo(event.repo));
  if (repo && !repo.enabled) {
    return { created: false, reason: 'dépôt désactivé', post: null, autoPublish: false };
  }
  const template = await resolveTemplate(repo, event.eventType);
  const contenu = buildPostContent({ template, context: event.context });

  if (!contenu) {
    return { created: false, reason: 'template vide', post: null };
  }

  if (event.dedupKey) {
    const duplicate = await db.prepare('SELECT * FROM posts WHERE dedup_key = ?').get(event.dedupKey);
    if (duplicate) return { created: false, reason: 'doublon', post: serializePost(duplicate) };
  }

  const autoPublish = repo
    ? Boolean(repo.auto_publish)
    : (await getSetting('auto_publish', '1')) === '1';
  const ts = nowIso();

  const result = await db
    .prepare(
      `INSERT INTO posts (repo_source, event_type, event_ref, title, contenu, link, image_url, statut,
         attempts, dedup_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?, ?)`
    )
    .run(
      event.repo,
      event.eventType,
      event.ref || null,
      event.title || null,
      contenu,
      event.link || null,
      event.context?.image_url || null,
      event.dedupKey || null,
      ts,
      ts
    );

  const post = await db.prepare('SELECT * FROM posts WHERE id = ?').get(result.lastInsertRowid);
  await audit(post.id, 'created', `Post créé depuis un événement ${event.eventType}`, {
    repo: event.repo,
    ref: event.ref,
  });

  return { created: true, post: serializePost(post), autoPublish, context: event.context };
}

/** Contexte minimal reconstruit depuis un post (pour régénérer sans payload GitHub). */
function contextFromPost(post) {
  return {
    repo: post.repo_source,
    eventType: post.event_type,
    title: post.title,
    branch: post.event_ref,
    commitMessages: [],
    files: [],
    releaseNotes: post.event_type === 'release' ? post.contenu : '',
    currentContent: post.contenu,
  };
}

/**
 * Génère (si possible) la description IA puis publie ou met en attente de
 * validation. C'est le point d'entrée utilisé par le webhook.
 */
async function generateAndPublish(postId, context = null) {
  const db = getDb();
  let post = await db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
  if (!post) return { ok: false, error: 'Post introuvable' };
  if (!['pending', 'pending_approval'].includes(post.statut)) {
    return { ok: false, error: `Post au statut « ${post.statut} » : pas de génération.` };
  }

  if (context && !context.image_url && context.image_ref) {
    const repositoryImage = await findRepositoryImage(context.repo || post.repo_source, context.image_ref, {
      privateRepo: context.repo_private,
      token: config.githubToken,
    });
    if (repositoryImage) {
      await db
        .prepare('UPDATE posts SET image_url = ?, updated_at = ? WHERE id = ?')
        .run(repositoryImage, nowIso(), postId);
      post.image_url = repositoryImage;
    }
  }

  const aiEnabled = await getBoolSetting('ai_enabled', config.aiEnabled);
  let aiResult = null;

  if (aiEnabled) {
    const ctx = context || contextFromPost(post);
    aiResult = await generateDescription({
      repo: ctx.repo || post.repo_source,
      eventType: ctx.eventType || post.event_type,
      title: ctx.title || post.title,
      branch: ctx.branch || post.event_ref,
      commitMessages: ctx.commitMessages || ctx.commit_messages || [],
      files: ctx.files || [],
      releaseNotes: ctx.releaseNotes || ctx.release_notes || '',
      currentContent: post.contenu,
    });

    if (aiResult.ok) {
      await db
        .prepare(
          `UPDATE posts SET contenu = ?, ai_provider = ?, ai_model = ?, updated_at = ? WHERE id = ?`
        )
        .run(aiResult.text, aiResult.provider, aiResult.model, nowIso(), postId);
      await audit(postId, 'ai_generated', `Description générée par ${aiResult.provider}`, {
        model: aiResult.model,
      });
      post = await db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
    } else {
      await audit(postId, 'ai_failed', aiResult.error || 'Échec de la génération IA', {
        provider: aiResult.provider || null,
      });
    }
  }

  const requireApproval = await getBoolSetting('ai_require_approval', config.aiRequireApproval);
  const autoPublishSetting = await getBoolSetting('auto_publish', config.autoPublish);

  if (requireApproval || !autoPublishSetting) {
    await db
      .prepare("UPDATE posts SET statut = 'pending_approval', updated_at = ? WHERE id = ?")
      .run(nowIso(), postId);
    await audit(postId, 'awaiting_approval', 'Post en attente de validation manuelle', {
      ai: Boolean(aiResult?.ok),
    });
    const updated = serializePost(await db.prepare('SELECT * FROM posts WHERE id = ?').get(postId));
    await notifyStatus(updated, { manual: true });
    return { ok: true, post: updated, ai: aiResult, awaitingApproval: true };
  }

  const result = await publishPost(postId);
  return { ...result, ai: aiResult };
}

async function notifyStatus(post, { manual = false } = {}) {
  const db = getDb();
  const tokens = (await db.prepare('SELECT token FROM devices WHERE enabled = 1').all()).map(
    (row) => row.token
  );

  if (!tokens.length) return;

  let title;
  let body;
  if (post.statut === 'published') {
    title = 'Publié sur Facebook ✅';
    body = `${post.repo_source} · ${truncate(post.contenu.replace(/\n+/g, ' '), 120)}`;
  } else if (post.statut === 'failed') {
    title = 'Publication échouée ❌';
    body = `${post.repo_source} · ${truncate(post.error || 'Erreur inconnue', 120)}`;
  } else if (post.statut === 'pending_approval') {
    title = 'Description IA à valider ⏳';
    body = `${post.repo_source} · ${truncate(post.contenu.replace(/\n+/g, ' '), 120)}`;
  } else if (manual) {
    title = 'Post en attente de validation ⏳';
    body = `${post.repo_source} · ${truncate(post.contenu.replace(/\n+/g, ' '), 120)}`;
  } else {
    return;
  }

  try {
    const result = await sendPush(tokens, {
      title,
      body,
      data: { postId: post.id, statut: post.statut, repo: post.repo_source, route: `/post/${post.id}` },
    });
    if (result.invalidTokens?.length) {
      for (const token of result.invalidTokens) {
        // eslint-disable-next-line no-await-in-loop
        await db.prepare('DELETE FROM devices WHERE token = ?').run(token);
      }
    }
  } catch (err) {
    log.error('Échec de l’envoi des notifications', { error: err.message, postId: post.id });
  }
}

/**
 * Publie (ou republie) un post. Idempotent : refuse un post déjà publié
 * ou actuellement en cours de publication.
 */
async function publishPost(postId, { force = false } = {}) {
  const db = getDb();
  const post = await db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
  if (!post) return { ok: false, status: 404, error: 'Post introuvable' };

  if (post.statut === 'published' && !force) {
    return { ok: false, status: 409, error: 'Post déjà publié', post: serializePost(post) };
  }
  if (post.statut === 'cancelled') {
    return { ok: false, status: 409, error: 'Post annulé', post: serializePost(post) };
  }

  const repo = await getRepo(post.repo_source);
  if (repo && !repo.enabled) {
    return {
      ok: false,
      status: 409,
      error: 'Ce dépôt est désactivé. Réactivez-le avant de publier.',
      post: serializePost(post),
    };
  }

  const maxAttempts = Math.max(
    1,
    Number.parseInt(await getSetting('max_attempts', String(config.maxPublishAttempts)), 10) ||
    config.maxPublishAttempts
  );
  if (!force && Number(post.attempts || 0) >= maxAttempts) {
    return {
      ok: false,
      status: 409,
      error: `Limite de ${maxAttempts} tentative(s) atteinte. Augmentez « Tentatives maximales » dans les réglages si nécessaire.`,
      post: serializePost(post),
    };
  }

  const ts = nowIso();
  const claimStatuses = force
    ? ['pending', 'pending_approval', 'failed', 'published']
    : ['pending', 'pending_approval', 'failed'];
  const placeholders = claimStatuses.map(() => '?').join(', ');
  const claim = await db
    .prepare(
      `UPDATE posts SET statut = 'publishing', attempts = ${force ? 1 : 'attempts + 1'},
         error = NULL, updated_at = ?
       WHERE id = ? AND statut IN (${placeholders})`
    )
    .run(ts, postId, ...claimStatuses);

  if (claim.changes === 0) {
    const current = await db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
    return {
      ok: false,
      status: 409,
      error: 'Publication déjà en cours',
      post: serializePost(current),
    };
  }

  const pageId = repo?.page_id || null;
  const accessToken = repo?.access_token || null;

  try {
    const images = [];
    if (post.image_url && Boolean(Number(post.include_event_image ?? 1))) {
      images.push({ url: post.image_url });
    }
    const uploadedImages = await db
      .prepare(
        `SELECT ri.file_name, ri.content_type, ri.file_data
         FROM post_images pi JOIN repo_images ri ON ri.id = pi.repo_image_id
         WHERE pi.post_id = ? ORDER BY pi.position ASC, pi.repo_image_id ASC`
      )
      .all(postId);
    for (const image of uploadedImages) {
      images.push({
        data: image.file_data,
        fileName: image.file_name,
        contentType: image.content_type,
      });
    }

    const result = await publishToPage({
      message: post.contenu,
      link: post.link,
      images,
      pageId,
      accessToken,
    });

    const publishedAt = nowIso();
    await db
      .prepare(
        `UPDATE posts SET statut = 'published', fb_post_id = ?, published_at = ?, updated_at = ?
         WHERE id = ?`
      )
      .run(result.id, publishedAt, publishedAt, postId);

    await audit(postId, 'published', `Publié sur Facebook (${result.mocked ? 'mock' : 'live'})`, {
      fbPostId: result.id,
    });

    const updated = serializePost(await db.prepare('SELECT * FROM posts WHERE id = ?').get(postId));
    await notifyStatus(updated);
    return { ok: true, post: updated, mocked: result.mocked };
  } catch (err) {
    const message = err instanceof FacebookError ? err.message : String(err.message || err);
    const failedAt = nowIso();
    await db
      .prepare(`UPDATE posts SET statut = 'failed', error = ?, updated_at = ? WHERE id = ?`)
      .run(truncate(message, 1000), failedAt, postId);

    await audit(postId, 'failed', message, {
      code: err.code,
      status: err.status,
      retryable: err.retryable,
    });

    const updated = serializePost(await db.prepare('SELECT * FROM posts WHERE id = ?').get(postId));
    await notifyStatus(updated);
    log.warn('Publication échouée', { postId, error: message, retryable: err.retryable });
    return { ok: false, status: 502, error: message, post: updated };
  }
}

/**
 * Republie un post déjà publié, éventuellement avec de nouvelles images.
 * - mode « new »     : crée une nouvelle publication (l’ancienne reste en ligne).
 * - mode « replace » : supprime l’ancienne publication Facebook puis en crée une nouvelle.
 */
async function republishPost(postId, { mode = 'new' } = {}) {
  const db = getDb();
  const post = await db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
  if (!post) return { ok: false, status: 404, error: 'Post introuvable' };
  if (post.statut !== 'published') {
    return {
      ok: false,
      status: 409,
      error: `Ce post n’est pas publié (statut « ${post.statut} »).`,
      post: serializePost(post),
    };
  }

  const normalized = mode === 'replace' ? 'replace' : 'new';

  if (normalized === 'replace' && post.fb_post_id) {
    const repo = await getRepo(post.repo_source);
    try {
      await deleteFromPage({
        fbPostId: post.fb_post_id,
        pageId: repo?.page_id || null,
        accessToken: repo?.access_token || null,
      });
      await audit(postId, 'fb_deleted', 'Ancienne publication Facebook supprimée (remplacement)', {
        fbPostId: post.fb_post_id,
      });
    } catch (err) {
      const message = err instanceof FacebookError ? err.message : String(err.message || err);
      await audit(postId, 'fb_delete_failed', `Échec de la suppression Facebook : ${message}`);
      return { ok: false, status: 502, error: message, post: serializePost(post) };
    }
  }

  const result = await publishPost(postId, { force: true });
  if (result.ok) {
    await audit(
      postId,
      normalized === 'replace' ? 'republished_replaced' : 'republished',
      normalized === 'replace'
        ? 'Publication remplacée sur Facebook'
        : 'Nouvelle publication créée sur Facebook'
    );
  }
  return { ...result, mode: normalized };
}

/** Approuve un post en attente de validation et le publie. */
async function approvePost(postId) {
  const db = getDb();
  const post = await db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
  if (!post) return { ok: false, status: 404, error: 'Post introuvable' };
  if (!['pending_approval', 'pending', 'failed'].includes(post.statut)) {
    return {
      ok: false,
      status: 409,
      error: `Impossible d’approuver un post au statut « ${post.statut} ».`,
      post: serializePost(post),
    };
  }
  await audit(postId, 'approved', 'Post approuvé depuis l’application');
  return publishPost(postId);
}

/** Régénère la description IA d'un post sans le publier. */
async function regeneratePost(postId) {
  const db = getDb();
  const post = await db.prepare('SELECT * FROM posts WHERE id = ?').get(postId);
  if (!post) return { ok: false, status: 404, error: 'Post introuvable' };
  if (post.statut === 'published') {
    return { ok: false, status: 409, error: 'Impossible de régénérer un post déjà publié.' };
  }

  const ctx = contextFromPost(post);
  const result = await generateDescription({
    repo: ctx.repo,
    eventType: ctx.eventType,
    title: ctx.title,
    branch: ctx.branch,
    commitMessages: ctx.commitMessages,
    files: ctx.files,
    releaseNotes: ctx.releaseNotes,
    currentContent: post.contenu,
  });

  if (!result.ok) {
    await audit(postId, 'ai_failed', result.error || 'Échec de la régénération', {
      provider: result.provider || null,
    });
    return { ok: false, status: 502, error: result.error || 'Échec de la génération IA', post: serializePost(post) };
  }

  await db
    .prepare(`UPDATE posts SET contenu = ?, ai_provider = ?, ai_model = ?, updated_at = ? WHERE id = ?`)
    .run(result.text, result.provider, result.model, nowIso(), postId);
  await audit(postId, 'ai_generated', `Description régénérée par ${result.provider}`, {
    model: result.model,
  });

  return {
    ok: true,
    post: serializePost(await db.prepare('SELECT * FROM posts WHERE id = ?').get(postId)),
    ai: result,
  };
}

/**
 * Traite les posts en attente (utile après un crash). Ne touche jamais aux
 * posts en attente de validation manuelle.
 */
async function processPending({ limit = 20 } = {}) {
  const db = getDb();
  const pending = await db
    .prepare("SELECT id FROM posts WHERE statut = 'pending' ORDER BY created_at ASC LIMIT ?")
    .all(limit);

  const results = [];
  for (const row of pending) {
    // eslint-disable-next-line no-await-in-loop
    results.push(await publishPost(row.id));
  }
  return results;
}

async function getDeviceTokens() {
  return (await getDb().prepare('SELECT token FROM devices WHERE enabled = 1').all()).map(
    (row) => row.token
  );
}

module.exports = {
  getRepo,
  upsertRepo,
  resolveTemplate,
  createPostFromEvent,
  generateAndPublish,
  publishPost,
  republishPost,
  approvePost,
  regeneratePost,
  processPending,
  notifyStatus,
  serializePost,
  getDeviceTokens,
  contextFromPost,
  PUBLISHABLE_STATUSES,
};
