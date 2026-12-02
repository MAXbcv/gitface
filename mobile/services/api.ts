import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { API_URL, DEFAULT_TIMEOUT_MS } from '@/constants/config';

// ---------------------------------------------------------------------------
// Stockage local (SecureStore natif, AsyncStorage sur le web)
// ---------------------------------------------------------------------------

const TOKEN_KEY = 'autopublisher.api_token';
const URL_KEY = 'autopublisher.api_url';

async function readKey(key: string): Promise<string | null> {
  try {
    if (Platform.OS === 'web') return await AsyncStorage.getItem(key);
    return await SecureStore.getItemAsync(key);
  } catch {
    return null;
  }
}

async function writeKey(key: string, value: string | null): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      if (value === null) await AsyncStorage.removeItem(key);
      else await AsyncStorage.setItem(key, value);
      return;
    }
    if (value === null) await SecureStore.deleteItemAsync(key);
    else await SecureStore.setItemAsync(key, value);
  } catch {
    // stockage indisponible : l'appel échouera proprement plus tard
  }
}

export const getApiToken = () => readKey(TOKEN_KEY);
export const setApiToken = (token: string | null) => writeKey(TOKEN_KEY, token);
export const getApiBaseUrl = async () => (await readKey(URL_KEY)) || API_URL;
export const setApiBaseUrl = (url: string | null) => writeKey(URL_KEY, url ? url.replace(/\/+$/, '') : null);

// ---------------------------------------------------------------------------
// Client HTTP
// ---------------------------------------------------------------------------

export class ApiError extends Error {
  status: number;
  details?: unknown;

  constructor(message: string, status = 0, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

export interface RepoImage {
  id: number;
  repo_source: string;
  file_name: string;
  content_type: string;
  file_size: number;
  created_at: string;
}

async function request<T>(path: string, options: RequestInit = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
  const base = await getApiBaseUrl();
  const token = await getApiToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${base}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      },
    });

    const text = await response.text();
    let body: any = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = { raw: text };
    }

    if (!response.ok) {
      const message =
        body?.error || body?.message || `Erreur HTTP ${response.status} (${response.statusText})`;
      throw new ApiError(message, response.status, body?.details);
    }
    return body as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if ((err as Error).name === 'AbortError') {
      throw new ApiError('Le serveur ne répond pas (délai dépassé). Vérifiez son adresse et sa disponibilité.');
    }
    throw new ApiError(
      `Impossible de joindre le serveur (${base}). ${(err as Error).message || ''}`.trim()
    );
  } finally {
    clearTimeout(timer);
  }
}

async function uploadRepoImage(fullName: string, uri: string, fileName: string): Promise<RepoImage> {
  const base = await getApiBaseUrl();
  const token = await getApiToken();
  const fileResponse = await fetch(uri);
  if (!fileResponse.ok) throw new ApiError('Impossible de lire ce fichier depuis l’appareil.');
  const image = await fileResponse.blob();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);

  try {
    const contentType = image.type || 'image/jpeg';
    const response = await fetch(`${base}/api/repos/${encodeURIComponent(fullName)}/images`, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': contentType,
        'X-File-Name': encodeURIComponent(fileName),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: image,
    });
    const text = await response.text();
    let body: any = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = { raw: text };
    }
    if (!response.ok) {
      throw new ApiError(body?.error || `Erreur HTTP ${response.status}`, response.status);
    }
    return body as RepoImage;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if ((err as Error).name === 'AbortError') throw new ApiError('Délai dépassé pendant l’envoi de l’image.');
    throw new ApiError(`Échec de l’envoi de l’image. ${(err as Error).message || ''}`.trim());
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type PostStatus =
  | 'pending'
  | 'pending_approval'
  | 'publishing'
  | 'published'
  | 'failed'
  | 'cancelled';

