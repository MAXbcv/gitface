# Application mobile

Expo SDK 52 · React Native 0.76.9 · Expo Router 4 · TypeScript strict.

## Démarrage

```bash
cd mobile
npm install
npx expo start
```

- **Expo Go** : scannez le QR code (Android/iOS).
- **Appareil Android réel** : l'URL du backend est déduite de `hostUri` (le PC de développement) ;
  sur un téléphone, remplacez-la par l'IP LAN de votre machine (`http://192.168.x.x:3000`) ou par
  l'URL Render dans l'écran de connexion.
- **Web** : `npx expo start --web` (les tokens sont stockés dans AsyncStorage au lieu de SecureStore).

Variables publiques optionnelles (`.env` à la racine de `mobile/`) :

```
EXPO_PUBLIC_API_URL=https://mon-service.onrender.com
```

## Premier lancement

Si aucun token n'est enregistré, l'app affiche un écran d'accueil qui demande :

1. **Adresse du backend** — ex. `https://autopublisher.onrender.com` (sans slash final).
2. **Token API** — la valeur de `APP_API_SECRET`.

Les deux sont conservés dans `expo-secure-store` (chiffré par le système). Un bouton « Tester »
appelle `/api/health` et affiche la version, le moteur de base et l'état des intégrations.

## Écrans

### 1. Publications (`app/index.tsx`)

- Liste paginée (`GET /api/posts?limit=50`), tri du plus récent au plus ancien.
- En-tête : titre, sous-titre `sqlite · FB mock · IA enabled`, bouton réglages.
- Filtres : **Tout**, **À valider**, **Publiés**, **Échecs**.
- Tirer pour rafraîchir ; rechargement automatique au retour sur l'écran (`useFocusEffect`).
- Chaque carte (`PostCard`) affiche : dépôt, icône d'événement (push/release/manuel), badge de
  statut, aperçu sur 3 lignes, temps relatif, référence, badge IA (`ai_model` ou `ai_provider`),
  message d'erreur si échec.

### 2. Détail (`app/post/[id].tsx`)

- En-tête : dépôt, badge de statut, lien GitHub.
- Bandeau d'approbation si `pending_approval`.
- **Message Facebook** : zone de texte éditable, compteur de caractères, bouton d'enregistrement
  actif seulement si le contenu a changé (`PATCH /api/posts/:id`).
- **Actions** :
  - *Approuver et publier* (`POST /approve`) — visible pour `pending_approval` ;
  - *Relancer la publication* (`POST /retry`) ;
  - *Régénérer la description IA* (`POST /regenerate`, délai 45 s) ;
  - *Annuler ce post* (`DELETE`) — confirmation obligatoire.
- **Détails** : création, mise à jour, publication, tentatives, fournisseur/modèle IA, `fb_post_id`.
- **Historique** : journal d'audit (`events`).

### 3. Réglages (`app/settings.tsx`)

| Section | Contenu |
| --- | --- |
| Connexion au serveur | URL, token, test + enregistrement, état des intégrations |
| Intégrations | Accès aux clés, aux fournisseurs IA, vérification de la Page Facebook |
| Publication | `auto_publish`, `ai_enabled`, `ai_require_approval`, `max_attempts` |
| Ton de l'IA | `ai_tone`, `ai_language` |
| Gabarits de secours | `template_push`, `template_release` + rappel des variables |
| Notifications | Enregistrement FCM de l'appareil |

Chaque bascule appelle immédiatement `PATCH /api/settings` puis recharge l'état.

### 4. Clés & intégrations (`app/settings/secrets.tsx`)

Trois groupes :

- **Facebook** — `fb_page_id`, `fb_page_access_token` ;
- **IA gratuite (recommandé)** — Gemini, Groq, OpenRouter ;
- **IA payante (optionnel)** — Mistral, Anthropic, OpenAI.

Pour chaque clé : libellé, indicateur configurée/non configurée, aperçu masqué (`AIza…9f2c`),
bouton ajouter/modifier (champ masqué + aide), bouton supprimer avec confirmation. Si le serveur
renvoie `ready:false`, un bandeau explique que `SETTINGS_ENCRYPTION_KEY` manque et l'enregistrement
est désactivé.

### 5. Fournisseurs IA (`app/settings/providers.tsx`)

