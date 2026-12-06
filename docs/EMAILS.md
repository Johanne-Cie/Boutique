# E-mails automatiques — Johanne & Cie

Système **gratuit** : sans Cloud Functions et sans forfait Blaze. Des **GitHub Actions planifiées** lisent Firestore (clé de service Firebase) et envoient les e-mails par **Gmail** (SMTP, mot de passe d'application).

| Workflow | Quand | Ce qu'il fait |
|---|---|---|
| `.github/workflows/mails.yml` → `scripts/send-mails.js` | toutes les 10 min (+ lancement manuel) | nouvelle commande : e-mail admin avec `.ics` et confirmation au client ; changement de statut : e-mail au client ; annulation ou refus : `.ics` d'annulation pour l'admin ; date de retrait modifiée : `.ics` mis à jour |
| `.github/workflows/digest.yml` → `scripts/daily-digest.js` | 17:00 et 18:00 UTC (+ manuel) | **récap du soir** à 19 h (heure de Paris), keepalive des workflows, heartbeat hebdomadaire |

Les deux workflows envoient un **e-mail d'alerte** (sans donnée personnelle) à l'admin si une exécution échoue.

---

## 1. Mise en place (une fois)

### 1.1 Clé de service Firebase → secret `FIREBASE_SERVICE_ACCOUNT`

**Méthode simple :**

1. [Console Firebase](https://console.firebase.google.com/) → projet **johanne-and-cie** → ⚙️ *Paramètres du projet* → onglet **Comptes de service**.
2. **Générer une nouvelle clé privée** → *Générer la clé*. Un fichier `.json` est téléchargé.
3. Copiez **tout le contenu** du fichier dans le secret `FIREBASE_SERVICE_ACCOUNT` (étape 1.3), puis **supprimez le fichier** de votre ordinateur. Ne le mettez **jamais** dans le dépôt : `.gitignore` bloque déjà les noms habituels.

**Méthode recommandée (droits minimum) :** la clé `firebase-adminsdk` peut tout faire sur le projet. Les scripts n'ont besoin que de lire et écrire Firestore.
1. [Google Cloud Console](https://console.cloud.google.com/iam-admin/serviceaccounts?project=johanne-and-cie) → *Comptes de service* → **Créer un compte de service** (nom : `emails-github`).
2. Rôle : **Utilisateur Cloud Datastore** (`roles/datastore.user`). Rien d'autre.
3. Ouvrez le compte → *Clés* → *Ajouter une clé* → *JSON*.

> Si la création de clé est refusée (« Service account key creation is disabled »), une règle d'organisation Google Cloud l'interdit. Elle est rare sur un projet personnel.

### 1.2 Gmail : validation en 2 étapes + mot de passe d'application → `GMAIL_USER`, `GMAIL_APP_PASSWORD`

1. Avec le compte Gmail qui **enverra** les e-mails : [myaccount.google.com/security](https://myaccount.google.com/security) → activez la **Validation en deux étapes**.
2. Ouvrez [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords) → nom de l'application : `Johanne GitHub` → **Créer**.
3. Notez le mot de passe de 16 caractères (sans les espaces). C'est `GMAIL_APP_PASSWORD`. L'adresse Gmail est `GMAIL_USER`.

> Le vrai mot de passe du compte n'est jamais utilisé. Pour couper l'accès, il suffit de révoquer le mot de passe d'application. Ces mots de passe ne sont pas disponibles avec la « Protection avancée » de Google, ni sur certains comptes Workspace dont l'administrateur les a désactivés.

### 1.3 Secrets GitHub

Dépôt → **Settings** → **Secrets and variables** → **Actions** → **New repository secret**. Créez ces 4 secrets :

| Nom | Valeur |
|---|---|
| `FIREBASE_SERVICE_ACCOUNT` | contenu complet du fichier JSON (de `{` à `}`) |
| `GMAIL_USER` | adresse Gmail d'envoi |
| `GMAIL_APP_PASSWORD` | mot de passe d'application (16 caractères) |
| `ADMIN_EMAIL` | adresse qui reçoit les commandes, le récap et les alertes |

Aucune clé ni aucun mot de passe ne figure dans le code. Les secrets n'apparaissent pas dans les journaux GitHub.

### 1.4 Règles Firestore

`firestore.rules` **n'existait pas dans le dépôt**. Il a été reconstitué à partir du code du site : voir la section 6. Avant de le déployer :

1. Console Firebase → *Firestore* → *Règles* : **copiez les règles actuelles** quelque part (sauvegarde).
2. Testez quelques cas dans le **Rules Playground** de la console (liste en 6.2).
3. Déployez : `firebase deploy --only firestore:rules`.

### 1.5 Activer les workflows et faire un premier test

1. Poussez les fichiers sur la branche par défaut (`main`). Onglet **Actions** : si GitHub le demande, cliquez *I understand my workflows, go ahead and enable them*.
2. **Test sans risque** : *Actions* → **E-mails de commande** → *Run workflow* → cochez **dry_run** → *Run*. Le journal affiche les e-mails qui partiraient (adresses masquées). Rien n'est envoyé, rien n'est écrit.
3. **Premier vrai lancement** : *Run workflow* sans `dry_run`. Lors de ce **tout premier passage**, les commandes déjà en base sont seulement **marquées comme déjà notifiées**, sans aucun e-mail (document `meta/mailer`). Vos clients ne reçoivent donc pas d'e-mail pour leurs anciennes commandes. Seules les commandes passées **après** ce premier lancement donnent lieu à des e-mails et à un `.ics`.
4. Passez une commande de test sur le site, puis relancez le workflow (ou attendez 10 à 20 min). Vous devez recevoir l'e-mail admin avec le `.ics`, et le client sa confirmation.
5. Récap : *Actions* → **Récap du soir** → *Run workflow* avec **dry_run** (affichage seul). Avec **force**, il part tout de suite, mais **compte comme le récap du jour** : celui de 19 h ne partira plus ce jour-là.

---

## 2. Réglages (sans toucher au code)

### `config/emails.json`

| Clé | Défaut | Rôle |
|---|---|---|
| `courseLeadDays` | `3` | jours avant le retrait pour l'événement **Courses** |
| `defaultPrepLeadDays` | `1` | délai **Fourneaux** des pâtisseries qui n'ont pas leur propre `prepLeadDays` (1 = la veille). Gardez `1` : c'est aussi le défaut de la boutique (`DEFAULT_PREP_DAYS` dans `js/catalog.js`) |
| `siteUrl` | `https://maximemons.github.io/Johanne-Cie` | adresse du site pour les boutons « Suivre ma commande » et « Administration ». **À vérifier** : le README décrit un hébergement Firebase (`https://johanne-and-cie.web.app`) |
| `digestHour` | `19` | heure d'envoi du récap (heure de Paris) |
| `digestCatchUpHours` | `1` | rattrapage : si l'exécution de 19 h a sauté, le récap peut partir à 20 h. Mettez `0` pour exiger strictement 19 h |
| `digestUpcomingDays` | `7` | horizon de la rubrique « retraits des prochains jours » |
| `newOrderLookbackDays` | `7` | fenêtre de recherche des nouvelles commandes |
| `maxSendAttempts` | `5` | nombre d'essais d'un même e-mail avant abandon (signalé par une alerte) |

Modifiez le fichier sur GitHub (icône crayon), puis *Commit changes*. La modification est prise en compte à l'exécution suivante.

### `prepLeadDays` (par pâtisserie)

**Temps de préparation** de la pâtisserie, en jours (bûche glacée : 3 ou 4). Un seul réglage pour tout :
- **en boutique**, le client ne peut pas choisir un retrait avant *aujourd'hui + N jours* ;
- **dans les e-mails de l'atelier**, l'événement **Fourneaux** tombe N jours avant le retrait, et les **Courses** au plus tard la veille des fourneaux (donc `max(courseLeadDays, N + 1)` jours avant le retrait).

Réglage :
- **Dans l'admin** : *Pâtisseries & Stocks* → *Modifier* → champ **« Temps de préparation (jours) »** (1 à 60). Vide = valeur par défaut (1).
- Ou dans la console Firebase : `patisseries/{id}` → champ `prepLeadDays` (nombre entier).

Le délai est aussi copié sur chaque article commandé (`articles[].prepLeadDays`) : si la pâtisserie est supprimée, les e-mails utilisent cette copie. Sinon, c'est la valeur actuelle de la pâtisserie qui compte. Le changement vaut pour les **prochaines** commandes. Un `.ics` déjà envoyé n'est pas recalculé.

---

## 3. Ce qui est envoyé

| Statut (site) | Client | Admin |
|---|---|---|
| *nouvelle commande* (En attente) | « Merci pour votre commande ! » | « Nouvelle commande #XXXX – retrait le 24/12 » + `commande-<id>.ics` |
| Acceptée | « Votre commande est acceptée » | — |
| En préparation | « Votre commande est aux fourneaux » | — |
| Prête | « Votre commande est prête » | — |
| Retrait partiel | « Une partie de votre commande a été retirée » | — |
| Retirée | « Merci et bonne dégustation ! » | — |
| Refusée | « … n'a pas pu être acceptée » + motif du refus | `.ics` d'**annulation** |
| Annulée | « Votre commande est annulée » | `.ics` d'**annulation** |
| *date de retrait modifiée* | — | `.ics` **mis à jour** (SEQUENCE + 1) |

Les libellés reprennent ceux de `compte.html`. Les modèles sont dans `scripts/templates.js` (HTML aux couleurs du site, 600 px maximum, styles inline, adapté au mobile, sans image). Le client peut répondre à l'e-mail : la réponse arrive à `ADMIN_EMAIL`.

**Règles d'envoi**
- Un e-mail part quand `statut` ≠ `lastNotifiedStatus`. `lastNotifiedStatus` et `lastNotifiedAt` ne sont mis à jour **qu'après un envoi réussi**.
- **Jamais deux fois le même e-mail.** Chaque e-mail a une clé (`client-acceptee`, `admin-new`…). Elle est **réservée** dans Firestore juste avant l'envoi, puis ajoutée à `mailsSent` juste après. Si une exécution est coupée entre l'envoi et l'enregistrement, la réservation restante est considérée comme un envoi : au pire un e-mail manque, mais il n'y a jamais de doublon. Un statut déjà notifié (ex. Prête → Retrait partiel → Prête) ne repart pas.
- Si plusieurs statuts se succèdent entre deux passages (ex. Acceptée puis En préparation en 5 min), seul le dernier est envoyé.
- Une commande annulée avant le premier passage ne déclenche aucun e-mail.
- Une adresse client invalide est ignorée (`mailsSkipped`). L'admin est prévenu normalement.
- En cas d'échec SMTP, l'e-mail est retenté à chaque passage, jusqu'à `maxSendAttempts` fois, puis abandonné (`mailsGivenUp`) avec une alerte.
- Les journaux GitHub ne contiennent **aucune adresse e-mail**, seulement le numéro court de commande et le statut. C'est important parce que les journaux d'un dépôt public sont publics.

---

## 4. Le fichier `.ics` (agenda de l'atelier)

Pour **chaque date de retrait** de la commande (les précommandes peuvent avoir plusieurs dates) :

| Événement | Date | Contenu |
|---|---|---|
| **Courses** | retrait − `courseLeadDays`, et au plus tard la veille des fourneaux (au plus tôt **le jour de l'envoi**) | gâteaux commandés + **composition** (ingrédients) quand elle est renseignée dans la fiche |
| **Fourneaux** | retrait − `prepLeadDays` du gâteau (au plus tôt le jour de l'envoi) | un événement **par délai distinct**, regroupés quand ils tombent le même jour |
| **Retrait** | jour J. Avec l'heure si un champ `heureRetrait` (« HH:MM ») existe, sinon toute la journée | e-mail du client, gâteaux, total, note du client |

- Fuseau **Europe/Paris** (VTIMEZONE), RFC 5545, lignes pliées à 75 octets, textes échappés.
- **Rappel** : 8 h 00 le jour même (pour un retrait avec heure : 8 h 00, ou 1 h avant si le retrait est avant 9 h).
- **UID stables** : `<id>-courses@johanne-cie`, `<id>-fourneaux-j<délai>@johanne-cie`, `<id>-retrait@johanne-cie`, avec un suffixe `-2`, `-3`… pour les dates suivantes. Une mise à jour (SEQUENCE + 1) **remplace** les événements au lieu de les dupliquer. Les événements devenus inutiles sont envoyés dans un second fichier `…-annulations.ics`.
- Pièce jointe `text/calendar; method=PUBLISH` (ou `method=CANCEL`).
- Pourquoi un `.ics` écrit « à la main » plutôt qu'avec la lib `ics` : elle convertit les heures en UTC sans VTIMEZONE et ne permet pas d'émettre proprement `METHOD:CANCEL` avec nos propres UID et SEQUENCE. Le format utile tient en une centaine de lignes, sans dépendance, et il est couvert par des tests et vérifié avec un parseur iCalendar.

**Ajouter à l'agenda** : sur Gmail, ouvrez la pièce jointe, puis « Ajouter à l'agenda » quand Gmail le propose. Sinon, téléchargez le fichier, puis Google Agenda → ⚙️ *Paramètres* → *Importer et exporter* → *Importer* (importe **tous** les événements du fichier). Sur iPhone ou Mac, touchez le fichier → *Tout ajouter*.
**Annulation** : Apple Calendar et Outlook suppriment les événements à l'ouverture du fichier d'annulation. **Google Agenda ignore souvent `METHOD:CANCEL` à l'import** : supprimez alors les événements à la main (leur titre contient le numéro de commande).

---

## 5. Récap du soir, keepalive et alertes

### Horaires
Le cron GitHub est en **UTC** et ne connaît pas l'heure d'été. Le workflow est donc déclenché à **17:00 et 18:00 UTC**, et le script n'envoie que s'il est **19 h à Paris** :

| Période | 17:00 UTC | 18:00 UTC |
|---|---|---|
| heure d'hiver (UTC+1) | 18 h → rien | **19 h → envoi** |
| heure d'été (UTC+2) | **19 h → envoi** | 20 h → déjà envoyé (ou rattrapage si 19 h a sauté) |

**Une seule fois par jour** : la date d'envoi est réservée dans `meta/dailyDigest` (`pendingDate`, puis `lastSentDate` au format AAAA-MM-JJ, heure de Paris). Une relance manuelle le même jour n'envoie rien.

Le récap part **même à 0 commande**. Il contient : les nouvelles commandes du jour, les commandes en cours par statut, les retraits de demain puis ceux des 7 jours suivants, et les **courses et fourneaux de demain** (même calcul que le `.ics`). Sujet : « Récap du soir : 3 commandes en cours, 1 retrait demain ». S'il n'arrive pas un soir, quelque chose ne tourne plus : ouvrez l'onglet **Actions**.

### Anti-désactivation (60 jours)
Sur un dépôt public, GitHub **désactive les workflows planifiés après 60 jours sans activité** dans le dépôt. Les exécutions de workflows ne comptent pas comme activité. Deux protections sont en place dans `digest.yml` :

1. **Keepalive (chaque jour)** : `gh api -X PUT repos/<dépôt>/actions/workflows/<fichier>/enable` pour `mails.yml` et `digest.yml` (`permissions: actions: write`). ⚠️ La documentation GitHub dit qu'on peut réactiver un workflow par l'API, mais **elle ne dit pas** que cet appel remet le compteur de 60 jours à zéro. La méthode est très utilisée et fonctionne en pratique, mais elle n'est pas garantie.
2. **Heartbeat (au plus une fois par semaine), la garantie** : le workflow met à jour `.github/heartbeat` et le **commite** (`permissions: contents: write`). Un commit est une activité du dépôt au sens de GitHub. Conséquences : un commit `chore: heartbeat…` par semaine dans l'historique, et un redéploiement GitHub Pages s'il est branché sur cette branche (sans effet sur le site). Si la branche est **protégée**, le push est refusé : le journal l'indique par un avertissement. Autorisez alors `github-actions[bot]`, ou comptez sur le keepalive et sur vos propres commits.

### Alertes d'échec
- Si une exécution échoue (Firebase, SMTP, secret manquant, tests), un **e-mail d'alerte** part à `ADMIN_EMAIL`. Il contient le code et le message d'erreur (adresses masquées), le numéro court de commande si besoin, et un lien vers l'exécution. Il n'y a **qu'une alerte par série d'échecs** : rien n'est envoyé tant que l'exécution précédente avait déjà échoué.
- Si c'est **Gmail lui-même** qui échoue (mot de passe d'application révoqué…), l'alerte ne peut pas partir. Activez donc aussi les notifications de GitHub : [github.com/settings/notifications](https://github.com/settings/notifications) → section **System** → **Actions** → cochez **Email** et **Only notify for failed workflows**. Pour un workflow planifié, GitHub prévient le compte qui a **créé** le workflow. S'il a été désactivé puis réactivé, GitHub prévient le compte qui l'a **réactivé**.
  ⚠️ Le keepalive réactive les workflows avec le jeton du bot `github-actions`. Il est possible que GitHub considère alors le bot comme celui qui a réactivé le workflow, et ne vous envoie plus ses propres notifications d'échec. La documentation ne précise pas ce cas. C'est une raison de plus pour garder l'alerte par e-mail du script, et de surveiller le récap du soir.

---

## 6. Sécurité

### 6.1 Règles Firestore (`firestore.rules`)
- **Commandes, création** : uniquement par un client connecté, avec **exactement** les champs envoyés par `js/panier.js`, `statut == "En attente"` imposé, `userId` et `userEmail` égaux à ceux du compte connecté, et `createdAt` à l'heure du serveur. Impossible de fournir `lastNotifiedStatus`, `mailsSent`, `icsEvents`… dès la création.
- **Commandes, modification par le client** : seulement l'annulation (`statut: "Annulée"`, `annuleeLe`, `annuleePar: "client"`), et seulement depuis En attente ou Acceptée. Impossible de changer le statut vers autre chose, de toucher aux champs de notification ou au total.
- **Commandes, lecture** : le client ne lit que les siennes. L'admin lit tout.
- `couts`, `recettes`, `parametres/prix` : admin seulement. `parametres/fidelite` et `parametres/boutique` : lecture publique. `clients/{uid}` : son propriétaire. `meta/*` (état des scripts) : **aucun accès** depuis un navigateur.
- Les scripts (clé de service) ne sont pas soumis à ces règles.
- Échappement : toutes les données saisies (notes, parfums, noms, motif de refus, e-mail) sont échappées dans le HTML (`esc`) et dans le `.ics` (`escapeText`, sans caractères de contrôle, donc pas d'injection de propriété). Les sujets sont limités à une ligne.

### 6.2 À tester dans le Rules Playground avant déploiement
| Cas | Attendu |
|---|---|
| client connecté crée une commande comme `panier.js` | ✅ autorisé |
| même création avec `statut: "Acceptée"` ou un champ `lastNotifiedStatus` | ❌ refusé |
| client met à jour sa commande en `Annulée` (statut En attente) | ✅ autorisé |
| client met à jour sa commande en `Prête`, ou modifie `total`, ou `lastNotifiedStatus` | ❌ refusé |
| client lit la commande d'un autre | ❌ refusé |
| visiteur non connecté lit `patisseries` | ✅ autorisé |
| quiconque lit `meta/mailer` | ❌ refusé |

### 6.3 Limite connue
Le **total** est calculé dans le navigateur et seulement vérifié comme nombre positif par les règles. Sans serveur, rien n'empêche un client malveillant d'envoyer un total faux. L'admin voit les articles et leurs prix et valide chaque commande à la main (Accepter / Refuser), comme aujourd'hui.

---

## 7. Champs ajoutés dans Firestore (par les scripts)

Sur `commandes/{id}` : `lastNotifiedStatus`, `lastNotifiedAt`, `lastNotifiedPickupDate` (empreinte des dates de retrait, ex. `2026-12-24` ou `2026-12-14,2026-12-24`), `mailsSent[]`, `mailLocks{}`, `mailFailures{}`, `mailsSkipped[]`, `mailsGivenUp[]`, `icsEvents[]` (uid, type, date : aucune donnée personnelle), `icsSequence`, `mailsBaseline` (commandes antérieures à la mise en route).
Documents : `meta/mailer` (date de mise en route) et `meta/dailyDigest` (`lastSentDate`, `pendingDate`).
Index : aucun index composite à créer (requêtes sur un seul champ).

Lectures Firestore : chaque passage lit les commandes en cours et celles des 7 derniers jours. Avec 30 commandes en cours, cela fait environ 5 000 à 10 000 lectures par jour, sous le quota gratuit de 50 000.

---

## 8. Tests et aperçus (sur votre ordinateur)

```bash
cd scripts
npm ci
npm test          # 48 tests : dates, .ics, statuts, récap, heure d'été/hiver, anti-doublons, scénarios complets
npm run preview   # aperçus HTML + .ics avec des données fictives → scripts/out/preview/
```

**DRY_RUN avec les vraies données** (lecture seule : ni envoi, ni écriture) :
```bash
cd scripts
export FIREBASE_SERVICE_ACCOUNT="$(cat ~/chemin/cle.json)" ADMIN_EMAIL="vous@exemple.fr" DRY_RUN=true
node send-mails.js      # → scripts/out/dry-run/*.html, *.txt, *.ics
node daily-digest.js    # récap (DRY_RUN ignore l'heure et l'anti-doublon)
```
Ouvrez les `.html` dans un navigateur et les `.ics` dans votre agenda. `scripts/out/` est ignoré par git.

Sur GitHub, le DRY_RUN n'affiche qu'un résumé dont les adresses sont masquées. Les fichiers complets ne sont pas publiés, parce que les journaux d'un dépôt public sont publics.

---

## 9. Limites à connaître

- **Délai** : le cron GitHub n'est pas ponctuel. Comptez 10 à 20 min entre une commande et l'e-mail, parfois davantage aux heures chargées. Des exécutions peuvent même être sautées. Le récap a une heure de rattrapage (20 h).
- **Gmail** : environ **500 e-mails par jour** pour un compte gratuit. Au-delà, Gmail bloque l'envoi pendant 24 h.
- **Spam** : sans domaine dédié (SPF, DKIM et DMARC sur votre propre domaine), certains e-mails peuvent arriver dans les indésirables. Demandez aux premiers clients d'ajouter l'adresse à leurs contacts.
- **Agenda** : le `.ics` s'ajoute **à la main**. Il n'y a pas de synchronisation automatique, et Google Agenda applique mal les annulations importées (voir section 4).
- **Désactivation** : le keepalive n'est pas officiellement documenté comme remise à zéro du compteur. Le heartbeat hebdomadaire est la garantie, mais il échoue si la branche est protégée. GitHub peut aussi suspendre les Actions d'un dépôt pour d'autres raisons (abus, facturation, dépôt archivé). Le récap quotidien sert de témoin : **s'il manque un soir, vérifiez l'onglet Actions.**
- **Statut rouvert** : si une commande déjà clôturée (Retirée, Refusée, Annulée) est rouverte à la main puis change encore de statut, ces nouveaux statuts ne sont pas notifiés. C'est un cas rare, venant de l'admin.
- **Node 22** : les workflows utilisent Node 22 plutôt que Node 20 (fin de vie en avril 2026). `firebase-admin` 14 exige Node 22.

---

## 10. Dépannage

| Symptôme | Piste |
|---|---|
| Alerte `EAUTH` / « Username and Password not accepted » | mot de passe d'application révoqué ou mal copié (`GMAIL_APP_PASSWORD`, sans espaces) |
| `FIREBASE_SERVICE_ACCOUNT n'est pas un JSON valide` | copier le fichier **en entier**, accolades comprises |
| `PERMISSION_DENIED` côté script | le compte de service n'a pas le rôle **Utilisateur Cloud Datastore** |
| Aucun e-mail pour une commande | le workflow tourne-t-il (onglet Actions) ? la commande date-t-elle d'avant la mise en route (`mailsBaseline`) ? |
| Le récap n'arrive pas | onglet Actions → **Récap du soir** ; `meta/dailyDigest.lastSentDate` |
| Workflows « disabled » | *Actions* → workflow → **Enable workflow**, puis voir la section 5 |
