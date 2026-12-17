# PROGRESS — Numérika Prospect

## Partie A (17/12/2026) — v5

### Audit
- PWA statique (index.html, app.css, app.js, sw.js), sans build, données dans IndexedDB `numerika-prospect` (version 1 : stores prospects, calls, meta) sur le téléphone. Hébergée sur Render (site statique, déploiement auto depuis `main`).
- Problèmes trouvés :
  1. Les listes de prospects (`data/immobilier-grand-cotonou.json`, `data/btp-architectes-grand-cotonou.json`) étaient publiques sur le site.
  2. Une version 4 (profil, rapports WhatsApp) avait été envoyée dans le dépôt sous les noms `app.js .js` et `sw.js.pdf` : jamais en ligne, l'app servait toujours la v3. Reprise dans `app.js`, fichiers mal nommés supprimés.
  3. Prénom « Kevin » écrit en dur dans l'accueil (v3).
  4. Pas de statut « Client payé », pas de couleurs par catégorie, filtres limités (domaine + statut), stats non cliquables et sans période.

### Modifications
- Listes retirées du site et du cache hors connexion ; on les importe depuis un fichier (Données › Importer). Elles restent dans l'historique git du dépôt privé.
- Profil (Données › Mon profil) : prénom et WhatsApp du responsable, enregistrés dans IndexedDB (meta). Téléphone déjà utilisé → prénom « Kevin » repris ; installation neuve → aucun prénom, aucune liste.
- Statuts : clés d'origine gardées (aucune migration des fiches), nouveaux libellés et 6 couleurs : gris À traiter (À traiter, Sans réponse, À rappeler, Numéro invalide), jaune Prospect chaud (dont grille envoyée), bleu Rendez-vous, vert Client converti, violet Client payé (nouveau), rouge Refusé (dont déjà équipé).
- Rendez-vous = statut bleu ; la date et le lieu restent sur la fiche.
- Changement de statut à la main depuis la fiche : entrée de journal `outcome: 'statut'` (pas comptée comme appel). Historique des statuts affiché sur la fiche, tiré du journal.
- Filtres combinables : domaine, statut (couleur ou détail), ville, priorité, période d'appel (aujourd'hui / 7 j / 30 j / jamais), recherche nom ou numéro, tri par date de dernier appel. Filtres gardés entre onglets et après fermeture (meta `listFilters`).
- Stats : période aujourd'hui / 7 j / 30 j / personnalisée ; Appels, Prospects joints, Sans réponse, Intéressés, Refusés, Rendez-vous, Clients convertis, Clients payés ; chaque chiffre ouvre la liste exacte. Répartition par couleur cliquable vers la liste filtrée.
- Rapports WhatsApp du jour et 7 jours calculés avec les mêmes chiffres que l'écran.
- Service worker : cache `numerika-prospect-v5`.

### Tests
- Voir le compte rendu dans la conversation et la section suivante.

### Restant (lots suivants)
- Écran d'accueil, refonte graphite (partie B).
- Comptes, synchronisation, équipe, notifications (lots 2 et 3).
- « Agence / Entreprise » et « Catégorie » : pas de champ distinct dans les listes actuelles ; la recherche par nom et le domaine couvrent ce besoin pour l'instant.
