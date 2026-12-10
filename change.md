## Admin : créer une commande pour un client, ordre des onglets

**Onglet « Clients » → « + Nouvelle commande »** (aussi « + Commande » sur chaque compte et « + Créer une commande » sur la fiche) : l'atelier saisit une commande pour un client, avec ou sans compte boutique. Acceptée d'office (ou « En attente »), elle suit le même circuit qu'une commande passée en ligne.

**Paramètres → « Ordre des onglets »** : glisser-déposer ou flèches ; le premier onglet est celui ouvert par défaut. Enregistré pour tous les appareils.

| Fichier | Changement |
|---|---|
| `js/order-create.js` | **nouveau** : brouillon de commande (client, lignes, note, statut), rattachement d'un e-mail à un compte existant, validation, avertissements non bloquants (temps de préparation, épuisé, saison, congés), document `commandes` (`creeeParAtelier`, `clientNom`) |
| `js/admin-tabs.js` | **nouveau** : ordre des onglets (`normalizeTabOrder`, `moveTab`, `moveTabTo`) |
| `js/admin-clients.js` | `orderAccountKey` : regroupement par compte, sinon e-mail, sinon nom ; `sansCompte` ; nom repris de la commande |
| `js/admin.js` | popup « Nouvelle commande », boutons dans l'onglet Clients ; nom / « Saisie par l'atelier » sur les commandes ; pas d'alerte navigateur pour une commande saisie par l'atelier ; ordre des onglets (écoute `parametres/admin`, cache `localStorage`, liste glisser-déposer dans Paramètres) |
| `admin.html` | bouton « + Nouvelle commande », popup `#create-modal`, carte « Ordre des onglets » (`#tabs-order-list`), `id="admin-tabs"` sur la barre d'onglets |
| `js/compte.js` | « Enregistrée par la maison le… » sur une commande saisie par l'atelier |
| `firestore.rules` | commentaire : `parametres/admin` (privé, déjà couvert par la règle existante) ; la création de commande par l'admin était déjà autorisée |
| `scripts/tests/admin-front.test.js` | **nouveau** : tests de `order-create`, `admin-tabs`, `admin-clients` |
| `README.md` | sections Clients et Paramètres |

**À déployer** : `firebase deploy --only hosting` (règles inchangées sur le fond). Rien à migrer : sans `parametres/admin`, l'ordre par défaut s'applique.

## Calendrier des congés

**Onglet « Congés »** : périodes de fermeture. Aucun retrait possible pendant une période ; option « Fermer aussi les commandes » pour bloquer toute commande pendant la période. Bandeau d'information sur la boutique (45 jours avant), commandes déjà passées pendant les congés signalées en admin.

| Fichier | Changement |
|---|---|
| `js/conges.js` | **nouveau** : périodes (`normalizeConges`), jour fermé (`closureOn`), première date ouverte (`nextOpenISO`), blocage des commandes (`orderBlock`), libellés |
| `js/shop-common.js` | écoute `parametres/conges`, `conges` + `onCongesChange`, bandeau `#conges-banner` en tête de chaque page boutique |
| `js/panier.js` | dates pendant les congés refusées, première date possible après les congés, validation bloquée (message + bouton « Commandes fermées (congés) ») si la période en cours ferme les commandes |
| `panier.html` | style désactivé du bouton de validation |
| `js/produit.js` | « retrait possible dès le… » tient compte des congés |
| `admin.html`, `js/admin.js` | onglet « Congés » : formulaire, calendrier 3 mois (clic début / fin), liste des périodes (rouvrir / fermer les commandes, supprimer), commandes en conflit ; avertissement dans « Modifier la commande » |
| `firestore.rules` | `parametres/conges` lisible par tous (écriture admin) |
| `README.md` | section Congés |

## Admin : comptes clients, fidélité, et modification des commandes

**Onglet « Clients »** : liste des comptes avec commandes, dépense, points de fidélité ; fiche d'un compte (profil, favoris, fidélité détaillée, commandes).

**« Modifier la commande »** : quantités, prix unitaires, dates, articles retirés ou ajoutés, à tout moment (même après le retrait). Total, remise fidélité et points recalculés ; historique gardé et montré au client. Ex. : 2 fournées de cookies → 1 faute de beurre.

