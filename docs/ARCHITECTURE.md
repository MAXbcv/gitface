# Architecture

## Vue d'ensemble

Trois composants indépendants :

1. **GitHub** — source des événements (`push`, `release`).
2. **Backend Node.js/Express** — reçoit le webhook, rédige la description, publie sur Facebook,
   notifie les appareils, expose une API REST.
3. **Application mobile Expo** — consomme l'API, affiche et pilote les publications.

```
┌──────────┐   webhook signé   ┌──────────────────────────────────────┐
│  GitHub  │ ────────────────▶ │  Backend Express                     │
└──────────┘                   │                                      │
                               │  routes/webhook.js                   │
                               │        │                             │
                               │        ▼                             │
                               │  services/github.js  (parsing)       │
                               │        │                             │
                               │        ▼                             │
                               │  services/publisher.js               │
                               │    createPostFromEvent               │
                               │    generateAndPublish                │
                               │        │                             │
                               │        ├──▶ services/ai.js ──────────┼──▶ Gemini / Groq / Claude
                               │        │                             │
                               │        ├──▶ services/facebook.js ────┼──▶ Graph API
                               │        │                             │
                               │        └──▶ services/fcm.js ─────────┼──▶ Firebase
                               │                                      │
                               │  db/adapter.js ──▶ SQLite / Postgres │
                               └───────────────┬──────────────────────┘
                                               │ REST + Bearer
                                               ▼
                                      ┌─────────────────┐
                                      │  App mobile     │
                                      │  Expo Router    │
                                      └─────────────────┘
```

## Cycle de vie d'une publication

```
webhook reçu
  ├─ vérification HMAC (timing-safe)
  ├─ anti-rejeu : INSERT dans deliveries (PK = X-GitHub-Delivery)
  ├─ parseGithubEvent → {kind, eventType, repo, title, link, dedupKey, context}
  ├─ createPostFromEvent
  │    ├─ dépôt inconnu ? création automatique
  │    ├─ dedup_key déjà présent ? post ignoré (created:false)
  │    └─ INSERT posts (statut 'pending')
  ├─ réponse 202 immédiate
  └─ setImmediate → generateAndPublish(postId, context)
       ├─ ai_enabled && fournisseur actif ?
       │    ├─ oui → generateDescription
       │    │         ├─ succès → UPDATE contenu, ai_provider, ai_model ; audit ai_generated
       │    │         └─ échec  → gabarit conservé ; audit ai_failed
       │    └─ non → gabarit
       ├─ ai_require_approval || !auto_publish ?
       │    ├─ oui → statut 'pending_approval' + notification « à valider »
       │    └─ non → publishPost
       └─ publishPost
            ├─ UPDATE … SET statut='publishing', attempts=attempts+1
            │         WHERE id=? AND statut IN ('pending','pending_approval','failed')
            │  (claim atomique : évite les doubles publications)
            ├─ vérifie attempts < max_attempts et repo.enabled
            ├─ publishToPage (Graph API ou mock)
            ├─ succès → statut 'published', fb_post_id, published_at ; notification
            └─ échec  → statut 'failed', error ; notification
```

Le balayage périodique (`processPending`, toutes les 60 s par défaut) reprend les posts restés
`pending` (redémarrage, plantage) et respecte les mêmes garde-fous.

## Modèle de données

```
repos
  id, full_name UNIQUE, display_name, page_id, access_token,
  template_push, template_release, auto_publish, enabled,
  created_at, updated_at

posts
  id, repo_source, event_type, event_ref, title, contenu, link,
  statut, fb_post_id, error, attempts, ai_provider, ai_model,
  dedup_key UNIQUE, published_at, created_at, updated_at
  idx_posts_statut, idx_posts_repo, idx_posts_created_at

devices
  id, token UNIQUE, platform, label, enabled, created_at, last_seen_at

deliveries
  id TEXT PRIMARY KEY   -- X-GitHub-Delivery, anti-rejeu

settings
  key PRIMARY KEY, value, updated_at
  -- les secrets sont stockés sous la clé « secret:<nom> », chiffrés

ai_providers
  id, nom, type, base_url, api_key (chiffrée), modele,
  mcp_servers (JSON texte), actif, created_at, updated_at
  idx_ai_providers_actif

audit_log
  id, post_id FK ON DELETE CASCADE, type, message, metadata, created_at
```

Aucune contrainte `CHECK` sur `posts.statut` : les statuts sont validés côté application, ce qui
facilite l'ajout de nouveaux états sans migration.

## Abstraction base de données

`db/adapter.js` fournit une interface unique et **asynchrone** :

