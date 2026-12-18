# Numérika Prospect — suivi d'appels de prospection

Application web installable (PWA), hors connexion. Les prospects et les appels sont stockés
dans le navigateur du téléphone (IndexedDB) ; rien n'est envoyé à un serveur.

- `index.html`, `app.css`, `app.js` : l'application (aucune dépendance, aucune étape de build)
- `sw.js` : mode hors connexion
- Les listes de prospects ne sont plus dans le dépôt ni sur le site : on les importe depuis un fichier (onglet Données)
- `modele-import-prospects.csv` : format d'import (séparateur `;`)

## Format d'import
CSV (`;` ou `,`) ou JSON `{ "format": "numerika-prospects", "version": 1, "domaine": "...", "prospects": [ {...} ] }`.
Colonnes reconnues : numero, nom, domaine (secteur principal), sous_categorie / categorie (spécialité), telephone (plusieurs numéros séparés par / ou ,), whatsapp_confirme (numéro WhatsApp distinct, uniquement s'il a été vérifié), ville, site_web, priorite, probleme, service, message, objectif, notes, email, lien_maps, latitude, longitude. Les coordonnées explicites sont prioritaires ; à défaut, les coordonnées présentes dans un lien Google Maps peuvent être extraites. Sans coordonnées exploitables, le globe utilise uniquement un repère de ville connu et le signale comme approximatif. Les alias courants (téléphone principal, mobile, numéro WhatsApp confirmé, etc.) sont acceptés. Les numéros béninois à 8 chiffres reçoivent le préfixe 01. Les doublons sont fusionnés dans le même domaine ; les champs importés non vides actualisent la fiche, tandis que le statut, les rappels et l'historique d'appels restent intacts. Les numéros sont directement appelables depuis les cartes, les fiches et la liste ouverte depuis le globe.

## Synchronisation (Lot 2)
- API : Cloudflare Worker dans `worker/` (déploiement : `wrangler deploy` depuis `worker/`, schéma `wrangler d1 execute numerika-prospect --remote --file schema.sql`).
- L'adresse de l'API est dans `sync.js` (constante `API`). En local (localhost), l'app utilise `http://localhost:8787` (`wrangler dev`).
- Le premier compte créé devient l'admin, les inscriptions se ferment ensuite.
