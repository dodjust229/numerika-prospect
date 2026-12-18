-- v12 : vérification de l'e-mail, codes par e-mail, vérification en deux étapes, appareils connectés.
ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN two_step INTEGER NOT NULL DEFAULT 1;
ALTER TABLE sessions ADD COLUMN last_seen INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS codes (
  id TEXT PRIMARY KEY,                     -- identifiant du code (ticket)
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('verify','reset','login')),
  code_hash TEXT NOT NULL,                 -- SHA-256(id + code), jamais le code lui-même
  device TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS codes_user ON codes(user_id, purpose);