| Fichier | Changement |
|---|---|
| `js/order-edit.js` | **nouveau** : brouillon de modification, articles et totaux recalculés (remise au même %), changements lisibles, validation, mise à jour Firestore (`modifications[]`, statut cohérent avec les articles remis) |
| `js/admin-clients.js` | **nouveau** : comptes = profils `clients/{uid}` + commandes regroupées par `userId` ; solde de fidélité (`loyaltyBalance`), dépense, tri / recherche, mouvements de points |
| `js/profile.js` | **nouveau** : enregistre `email`, `nom`, `inscritLe`, `derniereVisite` dans `clients/{uid}` (fusion, une fois par session) |
| `js/shop-common.js` | importe `js/profile.js` (toutes les pages boutique) |
| `admin.html` | onglet « Clients » (`#tab-clients`), popup `#edit-modal` |
| `js/admin.js` | écoute `clients`, onglet Clients et fiche compte, bouton « Modifier la commande » + popup, historique des modifications sur chaque commande, e-mail cliquable → fiche client |
| `js/compte.js` | encadré « Commande modifiée par la maison » (dernière modification, motif, ancien → nouveau total) |
| `firestore.rules` | `clients/{uid}` lisible par l'admin (écriture toujours réservée au propriétaire) |
| `README.md` | sections Commandes et Clients |

