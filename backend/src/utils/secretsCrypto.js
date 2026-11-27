'use strict';

const crypto = require('crypto');
const { config } = require('../config');

const ALGO = 'aes-256-gcm';

/**
 * Chiffrement au repos des clés enregistrées depuis l'application mobile
 * (token Facebook, clés d'IA, etc.) avant stockage en base.
 *
 * La clé maîtresse vient de SETTINGS_ENCRYPTION_KEY (64 caractères hex = 32
 * octets), générée avec `openssl rand -hex 32`. Sans cette variable, aucune
 * clé ne peut être enregistrée depuis l'app — c'est volontaire : on ne stocke
 * jamais un secret en clair.
 */

function isConfigured() {
  return Boolean(config.settingsEncryptionKey && config.settingsEncryptionKey.length === 64);
}

function getKey() {
  if (!isConfigured()) {
    throw new Error(
      "SETTINGS_ENCRYPTION_KEY manquant ou invalide côté serveur. Générez-le avec `openssl rand -hex 32` " +
        'et ajoutez-le au .env pour pouvoir enregistrer des clés depuis l’application.'
    );
  }
  return Buffer.from(config.settingsEncryptionKey, 'hex');
}

function encrypt(plainText) {
  const key = getKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGO, key, iv);
  const encrypted = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('hex'), tag.toString('hex'), encrypted.toString('hex')].join(':');
}

function decrypt(payload) {
  const key = getKey();
  const [ivHex, tagHex, dataHex] = String(payload).split(':');
  if (!ivHex || !tagHex || !dataHex) throw new Error('Valeur chiffrée invalide.');
  const decipher = crypto.createDecipheriv(ALGO, key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
  return decrypted.toString('utf8');
}

/** Aperçu sûr à afficher dans l'app (jamais la valeur en clair). */
function mask(value) {
  const str = String(value || '');
  if (str.length <= 4) return '••••';
  return `••••${str.slice(-4)}`;
}

module.exports = { encrypt, decrypt, isConfigured, mask };
