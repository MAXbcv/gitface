import Constants from 'expo-constants';

/**
 * URL du backend.
 * - En production / build EAS : définir EXPO_PUBLIC_API_URL dans eas.json ou .env
 *   (ex. https://mon-service.onrender.com).
 * - En développement : détecte l'IP du serveur Metro pour joindre le backend
 *   lancé sur le même ordinateur (port 3000 par défaut).
 */
function inferDevUrl(): string {
  const hostUri =
    Constants.expoConfig?.hostUri ||
    (Constants as unknown as { expoGoConfig?: { debuggerHost?: string } }).expoGoConfig?.debuggerHost;
  const host = hostUri?.split(':')[0];
  if (host) return `http://${host}:3000`;
  return 'http://localhost:3000';
}

export const API_URL = (process.env.EXPO_PUBLIC_API_URL || '').replace(/\/+$/, '') || inferDevUrl();

export const APP_NAME = 'AutoPublisher';
export const DEFAULT_TIMEOUT_MS = 20000;
