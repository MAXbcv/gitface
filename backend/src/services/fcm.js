'use strict';

const fs = require('fs');
const { config } = require('../config');
const { createLogger } = require('../utils/logger');

const log = createLogger('fcm');

let firebaseApp = null;
let initError = null;
let initialized = false;

function loadFirebase() {
  if (initialized) return firebaseApp;
  initialized = true;

  if (config.fcmMock || !config.fcmServiceAccountPath) {
    return null;
  }

  try {
    // eslint-disable-next-line global-require, import/no-extraneous-dependencies
    const admin = require('firebase-admin');
    if (!fs.existsSync(config.fcmServiceAccountPath)) {
      initError = `Fichier de compte de service introuvable : ${config.fcmServiceAccountPath}`;
      log.warn(initError);
      return null;
    }
    const credentials = JSON.parse(fs.readFileSync(config.fcmServiceAccountPath, 'utf8'));
    firebaseApp = admin.initializeApp({
      credential: admin.credential.cert(credentials),
      projectId: config.fcmProjectId || credentials.project_id,
    });
    return firebaseApp;
  } catch (err) {
    initError = err.message;
    log.warn('Firebase non initialisé, notifications simulées', { error: err.message });
    return null;
  }
}

function isMockMode() {
  return config.fcmMock || !config.fcmServiceAccountPath || Boolean(initError);
}

/**
 * Envoie une notification à une liste de tokens FCM.
 * Retourne { sent, failed, mocked, invalidTokens }.
 */
async function sendPush(tokens, { title, body, data } = {}) {
  const list = (tokens || []).filter(Boolean);
  if (!list.length) return { sent: 0, failed: 0, mocked: isMockMode(), invalidTokens: [] };

  const app = loadFirebase();
  if (!app) {
    log.info('Notification simulée (mode mock)', { count: list.length, title });
    return { sent: list.length, failed: 0, mocked: true, invalidTokens: [] };
  }

  // eslint-disable-next-line global-require, import/no-extraneous-dependencies
  const admin = require('firebase-admin');
  const stringData = Object.fromEntries(
    Object.entries(data || {}).map(([key, value]) => [key, String(value ?? '')])
  );

  const response = await admin.messaging(app).sendEachForMulticast({
    tokens: list,
    notification: { title, body },
    data: stringData,
    android: { priority: 'high', notification: { channelId: 'default' } },
    apns: { payload: { aps: { sound: 'default' } } },
  });

  const invalidTokens = [];
  response.responses.forEach((result, index) => {
    if (!result.success) {
      const code = result.error?.code || '';
      if (
        code.includes('registration-token-not-registered') ||
        code.includes('invalid-registration-token') ||
        code.includes('invalid-argument')
      ) {
        invalidTokens.push(list[index]);
      }
    }
  });

  return {
    sent: response.successCount,
    failed: response.failureCount,
    mocked: false,
    invalidTokens,
  };
}

module.exports = { sendPush, isMockMode };