- Liste des fournisseurs : nom, badge **ACTIF**, type, modèle, état de la clé, nombre de serveurs MCP.
- Actions : *Activer*, *Tester* (affiche la réponse et la latence), *Modifier*, *Supprimer*.
- Presets gratuits (Gemini, Groq, OpenRouter) et payants (Mistral, Anthropic, OpenAI) : un tap
  préremplit le formulaire.
- Formulaire : nom, type (`openai_compatible` / `anthropic`), URL de base, modèle, clé API
  (laisser vide en édition = conserver), interrupteur « fournisseur actif ».
- **Sous-section MCP** affichée uniquement si `type === "anthropic"` : ajout/suppression de serveurs
  `{nom, url, token}`, avec un avertissement indiquant que le serveur doit être joignable
  publiquement en HTTP (Streamable HTTP ou SSE) et que Claude devient payant après le crédit d'essai.

## Notifications

`services/notifications.ts` :

1. Demande la permission (`expo-notifications`).
2. Crée le canal Android `default`.
3. Récupère le token natif (`getDevicePushTokenAsync`).
4. L'enregistre via `POST /api/devices`.

Un écouteur global (`app/_layout.tsx`) ouvre le détail du post concerné quand l'utilisateur touche
une notification (`data.postId`).

Titre des notifications envoyées par le backend :

| Événement | Titre |
| --- | --- |
| Publication réussie | Publié sur Facebook ✅ |
| Échec | Publication échouée ❌ |
| Validation requise | Description IA à valider ⏳ |

Sans Firebase configuré (`FCM_MOCK=true`), l'enregistrement fonctionne mais aucun push n'est délivré.

## Structure

```
mobile/
  app/
    _layout.tsx            # Stack + SafeArea + écouteur de notifications
    index.tsx              # liste / onboarding
    post/[id].tsx          # détail
    settings.tsx           # réglages
    settings/secrets.tsx   # clés & intégrations
    settings/providers.tsx # fournisseurs IA + MCP
  components/              # Button, Card, Field, Screen, StatusBadge, PostCard, EmptyState
  constants/config.ts      # URL API par défaut, timeout
  services/api.ts          # client typé + stockage sécurisé
  services/notifications.ts
  theme/index.ts           # couleurs, espacements, typographie
  utils/format.ts          # dates relatives, troncature
  app.json, eas.json, tsconfig.json, babel.config.js
```

## Thème

Palette sombre définie dans `theme/index.ts` : fond `#0b1220`, surfaces `#121b2e` / `#18233a`,
bordures `#24314d`, primaire `#3b82f6`, succès `#22c55e`, avertissement `#f59e0b`, danger `#ef4444`.
Typographie : titre 26/800, section 19/700, corps 15/22, petit 13, micro 11. Espacements 4→32,
rayons 8→999.

## Build APK

```bash
cd mobile
npm install -g eas-cli
eas login
eas build:configure
eas build --platform android --profile production
```

`eas.json` :

```json
{
  "build": {
    "development": { "developmentClient": true, "android": { "buildType": "apk" } },
    "preview":     { "distribution": "internal", "android": { "buildType": "apk" } },
    "production":  { "autoIncrement": true, "android": { "buildType": "apk" } }
  }
}
```

Le profil `production` produit un **APK** (et non un AAB), directement installable. EAS fournit une
URL de téléchargement à la fin du build.

Sans compte Expo :

```bash
npx expo prebuild --platform android
cd android && ./gradlew assembleRelease
```

## Vérifications

```bash
cd mobile
npm run typecheck     # tsc --noEmit
npx expo-doctor       # cohérence des dépendances Expo
```

## Dépannage

| Problème | Solution |
| --- | --- |
| « Impossible de joindre le serveur » | Vérifiez l'URL (pas de slash final), que le backend est réveillé, et le token. |
| `401` | `APP_API_SECRET` différent entre serveur et app. |
| Notifications absentes | Permission refusée, `FCM_MOCK=true`, ou appareil sans Google Play Services. |
| Clavier masque un champ | `keyboardShouldPersistTaps="handled"` est déjà activé sur les ScrollView. |
| Écran blanc après mise à jour | `npx expo start -c` pour vider le cache Metro. |
| Build EAS échoue sur `expo-router` | Vérifiez que `main` vaut `expo-router/entry` dans `package.json`. |
