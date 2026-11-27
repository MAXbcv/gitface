# API — AutoPublisher

Base : `http://localhost:3000` (ou l'URL Render). Toutes les routes existent en double :
`/api/<route>` et `/<route>` (alias sans préfixe).

## Authentification

Sauf indication contraire, chaque requête doit porter :

```
Authorization: Bearer <APP_API_SECRET>
```

- Si `APP_API_SECRET` est vide **et** `NODE_ENV !== production`, l'accès est laissé ouvert avec un
  avertissement dans les logs.
- En production sans `APP_API_SECRET`, l'API répond `503`.
- Token invalide → `401 {"error":"Token API invalide."}`.

Le webhook GitHub et `/api/health` sont **publics** (le webhook est protégé par sa signature HMAC).

## Format des erreurs

```json
{ "error": "Message lisible", "details": { } }
```

| Code | Signification |
| --- | --- |
| 400 | Payload invalide |
| 401 | Token absent ou incorrect / signature GitHub invalide |
| 404 | Ressource introuvable |
| 409 | Conflit d'état (ex. régénérer un post déjà publié) |
| 502 | Fournisseur IA ou Facebook injoignable |
| 503 | Configuration serveur manquante (`APP_API_SECRET`, `SETTINGS_ENCRYPTION_KEY`) |

---

## Santé

### `GET /api/health` — public

```json
{
  "ok": true,
  "env": "production",
  "version": "2.0.0",
  "uptime_seconds": 1234,
  "integrations": {
    "facebook": "mock",
    "fcm": "mock",
    "github_signature": true,
    "ai": "enabled"
  },
  "database": { "ok": true, "kind": "sqlite", "driver": "node:sqlite" }
}
```

En cas d'échec base : `ok:false` et `database.error`.

---

## Webhook GitHub

### `GET /api/webhook` — public

Retourne un descripteur (URL attendue, événements supportés, présence du secret).

### `POST /api/webhook` — public, signé

En-têtes requis :

| En-tête | Rôle |
| --- | --- |
| `X-Hub-Signature-256` | `sha256=<hmac hex>` calculé sur le corps brut |
| `X-GitHub-Event` | `push`, `release`, `ping`, … |
| `X-GitHub-Delivery` | UUID de livraison, utilisé pour l'anti-rejeu |

Réponses :

| Code | Cas |
| --- | --- |
| 202 | Post créé (ou événement accepté) — `{ok, created, autoPublish, post}` |
| 200 | `ping` ou événement ignoré — `{ok, ignored:true, reason}` |
| 401 | Signature absente/invalide |
| 400 | Corps JSON illisible |

Le traitement IA + publication est lancé via `setImmediate` **après** la réponse : GitHub ne
dépassera jamais son délai de 10 s.

Exemple de corps `push` minimal :

```json
{
  "ref": "refs/heads/main",
  "repository": { "full_name": "acme/demo", "html_url": "https://github.com/acme/demo" },
  "pusher": { "name": "ada" },
  "commits": [{ "message": "feat: ajoute le mode sombre", "author": { "name": "Ada" },
                "added": ["src/theme.ts"], "modified": [], "removed": [] }]
}
```

---

## Publications

### `GET /api/posts`

Paramètres : `status` (ou `statut`), `repo`, `event_type`, `q`, `since` (ISO), `order` (`asc`/`desc`),
`limit` (1–200, défaut 50), `offset`.

```json
{ "data": [Post], "total": 42, "limit": 50, "offset": 0, "has_more": false }
```

`Post` :

```json
{
  "id": 12,
  "repo_source": "acme/demo",
  "event_type": "push",
  "event_ref": "refs/heads/main",
  "title": "Nouvelle mise à jour sur acme/demo",
  "contenu": "Texte publié sur Facebook",
  "link": "https://github.com/acme/demo/commit/abc123",
  "statut": "published",
  "fb_post_id": "1029384756_998877",
  "error": null,
  "attempts": 1,
  "ai_provider": "Gemini",
  "ai_model": "gemini-2.0-flash",
  "dedup_key": "push:acme/demo:abc123",
  "published_at": "2025-01-01T10:00:00.000Z",
  "created_at": "2025-01-01T09:59:58.000Z",
  "updated_at": "2025-01-01T10:00:00.000Z"
}
```

Statuts : `pending`, `pending_approval`, `publishing`, `published`, `failed`, `cancelled`.

### `GET /api/posts/stats`

```json
{
  "total": 42,
  "counts": { "pending": 1, "pending_approval": 2, "publishing": 0, "published": 36, "failed": 3, "cancelled": 0 },
  "success_rate": 92.3,
  "by_repo": [{ "repo_source": "acme/demo", "total": 42, "published": 36, "failed": 3 }],
  "daily": [{ "day": "2025-01-01", "total": 4, "published": 3, "failed": 1 }]
}
```

### `GET /api/posts/:id`

Retourne le post **à plat**, enrichi de son journal :

```json
{ "id": 12, "...": "...", "events": [{ "id": 3, "type": "ai_generated", "message": "…", "created_at": "…" }] }
```

### `POST /api/posts`

Création manuelle (test, annonce libre).

```json
{ "repo_source": "acme/demo", "event_type": "manual", "title": "Annonce", "contenu": "Texte", "link": "https://…" }
```

Réponse `201` avec le post.

### `PATCH /api/posts/:id`

Édite le texte avant publication. Champs acceptés : `contenu`, `title`.

```json
{ "contenu": "Nouveau texte relu" }
```

Réponse : le post mis à jour (objet à plat). Refusé (`409`) si le post est déjà publié/annulé.

### `POST /api/posts/:id/retry`

Relance la publication (statuts `pending`, `pending_approval`, `failed`). Réponse
`{ok, post}`. `409` si le nombre maximal de tentatives est atteint ou si le dépôt est désactivé.

### `POST /api/posts/:id/approve`

Passe un post `pending_approval` en publication immédiate. Réponse `{ok, post}`.

### `POST /api/posts/:id/regenerate`

Relance **uniquement** la génération IA sur le post existant, puis renvoie
`{ok, post, ai:{provider, model}}`. `502` si aucun fournisseur n'est disponible ou si l'appel échoue.
Délai conseillé côté client : 45 s.

### `DELETE /api/posts/:id`

Annulation logique (`statut = cancelled`). Réponse : le post.

---

## Réglages

### `GET /api/settings`

```json
{
  "data": {
    "template_push": "🚀 Nouvelle mise à jour sur {{repo}}…",
    "template_release": "🎉 {{release}} est disponible…",
    "auto_publish": "1",
    "max_attempts": "3",
    "ai_enabled": "1",
    "ai_require_approval": "1",
    "ai_tone": "enthousiaste mais professionnel",
    "ai_language": "français"
  },
  "meta": {
    "facebook_mock": true,
    "fcm_mock": true,
    "env": "development",
    "graph_version": "v27.0",
    "database_driver": "node:sqlite",
    "ai_provider": { "id": 1, "nom": "Gemini", "type": "openai_compatible", "modele": "gemini-2.0-flash" }
  }
}
```

Les valeurs booléennes sont stockées en texte (`"1"` / `"0"`).

### `PATCH /api/settings` (et `PUT`)

Corps partiel, clés éditables : `template_push`, `template_release`, `auto_publish`,
`max_attempts`, `ai_enabled`, `ai_require_approval`, `ai_tone`, `ai_language`.

```json
{ "ai_require_approval": true, "max_attempts": 4 }
```

Réponse : `{ok:true, data:{…}}`.

### `GET /api/settings/secrets`

```json
{
  "data": [
    { "key": "fb_page_id", "label": "Identifiant de la Page Facebook", "configured": false, "preview": null },
    { "key": "gemini_api_key", "label": "Clé API Google Gemini (gratuit)", "configured": true, "preview": "AIza…9f2c" }
  ],
  "ready": true
}
```

`ready:false` signifie que `SETTINGS_ENCRYPTION_KEY` n'est pas configurée : l'écriture échouera en
`503`. Les valeurs ne sont **jamais** renvoyées en clair.

### `PUT /api/settings/secrets/:key`

```json
{ "value": "AIzaSy…" }
```

Clés autorisées : `fb_page_id`, `fb_page_access_token`, `gemini_api_key`, `groq_api_key`,
`openrouter_api_key`, `mistral_api_key`, `anthropic_api_key`, `openai_api_key`, `ai_provider`.

### `PUT /api/settings/secrets`

Écriture groupée :

```json
{ "gemini_api_key": "AIza…", "fb_page_id": "1029384756" }
```

### `DELETE /api/settings/secrets/:key`

Supprime la clé. Réponse `{ok:true, key}`.

### `GET /api/settings/facebook-check`

Teste l'accès à la Page : `{ok, page?, mocked?, error?}`.

---

## Dépôts

| Méthode | Route | Description |
| --- | --- | --- |
| GET | `/api/repos` | Liste `{data, total}` |
| GET | `/api/repos/:fullName` | Un dépôt (`owner/repo` encodé) |
| POST | `/api/repos` | Création/upsert (`201` si nouveau, `200` sinon) |
| PATCH | `/api/repos/:fullName` | Mise à jour partielle |
| DELETE | `/api/repos/:fullName` | Suppression |

Champs : `full_name` (obligatoire, format `owner/repo`), `display_name`, `page_id`, `access_token`
(jamais renvoyé, remplacé par `••••`), `template_push`, `template_release`, `auto_publish`,
`enabled`.

Un dépôt inconnu est créé automatiquement à la réception du premier webhook.

---

## Appareils (notifications)

| Méthode | Route | Corps |
| --- | --- | --- |
| GET | `/api/devices` | — |
| POST | `/api/devices` | `{token, platform: "android"\|"ios"\|"web", label?}` |
| DELETE | `/api/devices/:token` | — |

`POST` est idempotent (`ON CONFLICT(token) DO UPDATE`), réponse `201` avec l'appareil.

---

## Fournisseurs IA

### `GET /api/ai-providers/presets`

```json
{
  "data": [
    { "id": "gemini", "nom": "Google Gemini", "type": "openai_compatible",
      "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
      "modele": "gemini-2.0-flash", "free": true, "mcp": false, "description": "…" }
  ]
}
```

Presets : `gemini`, `groq`, `openrouter` (gratuits), `mistral`, `anthropic`, `openai`.

### `GET /api/ai-providers`

```json
{
  "data": [
    {
      "id": 1, "nom": "Google Gemini", "type": "openai_compatible",
      "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
      "modele": "gemini-2.0-flash",
      "mcp_servers": [],
      "actif": true, "has_key": true, "key_preview": "AIza…9f2c",
      "created_at": "…", "updated_at": "…"
    }
  ],
  "total": 1
}
```

### `POST /api/ai-providers`

```json
{
  "nom": "Google Gemini",
  "type": "openai_compatible",
  "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
  "modele": "gemini-2.0-flash",
  "api_key": "AIza…",
  "actif": true,
  "mcp_servers": []
}
```

`nom`, `type`, `base_url`, `modele` obligatoires. `actif:true` désactive automatiquement les autres
fournisseurs. Réponse `201`.

### `PATCH /api/ai-providers/:id`

Partiel. `api_key` :

- absent → inchangé ;
- `""` ou `null` → supprimé ;
- commençant par `••••` → inchangé (valeur masquée renvoyée par l'API) ;
- autre → chiffré et remplacé.

`mcp_servers` n'est conservé que si `type === "anthropic"` ; sinon il est vidé. Un token MCP masqué
(`••••…`) est automatiquement remplacé par l'ancien token.

### `DELETE /api/ai-providers/:id`

`{ok:true, id}`.

### `POST /api/ai-providers/:id/test`

Envoie une phrase de test au fournisseur.

```json
{ "ok": true, "text": "Test réussi, tout fonctionne.", "latency_ms": 812, "provider": "Google Gemini", "model": "gemini-2.0-flash" }
```

`400` si aucune clé n'est disponible, `502` si le fournisseur répond mal.

---

## Journal d'audit

Consultable via `GET /api/posts/:id` (champ `events`). Types émis : `created`, `ai_generated`,
`ai_failed`, `published`, `failed`, `approved`, `regenerated`, `cancelled`, `webhook_received`,
`webhook_ignored`, `webhook_rejected`.

---

## Exemples cURL

```bash
# Santé
curl http://localhost:3000/api/health

# Lister les posts à valider
curl -H "Authorization: Bearer $SECRET" \
     "http://localhost:3000/api/posts?status=pending_approval"

# Approuver
curl -X POST -H "Authorization: Bearer $SECRET" \
     http://localhost:3000/api/posts/12/approve

# Enregistrer une clé Gemini
curl -X PUT -H "Authorization: Bearer $SECRET" -H "Content-Type: application/json" \
     -d '{"value":"AIza..."}' \
     http://localhost:3000/api/settings/secrets/gemini_api_key

# Créer un fournisseur Groq actif
curl -X POST -H "Authorization: Bearer $SECRET" -H "Content-Type: application/json" \
     -d '{"nom":"Groq","type":"openai_compatible","base_url":"https://api.groq.com/openai/v1","modele":"llama-3.3-70b-versatile","api_key":"gsk_...","actif":true}' \
     http://localhost:3000/api/ai-providers
```
