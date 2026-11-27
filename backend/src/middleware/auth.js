'use strict';

const { config } = require('../config');
const { safeEqual } = require('../utils/security');

/**
 * Protège l'API mobile avec `Authorization: Bearer APP_API_SECRET`.
 * En développement uniquement, si le secret n'est pas configuré, l'accès est
 * laissé ouvert avec un avertissement (pour ne pas bloquer `npm run dev`).
 */
function requireApiSecret(req, res, next) {
  if (!config.appApiSecret) {
    if (config.env === 'production') {
      return res.status(503).json({ error: 'APP_API_SECRET non configuré côté serveur.' });
    }
    return next();
  }

  const header = req.get('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match || !safeEqual(match[1].trim(), config.appApiSecret)) {
    return res.status(401).json({ error: 'Non autorisé : token API invalide.' });
  }
  return next();
}

module.exports = { requireApiSecret };