export interface Post {
  id: number;
  repo_source: string;
  event_type: 'push' | 'release' | 'manual' | string;
  event_ref: string | null;
  title: string | null;
  contenu: string;
  link: string | null;
  image_url: string | null;
  include_event_image?: boolean;
  images?: RepoImage[];
  statut: PostStatus;
  fb_post_id: string | null;
  error: string | null;
  attempts: number;
  ai_provider: string | null;
  ai_model: string | null;
  dedup_key: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SettingsData {
  template_push: string;
  template_release: string;
  auto_publish: string;
  max_attempts: string;
  ai_enabled: string;
  ai_require_approval: string;
  ai_tone: string;
  ai_language: string;
  [key: string]: string;
}

export interface SettingsResponse {
  data: SettingsData;
  meta: {
    facebook_mock: boolean;
    fcm_mock: boolean;
    env: string;
    graph_version: string;
    database_driver: string;
    ai_provider: { id: number; nom: string; type: string; modele: string } | null;
  };
}

export interface SecretStatus {
  key: string;
  label: string;
  configured: boolean;
  preview: string | null;
}

export interface McpServer {
  name: string;
  url: string;
  token?: string;
  token_set?: boolean;
}

export interface AIProvider {
  id: number;
  nom: string;
  type: 'anthropic' | 'openai_compatible';
  base_url: string;
  modele: string;
  mcp_servers: McpServer[];
  actif: boolean;
  has_key: boolean;
  key_preview: string | null;
  created_at: string;
  updated_at: string;
}

export interface AIProviderInput {
  nom: string;
  type: 'anthropic' | 'openai_compatible';
  base_url: string;
  modele: string;
  api_key?: string;
  actif?: boolean;
  mcp_servers?: McpServer[];
}

export interface Preset {
  id: string;
  nom: string;
  type: 'anthropic' | 'openai_compatible';
  base_url: string;
  modele: string;
  free: boolean;
  mcp: boolean;
  description: string;
}

export interface Health {
  ok: boolean;
  env: string;
  version: string;
  uptime_seconds: number;
  integrations: {
    facebook: 'mock' | 'live';
    fcm: 'mock' | 'live';
    github_signature: boolean;
    ai: 'enabled' | 'disabled';
  };
  database: { ok: boolean; kind: string; driver: string; error?: string };
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

export const api = {
  health: () => request<Health>('/api/health', {}, 8000),

  listPosts: (params: { status?: string; limit?: number; offset?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.status) query.set('status', params.status);
    if (params.limit) query.set('limit', String(params.limit));
    if (params.offset) query.set('offset', String(params.offset));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return request<{ data: Post[]; total: number; limit: number; offset: number }>(`/api/posts${suffix}`);
  },

  listRepoImages: (fullName: string) =>
    request<{ data: RepoImage[]; total: number }>(`/api/repos/${encodeURIComponent(fullName)}/images`),

  uploadRepoImage,

  getPost: (id: number) => request<Post & { events: AuditEntry[]; images: RepoImage[] }>(`/api/posts/${id}`),

  setPostImages: (id: number, imageIds: number[], includeEventImage: boolean) =>
    request<{ ok: boolean; image_ids: number[]; include_event_image: boolean }>(`/api/posts/${id}/images`, {
      method: 'PUT',
      body: JSON.stringify({ image_ids: imageIds, include_event_image: includeEventImage }),
    }),

  retryPost: (id: number) => request<{ ok: boolean; post: Post }>(`/api/posts/${id}/retry`, { method: 'POST' }),

  approvePost: (id: number) => request<{ ok: boolean; post: Post }>(`/api/posts/${id}/approve`, { method: 'POST' }),

  republishPost: (id: number, mode: 'new' | 'replace' = 'new') =>
    request<{ ok: boolean; post: Post; mode: 'new' | 'replace' }>(`/api/posts/${id}/republish`, {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),

  regeneratePost: (id: number) =>
    request<{ ok: boolean; post: Post; ai?: { provider?: string; model?: string } }>(
      `/api/posts/${id}/regenerate`,
      { method: 'POST' },
      45000
    ),

  cancelPost: (id: number) => request<{ ok: boolean; post: Post }>(`/api/posts/${id}/cancel`, { method: 'POST' }),

  updatePost: (id: number, patch: { contenu?: string; title?: string }) =>
    request<Post>(`/api/posts/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),

  deletePost: (id: number) => request<Post>(`/api/posts/${id}`, { method: 'DELETE' }),

  getSettings: () => request<SettingsResponse>('/api/settings'),

  updateSettings: (patch: Partial<Record<keyof SettingsData, string | boolean | number>>) =>
    request<{ ok: boolean; data: Record<string, string> }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  getSecrets: () => request<{ data: SecretStatus[]; ready: boolean }>('/api/settings/secrets'),

  saveSecret: (key: string, value: string) =>
    request<{ ok: boolean; key: string }>(`/api/settings/secrets/${key}`, {
      method: 'PUT',
      body: JSON.stringify({ value }),
    }),

  deleteSecret: (key: string) =>
    request<{ ok: boolean; key: string }>(`/api/settings/secrets/${key}`, { method: 'DELETE' }),

  facebookCheck: () =>
    request<{ ok: boolean; page?: string; mocked?: boolean; error?: string }>('/api/settings/facebook-check'),

  listProviders: () => request<{ data: AIProvider[]; total: number }>('/api/ai-providers'),

  getPresets: () => request<{ data: Preset[] }>('/api/ai-providers/presets'),

  createProvider: (input: AIProviderInput) =>
    request<AIProvider>('/api/ai-providers', { method: 'POST', body: JSON.stringify(input) }),

  updateProvider: (id: number, input: Partial<AIProviderInput>) =>
    request<AIProvider>(`/api/ai-providers/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),

  deleteProvider: (id: number) =>
    request<{ ok: boolean; id: number }>(`/api/ai-providers/${id}`, { method: 'DELETE' }),

  testProvider: (id: number) =>
    request<{ ok: boolean; text: string; latency_ms: number; provider: string; model: string }>(
      `/api/ai-providers/${id}/test`,
      { method: 'POST' },
      45000
    ),

  registerDevice: (token: string, platform: string, label?: string) =>
    request<{ ok: boolean }>('/api/devices', {
      method: 'POST',
      body: JSON.stringify({ token, platform, label }),
    }),

  unregisterDevice: (token: string) =>
    request<{ ok: boolean }>(`/api/devices/${encodeURIComponent(token)}`, { method: 'DELETE' }),
};

export interface AuditEntry {
  id: number;
  post_id: number | null;
  type: string;
  message: string | null;
  metadata: string | null;
  created_at: string;
}
