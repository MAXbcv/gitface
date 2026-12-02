-- Schéma de base de données du système d'auto-publication GitHub -> Facebook.
-- Sous-ensemble SQL volontairement portable SQLite / PostgreSQL.
-- Les types sont traduits par src/db/adapter.js pour Postgres
-- (INTEGER PRIMARY KEY AUTOINCREMENT -> SERIAL PRIMARY KEY).

CREATE TABLE IF NOT EXISTS repos (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name        TEXT NOT NULL UNIQUE,          -- owner/repo
  display_name     TEXT,
  page_id          TEXT,                           -- Page Facebook dédiée (sinon page par défaut)
  access_token     TEXT,                           -- Token dédié (sinon token global)
  template_push    TEXT,
  template_release TEXT,
  auto_publish     INTEGER NOT NULL DEFAULT 1,
  enabled          INTEGER NOT NULL DEFAULT 1,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_source      TEXT NOT NULL,
  event_type       TEXT NOT NULL DEFAULT 'manual',  -- push | release | manual
  event_ref        TEXT,                            -- branche ou tag
  title            TEXT,
  contenu          TEXT NOT NULL,
  link             TEXT,
  image_url        TEXT,                            -- image publique jointe au post Facebook
  include_event_image INTEGER NOT NULL DEFAULT 1,
  -- pending | pending_approval | publishing | published | failed | cancelled
  statut           TEXT NOT NULL DEFAULT 'pending',
  fb_post_id       TEXT,
  error            TEXT,
  attempts         INTEGER NOT NULL DEFAULT 0,
  ai_provider      TEXT,                            -- nom du fournisseur ayant rédigé le contenu
  ai_model         TEXT,
  dedup_key        TEXT UNIQUE,
  published_at     TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS repo_images (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  repo_source      TEXT NOT NULL,
  file_name        TEXT NOT NULL,
  content_type     TEXT NOT NULL,
  file_size        INTEGER NOT NULL,
  file_data        BYTEA NOT NULL,
  created_at       TEXT NOT NULL,
  FOREIGN KEY (repo_source) REFERENCES repos (full_name) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_repo_images_repo ON repo_images (repo_source, created_at);

CREATE TABLE IF NOT EXISTS post_images (
  post_id          INTEGER NOT NULL,
  repo_image_id    INTEGER NOT NULL,
  position         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (post_id, repo_image_id),
  FOREIGN KEY (post_id) REFERENCES posts (id) ON DELETE CASCADE,
  FOREIGN KEY (repo_image_id) REFERENCES repo_images (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_posts_statut      ON posts (statut);
CREATE INDEX IF NOT EXISTS idx_posts_repo        ON posts (repo_source);
CREATE INDEX IF NOT EXISTS idx_posts_created_at  ON posts (created_at DESC);

CREATE TABLE IF NOT EXISTS devices (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  token            TEXT NOT NULL UNIQUE,
  platform         TEXT NOT NULL DEFAULT 'unknown', -- ios | android | web
  label            TEXT,
  enabled          INTEGER NOT NULL DEFAULT 1,
  created_at       TEXT NOT NULL,
  last_seen_at     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS deliveries (
  id               TEXT PRIMARY KEY,                -- X-GitHub-Delivery
  event            TEXT,
  repo             TEXT,
  received_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key              TEXT PRIMARY KEY,
  value            TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

-- Fournisseurs d'IA configurables depuis l'app mobile.
-- api_key est stockée chiffrée (AES-256-GCM, préfixe "enc:").
-- mcp_servers est un tableau JSON [{ name, url, token }] (anthropic uniquement).
CREATE TABLE IF NOT EXISTS ai_providers (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  nom              TEXT NOT NULL,
  type             TEXT NOT NULL DEFAULT 'openai_compatible', -- anthropic | openai_compatible
  base_url         TEXT NOT NULL,
  api_key          TEXT,
  modele           TEXT NOT NULL,
  mcp_servers      TEXT,
  actif            INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ai_providers_actif ON ai_providers (actif);

CREATE TABLE IF NOT EXISTS audit_log (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id          INTEGER,
  type             TEXT NOT NULL,
  message          TEXT,
  metadata         TEXT,
  created_at       TEXT NOT NULL,
  FOREIGN KEY (post_id) REFERENCES posts (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_audit_post ON audit_log (post_id);
