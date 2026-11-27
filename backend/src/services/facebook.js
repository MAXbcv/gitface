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
 * Publie un message sur la Page Facebook via la Graph API.
 * En mode mock (dev / tests), renvoie un identifiant factice sans appel réseau.
 */
async function publishToPage({ message, link, pageId, accessToken } = {}) {
  const targetPage = await resolvePageId(pageId);
  const token = await resolveAccessToken(accessToken);

  if (!message || !String(message).trim()) {
    throw new FacebookError('Le message à publier est vide.', { retryable: false });
  }

  if (config.fbMock || !token || !targetPage) {
    const id = `mock_${targetPage || 'page'}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    log.info('Publication simulée (mode mock)', { pageId: targetPage || 'mock', length: message.length });
    return { id, mocked: true };
  }

  const url = `https://graph.facebook.com/${config.fbGraphVersion}/${encodeURIComponent(
    targetPage
  )}/feed`;

  const body = new URLSearchParams();
  body.set('message', String(message));
  if (link) body.set('link', link);
  body.set('access_token', token);

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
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
    // 1/2 = erreurs temporaires Graph API, 4/17/32/613 = rate limiting
    const retryable = [1, 2, 4, 17, 32, 341, 613].includes(code) || response.status >= 500;
    throw new FacebookError(fbError.message || `Erreur Graph API (HTTP ${response.status})`, {
      status: response.status,
      code,
      subcode: fbError.error_subcode,
      retryable,
      body: json,
    });
  }

  if (!json.id) {
    throw new FacebookError('Réponse Graph API inattendue : identifiant de post manquant.', {
      status: response.status,
      body: json,
      retryable: false,
    });
  }

  log.info('Post publié sur Facebook', { fbPostId: json.id, pageId: targetPage });
  return { id: json.id, mocked: false };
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

module.exports = { publishToPage, checkPageAccess, FacebookError, isMockMode };
