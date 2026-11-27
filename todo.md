# Plan — AutoPublisher GitHub → Facebook

## 0. Reconstruction de base
- [x] Recréer l'arborescence backend (Express + SQLite/Postgres)
- [x] Recréer l'app mobile Expo/React Native
- [x] Vérifier que les tests existants passent (12/12)

## 1. Génération de description par IA
- [x] Service `ai.js` (prompt FR, extraction commit/release)
- [x] Intégration entre webhook et publication (remplace `contenu`)
- [x] Statut `pending_approval` + option de validation manuelle
- [x] Endpoints approve / regenerate

## 2. Multi-fournisseurs d'IA
- [x] Table `ai_providers` portable
- [x] Adaptateurs `openai_compatible` + `anthropic`
- [x] CRUD `/ai-providers` + presets gratuits (Gemini, Groq…)
- [x] Clés chiffrées, fournisseur actif unique

## 3. Serveurs MCP
- [x] Stockage JSON `{name,url,token}`
- [x] Transformation en `mcp_servers` pour Claude
- [x] UI mobile sous-section MCP (fournisseur anthropic)
- [x] Option désactivée par défaut + avertissement coût

## 4. Portabilité base de données
- [x] Adaptateur Postgres `pg` + sélection auto via DATABASE_URL
- [x] Schéma compatible / traduction DDL
- [x] Scripts export / import sans perte (testés)
- [x] Tests des deux adaptateurs (SQLite + traduction PG)

## 5. Mobile
- [x] Écran Clés & intégrations (Gemini/Groq inclus)
- [x] Écran Fournisseurs IA + MCP
- [x] Détail post : approuver / régénérer
- [x] Réglages : approbation IA, auto-publish

## 6. Livraison
- [x] Tests backend complets
- [x] Typecheck mobile
- [x] Documentation README / API / déploiement Render
- [ ] Config EAS + build APK (token Expo requis)