**À déployer** : `firebase deploy --only hosting,firestore:rules` (les règles sont nécessaires pour l'onglet Clients). Rien à migrer : les commandes sans `modifications` s'affichent comme avant.

## Boutique : créations hors saison masquées par défaut, rappel des contenants

**Case « Afficher les créations hors saison »** (index), décochée par défaut : les créations hors de leur saison ou retirées manuellement (« Hors-Saison ») sont masquées partout sur la carte tant qu'elle n'est pas cochée.

**Contenants réutilisables** : message dans le panier, avant « Valider la commande » et sur la confirmation, demandant de rapporter les contenants (caution possible sinon).

| Fichier | Changement |
|---|---|
| `js/catalog.js` | `isOutOfSeason(p, date)` : hors période de saison, ou statut « Hors-Saison » (une création épuisée de saison n'est pas concernée) |
| `index.html` | ligne `#season-filter-row` (case + compteur) sous le filtre par tag ; message vide générique (`#tag-empty-title`, bouton « Afficher les créations hors saison ») |
| `js/app.js` | état `showOutOfSeason` (faux par défaut) appliqué à `visibleProducts` et à la liste des tags ; mémorisé avec la position (`sessionStorage`) ; rafraîchi toutes les 5 min au changement de mois |
| `panier.html` | encadré `#containers-notice` avant le bouton de validation, rappel sur `#order-confirmation` |
| `css/styles.css` | styles `.season-toggle` et `.containers-notice` |
| `README.md` | sections Boutique mises à jour |

## Admin pâtisserie : suppression du doublon « Nombre de parts / pièces »

Le nombre de parts / personnes était saisi deux fois : dans « Le prix correspond à » et dans « Fiche produit (détails) ». Seul le premier est conservé.

| Fichier | Changement |
|---|---|
| `admin.html` | champ `#prod-parts` retiré de la fiche produit (seul le poids reste à cet endroit) |
| `js/admin.js` | `parts` n'est plus lu ni enregistré ; l'ancien champ est effacé (`deleteField()`) à la prochaine mise à jour de la pâtisserie |
| `js/app.js` | carte : ligne « X parts » sous la photo retirée (« Pour X personnes » reste sous le prix) |
| `js/produit.js` | fiche : « Pour X parts » retiré des détails (déjà affiché sous le prix) |
| `js/panier.js` | panier : affiche « Pour X personnes / pièces » (issu de `prixPour`) au lieu des parts |
| `js/catalog.js` | `formatParts` et `isPieces` supprimés (plus utilisés) |
| `README.md` | mentions des parts mises à jour |

## Photos en base64 dans Firestore (sans Firebase Storage)

Corrige l'erreur `storage/unknown` à l'envoi d'une photo : Firebase Storage exige le plan Blaze (obligatoire depuis février 2026), le projet reste en plan Spark. Les photos importées sont désormais enregistrées en base64 dans le document de la pâtisserie.

**Données** : `imageUrl`, `images[]`, `parfums[].image` acceptent un lien https://… (inchangé) **ou** une image `data:image/webp;base64,…`. Rien à migrer.

| Fichier | Changement |
|---|---|
| `js/image-upload.js` | réécrit : compression adaptative vers une data URL (1280 px puis moins, WebP sinon JPEG, qualité 0,82 → 0,52) jusqu'à tenir dans la place demandée (~105 Ko par photo) ; `isImageSrc`, `isDataImage`, budget `PHOTO_BUDGET` (880 Ko) et `DOC_LIMIT` (1 Mo) ; plus aucun appel à Storage |
| `js/admin.js` | photos de la galerie et des parfums converties en base64 ; place restante calculée avant chaque photo ; jauge « Photos importées : x Ko / 880 Ko » ; enregistrement refusé si le document dépasse 1 Mo ; image de parfum : champ caché + champ lien visible (la base64 n'est pas affichée) et bouton × ; validations https étendues aux images base64 ; toasts longs affichés plus longtemps |
| `admin.html` | jauge `#prod-photo-budget`, texte d'aide |
| `js/catalog.js` | `productImages` et images de parfum : base64 acceptée en plus des liens |
| `js/cart.js` | le panier (`localStorage`) ne copie que les liens, jamais une image base64 |
| `firebase.json`, `storage.rules` | section `storage` retirée, `storage.rules` supprimé : `firebase deploy --only hosting,firestore:rules` |
| `README.md` | section Photos réécrite (contraintes de taille) |

**Limites** : 1 Mio par document Firestore (≈ 6 à 10 photos importées par pâtisserie, liens illimités) ; le catalogue temps réel transporte les photos, donc rester raisonnable.

## Fichiers modifiés (4)

| Fichier | Changement | Pourquoi |
|---|---|---|
| `admin.html` | +1 champ **« Aux fourneaux (jours avant le retrait) »** (`#prod-prep`) sous Parts / Poids dans le formulaire d'une pâtisserie | régler `prepLeadDays` sans passer par la console Firebase |
| `js/admin.js` | le champ est enregistré dans `patisseries/{id}.prepLeadDays` (vide = `null` = défaut 1 jour), vérifié (entier de 0 à 60) et pré-rempli à la modification (+7 lignes) | idem. Aucune autre logique de l'admin n'est touchée |
| `firebase.json` | `scripts/**`, `config/**`, `docs/**` et `change.md` ajoutés à `hosting.ignore` | ne pas publier les scripts et la doc avec le site si on déploie sur Firebase Hosting |
| `README.md` | nouvelle section « E-mails automatiques » qui renvoie vers `docs/EMAILS.md` | documentation |

La boutique côté client (`panier.html`, `js/panier.js`, `compte.html`…) **n'est pas modifiée**. Le statut initial `"En attente"` est déjà imposé par `js/panier.js`, et chaque article porte déjà sa date de retrait (`articles[].dateRetrait`).

## Nouveaux fichiers (27)

### Workflows
| Fichier | Rôle |
|---|---|
| `.github/workflows/mails.yml` | cron toutes les 10 min + `workflow_dispatch` (option `dry_run`), `concurrency`, Node 22, `npm ci`, tests, `send-mails.js`, alerte en cas d'échec |
| `.github/workflows/digest.yml` | cron 17:00 et 18:00 UTC + `workflow_dispatch` (`dry_run`, `force`), récap du soir, **keepalive** (`gh api … /enable` pour les 2 workflows), **heartbeat** hebdomadaire (`.github/heartbeat`), alerte en cas d'échec |

### Scripts (`scripts/`)
| Fichier | Rôle |
|---|---|
| `scripts/package.json`, `scripts/package-lock.json` | 2 dépendances seulement : `firebase-admin`, `nodemailer`. Commandes `npm test` et `npm run preview` |
| `scripts/send-mails.js` | e-mails de commande : nouvelle commande (admin + `.ics`, confirmation client), statuts, annulation, date modifiée. Envoi « au plus une fois » (réservation, envoi, enregistrement) |
| `scripts/daily-digest.js` | récap du soir : heure de Paris, anti-doublon `meta/dailyDigest` |
| `scripts/alert.js` | e-mail d'alerte sans donnée personnelle, un seul par série d'échecs |
| `scripts/templates.js` | gabarits HTML et texte (couleurs, polices et logo du site reproduits en HTML ; 600 px max ; styles inline) : client par statut, admin nouvelle commande, mise à jour, annulation, récap, alerte |
| `scripts/preview.js` | aperçus hors ligne (données fictives) → `scripts/out/preview/` |
| `scripts/lib/orders.js` | statuts du site, validation et masquage des e-mails, échappement HTML, décision « quels e-mails envoyer » |
| `scripts/lib/schedule.js` | calcul des événements Courses / Fourneaux / Retrait (`courseLeadDays`, `prepLeadDays`, jamais dans le passé, regroupement par date) |
| `scripts/lib/ics.js` | générateur iCalendar sans dépendance (VTIMEZONE Europe/Paris, pliage à 75 octets, échappement, VALARM, PUBLISH / CANCEL, SEQUENCE) |
| `scripts/lib/digest.js` | décision d'envoi du récap (19 h Paris, été comme hiver) et contenu |
| `scripts/lib/dates.js` | dates AAAA-MM-JJ et fuseau Europe/Paris |
| `scripts/lib/runtime.js` | configuration, Firebase Admin, Gmail SMTP, mode `DRY_RUN`, journaux sans adresses e-mail, rapport d'erreurs |
| `scripts/tests/*.test.js` (7 fichiers), `scripts/tests/fixtures.js`, `scripts/tests/fake-firestore.js` | 48 tests `node:test` (sans framework) : dates du .ics (J+10, J+2, jour même, bûche à 4 jours, multi-gâteaux, multi-dates), format .ics, statuts, échappement, récap à 0 commande, heure d'été / d'hiver, anti-doublon, retraits demain / 7 jours, scénarios complets sur une base Firestore en mémoire (échec SMTP, coupure entre envoi et enregistrement…) |

### Configuration, règles, documentation
| Fichier | Rôle |
|---|---|
| `config/emails.json` | `courseLeadDays` (3), `defaultPrepLeadDays` (1), `siteUrl`, heure du récap… modifiables sans toucher au code |
| `firestore.rules` | **absent du dépôt jusqu'ici** (alors que `firebase.json` et le README y renvoient) : règles complètes reconstituées à partir du code. Création de commande verrouillée (champs autorisés, statut initial imposé), annulation client seule, aucune écriture des champs de notification, `meta/*` fermé |
| `docs/EMAILS.md` | clé de service Firebase, validation en 2 étapes et mot de passe d'application Gmail, secrets, tests (`workflow_dispatch`, `DRY_RUN`), réglages, keepalive, alertes, limites, dépannage |
| `.gitignore` | `scripts/node_modules/`, `scripts/out/`, fichiers de clé de service |
| `change.md` | ce fichier |

Créé automatiquement plus tard par le workflow : `.github/heartbeat` (au plus une fois par semaine).

## Écarts avec le cahier des charges (et raisons)

- **Champ `statut`** (en français : En attente, Acceptée, En préparation, Prête, Retrait partiel, Retirée, Refusée, Annulée), pas `status`. Les e-mails suivent ces 8 statuts.
- **Une date de retrait par article** : le `.ics` crée Courses / Fourneaux / Retrait **pour chaque date** de la commande, avec des UID suffixés `-2`, `-3`…
- **Pas d'heure de retrait, pas de nom, pas de téléphone** dans les commandes. Retrait = événement « toute la journée » (l'heure est prise en compte si un champ `heureRetrait` apparaît). Le client est identifié par son e-mail.
- **Refusée** est traitée comme **Annulée** pour l'agenda : `.ics` d'annulation envoyé à l'admin.
- **Node 22** au lieu de Node 20 : Node 20 est en fin de vie depuis avril 2026, et `firebase-admin` 14 exige Node 22. Pour revenir à Node 20, il faut repasser à `firebase-admin@^13`.
- **Récap** : 19 h strict demandé. Ajout d'un **rattrapage à 20 h** (`digestCatchUpHours: 1`) si l'exécution de 19 h est sautée par GitHub, toujours une seule fois par jour. Mettre `0` pour exiger strictement 19 h.
- **Anti-désactivation** : la documentation GitHub ne confirme pas que l'appel `enable` remet le compteur de 60 jours à zéro. Le keepalive demandé est en place, **et** un commit hebdomadaire de `.github/heartbeat` sert de garantie.
- **Premier lancement** : les commandes déjà en base sont marquées « déjà notifiées » sans e-mail, pour ne pas écrire à tous les anciens clients.
- **Hébergement** : le README décrit Firebase Hosting, pas GitHub Pages. `siteUrl` (liens dans les e-mails) est dans `config/emails.json` : **à vérifier**.
