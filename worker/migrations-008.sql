-- Pulse Work · formation d'entrée (étapes 2 à 6). Rien que des ajouts : tous les comptes existants restent « ouvert ».
-- À passer AVANT de publier le serveur qui les utilise. Les questions et leurs bonnes réponses sont chargées
-- directement dans la base, jamais dans ce dépôt (il est public).
ALTER TABLE users ADD COLUMN access TEXT NOT NULL DEFAULT 'ouvert';      -- ouvert · formation (s'ouvre seul après le test) · bloque (par l'administrateur)
ALTER TABLE users ADD COLUMN must_train INTEGER NOT NULL DEFAULT 0;      -- vidéos et questions exigées
ALTER TABLE users ADD COLUMN must_test INTEGER NOT NULL DEFAULT 0;       -- petit test exigé
CREATE TABLE IF NOT EXISTS training_questions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('quiz','test')),
  serie INTEGER NOT NULL,                  -- quiz : 0 = affichée, 1 = de rechange ; test : série 1 ou 2
  pos INTEGER NOT NULL,                    -- quiz : numéro de la vidéo ; test : numéro de la situation
  data TEXT NOT NULL,                      -- JSON : question, réponses, bonne réponse, explication, dessin
  u INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS training_questions_pos ON training_questions(kind, serie, pos);
CREATE TABLE IF NOT EXISTS training_progress (
  user_id TEXT PRIMARY KEY,
  vus INTEGER NOT NULL DEFAULT 0,          -- vidéos regardées et questions réussies, dans l'ordre
  revoir TEXT NOT NULL DEFAULT '[]',       -- vidéos à revoir avant de repasser le test
  echecs INTEGER NOT NULL DEFAULT 0,       -- tests ratés depuis le début du parcours
  note INTEGER,                            -- dernière note sur 10
  passed_at INTEGER,
  ia_day TEXT NOT NULL DEFAULT '',         -- corrections demandées à l'IA aujourd'hui (limite par personne)
  ia_n INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS training_attempts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  serie INTEGER NOT NULL,
  ordre TEXT NOT NULL,                     -- ordre d'affichage des réponses prêtes, tiré au sort
  rep TEXT NOT NULL DEFAULT '{}',          -- réponses et corrections, par situation
  note INTEGER,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  abandoned INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS training_attempts_user ON training_attempts(user_id, started_at);
CREATE TABLE IF NOT EXISTS admin_log (     -- chaque changement d'accès fait par l'administrateur ou par le test
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  by_id TEXT NOT NULL,                     -- administrateur, ou « auto »
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS admin_log_user ON admin_log(user_id, at);
