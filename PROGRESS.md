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
- Service worker : cache `numerika-prospect-v6` (correctif stats : un statut changé à la main compte dans la période).

### Tests (site en ligne, navigateur cloud 500×900, données de test d'une ancienne version : 73 prospects)
- OK : anciennes données affichées avec les nouveaux statuts ; prénom repris car des données existaient.
- OK : filtres combinés (En cours 73 ; Sans réponse + Immobilier 0 avec « Effacer les filtres ») ; filtres gardés après changement d'onglet et rechargement complet.
- OK : recherche par numéro (« 5678 » → une seule fiche).
- OK : chiffres des stats cliquables → liste exacte → fiche.
- OK : statut manuel « Client payé » (badge violet, historique, compte dans les stats du jour après correctif v6).
- OK : RDV avec date via « Noter un appel » → badge bleu + date ; compté dans les stats.
- OK : 7 jours, 30 jours (18 nov.–17 déc.), période personnalisée (16–17 déc.).
- OK : rapports WhatsApp du jour et 7 jours, texte conforme aux stats ; avec le numéro du responsable, le lien s'ouvre vers ce numéro (rien envoyé).
- OK : profil (prénom + numéro) enregistré.
- OK : /data/*.json renvoie « Not Found » sur le site après un redéploiement Render avec cache vidé.
- Non testé : rechargement hors ligne (le navigateur de test ne coupe pas le réseau) ; installation neuve sans prénom (vérifié dans le code seulement).
- Note : les anciennes listes restent dans l'historique git du dépôt privé (non public).

### Restant (lots suivants)
- Comptes, synchronisation, équipe, notifications (lots 2 et 3).
- « Agence / Entreprise » et « Catégorie » : pas de champ distinct dans les listes actuelles ; la recherche par nom et le domaine couvrent ce besoin pour l'instant.

## Partie B (17/12/2026) — v7 puis v8

### Fait
- Écran d'accueil à l'ouverture : « Bonjour [Prénom], heureux de vous revoir en ligne. » (sans prénom : « Bonjour, heureux de vous revoir en ligne. »), bouton « Accéder à mon espace », chiffres réels de l'appareil (appels du jour, prospects jamais appelés, prochains RDV, rappels en attente), aperçu 7 jours. Chaque chiffre ouvre sa liste. Ligne honnête « Données sur cet appareil · pas encore synchronisées ». Le logo en haut ramène à l'accueil.
- Refonte « graphite cinématique » : fond anthracite, cartes en verre dépoli, ombres et reflets discrets, typographie à empattement pour les titres, accent champagne, boutons qui s'enfoncent, cartes qui se soulèvent (souris), transitions douces. Stats : histogramme 7 jours et anneau de répartition.
- Ordinateur (≥ 960 px) : accueil sur 2 colonnes, liste sur 2 colonnes, barre de navigation flottante. v8 corrige un débordement de la liste en 2 colonnes.
- prefers-reduced-motion respecté. Aucune modification du schéma IndexedDB. Cache SW v8.

### Tests (navigateur cloud, site en ligne, données de test)
- OK téléphone 500×900 : accueil, les 5 cartes ouvrent la bonne liste, bouton → Aujourd'hui, logo → accueil, Prospects (recherche + effacer les filtres), Stats (période 7 jours, histogramme, chiffres).
- OK ordinateur 1280×860 : accueil 2 colonnes, Aujourd'hui.
- Testé ensuite en v8 (téléphone) : Données (sauvegarde .json téléchargée, import CSV 1 ligne + suppression, profil enregistré), accueil sans prénom, « Qui appelle ? » (01 97 01 63 51 → HOPE BTP).
- Non testé : hors ligne, vrai téléphone installé, boutons de rapport WhatsApp (non cliqués).

## v9 → v9c (18/12/2026) — navigation, domaines, globe 3D
- Navigation : l'écran en cours (onglet, filtre, fiche ouverte, position) est gardé 6 h et rouvert au retour ; le bouton Retour d'Android ferme la fiche puis revient à l'onglet précédent.
- Domaines : chaque filtre (BTP, Immobilier, Architecture) n'affiche que son domaine, « Tout » affiche tout. La fusion ne rapproche plus deux numéros que dans le même domaine ; l'import signale les numéros présents dans un autre domaine et les garde en fiches séparées.
- Cartes : liens Google Maps et Itinéraire refaits au format officiel (api=1 + place_id). Quartiers vérifiés sur GeoNames ; ceux introuvables (Ménontin, Sikècodji, Cocotiers, Houéyiho, Missèkplé, Jéricho, Agla, Zongo, Agori, Tokan) se placent au centre de leur commune, et la fiche le dit.
- Globe 3D (globe.js, d3-geo + contours embarqués, hors ligne) : fond animé centré Afrique/Bénin, repères dorés par zone, arcs lumineux, rotation au doigt, pincer pour zoomer, toucher un repère = liste de la zone (un groupe zoome), ouvrir une fiche = le globe tourne vers sa zone. Repli statique si le globe ne charge pas.
- Testé en ligne (500×900, données de test) : filtre BTP, Retour, réouverture avec fiche restaurée, zoom sur la zone de la fiche, textes des liens Maps.
- Non testé : rotation et toucher du globe (l'outil navigateur ne touche pas le canvas), mode hors ligne, appli installée, boutons WhatsApp.
- Lot 2 : voir plus bas (v11).

## v10 / v10b (18/12/2026) : globe holographique
- Terre 3D en WebGL : texture et relief NASA (domaine public, dossier tex/, ~345 Ko, mis en cache hors ligne), atmosphère, grille cyan, bande de balayage, anneaux. Grille fine au zoom profond (v10b).
- Accueil : rotation lente. Listes : globe atténué. Stats et Données : figé.
- Ouvrir un prospect : plongée animée vers sa zone, balise, arc depuis « Ma position » (seulement si autorisée, jamais enregistrée) ou le centre de Cotonou ; toucher la balise ouvre l'itinéraire Google Maps.
- Glisser sur les zones vides pour tourner ; bouton globe = plein écran, second appui = retour.
- Sans WebGL ou si les textures échouent : globe 2D de secours.
- Testé (navigateur cloud sans WebGL, donc version de secours) : accueil, plongée sur une fiche, plein écran. Rendu WebGL vérifié seulement par simulation du shader hors navigateur et analyse syntaxique GLSL. À vérifier sur le téléphone.

## v11 (18/12/2026) : Lot 2, synchronisation entre appareils
- Serveur : Cloudflare Worker `numerika-prospect-api` (https://numerika-prospect-api.justicedodji.workers.dev) + base D1 `numerika-prospect` (a8bef71f-0a0a-44fd-816d-225612762346). Code dans worker/ (schema.sql, src/index.js, wrangler.toml). Aucun secret dans le dépôt.
- Comptes : e-mail + mot de passe (PBKDF2-SHA256, 100 000 tours), jetons de session stockés hachés, 90 jours glissants, blocage 15 min après 10 échecs. Le premier compte créé est l'admin ; ensuite les inscriptions sont fermées (comptes commerciaux = Lot 3). Pas encore de récupération du mot de passe par e-mail.
- Données isolées par compte : chaque requête ne lit et n'écrit que les lignes du compte du jeton. CORS limité au site Render.
- Synchro hors ligne d'abord : l'appareil garde tout dans IndexedDB (v2, nouvelle table outbox) ; chaque modification part dans une file, envoyée 2,5 s après, au retour du réseau, au retour sur l'app et toutes les 60 s. La modification la plus récente gagne, les suppressions laissent une trace pour se propager, les journaux d'appels des appareils se cumulent, les statuts sont recalculés après réception, les numéros de fiche en double sont renumérotés.
- Première connexion d'un appareil qui a déjà des fiches : choix « Sauvegarder puis envoyer sur mon compte » ou « Garder seulement les données du compte » (sauvegarde .json téléchargée d'abord dans les deux cas). Rien n'est effacé sans ce choix. Déconnexion = données gardées sur l'appareil.
- Écran : bouton d'état sur l'accueil (vert synchronisé / orange en attente / rouge erreur), carte « Compte et synchronisation » en tête de Données.
- Testé (local : wrangler dev + 3 appareils simulés jsdom/fake-indexeddb, données de test seulement) : 28 contrôles OK (inscription, 2e inscription refusée, sauvegarde avant envoi, données locales intactes, réception sur B, appel B→A, renommage, conflit, journaux cumulés, suppression, numéros uniques, domaines, déconnexion, choix « garder seulement le compte », Tout effacer propagé). En ligne : Worker répond (/api/open → inscriptions ouvertes).
- Non testé : de bout en bout sur le serveur en ligne avec un compte (le premier compte doit être celui de Kevin, créé par lui), vrai téléphone, appli installée.

## Lot 2, phase 2 (18/12/2026) — v15 (cache `numerika-prospect-v15`)

### Pourquoi le PC refusait le mot de passe
- Vérifié dans D1 par des comptages seulement (aucune donnée ni mot de passe lus) : un seul compte, bon e-mail, 3 échecs avec ce même e-mail. Le mot de passe tapé sur le PC n'est donc pas celui du téléphone (souvent un mot de passe proposé et enregistré par Chrome sur Android).
- Correctifs : œil pour afficher le mot de passe ; Réglages › Changer le mot de passe sur l'appareil déjà connecté, sans l'ancien tant que l'envoi d'e-mails n'est pas activé.

### Serveur (Worker v15)
- Codes à 6 chiffres par e-mail (hachés, 15 min, 5 essais, 1 code / 40 s par usage, 8 / heure) : confirmation de l'adresse, mot de passe oublié, code de connexion sur un nouvel appareil (deux étapes, réglable).
- Changer le mot de passe, appareils connectés (liste, déconnexion), supprimer le compte (mot de passe demandé).
- E-mails : Brevo (ou Resend). Inactifs tant que le secret `BREVO_API_KEY` et la variable `MAIL_FROM` ne sont pas posés. `MAIL_DEV` = tests locaux uniquement.
- Migration D1 `migrations-002.sql` appliquée en prod (ajouts seulement), point de restauration D1 pris juste avant ; 73 fiches / 22 appels / 4 réglages identiques avant et après.

### App
- Onglet Réglages (bouton engrenage) : Compte, Apparence (thème sombre / clair / auto, langue français / anglais), Confidentialité et sécurité, Mon profil.
- Design : palette cyan / violet assortie au globe (fini noir et or), police Plus Jakarta Sans (fichiers locaux), icônes SVG, nouvelles icônes d'app.
- Accueil : phrase d'accueil selon l'heure et l'avancement, objectif du jour, salutation en haut à gauche sur PC (hors du globe), chiffres en widgets à droite, grande barre « Accéder à mon espace », textes « Données sur cet appareil / pas synchronisé » supprimés.
- Fusion avec les commits de main (marqueurs colorés par statut, import) sans rien défaire.

### Tests
- OK (local, wrangler + 3 appareils simulés jsdom) : 28 tests de synchro et d'écrans, 27 tests du parcours e-mail, 10 tests sans e-mail (changer le mot de passe, connexion PC, refus propres).
- Non testé : vrai téléphone et vrai PC, envoi réel d'e-mails (Brevo pas encore ouvert), rendu visuel à l'œil (pas de navigateur dans l'environnement).

## v16, étape 1 (18/12/2026) — cache `numerika-prospect-v16`
Demande de Kevin : sa liste « V13 » (appelée v16), sans assistant IA.
- Connexion obligatoire : sans compte connecté sur l'appareil, seul l'écran de connexion s'affiche (aucune fiche, aucun point sur le globe, menu masqué). Les données du téléphone restent intactes derrière. Une fois connecté, la session reste ouverte même hors ligne.
- Animation d'ouverture : à la première ouverture du jour ou après 3 h sans activité. Globe dans le noir, éclairage qui s'allume, rotation, points des prospects, message motivant (12 phrases, sans répétition), bouton « ACCÉDER À MON ESPACE » (→ Aujourd'hui), bouton « Passer ». Réduction des animations respectée.
- Globe : maillage 288×144 déplacé par l'altitude (relief exagéré, visible sur le bord), ombrage du relief au pixel, occlusion, lumière qui tourne lentement, océan spéculaire, atmosphère. Même projection que d3 : repères, frontières, plongée et couleurs de statut inchangés. Au très fort zoom, retour au rendu exact (lancer de rayon). Pas de Three.js : WebGL direct, plus léger sur Android (aucun fichier en plus à télécharger).
- Tests : shaders compilés et rendus en image (Mesa, 3 niveaux de zoom) ; 13 tests jsdom (écran de connexion sur chaque onglet, session hors ligne, animation, bouton, une fois par jour).
- Non testé : vrai téléphone et vrai PC, fluidité réelle sur Android.
- Reste (étapes suivantes) : paliers d'objectifs, file active, Scoring, catalogue, fiches clients, commissions 40/60, comptes commerciaux et vue admin, navigation pays → région.

## v16, étape 2 (18/12/2026) — cache `numerika-prospect-v17`
- Objectif du jour : 5 paliers seulement (20, 50, 80, 100, 110), boutons dans « Aujourd'hui ». Objectif gardé jour par jour (meta `goalHist`, synchronisée) : changer celui du jour ne touche pas aux jours passés. Anciens objectifs ramenés au palier le plus proche (15 → 20, 40 → 50).
- Appels faits, restants, pourcentage, objectif atteint : affichés en haut de « Aujourd'hui ».
- File active : compteur « N prospects à traiter » = rappels arrivés à échéance + prospects jamais appelés. Après un résultat noté, le prospect quitte la file et rejoint son statut ; le compteur baisse (19 → 18). Un rappel programmé plus tard reste hors de la file (« Rappels plus tard aujourd'hui ») et y revient à son heure, même écran ouvert (vérification chaque minute).
- Carte « Prochain prospect » : bouton « Appeler » qui ouvre le téléphone avec le numéro (+229), puis « Noter le résultat ». Aucun résultat deviné automatiquement.
- Tests : 16 tests jsdom (19 → 18 → 17, rappel plus tard puis échu, 5 paliers, historique, conversion des anciens objectifs) + 13 tests de l'étape 1 toujours bons.
- Non testé : vrai téléphone.

## v16, étape 3 + correctif mise à jour (18/12/2026) — cache `numerika-prospect-v19`
- Mot de passe oublié sans e-mail : formulaire direct e-mail + code de déblocage + nouveau mot de passe (serveur : /api/password/reset accepte e-mail + code). Phrases d'explication retirées.
- Mises à jour forcées : fichiers chargés avec ?v=19, le service worker revérifie chaque fichier auprès du serveur (plus de vieux fichier gardé par le navigateur), recharge automatique quand une nouvelle version prend la main (si aucune fenêtre n'est ouverte), vérification à chaque retour dans l'app.
- Scoring (ancien onglet Stats) : prospects traités, appels réalisés, contacts établis, prospects qualifiés, rendez-vous, clients convertis, chiffre d'affaires, commission 40 %, part Numérika Market 60 %, encaissé, reste à encaisser. Chiffres tirés du journal et des ventes enregistrées, jamais inventés.
- Catalogue des prestations (Réglages) : 8 prestations de départ (sites vitrine/pro/institutionnel/e-commerce, maintenance, pub Facebook, motion design, création graphique), prix « à définir » tant qu'il n'est pas saisi ; nom, description, tarif, catégorie, disponibilité modifiables. Meta `catalog`, synchronisée.
- Fiche client sur chaque prospect : responsable, WhatsApp, secteur, adresse, état commercial, prestations proposées / souhaitées, notes ; ventes (prestation, montant total, déjà encaissé, date). Calcul automatique 40 / 60 sur le montant total, encaissé, reste. Opportunité possible sans vente. Données stockées sur la fiche (synchronisées avec elle).
- Tests : 13 (étape 1) + 16 (étape 2) + 13 (étape 3 : fiche, vente 250 000 → 100 000 / 150 000, scoring, catalogue) ; flux code de déblocage testé sur serveur local (mauvais code refusé, code à usage unique, ancien mot de passe refusé).
- Reste : comptes commerciaux et vue admin (scoring équipe séparé du personnel), navigation pays → région, e-mails Brevo (clé à poser par Kevin).

## Globe pièce maîtresse (19/12/2026) — cache `numerika-prospect-v20`
Demande de Kevin : les 3 effets proposés + « zoom et plongée sur toute la planète ».
- Jour et nuit réels : soleil calculé d'après l'heure UTC et la saison, ligne d'ombre douce, lumières des villes côté nuit (NASA Black Marble, contraste local), couche de nuages qui glisse lentement (s'efface en zoomant). Remplace la lumière fictive qui tournait.
- Le globe répond au travail : à chaque résultat noté, une onde part de Cotonou (ou de ta position si partagée) vers le prospect, puis un cercle s'ouvre sur lui, à la couleur de son statut. Clients convertis et payés : halo lumineux permanent avec éclat.
- Paliers fêtés : en franchissant 20, 50, 80, 100 ou 110 appels dans la journée, un anneau de lumière fait une fois le tour de la Terre, puis retour au calme.
- Toute la planète : toucher un pays fait plonger le globe dessus (zoom adapté à sa taille) et affiche son nom ; d'un bout à l'autre du monde, la plongée recule, tourne puis replonge. Prospects sans coordonnées placés au centre de leur ville (10 071 villes, GeoNames) ou de leur pays (249 pays) ; « Paris, TX » ≠ « Paris, France » ; colonne d'import `pays` / `country` reconnue. Rien de trouvé → aucun point inventé.
- Garde-fous : pas de son, pas de particules permanentes, pas de gyroscope ; réduction des animations respectée (aucun effet) ; repli 2D intact.
- Tests : rendu des shaders en image (midi, 17 h 30, 21 h UTC, zoom Europe) ; 6 tests du calque 2D (onde, anneau, pays touché, voyages Bénin → Texas → Australie) ; 11 tests de placement mondial ; 42 tests des étapes 1-3 toujours bons.
- Non testé : vrai téléphone (fluidité), lumières vues à l'œil sur Android.

## Pulse Work v17 (19/12/2026) — cache `numerika-prospect-v21`
Nouveau nom affiché : **Pulse Work** (titre, manifeste, écran de connexion, en-tête, Réglages, rapport WhatsApp, fiches contacts, e-mails du serveur). Inchangés pour ne rien casser : adresse Render, Worker, base D1, base IndexedDB `numerika-prospect`, dépôt.
- Icône : globe réel (Terre texturée, lumières des villes) avec un ordinateur portable en orbite, « PULSE WORK » au centre ; versions 192, 512, maskable 512, Apple 180, et petit logo sans texte (`icons/pw-*`, nouveaux noms pour forcer la mise à jour sur Android). Source : script de dessin (canvas), image 1024 dans `/mnt/project-files/pulse-work/`.
- Carte détaillée au zoom (`map.js`) : au-delà d'un zoom fort sur le globe (k ≥ 20) et avec du réseau, fondu vers une carte vectorielle MapLibre GL 4.7.1 (fournie dans `vendor/maplibre`, licence BSD-3, chargée seulement à ce moment). Tuiles OpenStreetMap d'OpenFreeMap (sans clé, sans limite, usage commercial permis ; attribution OpenFreeMap © OpenMapTiles, données © contributeurs OpenStreetMap). Style sombre repeint aux couleurs de l'app, noms de quartiers et villes en français, relief ombré (Terrain Tiles, AWS Open Data, attribution jointe), bâtiments en 3D au plus près, vue inclinée. Prospects : points lumineux qui respirent, raccords entre prospects d'une même niche (plus proche voisin du même domaine, couleur par domaine), repères approximatifs écartés de quelques centaines de mètres pour ne pas s'empiler. Toucher un point ouvre la fiche ; dézoomer sous le niveau 4,6 (ou bouton globe) ramène au globe au même endroit. Hors ligne ou échec de chargement : la carte ne s'ouvre pas, le globe reste. Le globe se met en pause pendant que la carte est visible.
- Thème clair : le globe ne flotte plus à 12 % sur fond blanc. Sur les pages de travail il s'efface ; dès qu'il passe devant (fiche, plein écran) un ciel de nuit profond l'accompagne. Côté nuit du globe un peu plus lisible (continents visibles au clair de lune).
- WhatsApp : bouton à côté d'« Appeler » sur la carte Prochain prospect, icône WhatsApp sur chaque numéro de la fiche (wa.me, numéro international). Un lien ne peut ouvrir que la conversation ; l'appel WhatsApp se lance depuis là.
- Messages WhatsApp prêts sur la fiche : Présentation, Grille tarifaire, Relance, avec entreprise, contact, domaine et prénom remplis ; modifiables dans Réglages › Messages WhatsApp (meta `waTpl`, synchronisée). Rien ne part sans appuyer sur Envoyer dans WhatsApp.
- Résultat en un geste : au retour d'un appel (téléphone ou WhatsApp), la feuille « Résultat de l'appel » s'ouvre ; un appui sur le résultat enregistre, pour « À rappeler » un appui sur l'heure. Résumé facultatif en haut.
- Relance automatique : « Pas répondu » sans date choisie reprogramme le prospect le lendemain (lundi si dimanche) à une heure pas encore essayée, la meilleure selon le journal ; au 3e essai sans réponse il sort de la file, badge « 3 essais », toujours dans la liste.
- Meilleures heures (Scoring) : taux de décroché par heure sur 30 jours (sinon tout le journal), deux meilleures heures en vert.
- Catalogue désormais synchronisé (meta `catalog` ajoutée à la synchro).
- Tests : 21 tests jsdom v17 (nom, WhatsApp, un geste, relances, 3 essais, messages, Réglages, meilleures heures) ; 12 tests de la carte avec MapLibre simulé (couches, liens de niche, attribution, fondu, toucher, retour au globe, hors ligne) ; rendu du globe côté nuit ; 59 tests précédents toujours bons. `t/run.js` (synchro sur Worker local) est à réécrire depuis l'écran de connexion obligatoire.
- Non testé : vraie carte sur téléphone (les serveurs de tuiles ne sont pas joignables depuis l'environnement de test), fluidité de la carte sur Android d'entrée de gamme.

## Pulse Work v17.1 (19/12/2026) — cache `numerika-prospect-v22`
Demande de Kevin : plus d'ouverture brute sur l'interface.
- Ouverture courte « Pulse » : logo (globe et ordinateur), deux ondes, PULSE WORK, fine barre de progression, bouton Passer (ou toucher l'écran). Affichée dès le chargement (dans index.html, donc avant même le JavaScript), environ 1,5 s au lancement, puis on retombe exactement sur l'écran quitté.
- Retour dans l'app après 15 min d'absence : la même animation en version courte (1,1 s), même écran, même fiche ouverte.
- Pas d'animation au retour d'un appel (la feuille de résultat passe d'abord) ni après une absence de moins de 15 min. La grande animation du matin (premier lancement du jour ou plus de 3 h d'absence) reste inchangée.
- Tests : 10 tests (ouverture, retour à l'écran quitté, Passer, retour après 16 min, pas d'animation après 2 min, retour d'appel) ; toutes les suites précédentes bonnes.

## Pulse Work v17.2 (19/12/2026) — cache `numerika-prospect-v23`
Corrections demandées par Kevin.
- Thèmes : en thème clair, la Terre est toujours éclairée en plein jour (plus de face nuit sombre qui se confond avec le fond clair) et reste visible en fond des pages de travail (38 %) ; en thème sombre, jour et nuit réels gardés, côté nuit lisible (v17). Le ciel sombre ajouté en v17 au thème clair est retiré.
- Globe en arrière-plan : il tourne lentement sur tous les écrans (0,35 °/s sur les pages de travail, 0,7 °/s sur l'accueil), image réduite à ~16 par seconde hors accueil pour la batterie ; un geste libre ne fige plus le globe quand on change d'écran.
- Plus de petit bouton globe flottant. Le bouton central « Qui appelle ? » prend un style globe : vraie Terre en miniature, reflet, halo qui respire doucement, combiné blanc par-dessus. Même fonction.
- Plus de phrases sur le globe : la consigne sous le globe de l'accueil et le texte « Centre de Cotonou / Ma position » sous le point de départ sont retirés.
- Carte : toucher un pays ouvre la carte détaillée cadrée sur tout ce pays (dès qu'il y a du réseau) ; au pincement, la carte prend le relais plus tôt (k ≥ 9, environ le niveau d'un pays). On revient au globe en dézoomant nettement sous le cadrage de départ. Couverture des tuiles vérifiée : planète entière (OpenFreeMap, zoom 0 à 14). Styles de la carte validés avec la spécification MapLibre.
- Ouverture plus fluide : à la fin de l'animation Pulse, le logo grandit et se dissout pendant que le fond s'efface en 0,75 s, l'écran remonte en fondu et le globe arrive en douceur (léger zoom et rotation).
- Tests : 16 tests de la carte (dont pays cadré et retour au globe), 10 tests de l'ouverture, 21 tests v17, suites précédentes bonnes.
- Non testé : vraie carte sur téléphone, fluidité réelle sur Android.

## Pulse Work v18 (19/12/2026) — cache `numerika-prospect-v24`
Deux séries de demandes de Kevin (22 h 57 et 23 h 00).
- Ouverture : plus de zoom ni de dézoom, plus de grande animation du matin avec phrase et objectif. Une seule ouverture : le logo bat, deux ondes, le halo autour se vide en 20 s avec le compteur, « Accéder à mon espace ». Un appui sur le logo ou le bouton entre tout de suite (sa demande). Premier lancement du jour : « mon espace » (Aujourd'hui) ; sinon retour à l'écran quitté. Même ouverture au retour après 15 min d'absence, jamais au retour d'un appel. Fondu simple vers l'écran.
- Globe façon Google Maps : MapLibre GL 5.24.2 en vue globe (la Terre ronde de loin, la carte à plat en approchant, atmosphère). Le globe de l'accueil passe la main à la carte dès qu'on zoome pour qu'il remplisse l'écran (même taille, même endroit, puis la vue glisse au centre), ou quand on touche un pays (cadré). On descend jusqu'aux rues, relief et bâtiments 3D, prospects lumineux et liens de niche. En dézoomant la carte jusqu'à la planète entière, retour au globe de fond. Moteur de carte préchargé discrètement sur l'accueil (mise en cache, sans exécution).
- Prospect touché dans une liste : un seul vol fluide du globe vers lui (recule selon la distance, puis descend), vue régionale nette (plus de plongée floue au zoom extrême). Si la carte est ouverte, elle vole jusqu'à la rue du prospect.
- Résultats séparés : Intéressé (sans rendez-vous), RDV éventuel (fera signe, sans date), Prospect qualifié (a accepté un rendez-vous, date facultative, marqué par lui), Rendez-vous pris (date et lieu). Scoring : « Prospects qualifiés » ne compte plus que les qualifiés ; tuiles RDV éventuels et Rendez-vous pris à part. Après un résultat, la fiche quitte la file et se range dans la liste de ce résultat (message « Rangé dans … »).
- Relances proposées, plus automatiques : « Pas répondu » propose une relance 3 h plus tard (ou le meilleur créneau du lendemain), visible dans « Relances proposées » quand l'heure arrive, avec Retirer ; rien ne revient seul dans la file. Après 3 essais, plus de proposition.
- Numéros : le numéro affiché est la place du prospect dans la liste où il se trouve ; il se recalcule à chaque déplacement. Plus de « fiche n° » figé à l'écran (le matricule interne reste pour l'export).
- Doublons : impossible de créer une fiche avec un numéro déjà utilisé dans le même domaine (la fiche existante s'ouvre) ; bouton « Fusionner les doublons (N) » dans Données qui regroupe appels, numéros et infos sur une seule fiche.
- Administrateur (compte de Kevin, seul admin) : Réglages › Équipe (liste des comptes, dernière connexion, « Ajouter un compte » avec mot de passe provisoire, « Mot de passe » pour un compte) ; Scoring › Moi / Équipe : totaux de la boîte, chiffre d'affaires, commissions des commerciaux (40 % de leurs ventes), part Pulse Work, et scoring de chaque compte. Plus aucun pourcentage sur le scoring personnel de l'admin ni sur ses ventes. Serveur : /api/admin/users (liste, création), /api/admin/users/password, /api/admin/scoring, réservés au rôle admin (403 sinon) ; un nouveau mot de passe ferme les sessions du compte ; données de chaque compte toujours séparées.
- Sécurité : politique de contenu stricte (scripts du site seulement, connexions limitées au serveur de synchro et aux cartes), plus de script en ligne dans la page.
- Tests : 24 tests v18 (ouverture, retour, résultats, scoring, numéros, doublons, admin), 18 tests carte, 15 tests connexion/ouverture, suites précédentes bonnes ; serveur testé en local (création de compte par l'admin, inscriptions fermées, membre refusé sur l'admin, scoring par compte, nouveau mot de passe qui coupe les sessions, isolation des données).
- Non testé : vraie carte MapLibre sur téléphone, fluidité Android.

## Pulse Work v18.1 (20/12/2026) — cache `numerika-prospect-v25`
Demande de Kevin : sa tarification dans l'app (PDF « Grille tarifaire, sites web » + catalogue de ses autres prestations).
- Catalogue par défaut = ses deux grilles, prix et contenus repris tels quels : Sites web (Présence Essentielle 75 000, Site Vitrine 100 000, Site Professionnel 150 000, Site Avancé 200 000, Solution Complète sur mesure 250 000, Outils sur mesure sur devis, avec tout ce que comprend chaque formule) ; Vidéos (Spot 25 000, Série 60 000, Pack mensuel 150 000) ; Visuels (Visuel 10 000, Kit campagne 35 000, Flyer imprimeur 20 000) ; Gestion de page au mois (Animation 70 000, Campagnes 100 000, Campagnes rythme soutenu 150 000, budget publicitaire en plus à la charge du client : 2 000 FCFA × 2 pubs/semaine ≈ 16 000 FCFA/mois). Modifiable dans Réglages (facturation une fois / par mois, ce qui est inclus).
- Bouton « Tarifs » sur la fiche et dans la feuille de résultat : formules par catégorie, prix, contenu ; pour chaque formule « WhatsApp » (message prêt : formule, prix, contenu, lien de la grille), « E-mail » (ouvre l'appli mail du téléphone, préremplie, rien ne part sans lui) et « Vendre » (vente préremplie au prix de la grille, commission 40 % pour un commercial, aucun pourcentage pour l'admin). Grille complète en PDF : WhatsApp, e-mail ou ouvrir.
- Les deux PDF sont servis par l'app (docs/grille-sites-web.pdf, docs/catalogue-prestations.pdf) pour pouvoir envoyer un lien. Message prêt « Grille tarifaire » : variable {grille} = lien du PDF.
- Pas d'envoi de mail automatique (en attente de son choix ; Brevo + clé à poser par lui dans Cloudflare).
- Tests : 33 tests v18 (dont 9 tarifs), suites précédentes bonnes.

## v19 (19/12/2026) : e-mails de sécurité, prêts mais inactifs tant que BREVO_API_KEY est absent
- Activation : il suffit d'ajouter le secret `BREVO_API_KEY` au Worker (Cloudflare › Workers › numerika-prospect-api › Paramètres › Variables et secrets). `MAIL_FROM` devient facultatif : sans lui, le Worker prend le premier expéditeur validé du compte Brevo.
- Invitation : avec l'envoi actif, l'admin crée un vendeur sans mot de passe ; le vendeur reçoit « Bienvenue dans Pulse Work » avec un lien (72 h, usage unique) qui ouvre l'app sur « Choisis ton mot de passe ». Bouton « Inviter » pour renvoyer. Sans envoi : mot de passe provisoire comme avant.
- Code sur nouvel appareil : chaque appareil garde un identifiant aléatoire (`np-dev`, stocké haché côté serveur, table `devices`). Appareil déjà connu = pas de code ; inconnu = code à 6 chiffres par e-mail (adresse confirmée + option deux étapes). Les appareils déjà connectés sont reconnus dès leur prochaine synchro. Si l'envoi tombe en panne, la connexion passe quand même (pas de blocage du compte).
- Mot de passe oublié : code par e-mail (déjà en place), qui oublie aussi les appareils de confiance. « Déconnecter les autres appareils », changement et réinitialisation de mot de passe retirent leur confiance.
- Base : migrations-003.sql (table `devices`, colonne `sessions.dev_hash`), ajout pur. Point de restauration D1 (Time Travel) pris juste avant.
- Tests : 26 + 8 vérifications serveur en local (envoi simulé), panne d'envoi simulée, 9 vérifications côté app (v19.js), anciennes suites toutes vertes.
- Non testé : envoi réel par Brevo (pas de clé), réception et spams.

## v20 (20/12/2026) : chaque compte est étanche, comme un réseau social
- Cause du problème : à la déconnexion, l'appareil gardait les fiches ; le compte suivant se voyait proposer « envoyer sur mon compte », et un vieux réglage donnait le prénom « Kevin » à tout appareil qui avait des fiches.
- Déconnexion : l'app envoie d'abord tout au serveur, puis vide l'appareil (fiches, appels, réglages du compte). Si une modification n'a pas pu partir, une sauvegarde est téléchargée avant.
- Connexion : un appareil qui contient les données d'un autre compte est vidé avant d'afficher quoi que ce soit ; seules les données du compte connecté arrivent. Les données d'avant les comptes ne peuvent être versées que par l'administrateur (choix proposé), jamais par un commercial.
- Serveur : chaque envoi porte le compte propriétaire des données ; un envoi au nom d'un autre compte est refusé (409 owner).
- Prénom : vient du compte (donné par l'admin à la création, modifiable par l'admin), plus jamais deviné par l'appareil.
- Même compte sur plusieurs appareils en même temps : normal, mêmes données. Deux comptes ne se voient jamais.
- Admin (Réglages › Équipe › un commercial) : chiffres, fiches en lecture seule, prénom, mot de passe, invitation, déconnecter de tous ses appareils, désactiver / réactiver (migrations-004.sql : users.disabled).
- Nettoyage D1 : les 32 fiches, 31 appels et 7 réglages de Kevin copiés dans le compte de test « je… » ont été supprimés (version poussée pour que l'appareil connecté les efface aussi). Compte de Kevin intact (32 / 31 / 7). Points Time Travel pris avant chaque opération.
- Interface : liste = une recherche + un seul bouton de filtre (filtres et tri dans une feuille, pastille du nombre de filtres actifs) ; petites phrases d'aide retirées (Qui appelle, Stats, Données, connexion).
- Tests : v20.js 34/34 (serveur local réel, 3 à 5 appareils simulés : déconnexion, changement de compte, multi-appareils, session perdue, hors ligne, désactivation), v19 9/9, anciennes suites vertes.

## v21 (20/12/2026) : globe de nuit, ville en 3D, empreinte et QR code
- Globe (thème sombre) : nuit façon NASA Black Marble — terres bleu nuit, océans presque noirs, villes en lumières dorées. Texture des lumières passée en 4096x2048 et nettoyée (canal des lumières seul, le relief du désert ne brille plus). Thème clair inchangé (plein jour).
- Carte au zoom : bâtiments 3D anthracite dès le zoom 14 (hauteur OpenStreetMap quand elle existe, 6 m sinon), lumière de façade, relief en volume (terrain DEM Terrarium sans clé) en plus de l'ombrage, routes plus lumineuses, vrais lieux d'OpenStreetMap (hôtels, écoles, banques, restaurants, santé, lieux de culte) avec nom et couleur par type, inclinaison automatique à 55° en arrivant sur une rue, inclinaison jusqu'à 72°, boussole (remet le nord et la vue à plat).
- Trafic réel : pas branché (aucune source gratuite sans clé ; TomTom avec une clé que Kevin créerait).
- Empreinte ou visage (clés d'accès WebAuthn) : Réglages › Confidentialité › Empreinte ou visage ; connexion par un bouton sur l'écran de connexion ; mot de passe toujours possible en secours. Vérification côté serveur : défi à usage unique (5 min), origine de l'app, site, présence et vérification de la personne, signature ECDSA P-256 ou RSA, compteur anti-copie. Seule la clé publique est stockée (migrations-005.sql).
- QR code (comme WhatsApp Web) : sur le PC, « Avec mon téléphone » affiche un QR (2 min) ; le téléphone connecté le scanne (Réglages › Ouvrir sur un ordinateur, ou appareil photo) et confirme « Ouvrir » ou « Ce n'est pas moi » ; le PC s'ouvre sur le même compte. Le secret reste sur le PC, le QR ne contient qu'un identifiant.
- Admin : empreinte obligatoire par commercial (fiche du commercial) ou pour toute l'équipe (Réglages › Équipe). Un compte obligé sans clé se voit demander l'empreinte à la connexion ; une fois la clé créée, le mot de passe seul est refusé (QR depuis le téléphone toujours possible) et la dernière clé ne peut pas être retirée.
- Robustesse : si un appareil garde une session dont le compte ne correspond plus, l'app recale le compte, vide et recharge une seule fois (pas de boucle).
- Tests : 30 vérifications serveur avec un authentificateur simulé (vraies signatures), v21.js 18/18 (empreinte de bout en bout, QR entre deux appareils, lien #qr, refus, obligation admin), v20 34/34, carte 19/19, toutes les autres suites vertes.
- Non vérifié : rendu réel du globe et de la carte 3D sur un téléphone, empreinte sur un vrai Android/iPhone, scan par la caméra.

## v22 (20/12/2026) : e-mails actifs, trafic réel prêt
- E-mails de sécurité : actifs depuis que Kevin a ajouté BREVO_API_KEY. /api/open renvoie mailReady (clé valide et expéditeur validé dans Brevo), vérifié par la liste des expéditeurs Brevo, sans envoyer d'e-mail. Vérifié en ligne : mail true, mailReady true. Test « Mot de passe oublié » laissé à Kevin.
- Trafic réel (TomTom) prêt, inactif tant que le secret TOMTOM_API_KEY manque : tuiles servies par le Worker (/api/traffic/{z}/{x}/{y}.png, zoom 6 à 20), réservées aux comptes connectés, mises en cache 2 min chez Cloudflare (quota gratuit préservé) ; la clé ne quitte jamais Cloudflare. Style TomTom « relative0-dark », sous les noms de rues, dès le zoom 9 ; interrupteur « Trafic » sur la carte (choix gardé).
- CSP : img-src autorise l'API. Cache sw.js v29.
- Tests : carte 22/22 (trafic : couche, session jointe, interrupteur), serveur local (trafic éteint 404, tuile invalide, sans session 401, panne TomTom 502), v21 18/18, v20 34/34, passkeys 30/30, autres suites vertes.
- Non vérifié : tuiles TomTom réelles (pas de clé, réseau du bac à sable fermé).

## v22.1 (20/12/2026) : trafic réel allumé
- Kevin a ajouté TOMTOM_API_KEY (en variable texte, pas encore en secret chiffré). /api/open renvoie trafficReady : une tuile de test TomTom (6/32/31) est demandée au plus toutes les 30 min, sans renvoyer ni écrire la clé. Vérifié en ligne : traffic true, trafficReady true.
- Déploiement du Worker désormais par « contenu seul » (PUT …/scripts/numerika-prospect-api/content) : variables, secrets et liaisons restent tels quels.
- À faire par Kevin : chiffrer la variable TOMTOM_API_KEY dans Cloudflare (bouton Chiffrer / Encrypt) pour qu'elle ne soit plus lisible dans le tableau de bord.

## v23 (20 déc. 2026) · Sécurité revue (demande de Kevin)
- Écran verrouillé comme une app du store : quand le verrouillage par empreinte est activé sur l'appareil, l'app s'ouvre verrouillée (empreinte au centre), et se reverrouille au retour selon « Verrouillage automatique » (Immédiatement, 1 min par défaut, 5 min, 30 min).
- Empreinte vérifiée sur l'appareil avec la clé publique enregistrée (signature ES256/RS256, défi aléatoire, origine, rpId, présence + vérification de la personne) : marche hors ligne.
- Mot de passe en secours : vérifié par le serveur (/api/unlock, sans nouvelle session, 10 erreurs = 15 min) ; hors ligne, par un PBKDF2 local (150 000 tours) gardé depuis la dernière connexion par mot de passe. Effacé à la déconnexion avec le reste.
- Chaque personne choisit : l'admin ne peut plus imposer l'empreinte (route /api/admin/passkey retirée, plus de refus « passkey_required » à la connexion). La colonne users.pk_required reste en base, inutilisée.
- Réglages > Confidentialité et sécurité : verrouillage, délai, connexion par empreinte, ouvrir sur un ordinateur, appareils connectés, code e-mail, mot de passe, déconnexion de tous les appareils, sauvegarde, suppression. Sous-textes explicatifs retirés.
- Plus aucun « synchroniser » à l'écran : une ligne n'apparaît que s'il reste des modifications en attente ou une erreur.
- Serveur déployé en « contenu seul » (variables gardées), signet D1 pris avant. Cache sw v30, ?v=30.
- Tests : v23 22/22 (verrouillage), v21 18/18, v20 34/34, v19 9/9, v18 33/33, map 22/22, v17 22/22, gate/queue/biz/world/globe2d OK.

## v24 (21 déc. 2026) · Ouverture sans compte à rebours, barre de feu (demande de Kevin)
- Ouverture : plus de halo ni de compte à rebours de 20 s ; le logo bat (double battement) avec 3 vibrations, puis on attend le bouton « Accéder à mon espace ».
- Sur l'ouverture : date, un texte tiré du compte (série, palier d'hier, RDV en 7 jours, clients du mois, appels du jour, total), jamais deux fois le même de suite, et 3 chiffres : jours de feu, appels hier, RDV en 7 jours. Fond plus transparent pour voir le globe (capture pour statut).
- Barre de feu à la place de la jauge d'objectif (accueil et Aujourd'hui) : flammes et braises, flamme de tête, brillance quand l'objectif est atteint. Badge de série à côté de l'objectif.
- Série = jours d'affilée avec l'objectif du jour atteint (aujourd'hui compte une fois atteint).
- Cache sw v31, ?v=31. Tests : v24 10/10, gate 16/16, v23 22/22, anciens tests OK.

## v25 (21 déc. 2026) · Notifications push façon Duolingo (demande de Kevin)
- Serveur : Web Push (chiffrement aes128gcm, signature VAPID). Les clés VAPID sont créées par le Worker au premier besoin et restent dans D1 (app_config) ; personne ne les manipule, rien dans le dépôt.
- Tâche planifiée toutes les 5 min (cron */5 * * * *). Heure locale de l'appareil ; rien entre 21 h 30 et 7 h.
- Types : rappels de fiches arrivés (regroupés), RDV du jour (dès 7 h 30) et 1 h avant, palier franchi (si l'app n'est pas ouverte), rappel du matin à l'heure habituelle du premier appel (médiane des 4 dernières semaines, 9 h par défaut, jours habituels seulement), série en danger le soir (18 h 30), équipe pour l'admin (RDV, qualifié, client, paiement d'un commercial). Messages variés selon le jour. Au plus 3 d'encouragement par jour (matin, série, palier).
- Réglages › Notifications : interrupteur principal + un par type (Équipe seulement pour l'admin). Déconnexion = désabonnement de l'appareil.
- Migration 006 (push_subs, notif_log, app_config, users.notif), signet D1 pris avant. Cache sw v32.
- Tests : t25 23/23 (chiffrement déchiffré comme un téléphone, signature VAPID, scénario complet), v25 7/7, tous les anciens tests OK.

## v26 (21 déc. 2026) · Ouverture refaite, ordre strict (retour de Kevin sur la capture v25)
- Ordre : empreinte (si activée) → ouverture plein écran opaque → « Accéder à mon espace » → tableau de bord. Le tableau de bord n'est construit qu'après le bouton (body.pre-entry, #view vide, #app caché).
- Une seule ouverture par lancement : plus de reprise après 15 min ; un rechargement dans la même session (mise à jour, retour d'appel, QR) entre directement.
- Scène « bureau numérique » en SVG : trois collègues à leurs bureaux, écrans qui s'allument, ils se lèvent et saluent, bulle « Bonjour Kevin ! » ; guirlande et bonnet en décembre et début janvier. 2 vibrations au salut. Rien ne démarre tant que l'empreinte n'est pas passée.
- Textes : salutation selon l'heure et les fêtes ; un fait fort du compte en titre (série, palier, clients, RDV, appels) ; une phrase de saison en dessous (avant Noël, Noël, fin d'année, nouvel an, lundi, vendredi, week-end) ; chiffres positifs seulement, l'objectif du jour en complément.
- Transitions : l'ouverture sort (fondu + léger zoom), puis le tableau de bord entre. « Accéder à mon espace » n'apparaît qu'une fois : le bouton de l'accueil devient « Lancer les appels », celui de l'invitation « Activer mon compte ».
- Cache sw v33. Tests : gate 16/16, v24 13/13, v18 31/31, tous les autres OK ; parcours réel capturé dans Chrome (écran 390 px).

## v27 — Fond spatial vivant (22 déc. 2026)
- Nouveau fond `space.js` (canvas 2D) derrière le globe 3D, qui reste identique avec toutes ses fonctions.
- Couleurs propres à l'app (cyan, bleu, violet), pas celles du portfolio.
- Ambiance selon l'heure : nuit (0–5 h), matin (5–11 h), après-midi (11–17 h), soir (17–20 h), nuit (20 h–24 h). Fondu de 3 s au changement, vérifié chaque minute.
- Étoiles qui scintillent, étoile filante de temps en temps (sauf l'après-midi), aurores la nuit. 30 i/s max, en pause si l'app est cachée ou avant l'entrée ; image fixe si « réduire les animations ».
- Thème clair : le fond spatial reste sur l'accueil, il disparaît sur les pages de travail.
- Cache v34, ?v=34.
- Testé : toutes les suites jsdom, parcours d'ouverture réel, ambiance par heure (3 h, 6 h, 12 h, 18 h, 22 h). Pas encore vu sur un vrai téléphone.

## v28 — Photos dans la fiche contact (22 déc. 2026)
- Google Maps : ses photos ne peuvent pas être gardées (règles Google, attribution obligatoire) et passent par une API payante avec carte bancaire. Non utilisé.
- Serveur : `/api/media/site?u=` lit la page d'accueil publique du site de l'entreprise (logo : apple-touch-icon, logo, grande icône ; photos : og:image, grandes images, fonds) ; `/api/media/img?u=` sert l'image (session requise, adresses privées refusées, 6 Mo max, type image seulement, CSP sandbox).
- Fiche : bandeau de photos du site, photo de profil (logo entier, sinon 1re photo, sinon initiales sur dégradé), lien du site, photo en grand avec lien du site, retirer une photo.
- Photos prises sur le téléphone : profil dans la fiche (256 px), photos du lieu en lignes « ph:… » à part (≤ 56 Ko chacune, 6 max), synchronisées.
- Copies réduites gardées sur l'appareil (Cache Storage np-media-v1, 500 max), donc visibles hors ligne. Seules les adresses vont au compte.
- Liste et « Prochain prospect » : photo de profil.
- Import : site lu une fois par fiche (au plus une fois par mois). « page Jimdo », « mariages.net »… ne sont pas pris pour un site.
- Testé : 16 tests serveur (dont adresses refusées), 14 tests du parcours (import des 20 lieux, Duby avec ses vraies images, hors ligne, synchro, thème clair), toutes les anciennes suites. Cache v35.

## v29 — Appui long : renommer, modifier, supprimer (22 déc. 2026)
- Menu façon iPhone : appui long au doigt (450 ms, annulé si le doigt glisse), clic droit à l'ordinateur. Élément mis en avant, fond flouté, vibration courte. Pas de sélection de texte sur ces éléments. Un rendu pendant l'appui attend le relâchement.
- Fiches (liste, prochain prospect) : Ouvrir, Appeler, Renommer, Modifier, Supprimer.
- Appel du journal : Modifier le résumé, Supprimer. Vente : Renommer, Modifier, Supprimer.
- Domaines (nouveau) : Renommer (déplace les fiches), Supprimer (fiches déplacées vers un autre domaine). « domainsGone » synchronisé pour qu'un domaine supprimé ne revienne pas.
- Catalogue : Renommer, Modifier, Supprimer. Modèles WhatsApp : Renommer, Modifier, Supprimer (masqué) ou Remettre.
- Équipe (admin) : Ouvrir, Renommer, Déconnecter partout, Désactiver, Supprimer le compte (adresse à retaper ; route serveur /api/admin/users/delete, jamais un admin).
- Confirmations dans une fenêtre façon iPhone. Les suppressions suivent la synchro.
- Laissé verrouillé : date, heure et résultat d'un appel (le scoring et les statuts en dépendent), numéro de fiche (automatique), adresse e-mail d'un compte (identité de connexion), compte administrateur, chiffres du scoring.
- Testé : 21 essais (3 passages), toutes les anciennes suites. 2 essais anciens dépendent de l'heure du jour (v17 meilleures heures, t25 série) et échouent aussi sur v28. Cache v36.

## v30 — Relecture complète : ouverture, fluidité, sécurité, transitions, textes (22 déc. 2026)
- Ouverture : le globe ne calcule plus derrière l'écran d'ouverture ; la 3D (textures, relief) se prépare quand le téléphone est libre. Téléphone lent (processeur ÷4) : bouton d'ouverture en 0,9 s au lieu de 8,3 s.
- Réseau lent : sw.js ne passe plus par le réseau à chaque fichier. Page : réseau 3 s maximum puis copie gardée ; fichiers de la version (?v=) : copie gardée tout de suite ; images et polices : copie gardée, mise à jour en arrière-plan. Réseau lent + processeur ÷4 : 0,8 s au lieu de 5,8 s.
- Fluidité : sans 3D, le globe ne tourne plus tout seul et dessine moins d'images (temps occupé sur 5 s : 5,4 s → 0,4 s) ; avec 3D, les contours suivent à 15 images/s pendant la rotation lente.
- Mise à jour : plus de rechargement en plein travail ; il se fait avant l'ouverture ou quand l'app passe en arrière-plan.
- Sécurité : l'app refuse de s'afficher dans le cadre d'un autre site ; e-mail échappé dans les fichiers contacts. Serveur relu (sessions, codes, limites d'essais, isolation des comptes, synchro) : rien d'autre à corriger.
- Transitions : la fiche glisse en se fermant ; toutes les confirmations (15) passent par une fenêtre de l'app au lieu de celle du navigateur.
- Textes : tutoiement partout dans l'app (les messages aux prospects et le catalogue gardent « vous ») ; phrase retirée de l'écran de connexion.
- Tests : 14 suites jsdom, photos 14/14, appui long 21/21, ouverture et verrou OK, v30 8/8. Cache v37.

## v31 (24 déc. 2026, cache v38) — premier démarrage d'un commercial, thème clair, globe à l'heure
- Demande de Kevin avant d'inviter un commercial : e-mail, thème clair, premier accès « empreinte ou mot de passe façon iPhone ».
- E-mail : serveur en ligne = dépôt (empreinte SHA-256 identique), /api/open mail et mailReady true. Parcours local (MAIL_DEV) : invitation, lien 72 h unique, premier mot de passe, code nouvel appareil, renvoi, mot de passe oublié : OK. Pas de journal Worker (observabilité coupée) : aucun envoi réel constaté de notre côté.
- Premier démarrage (rôle member, une fois par appareil, redemandé après déconnexion) : invitation avec un seul champ mot de passe → écran « Protège ton espace » (Empreinte si l'appareil en a une, Mot de passe) → ouverture → accueil.
- Verrou en mode mot de passe (np-lock { mode: 'pass' }) : écran verrouillé avec mot de passe seul. Réglages : interrupteur « Verrouillage » (Empreinte ou Mot de passe).
- Compte neuf : accueil sans tuiles à zéro, carte « Ta liste de prospects » (Importer une liste / Ajouter un prospect).
- Thème clair sur toute l'app (accueil, connexion, fiches ouvertes depuis l'accueil, verrou). Le ciel et le globe gardent l'heure réelle ; textes posés sur le ciel en clair avec ombre.
- globe.js : plus de « plein jour forcé » en thème clair (sunVec réel, nite = 1 dans les deux thèmes).
- Console : vibration de l'ouverture seulement après un premier toucher.
- Tests : 14 suites jsdom OK (v19 adapté au champ unique), flow OK, v28 14/14, v29 21/21 (attente de fin de suppression), v30 8/8, /tmp/pw/first.js (mot de passe 15/15, empreinte 10/10, ordinateur et sombre OK).
- Pas vu : vrai téléphone Android (vraie empreinte), 3D réelle du globe la nuit en thème clair.

## v32 (29 déc. 2026, cache v39) — ouverture : une collègue en 3D qui salue, sans bouton

- Les trois bonshommes SVG, la guirlande, le chapeau et le bouton « Accéder à mon espace » sont retirés. À la place : un personnage modélisé en 3D (`salut/salut.webm`, 2,6 s, fond transparent ; `salut/debut.webp` = première image ; `salut/pose.webp` = image fixe pour Safari et « moins d'animations »). Sources : dossier du projet `pulse-work/personnage-3d/`.
- `salutDue()` : `jour` à la première ouverture du jour, `retour` après 30 min ou plus d'absence (`AWAY_MS`, `np-active`), rien après une sortie courte. Vaut pour l'app relancée et pour l'app restée ouverte (`salutBack`, sur `visibilitychange`).
- Première ouverture : « Bonjour Kevin ! » puis l'accueil. Retour : mots de retour (`BACK`), jamais deux fois de suite les mêmes (`np-salut`), puis l'écran quitté.
- Jamais devant une note ou une fiche en cours de saisie (`typing`) ni après un appel de moins de 2 h (`callOut`). Un appui passe. Avec un verrou, le salut attend l'empreinte. Vidéo absente ou lente : l'app s'ouvre au plus tard après 3,6 s.
- `sw.js` : la vidéo est gardée pour le hors connexion et servie par morceaux (206).

## v33 (31 déc. 2026, cache v40) — « Total des gains » chez les commerciaux

- Demande de Kevin : un commercial ne voit plus ni commission, ni pourcentage, ni part de Pulse Work. Il voit « Total des gains » (montant total de ses ventes) dans Scoring et sur la fiche client ; la saisie d'une vente ne montre que le reste à encaisser ; message « Vente enregistrée ✓ ».
- Administrateur : rien ne change (Scoring › Équipe garde les commissions, au total et par compte).
- Aucune donnée ni aucun calcul du serveur modifié.
- Tests (API et base locales, données inventées, navigateur 390×844) : commercial avec et sans vente, administrateur, français et anglais, vente enregistrée. Administrateur : mêmes chiffres avant et après.
- Pas vu : vrai téléphone.

## v34 (31 déc. 2026, cache v41) — étape 1 du plan : notifications fiables, serveur allégé

- Nouvelles d'équipe (RDV, qualifié, client, paiement) : notées par le serveur quand il les REÇOIT (table `team_events`), plus à l'heure du téléphone. Un appel gardé hors connexion prévient donc quand même, et une nouvelle reçue la nuit part à 7 h. Attente maximale 24 h ; un appel vieux de plus de 7 jours (sauvegarde restaurée) ne prévient pas. Envoi raté : nouvel essai au passage suivant.
- Texte : nom et date sur la première ligne, lieu et numéro du client sur la deuxième. Le rappel « RDV dans 1 h » lit enfin le lieu (`rdvPlace`) et donne le numéro.
- Tâche de toutes les 5 min : ne lit plus que les échéances, les appels du jour et le journal, grâce aux index de `worker/migrations-007.sql`. Journée simulée à 4 commerciaux et 100 appels : 0,11 M de lignes lues par jour, quel que soit l'historique (avant : 1,4 M après 1 semaine, 4,9 M après 4, 9,6 M après 8 ; limite gratuite 5 M).
- Scoring d'équipe compté par la base, seulement sur la période ; fiches d'un commercial transmises sans être relues ; /api/me ne parcourt plus l'historique d'un commercial. Mêmes chiffres qu'avant, comparés sur deux jeux de données tirés au hasard.
- Suppression : un commercial ne peut plus supprimer son compte (403) ni voir « Tout effacer ». L'administrateur garde ce droit.
- Ordre de publication : d'abord la base (`migrations-007.sql`, ajouts seulement), ensuite le serveur, enfin l'app. Retour : remettre le serveur précédent ; la base peut rester telle quelle.
- Tests en local (workerd et D1, données inventées) : règles et notifications 35/35, ancien contre nouveau 16/16, app 9/9. Pas vu : vrai téléphone.

## v35 (1er janv. 2027, cache v42, pas encore publiée) : formation d'entrée, accès automatique, envoi de fiches

- **Parcours** (`formation.js`, `formation.css`) : Alexa, cinq vidéos, une question après chacune, petit test de 10 situations (8 pour réussir), puis l'app s'ouvre seule. Raté : les vidéos concernées à revoir, une autre série. Hors connexion : les réponses attendent sur le téléphone. App relancée en plein test : elle reprend.
- **Verrou côté serveur** (`worker/src/formation.js`) : tant que l'accès n'est pas ouvert, la synchronisation, les médias et le trafic répondent 403. Le téléphone ne fait que montrer l'écran.
- **Questions et réponses** : seulement dans la base (`training_questions`), corrigeables sans republier l'app. Jamais dans ce dépôt, qui est public.
- **Réponses écrites** : corrigées par Workers AI (trois points, deux suffisent). En panne, réponses prêtes à choisir.
- **Équipe** : suivi, formation exigée, petit test exigé, accès ouvert ou bloqué, dispense, passages avec les erreurs, interrupteur pour les nouveaux comptes.
- **Envoyer des fiches** (`worker/src/envoi.js`) : fichier JSON ou CSV vers un commercial, doublons écartés, envoi retirable (les fiches appelées ou modifiées restent).
- **Publication, dans l'ordre** : `migrations-008.sql` (avant le serveur, sinon plus personne ne se connecte), questions et réglages dans la base, vidéos et voix dans le stockage `MEDIA`, serveur avec les liaisons `AI` et `MEDIA`, puis l'app. L'interrupteur reste éteint jusqu'à la fin : rien ne change pour les comptes existants.
