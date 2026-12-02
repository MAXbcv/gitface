'use strict';

const { config } = require('../config');
const { createLogger } = require('../utils/logger');
const { getSecret } = require('../db/secrets');

const log = createLogger('facebook');

/** Une clé enregistrée depuis l'app (table settings, chiffrée) prime sur le .env,
 * ce qui permet de la changer sans redéployer le serveur. */
async function resolvePageId(pageId) {
  return pageId || (await getSecret('fb_page_id')) || config.fbPageId;
}

async function resolveAccessToken(accessToken) {
  return accessToken || (await getSecret('fb_page_access_token')) || config.fbPageAccessToken;
}

class FacebookError extends Error {
  constructor(message, { status, code, subcode, retryable = false, body } = {}) {
    super(message);
    this.name = 'FacebookError';
    this.status = status;
    this.code = code;
    this.subcode = subcode;
    this.retryable = retryable;
    this.body = body;
  }
}

async function isMockMode() {
  return config.fbMock || !(await resolveAccessToken()) || !(await resolvePageId());
}

/**
 * Appelle la Graph API et normalise la réponse/les erreurs.
 * En mode mock (dev / tests), aucun appel réseau n’est effectué par les
 * fonctions publiques.
 */
async function graphJson(url, { method = 'POST', body, headers = {} } = {}) {
  let response;
  try {
    response = await fetch(url, {
      method,
      ...(Object.keys(headers).length ? { headers } : {}),
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(config.requestTimeoutMs),
    });
  } catch (err) {
    throw new FacebookError(`Impossible de joindre la Graph API : ${err.message}`, {
      retryable: true,
    });
  }

  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }

  if (!response.ok || json.error) {
    const fbError = json.error || {};
    const code = fbError.code;
    const retryable = [1, 2, 4, 17, 32, 341, 613].includes(code) || response.status >= 500;
    throw new FacebookError(fbError.message || `Erreur Graph API (HTTP ${response.status})`, {
      status: response.status,
      code,
      subcode: fbError.error_subcode,
      retryable,
      body: json,
    });
  }
  return json;
}

async function uploadUnpublishedPhoto(image, targetPage, token) {
  const url = `https://graph.facebook.com/${config.fbGraphVersion}/${encodeURIComponent(targetPage)}/photos`;
  const form = new FormData();
  if (image.url) {
    form.set('url', image.url);
  } else {
    form.set(
      'source',
      new Blob([image.data], { type: image.contentType || 'image/jpeg' }),
      image.fileName || 'image.jpg'
    );
  }
  form.set('published', 'false');
  form.set('access_token', token);
  const result = await graphJson(url, { body: form });
  if (!result.id) {
    throw new FacebookError('La Graph API n’a pas retourné l’identifiant de la photo.', {
      body: result,
      retryable: false,
    });
  }
  return result.id;
}

async function publishToPage({ message, link, images = [], imageUrl, pageId, accessToken } = {}) {
  const targetPage = await resolvePageId(pageId);
  const token = await resolveAccessToken(accessToken);
  const media = [...images];
  if (imageUrl) media.unshift({ url: imageUrl });

  if (!message || !String(message).trim()) {
    throw new FacebookError('Le message à publier est vide.', { retryable: false });
  }

  if (config.fbMock || !token || !targetPage) {
    const id = `mock_${targetPage || 'page'}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    log.info('Publication simulée (mode mock)', {
      pageId: targetPage || 'mock',
      length: message.length,
      imageCount: media.length,
    });
    return { id, mocked: true };
  }

  let json;
  const endpoint = `https://graph.facebook.com/${config.fbGraphVersion}/${encodeURIComponent(targetPage)}`;
  if (media.length) {
    const photoIds = [];
    for (const image of media) {
      // eslint-disable-next-line no-await-in-loop
      photoIds.push(await uploadUnpublishedPhoto(image, targetPage, token));
    }
    const body = new URLSearchParams();
    body.set('message', [String(message), link].filter(Boolean).join('\n\n'));
    photoIds.forEach((photoId, index) => {
      body.set(`attached_media[${index}]`, JSON.stringify({ media_fbid: photoId }));
    });
    body.set('access_token', token);
    json = await graphJson(`${endpoint}/feed`, {
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
  } else {
    const body = new URLSearchParams();
    body.set('message', String(message));
    if (link) body.set('link', link);
    body.set('access_token', token);
    json = await graphJson(`${endpoint}/feed`, {
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
  }

  const publishedId = json.post_id || json.id;
  if (!publishedId) {
    throw new FacebookError('Réponse Graph API inattendue : identifiant de post manquant.', {
      body: json,
      retryable: false,
    });
  }

  log.info('Post publié sur Facebook', {
    fbPostId: publishedId,
    pageId: targetPage,
    imageCount: media.length,
  });
  return { id: publishedId, mocked: false };
}

/**
 * Supprime un post Facebook (utilisé par la republication en mode « remplacer »).
 * Renvoie `{ ok: true, mocked }`. Un post déjà supprimé (code Graph 100 / 803)
 * n'est pas considéré comme une erreur fatale.
 */
async function deleteFromPage({ fbPostId, pageId, accessToken } = {}) {
  if (!fbPostId) {
    throw new FacebookError('Identifiant de post Facebook manquant.', { retryable: false });
  }
  const targetPage = await resolvePageId(pageId);
  const token = await resolveAccessToken(accessToken);

  if (config.fbMock || !token || !targetPage) {
    log.info('Suppression simulée (mode mock)', { fbPostId });
    return { ok: true, mocked: true };
  }

  const url = `https://graph.facebook.com/${config.fbGraphVersion}/${encodeURIComponent(
    fbPostId
  )}?access_token=${encodeURIComponent(token)}`;
  try {
    await graphJson(url, { method: 'DELETE' });
  } catch (err) {
    // Post déjà absent : on considère la suppression comme réussie.
    if (err instanceof FacebookError && [100, 803].includes(err.code)) {
      log.warn('Post Facebook déjà supprimé ou introuvable', { fbPostId, code: err.code });
      return { ok: true, missing: true };
    }
    throw err;
  }
  log.info('Post supprimé sur Facebook', { fbPostId, pageId: targetPage });
  return { ok: true, mocked: false };
}

/**
 * Vérifie qu'un token permet bien d'accéder à la Page (utile au diagnostic).
 */
async function checkPageAccess({ pageId, accessToken } = {}) {
  const targetPage = await resolvePageId(pageId);
  const token = await resolveAccessToken(accessToken);
  if (config.fbMock || !token || !targetPage) {
    return { ok: true, mocked: true, pageId: targetPage || 'mock' };
  }
  const url = `https://graph.facebook.com/${config.fbGraphVersion}/${encodeURIComponent(
    targetPage
  )}?fields=id,name&access_token=${encodeURIComponent(token)}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(config.requestTimeoutMs) });
  const json = await response.json().catch(() => ({}));
  if (!response.ok || json.error) {
    return { ok: false, error: json.error?.message || `HTTP ${response.status}` };
  }
  return { ok: true, pageId: json.id, name: json.name };
}

module.exports = { publishToPage, deleteFromPage, checkPageAccess, FacebookError, isMockMode };
