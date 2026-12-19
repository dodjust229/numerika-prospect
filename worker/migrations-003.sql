-- v19 : appareils de confiance (code par e-mail seulement sur un appareil inconnu). Ajout pur, aucune donnée modifiée.
CREATE TABLE IF NOT EXISTS devices (
  user_id TEXT NOT NULL,
  dev_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, dev_hash)
);
ALTER TABLE sessions ADD COLUMN dev_hash TEXT;
