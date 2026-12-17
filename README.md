# Numérika Prospect — suivi d'appels de prospection

Application web installable (PWA), hors connexion. Les prospects et les appels sont stockés
dans le navigateur du téléphone (IndexedDB) ; rien n'est envoyé à un serveur.

- `index.html`, `app.css`, `app.js` : l'application (aucune dépendance, aucune étape de build)
- `sw.js` : mode hors connexion
- Les listes de prospects ne sont plus dans le dépôt ni sur le site : on les importe depuis un fichier (onglet Données)
- `modele-import-prospects.csv` : format d'import (séparateur `;`)

## Format d'import
CSV (`;` ou `,`) ou JSON `{ "format": "numerika-prospects", "version": 1, "domaine": "...", "prospects": [ {...} ] }`.
Colonnes reconnues : numero, nom, domaine, telephone (plusieurs numéros séparés par / ou ,), ville, site_web,
priorite, probleme, service, message, objectif, notes, email, lien_maps. Les numéros béninois à 8 chiffres
reçoivent le préfixe 01. Les doublons (même numéro) sont fusionnés.
