-- Numérika Prospect · base D1 (Cloudflare). Une ligne par fiche, appel ou réglage, isolée par utilisateur.
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  iterations INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  seq INTEGER NOT NULL DEFAULT 0,          -- compteur de versions propre à l'utilisateur (curseur de synchro)
  created_at TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0,
  two_step INTEGER NOT NULL DEFAULT 1      -- code par e-mail sur un nouvel appareil (si l'e-mail est vérifié et l'envoi actif)
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,             -- SHA-256 du jeton, jamais le jeton lui-même
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device TEXT,
  created_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS login_attempts (
  email TEXT PRIMARY KEY,
  fails INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS records (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('p','c','m')),  -- p = prospect, c = appel/journal, m = réglage
  id TEXT NOT NULL,
  data TEXT,                               -- JSON ; gardé même après suppression (suppression douce)
  u INTEGER NOT NULL,                      -- heure du changement sur l'appareil (ms)
  deleted INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, id)
);
CREATE INDEX IF NOT EXISTS records_user_seq ON records(user_id, seq);
CREATE TABLE IF NOT EXISTS codes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify','reset','login')),
  code_hash TEXT NOT NULL,
  device TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS codes_user ON codes(user_id, purpose);
