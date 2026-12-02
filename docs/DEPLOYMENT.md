# Déploiement — 100 % gratuit

Objectif : backend en ligne, webhook GitHub actif, publication Facebook réelle, notifications push,
APK Android installable. Coût total : **0 €**.

| Brique | Service | Offre |
| --- | --- | --- |
| Backend | Render | Web Service free (veille après 15 min d'inactivité) |
| Base | SQLite (disque Render) ou Neon / Supabase | Gratuit |
| IA | Google Gemini ou Groq | Quota gratuit, sans carte |
| Notifications | Firebase Cloud Messaging | Gratuit |
| Mobile | Expo EAS Build | Builds gratuits (file d'attente) |

> ⚠️ Sur le free tier Render, le disque est **éphémère** : la base SQLite est perdue à chaque
> redéploiement. Deux solutions : (a) ajouter un disque persistant (payant), (b) utiliser
> PostgreSQL gratuit chez Neon/Supabase — recommandé.

---

## 1. Base de données PostgreSQL gratuite (recommandé)

### Neon

1. Créez un compte sur [neon.tech](https://neon.tech) (gratuit, sans carte).
2. New Project → choisissez une région proche de Render.
3. Copiez la chaîne de connexion :
   `postgres://user:pass@ep-xxx.eu-central-1.aws.neon.tech/neondb?sslmode=require`
4. C'est tout : le backend détecte le préfixe `postgres://` et bascule automatiquement sur l'adaptateur `pg`.

### Supabase

Project Settings → Database → Connection string → **URI**. Utilisez le port `6543` (pooler) si
disponible, et ajoutez `?sslmode=require`.

### Migrer des données existantes

```bash
cd backend

# 1) Export depuis SQLite
DATABASE_URL=./data/app.db npm run db:export -- --out backup.json

# 2) Import vers Postgres (--truncate vide les tables cibles avant insertion)
DATABASE_URL="postgres://…neon.tech/neondb?sslmode=require" \
  npm run db:import -- --in backup.json --truncate
```

L'import réinitialise les séquences Postgres (`setval`) pour que les prochains `INSERT` ne
collisionnent pas avec les identifiants importés. Les tables migrées : `settings`, `repos`, `posts`,
`devices`, `deliveries`, `ai_providers`, `audit_log`.

---

## 2. Backend sur Render

### Via le blueprint (`render.yaml`)

1. Poussez le dépôt sur GitHub.
2. Render → **New** → **Blueprint** → sélectionnez le dépôt.
3. Render lit `backend/render.yaml` et crée le service.
4. Renseignez les variables marquées `sync: false`.

### Manuellement

- **New → Web Service**, root directory `backend`.
- Build command : `npm install`
- Start command : `npm start`
- Health check path : `/api/health`
- Instance : Free

### Variables d'environnement

```
NODE_ENV=production
APP_API_SECRET=<openssl rand -hex 32>
SETTINGS_ENCRYPTION_KEY=<openssl rand -hex 32>
GITHUB_WEBHOOK_SECRET=<openssl rand -hex 32>
DATABASE_URL=postgres://…neon.tech/neondb?sslmode=require
FB_PAGE_ID=…
FB_PAGE_ACCESS_TOKEN=…
FB_MOCK=false
FCM_MOCK=true            # passez à false après avoir configuré Firebase
AI_ENABLED=true
AI_REQUIRE_APPROVAL=true
AI_DEFAULT_PROVIDER=gemini
GEMINI_API_KEY=…         # ou saisissez-la depuis l'app mobile
CORS_ORIGINS=*
TRUST_PROXY=true
LOG_LEVEL=info
```

Notes :

- `SETTINGS_ENCRYPTION_KEY` est **obligatoire** pour enregistrer des clés depuis l'app.
  Si vous la changez plus tard, les secrets déjà stockés deviennent illisibles (il faut les ressaisir).
- `APP_API_SECRET` doit être identique dans l'app mobile.
- `better-sqlite3` peut nécessiter une compilation ; en cas d'échec, l'adaptateur bascule sur
  `node:sqlite` (Node 22). Sur Render, `npm install` fonctionne généralement sans configuration.

### Vérification

```bash
curl https://<service>.onrender.com/api/health
```

Attendu : `"ok":true`, `"database":{"kind":"postgres",…}`, `"integrations":{"facebook":"live",…}`.

> Le premier appel après une période d'inactivité peut prendre ~30 s (réveil du free tier).

---

## 3. Webhook GitHub

Dépôt → **Settings → Webhooks → Add webhook** :

| Champ | Valeur |
| --- | --- |
| Payload URL | `https://<service>.onrender.com/api/webhook` |
| Content type | `application/json` |
| Secret | la valeur de `GITHUB_WEBHOOK_SECRET` |
| SSL verification | Enable |
| Events | *Let me select individual events* → **Pushes** + **Releases** (cochez aussi Ping) |
| Active | ✅ |

GitHub envoie un `ping` immédiat : l'onglet **Recent Deliveries** doit afficher `200` avec
`{"ok":true,"ping":true}`. Un `401` signifie que le secret ne correspond pas.

---

## 4. Facebook Page

1. [developers.facebook.com](https://developers.facebook.com) → **Create App** → type *Business*.
2. Ajoutez le produit **Facebook Login for Business**.
3. [Graph API Explorer](https://developers.facebook.com/tools/explorer/) :
   - sélectionnez votre app ;
   - permissions : `pages_show_list`, `pages_manage_posts`, `pages_read_engagement` ;
   - **Generate Access Token**, autorisez la Page.
4. Récupérez un token de Page durable :

```bash
# 1) token utilisateur court → token long (60 jours)
curl "https://graph.facebook.com/v27.0/oauth/access_token?grant_type=fb_exchange_token&client_id=<APP_ID>&client_secret=<APP_SECRET>&fb_exchange_token=<TOKEN>"

# 2) lister les Pages et récupérer le token de Page (ne périme pas)
curl "https://graph.facebook.com/v27.0/me/accounts?access_token=<TOKEN_LONG>"
```

5. Renseignez `FB_PAGE_ID` et `FB_PAGE_ACCESS_TOKEN` (env ou écran « Clés & intégrations »).
6. Passez `FB_MOCK=false`, redéployez, puis testez :

```bash
curl -H "Authorization: Bearer $APP_API_SECRET" \
     https://<service>.onrender.com/api/settings/facebook-check
```

> L'app doit être en mode **Live** (et non Development) pour publier sur une Page publique.

---

## 5. Firebase Cloud Messaging

1. [console.firebase.google.com](https://console.firebase.google.com) → nouveau projet (gratuit).
2. Ajoutez une application **Android** avec le package `com.ninja.autopublisher`.
3. Paramètres du projet → **Comptes de service** → *Generate new private key* → JSON.
4. Placez le fichier dans `backend/secrets/firebase-service-account.json` (ou fournissez son contenu
   via un secret Render monté en fichier).
5. `FCM_SERVICE_ACCOUNT_PATH=./secrets/firebase-service-account.json`, `FCM_PROJECT_ID=<id>`,
   `FCM_MOCK=false`.
6. Dans l'app mobile : Réglages → **Activer les notifications sur cet appareil**.

Sans configuration Firebase, `FCM_MOCK=true` journalise simplement les notifications : le reste
fonctionne normalement.

---

## 6. Clés IA gratuites

### Google Gemini (recommandé)

1. [aistudio.google.com/apikey](https://aistudio.google.com/apikey) → **Create API key**.
2. Copiez la clé (`AIza…`).
3. Collez-la dans l'app : Réglages → Clés & intégrations → *Clé API Google Gemini*, ou dans
   `GEMINI_API_KEY`.
4. Le fournisseur Gemini est créé automatiquement au premier démarrage et activé.

### Groq (alternative très rapide)

1. [console.groq.com/keys](https://console.groq.com/keys) → **Create API Key** (`gsk_…`).
2. App → Fournisseurs IA → preset **Groq** → collez la clé → *Créer* (il devient actif).

### OpenRouter (modèles `:free`)

Clé sur [openrouter.ai/keys](https://openrouter.ai/keys). Le preset utilise `openrouter/free`,
qui route automatiquement chaque requête vers un modèle gratuit disponible — plus robuste que
d'épingler un modèle précis (les variantes `:free` sont régulièrement retirées). Pour en choisir
un explicitement, prenez un ID suffixé `:free` sur [openrouter.ai/models](https://openrouter.ai/models).

---

## 7. Build APK Android (EAS)

Prérequis : compte [expo.dev](https://expo.dev) gratuit.

```bash
cd mobile
npm install -g eas-cli
eas login                      # e-mail + mot de passe du compte Expo
eas build:configure            # écrit extra.eas.projectId dans app.json
eas build --platform android --profile production
```

Le profil `production` de `eas.json` est configuré en **APK** (`buildType: "apk"`), donc directement
installable (pas besoin du Play Store). À la fin du build, EAS affiche une URL du type :

```
https://expo.dev/artifacts/eas/xxxxxxxx.apk
```

Téléchargez-la sur le téléphone Android, autorisez l'installation de sources inconnues, installez.

### Alternative sans compte Expo

```bash
cd mobile
npx expo prebuild --platform android
cd android && ./gradlew assembleRelease
# APK : android/app/build/outputs/apk/release/app-release.apk
```

Nécessite Android SDK + JDK 17. Le build local évite la file d'attente EAS.

### Après installation

1. Ouvrez l'app → saisissez l'URL Render et `APP_API_SECRET`.
2. Réglages → *Activer les notifications*.
3. Vérifiez que le fournisseur IA actif est bien Gemini ou Groq.

---

## 8. Docker (auto-hébergement gratuit)

```bash
cd backend
cp .env.example .env
docker compose up -d --build
```

`docker-compose.yml` lance l'API et un PostgreSQL 16 avec volume persistant. Utile sur un VPS
gratuit (Oracle Cloud Always Free, par exemple).

---

## 9. Dépannage

| Symptôme | Cause probable | Solution |
| --- | --- | --- |
| `401` sur le webhook | Secret différent | Recopiez `GITHUB_WEBHOOK_SECRET` dans GitHub. |
| `503` à l'enregistrement d'une clé | `SETTINGS_ENCRYPTION_KEY` absente | Ajoutez la variable (64 hex) et redéployez. |
| `502` à la régénération | Aucun fournisseur actif ou clé absente | Fournisseurs IA → activer + tester. |
| Post bloqué en `pending` | Render endormi pendant le traitement | Le balayage (60 s) le reprend au réveil. |
| Base vide après redéploiement | SQLite sur disque éphémère | Passez à Neon/Supabase. |
| `FacebookError: (#200)` | Permissions ou Page non autorisée | Régénérez le token avec `pages_manage_posts`. |
| Notifications silencieuses | `FCM_MOCK=true` ou token non enregistré | Configurez Firebase, réactivez dans l'app. |
| `better-sqlite3` ne compile pas | Outils de build absents | Ignorez : repli automatique sur `node:sqlite`. |

## 10. Checklist finale

- [ ] `GET /api/health` renvoie `ok:true`
- [ ] `database.kind` correspond au moteur voulu
- [ ] `integrations.facebook` = `live`
- [ ] Livraison webhook GitHub en `202`
- [ ] Un push de test crée un post
- [ ] Le post passe en `pending_approval` puis `published` après approbation
- [ ] La publication apparaît sur la Page Facebook
- [ ] L'app mobile reçoit la notification
- [ ] L'APK s'installe et se connecte au backend
