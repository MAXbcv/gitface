# AutoPublisher — GitHub → Facebook

Publie automatiquement une annonce sur votre Page Facebook à chaque `push` ou `release` GitHub.
La description est rédigée par une IA (Gemini ou Groq par défaut, **gratuitement**), puis publiée
via la Graph API de Facebook. Une application mobile Expo/React Native permet de suivre les
publications, recevoir des notifications push, valider ou corriger une description avant publication.

> **Tout reste gratuit par défaut** : SQLite, Gemini/Groq, Firebase Cloud Messaging, hébergement
> Render (free tier). Aucune carte bancaire n'est nécessaire pour faire tourner l'ensemble.

---

## Sommaire

- [Fonctionnalités](#fonctionnalités)
- [Architecture en un coup d'œil](#architecture-en-un-coup-dœil)
- [Démarrage rapide (local)](#démarrage-rapide-local)
- [Configuration](#configuration)
- [Les quatre briques clés](#les-quatre-briques-clés)
- [Application mobile](#application-mobile)
- [Déploiement](#déploiement)
- [Tests](#tests)
- [Structure du dépôt](#structure-du-dépôt)
- [Documentation détaillée](#documentation-détaillée)

---

## Fonctionnalités

| Domaine | Détail |
| --- | --- |
| Webhook GitHub | Vérification HMAC SHA-256 (`X-Hub-Signature-256`), anti-rejeu via `X-GitHub-Delivery`, réponse `202` immédiate puis traitement en arrière-plan (jamais de timeout GitHub). |
| Événements | `push` et `release` (publiés), `ping` (accusé de réception), le reste ignoré proprement. |
| Génération IA | Un prompt français construit à partir du dépôt, de la branche, du message de commit, des fichiers modifiés et des notes de release. Le résultat remplace uniquement le champ `contenu` du post. |
| Multi-fournisseurs | Table `ai_providers` + adaptateurs `openai_compatible` (Gemini, Groq, Mistral, OpenRouter, OpenAI…) et `anthropic` (Claude). Un seul fournisseur actif à la fois. |
| MCP | Serveurs MCP (`{name, url, token}`) uniquement pour un fournisseur de type `anthropic`. Transmis via le paramètre `mcp_servers` de l'API Claude. Option désactivée par défaut. |
| Validation | Statut `pending_approval` : la description IA attend une relecture dans l'app avant publication. |
| Publication | Graph API Facebook v27.0, mode `mock` pour tester sans Page, tentatives limitées et configurables, journal d'audit complet. |
| Notifications | Firebase Cloud Messaging : publication réussie, échec, description à valider. |
| Base de données | SQLite par défaut, PostgreSQL en option. Sélection automatique selon le préfixe de `DATABASE_URL`. Export/import JSON sans perte. |
| Sécurité | Clés API chiffrées en AES-256-GCM en base, token d'API `Bearer` sur toutes les routes protégées, secrets jamais renvoyés en clair. |
| Mobile | Liste des publications avec filtres, détail, édition du texte, approbation, relance, régénération IA, réglages complets, gestion des clés et des fournisseurs IA. |

---

## Architecture en un coup d'œil

```
GitHub ──webhook──▶ Express /api/webhook
                        │  (202 immédiat)
                        ▼
                 parseGithubEvent
                        │
                        ▼
              createPostFromEvent ──▶ SQLite / PostgreSQL
                        │
                        ▼
              generateAndPublish (setImmediate)
                        │
        ┌───────────────┴────────────────┐
        ▼                                ▼
  service IA (Gemini/Groq/Claude)   gabarit de secours
        │                                │
        └───────────────┬────────────────┘
                        ▼
              statut pending_approval ?
                 │ oui                │ non
                 ▼                    ▼
        notification push       publishPost → Graph API Facebook
                 │                    │
                 ▼                    ▼
        app mobile : approuver   notification push « Publié »
```

Le backend est volontairement sans dépendance à un framework lourd : Express 4, un adaptateur
de base de données unifié, et des services isolés (`github`, `ai`, `facebook`, `fcm`, `publisher`).

---

## Démarrage rapide (local)

Prérequis : **Node.js ≥ 22.5** (le module natif `node:sqlite` sert de repli si `better-sqlite3`
n'est pas compilé).

```bash
git clone <votre-depot> autopublisher
cd autopublisher/backend
cp .env.example .env
# éditez .env : APP_API_SECRET, SETTINGS_ENCRYPTION_KEY, GITHUB_WEBHOOK_SECRET
npm install
npm run seed      # crée le schéma + un fournisseur IA par défaut (Gemini)
npm start         # http://localhost:3000
```

Vérification :

```bash
curl http://localhost:3000/api/health
# {"ok":true,...,"integrations":{"facebook":"mock","fcm":"mock",...,"ai":"enabled"},
#  "database":{"ok":true,"kind":"sqlite","driver":"node:sqlite"}}
```

Générer les secrets :

```bash
openssl rand -hex 32   # APP_API_SECRET
openssl rand -hex 32   # SETTINGS_ENCRYPTION_KEY (64 caractères hexadécimaux, obligatoire pour chiffrer les clés)
```

Tester une publication de bout en bout sans GitHub ni Facebook :

```bash
curl -X POST http://localhost:3000/api/posts \
  -H "Authorization: Bearer $APP_API_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"repo_source":"acme/demo","event_type":"manual","contenu":"Bonjour depuis AutoPublisher"}'

curl -X POST http://localhost:3000/api/posts/1/retry \
  -H "Authorization: Bearer $APP_API_SECRET"
```

En mode `FB_MOCK=true`, la publication est simulée et le post passe en `published` avec un
identifiant factice.

---

## Configuration

Toutes les variables sont documentées dans [`backend/.env.example`](backend/.env.example).
Les plus importantes :

| Variable | Rôle |
| --- | --- |
| `DATABASE_URL` | `./data/app.db` (SQLite) ou `postgres://…` (PostgreSQL). |
| `APP_API_SECRET` | Token `Bearer` exigé par l'API et par l'app mobile. |
| `SETTINGS_ENCRYPTION_KEY` | Clé AES-256-GCM (64 hex) pour chiffrer les clés stockées en base. |
| `GITHUB_WEBHOOK_SECRET` | Secret partagé avec le webhook GitHub (signature HMAC). |
| `FB_PAGE_ID`, `FB_PAGE_ACCESS_TOKEN` | Page Facebook cible. Peuvent aussi être saisis dans l'app. |
| `FB_MOCK` | `true` = aucune publication réelle (développement). |
| `FCM_SERVICE_ACCOUNT_PATH`, `FCM_MOCK` | Notifications push. |
| `AI_ENABLED`, `AI_REQUIRE_APPROVAL`, `AI_DEFAULT_PROVIDER` | Comportement de la génération IA. |
| `GEMINI_API_KEY`, `GROQ_API_KEY`, … | Clés des fournisseurs (facultatives si saisies dans l'app). |

Les clés saisies depuis l'application sont stockées **chiffrées** dans la table `settings`
(préfixe `secret:`) et ont priorité sur les variables d'environnement.

---

## Les quatre briques clés

### 1. Génération de description par IA

`backend/src/services/ai.js` construit un prompt à partir du contexte de l'événement :

- dépôt, branche, type d'événement (`push` / `release`) ;
- titre, messages de commit (5 max), fichiers modifiés (40 max) ;
- notes de release le cas échéant ;
- ton (`ai_tone`) et langue (`ai_language`) configurables.

La réponse est nettoyée (guillemets, préambules) puis écrite dans `posts.contenu`, avec
`ai_provider` et `ai_model` pour la traçabilité. En cas d'échec, le gabarit classique est conservé
et un événement `ai_failed` est ajouté au journal d'audit : **une panne d'IA ne bloque jamais une
publication**.

### 2. Multi-fournisseurs

```
ai_providers(id, nom, type, base_url, api_key, modele, mcp_servers, actif, …)
```

- `type = openai_compatible` → POST `{base_url}/chat/completions` (format OpenAI). Couvre Gemini,
  Groq, Mistral, OpenRouter, OpenAI, Together, etc.
- `type = anthropic` → POST `{base_url}/v1/messages` (format Anthropic).

Presets fournis : **Gemini**, **Groq**, **OpenRouter** (gratuits) ; Mistral, Anthropic, OpenAI
(payants). `ensureDefaultProvider()` crée automatiquement Gemini au premier démarrage si aucune
clé payante n'est disponible.

### 3. Serveurs MCP

Uniquement pour un fournisseur `anthropic`. La liste JSON `[{name, url, token}]` est transformée en

```json
[{ "type": "url", "name": "github", "url": "https://…/mcp", "authorization_token": "…" }]
```

et envoyée avec l'en-tête bêta `anthropic-beta: mcp-client-2025-04-04`. Contraintes à connaître :

- le serveur MCP doit être **joignable publiquement en HTTP** (Streamable HTTP ou SSE) ;
- un serveur lancé en local (`localhost`) est inaccessible depuis l'API Claude ;
- Claude est payant après le crédit d'essai : l'option est donc **désactivée par défaut** et
  l'interface mobile affiche un avertissement explicite.

### 4. Portabilité de la base

`backend/src/db/adapter.js` expose une API asynchrone unique :

```js
const db = await openDatabase(url);
await db.exec(sql);
await db.prepare('SELECT * FROM posts WHERE id = ?').get(id);
db.kind;   // 'sqlite' | 'postgres'
```

- traduction automatique des placeholders `?` → `$1, $2` (les littéraux entre quotes sont ignorés) ;
- traduction du DDL `INTEGER PRIMARY KEY AUTOINCREMENT` → `SERIAL PRIMARY KEY` ;
- ajout automatique de `RETURNING *` aux `INSERT` PostgreSQL pour récupérer `lastInsertRowid` ;
- SSL détecté via `sslmode=require`, `DATABASE_SSL` ou `PGSSLMODE`.

Migration d'un moteur à l'autre :

```bash
cd backend
npm run db:export -- --out backup.json     # depuis SQLite
DATABASE_URL=postgres://… npm run db:import -- --in backup.json --truncate
```

---

## Application mobile

Expo SDK 52 + Expo Router 4, thème sombre, aucune dépendance UI tierce.

```bash
cd mobile
npm install
npx expo start          # scannez le QR code avec Expo Go
npm run typecheck       # tsc --noEmit
```

Écrans :

1. **Publications** — liste, filtres (tout / à valider / publiés / échecs), tirer pour rafraîchir.
2. **Détail** — texte éditable, approbation, relance, régénération IA, annulation, historique.
3. **Réglages** — connexion serveur, intégrations, publication automatique, validation IA, ton,
   gabarits de secours, notifications.
4. **Clés & intégrations** — Facebook, clés IA gratuites et payantes, statut masqué, suppression.
5. **Fournisseurs IA** — presets, création/édition, test en direct, activation, **sous-section MCP**
   visible seulement pour le type Anthropic.

Au premier lancement, l'app demande l'URL du backend et le token `APP_API_SECRET`, stockés dans
`expo-secure-store` (AsyncStorage sur le web).

---

## Déploiement

Voir [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) pour le pas-à-pas Render + Neon/Supabase, la
configuration du webhook GitHub, la génération du token Facebook et le build APK avec EAS.

Résumé :

1. Backend sur **Render** (free tier) — `backend/render.yaml` fourni.
2. Base **SQLite** sur disque persistant, ou **Neon/Supabase** (Postgres gratuit) pour survivre aux
   redéploiements.
3. Webhook GitHub : `https://<service>.onrender.com/api/webhook`, content-type `application/json`,
   secret = `GITHUB_WEBHOOK_SECRET`.
4. APK Android via `eas build --platform android --profile production`.

---

## Tests

```bash
cd backend && npm test
```

12 tests couvrent : santé publique, authentification, réglages, chiffrement des secrets, presets
gratuits, CRUD fournisseurs avec clé masquée, préservation des tokens MCP, signature de webhook
invalide, publication automatique en mode mock, flux `pending_approval` → approbation, erreur de
régénération sans fournisseur, traduction des placeholders et du schéma PostgreSQL.

---

## Structure du dépôt

```
backend/
  src/
    app.js              # construction Express (webhook monté avant express.json)
    server.js           # démarrage, balayage des posts en attente, arrêt propre
    config.js           # configuration centralisée depuis l'environnement
    db/
      adapter.js        # abstraction SQLite / PostgreSQL
      db.js             # schéma, réglages, audit
      schema.sql        # schéma portable
      secrets.js        # clés chiffrées
      seed.js
    routes/             # webhook, posts, settings, repos, devices, ai-providers, health
    services/           # github, ai, facebook, fcm, publisher
    scripts/            # exportData, importData
    utils/              # crypto, logger, sécurité
  test/api.test.js
  Dockerfile, render.yaml, docker-compose.yml, .env.example

mobile/
  app/                  # Expo Router : index, post/[id], settings, settings/secrets, settings/providers
  components/           # Button, Card, Field, Screen, StatusBadge, PostCard, EmptyState
  services/             # client API typé, notifications
  theme/                # couleurs, espacements, typographie
  eas.json              # profils de build (APK)
```

---

## Documentation détaillée

- [`docs/API.md`](docs/API.md) — toutes les routes, payloads et codes d'erreur.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — flux, modèle de données, décisions techniques.
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) — Render, Neon, GitHub, Facebook, EAS Build.
- [`docs/MOBILE.md`](docs/MOBILE.md) — écrans, configuration, notifications, build APK.

---

## Licence

MIT. Utilisez-la, modifiez-la, publiez vos commits.



## Générer l’APK Android avec EAS Build

La configuration Android utilise l’identifiant `com.maxbcv.autopublisher`. Le profil `production`
est explicitement associé à l’environnement EAS `production` et génère un **APK**.

### 1. Ajouter la configuration Firebase Android à EAS

Dans Expo : **expo.dev → votre projet → Project settings → Environment variables**, ajoutez une
variable de type **File** (fichier), nommée exactement `GOOGLE_SERVICES_JSON`, affectée à
l’environnement `production`, puis téléversez le fichier `google-services.json` téléchargé
depuis Firebase. Le fichier peut aussi être placé localement dans `mobile/google-services.json`
pour les tests locaux ; il n’est pas nécessaire de l’inclure dans le ZIP ou dans Git.

Le fichier doit correspondre exactement à l’application Android dont le package est
`com.maxbcv.autopublisher`. Vérifiez le package avec cette commande (si le fichier est en local) :

```bash
cd mobile
python -c "import json; print(json.load(open('google-services.json'))['client'][0]['client_info']['android_client_info']['package_name'])"
```

La valeur affichée doit être `com.maxbcv.autopublisher`. Si elle est différente, ajoutez dans
Firebase une application Android avec cet identifiant et téléchargez son nouveau fichier.

> `google-services.json` est la configuration cliente Android. Ne placez jamais le fichier
> de compte de service Firebase Admin (clé privée) dans `mobile/` ni dans l’application.

### 2. Définir l’URL publique du backend

Depuis `mobile/`, après connexion à EAS, définissez `EXPO_PUBLIC_API_URL` pour l’environnement
`production` avec l’URL HTTPS réelle de votre service Render :

```bash
npx eas-cli@latest env:set --name EXPO_PUBLIC_API_URL --value https://VOTRE-SERVICE.onrender.com --environment production --visibility plaintext
```

Remplacez `https://VOTRE-SERVICE.onrender.com` par l’adresse réelle de votre backend Render.
Cette variable est intégrée dans l’application ; elle ne doit contenir aucun secret.

### 3. Installer EAS et lancer le build cloud

Depuis le dossier `mobile/` :

```bash
npm ci
npx eas-cli@latest login
npx eas-cli@latest build:configure
npx eas-cli@latest build --platform android --profile production
```

Lors de la première configuration, EAS peut demander de lier ce projet à un compte Expo et
d’ajouter un `projectId` dans la configuration. Acceptez la liaison du projet. Si EAS demande
les identifiants de signature Android, laissez EAS générer un nouveau keystore si c’est la
première version de l’application.

À la fin, EAS affiche une URL de build : ouvrez-la pour télécharger l’APK, puis installez-le
sur votre téléphone Android. Aucun Android Studio ni SDK Android local n’est nécessaire.

### 4. Notifications push

Le fichier `GOOGLE_SERVICES_JSON` configure le client Android. Le backend Render doit également
posséder la clé privée du compte de service Firebase Admin, configurée séparément comme fichier
secret côté Render (jamais dans l’application mobile), avec `FCM_PROJECT_ID` et `FCM_MOCK=false`.

Documentation officielle : [APK Android](https://docs.expo.dev/build-reference/apk/) ·
[Variables EAS et fichiers secrets](https://docs.expo.dev/eas/environment-variables/manage/) ·
[Premier build EAS](https://docs.expo.dev/build/setup/).
