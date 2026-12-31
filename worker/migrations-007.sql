-- v34 : serveur allégé et nouvelles d'équipe fiables. Ajouts seulement : aucune fiche, aucun appel, aucun compte modifié.
-- Appels par jour (objectif, série, scoring) sans relire l'historique.
CREATE INDEX IF NOT EXISTS records_calls_at ON records(user_id, json_extract(data, '$.at')) WHERE kind = 'c' AND deleted = 0;
-- Fiches qui ont une prochaine action (rappels et RDV du moment).
CREATE INDEX IF NOT EXISTS records_next_at ON records(user_id, json_extract(data, '$.nextAt')) WHERE kind = 'p' AND deleted = 0;
-- Fiches qui portent au moins une vente.
CREATE INDEX IF NOT EXISTS records_sales ON records(user_id, json_array_length(data, '$.sales')) WHERE kind = 'p' AND deleted = 0 AND json_array_length(data, '$.sales') > 0;
CREATE INDEX IF NOT EXISTS notif_log_day ON notif_log(user_id, day);
-- RDV, qualifiés et clients d'un commercial, notés quand le serveur les REÇOIT (et non à l'heure du téléphone).
CREATE TABLE IF NOT EXISTS team_events (
  user_id TEXT NOT NULL,
  call_id TEXT NOT NULL,
  recv INTEGER NOT NULL,             -- heure de réception (ms)
  done INTEGER NOT NULL DEFAULT 0,   -- 1 = l'administrateur a été prévenu
  PRIMARY KEY (user_id, call_id)
);
CREATE INDEX IF NOT EXISTS team_events_open ON team_events(recv) WHERE done = 0;
