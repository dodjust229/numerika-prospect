-- v25 : notifications push (Web Push). Ajout pur, rien n'est modifié ni effacé.
CREATE TABLE IF NOT EXISTS push_subs (
  id TEXT PRIMARY KEY,               -- sha256 de l'adresse d'envoi
  user_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  tz INTEGER NOT NULL DEFAULT 60,    -- décalage horaire de l'appareil en minutes (Bénin : 60)
  created_at INTEGER NOT NULL,
  last_ok INTEGER NOT NULL DEFAULT 0,
  fails INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS push_subs_user ON push_subs(user_id);
CREATE TABLE IF NOT EXISTS notif_log (
  user_id TEXT NOT NULL,
  k TEXT NOT NULL,                   -- événement déjà traité (rappel, RDV, palier…)
  day TEXT NOT NULL,                 -- jour local
  capped INTEGER NOT NULL DEFAULT 0, -- 1 = compte dans la limite de 3 par jour
  at INTEGER NOT NULL,
  PRIMARY KEY (user_id, k)
);
CREATE TABLE IF NOT EXISTS app_config (k TEXT PRIMARY KEY, v TEXT NOT NULL);
ALTER TABLE users ADD COLUMN notif TEXT;
