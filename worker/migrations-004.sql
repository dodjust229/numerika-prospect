-- v20 : l'administrateur peut désactiver un compte commercial. Ajout pur, aucune donnée modifiée.
ALTER TABLE users ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0;
