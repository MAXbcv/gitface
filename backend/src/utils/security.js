'use strict';

const crypto = require('crypto');

/** Vérifie la signature HMAC SHA-256 d'un webhook GitHub (X-Hub-Signature-256). */
function verifyGithubSignature(rawBody, signature, secret) {
  if (!signature || !secret) return false;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(String(signature));
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** Comparaison à temps constant pour les secrets d'API. */
function safeEqual(a, b) {
  const bufA = Buffer.from(String(a ?? ''));
  const bufB = Buffer.from(String(b ?? ''));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

module.exports = { verifyGithubSignature, safeEqual };