```js
const db = await openDatabase(process.env.DATABASE_URL);
await db.exec(schemaSql);
const row = await db.prepare('SELECT * FROM posts WHERE id = ?').get(id);
const res = await db.prepare('INSERT INTO posts (…) VALUES (?, ?)').run(a, b);
db.kind;    // 'sqlite' | 'postgres'
db.driver;  // 'better-sqlite3' | 'node:sqlite' | 'pg'
```

Points d'attention :

- **Placeholders** : `?` → `$1, $2, …`, en ignorant les `?` situés dans des littéraux SQL.
- **DDL** : `INTEGER PRIMARY KEY AUTOINCREMENT` → `SERIAL PRIMARY KEY`.
- **INSERT** : ajout de `RETURNING *` en PostgreSQL pour exposer `lastInsertRowid`.
- **Dates** : calculées en JavaScript (ISO 8601), jamais via `datetime('now')`.
- **SSL** : activé si `sslmode=require` dans l'URL, ou `DATABASE_SSL=true`, ou `PGSSLMODE=require`.
- **SQLite** : WAL, `foreign_keys=ON`, `busy_timeout=5000`.
- **Driver SQLite** : `better-sqlite3` si compilé, sinon repli sur `node:sqlite` (Node ≥ 22.5).

Toutes les routes et tous les services utilisent `await` : aucun code spécifique à un moteur en
dehors de l'adaptateur.

## Sécurité

| Risque | Mesure |
| --- | --- |
| Faux webhook | HMAC SHA-256 sur le corps brut, comparaison `timingSafeEqual`. |
| Rejeu de livraison | Table `deliveries` avec la clé `X-GitHub-Delivery`. |
| Fuite de clés API | AES-256-GCM, clé dérivée de `SETTINGS_ENCRYPTION_KEY`, préfixe `enc:`, IV + tag aléatoires. |
| Exposition des secrets | `mask()` côté API (`AIza…9f2c`), jamais de valeur brute. |
| Accès non autorisé | `Bearer APP_API_SECRET` sur toutes les routes métier. |
| Double publication | Claim SQL atomique + `dedup_key` unique. |
| Abus / boucles | `max_attempts`, `enabled` par dépôt, limite de 2 Mo sur le corps du webhook. |
| Erreurs verbeuses | `errorHandler` masque les messages 5xx en production. |

Le corps brut du webhook est lu **avant** `express.json()` : la signature porte sur les octets
exacts envoyés par GitHub.

## Génération IA

`buildPrompt()` produit un prompt français structuré :

```
Tu rédiges la description d'une publication Facebook pour un projet open source.
Contexte : dépôt, type d'événement, branche/tag, titre, messages de commit, fichiers, notes de release.
Contraintes : 2 à 3 phrases, ton <ai_tone>, langue <ai_language>, pas de listes, 2 hashtags max.
```

`generateDescription()` ne lève jamais d'exception : elle renvoie `{ok:true, text, provider, model}`
ou `{ok:false, error}`. Le pipeline retombe alors sur le gabarit, ce qui garantit qu'une panne d'IA
n'empêche jamais une publication.

Adaptateurs :

- `callOpenAICompatible` → `POST {base_url}/chat/completions`, `messages:[{role:'user',…}]`,
  `temperature:0.7`, `max_tokens: AI_MAX_TOKENS`.
- `callAnthropic` → `POST {base_url}/v1/messages`, `max_tokens`, `messages`, et si des serveurs MCP
  sont présents : `mcp_servers:[{type:'url',name,url,authorization_token}]` + en-tête
  `anthropic-beta: mcp-client-2025-04-04`.

## Choix techniques et compromis

| Décision | Raison |
| --- | --- |
| Express 4 + CommonJS | Simplicité, écosystème stable, démarrage rapide sur free tier. |
| SQLite par défaut | Zéro coût, zéro service externe ; suffisant pour un usage personnel. |
| PostgreSQL optionnel | Persistance sur Render (disque éphémère) via Neon/Supabase gratuits. |
| Un adaptateur `openai_compatible` | La majorité des fournisseurs exposent le format « chat completions » : un seul code couvre Gemini, Groq, Mistral, OpenRouter, OpenAI. |
| Pas de SDK IA | `fetch` natif : moins de dépendances, compatible Node 22, pas de lock-in. |
| Gemini par défaut | Seul fournisseur majeur avec un quota gratuit réellement utilisable sans carte. |
| MCP limité à Anthropic | Seule API qui supporte nativement les serveurs MCP distants. |
| `setImmediate` après 202 | Respecte le timeout GitHub de 10 s sans file d'attente externe. |
| Statut `pending_approval` | Permet de juger la qualité des descriptions IA avant publication. |
| Aucune UI tierce côté mobile | Thème maison, bundle léger, pas de conflit de versions Expo. |
