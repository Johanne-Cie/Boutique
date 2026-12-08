# Changements : photos dans l'admin (liens et / ou fichiers, photo du téléphone)

Dans le formulaire d'une pâtisserie, l'encadré **Photos** remplace les deux champs « Image principale (URL) » et « Images supplémentaires ». On peut ajouter des photos **par lien(s)**, **par fichier / photo du téléphone**, ou les deux, dans la même galerie. Même chose pour l'image d'un **parfum** (lien ou bouton « 📷 Photo »).

**Données inchangées** : `imageUrl` (1re photo), `images` (les suivantes), `parfums[].image`. Les fichiers envoyés deviennent des adresses https Firebase Storage, enregistrées comme un lien collé. Rien à migrer ; la boutique (`index.html`, `produit.html`, `panier.html`…) n'est pas modifiée.

| Fichier | Changement |
|---|---|
| `admin.html` | encadré « Photos » : vignettes, « Ajouter des photos » (multiple, galerie / appareil photo sur téléphone), « Prendre une photo » (téléphone / tablette uniquement), champ « coller un ou plusieurs liens » + « Ajouter » |
| `js/admin.js` | galerie du formulaire : ajout par liens (plusieurs à la fois, doublons et liens invalides écartés), par fichiers, glisser-déposer, Ctrl+V ; progression de l'envoi sur chaque vignette ; ★ principale, flèches, × ; 12 photos max ; enregistrement bloqué tant qu'un envoi est en cours ; un lien collé mais pas encore ajouté est ajouté à l'enregistrement. Parfums : bouton « 📷 Photo » qui remplit le champ image (la ligne est retrouvée même si l'ordre change pendant l'envoi) |
| `js/image-upload.js` (nouveau) | réduction et compression dans le navigateur (1600 px, WebP sinon JPEG, qualité 0,85, orientation EXIF, fond clair pour les PNG transparents ; GIF et petites photos envoyés tels quels), envoi dans Storage `produits/AAAA-MM/<id>.webp` avec cache 1 an, messages d'erreur clairs (Storage non activé, règles non déployées, format HEIC non lu, connexion…). SDK Storage chargé au premier envoi seulement |
| `js/config.js` | `app` exporté (utilisé par `js/image-upload.js`) |
| `storage.rules` (nouveau) | `produits/**` : lecture publique ; création / modification / suppression réservées à l'admin (même définition que `firestore.rules`), images JPEG / PNG / WebP / GIF / AVIF de moins de 8 Mo ; tout le reste fermé |
| `firebase.json` | section `storage` ; `storage.rules` exclu de l'hébergement |
| `README.md` | section « Photos » et prérequis Storage (plan Blaze, déploiement des règles) |

Testé dans Chromium (ordinateur et iPhone émulé) avec Firebase simulé : liens multiples, fichiers JPEG 4000×3000 et PNG transparent → WebP, ordre / principale / retrait, enregistrement (`imageUrl` / `images`), modification d'une pâtisserie existante, photo de parfum, blocage pendant l'envoi, échec d'envoi.

**À faire une fois** : activer Storage dans la console Firebase (plan Blaze requis) puis `firebase deploy --only storage`. En attendant, l'ajout par lien fonctionne comme avant.

---

# Changements : temps de préparation par pâtisserie

Chaque pâtisserie a un **temps de préparation en jours** (défaut 1). Les clients ne peuvent pas commander pour un retrait plus proche, et les rappels de cuisine des e-mails suivent le même délai. Donnée : le champ existant `patisseries/{id}.prepLeadDays` (jusqu'ici utilisé seulement par les e-mails) : **rien à migrer**, les pâtisseries sans valeur prennent 1 jour.

| Fichier | Changement |
|---|---|
| `admin.html` | champ renommé **« Temps de préparation (jours) »**, de 1 à 60, aide mise à jour |
| `js/admin.js` | validation 1 à 60 ; mention « Préparation : N jours (par défaut) » sur chaque fiche de la liste |
| `js/catalog.js` | `prepDays()`, `earliestPickupISO()`, `addDaysISO()`, `formatPrepDays()`, `DEFAULT_PREP_DAYS` ; « Précommande dès… » tient compte du délai |
| `js/panier.js` | date minimale de chaque article = aujourd'hui + temps de préparation (calendrier, fenêtre de saison, message « Date trop proche… retrait possible à partir du… », blocage de la validation) ; délai copié sur l'article commandé (`articles[].prepLeadDays`) |
| `js/produit.js` | bloc « Temps de préparation » sous « Retrait à l'atelier » |
| `js/client-orders.js` | « Recommander » : fenêtre de précommande calculée avec le délai |
| `scripts/lib/schedule.js` | temps de préparation : pâtisserie, sinon copie sur l'article, sinon défaut ; **Courses au plus tard la veille des Fourneaux** (avant, une bûche à 4 jours avait ses courses à J-3, après le début de la préparation) |
| `scripts/tests/schedule.test.js` | test multi-dates ajusté, 2 nouveaux tests (50 au total, tous verts) |
| `README.md`, `docs/EMAILS.md` | documentation |

Limite : les règles Firestore ne peuvent pas parcourir les articles d'une commande pour vérifier chaque délai ; le contrôle est fait par la boutique (comme la saisonnalité). L'atelier garde la main pour refuser une commande.

---

# Changements : e-mails automatiques (GitHub Actions + Firestore + Gmail)

Mise en place et réglages : **[docs/EMAILS.md](docs/EMAILS.md)**.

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
