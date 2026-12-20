-- v21 : connexion par clé d'accès (empreinte / visage) et ouverture du PC par QR code. Ajout pur.
CREATE TABLE IF NOT EXISTS passkeys (
  id TEXT PRIMARY KEY,          -- identifiant de la clé (base64url), public
  user_id TEXT NOT NULL,
  pubkey TEXT NOT NULL,         -- clé publique SPKI (base64url) ; la clé privée ne quitte jamais l'appareil
  alg INTEGER NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  name TEXT,
  created_at INTEGER NOT NULL,
  last_used INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys(user_id);
CREATE TABLE IF NOT EXISTS challenges (
  id TEXT PRIMARY KEY, user_id TEXT, kind TEXT NOT NULL, challenge TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS qr_logins (
  id TEXT PRIMARY KEY, secret_hash TEXT NOT NULL, status TEXT NOT NULL, user_id TEXT, device TEXT, approved_by TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
ALTER TABLE users ADD COLUMN pk_required INTEGER NOT NULL DEFAULT 0;
