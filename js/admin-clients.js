// Comptes clients vus par l'atelier : regroupement des commandes par compte + profil (clients/{uid}).
// Calcul pur. Un compte apparaît dès qu'il a passé une commande, ou s'est connecté à la boutique
// depuis la mise en place des profils (js/profile.js).
import { normalizeOrderStatut, isOrderVoid, isOrderOpen } from "./catalog.js";
import { loyaltyBalance, normalizeLoyalty, pointsFor } from "./loyalty.js";

const millis = (o) => o.createdAt?.toMillis?.() ?? (typeof o.createdAt === "number" ? o.createdAt : 0);
/** Clé de regroupement d'une commande : compte Firebase, sinon e-mail, sinon nom (client sans compte). */
export function orderAccountKey(o) {
  if (o?.userId) return o.userId;
  const email = String(o?.userEmail || "").trim().toLowerCase();
  if (email) return `email:${email}`;
  return `nom:${String(o?.clientNom || "").trim().toLocaleLowerCase("fr")}`;
}

const tsMillis = (v) => v?.toMillis?.() ?? (typeof v === "string" ? Date.parse(v) || 0 : Number(v) || 0);

/**
 * Liste des comptes : [{ uid, email, nom, inscritLe, derniereVisite, favoris, orders, nbCommandes,
 *   nbEnCours, depense, derniereCommande, fidelite: { solde, enAttente, prochaineExpiration } }].
 */
export function buildAccounts(orders, clients, loyalty) {
  const map = new Map();
  const get = (uid) => {
    if (!map.has(uid)) map.set(uid, { uid, email: "", nom: "", inscritLe: 0, derniereVisite: 0, favoris: [], orders: [] });
    return map.get(uid);
  };
  for (const c of clients || []) {
    const a = get(c.id);
    a.email = c.email || a.email;
    a.nom = c.nom || "";
    a.inscritLe = tsMillis(c.inscritLe);
    a.derniereVisite = tsMillis(c.derniereVisite);
    a.favoris = Array.isArray(c.favoris) ? c.favoris : [];
  }
  for (const o of orders || []) {
    const a = get(orderAccountKey(o));
    if (!a.email && o.userEmail) a.email = o.userEmail;
    if (!a.nom && o.clientNom) a.nom = o.clientNom;
    a.orders.push(o);
  }
  const cfg = normalizeLoyalty(loyalty);
  return [...map.values()]
    .filter((a) => a.email || a.nom || a.orders.length)
    .map((a) => {
      a.orders.sort((x, y) => millis(y) - millis(x));
      const valides = a.orders.filter((o) => !isOrderVoid(o));
      return {
        ...a,
        sansCompte: /^(email|nom):/.test(a.uid),  // client sans compte boutique (commande saisie par l'atelier)
        nbCommandes: a.orders.length,
        nbValides: valides.length,                // commandes ni refusées ni annulées
        derniereValide: valides.length ? millis(valides[0]) : 0,
        nbEnCours: a.orders.filter(isOrderOpen).length,
        depense: Math.round(valides.reduce((s, o) => s + (Number(o.total) || 0), 0) * 100) / 100,
        derniereCommande: a.orders.length ? millis(a.orders[0]) : 0,
        fidelite: loyaltyBalance(a.orders, cfg)
      };
    });
}

export const ACCOUNT_SORTS = {
  recent: { label: "Dernière commande", fn: (a, b) => b.derniereCommande - a.derniereCommande || b.derniereVisite - a.derniereVisite },
  depense: { label: "Total dépensé", fn: (a, b) => b.depense - a.depense },
  points: { label: "Points de fidélité", fn: (a, b) => b.fidelite.solde - a.fidelite.solde },
  email: { label: "E-mail (A → Z)", fn: (a, b) => a.email.localeCompare(b.email, "fr") }
};

/**
 * Recherche + tri. Avec `hidden` (Map des clients masqués, voir normalizeHidden), les comptes masqués
 * sont retirés de la liste, sauf si `showHidden`.
 */
export function filterAccounts(list, search, sort = "recent", { hidden = null, showHidden = false } = {}) {
  const q = String(search || "").trim().toLocaleLowerCase("fr");
  let out = q ? list.filter((a) => `${a.email} ${a.nom}`.toLocaleLowerCase("fr").includes(q)) : [...list];
  if (hidden && !showHidden) out = out.filter((a) => !isAccountHidden(a, hidden));
  return out.sort(ACCOUNT_SORTS[sort]?.fn || ACCOUNT_SORTS.recent.fn);
}

// ---------- Clients masqués ----------
// Stockés dans parametres/admin = { clientsMasques: [{ id, le }] } (privé : admin seul ; `id` = clé du
// compte, uid ou « email:… » / « nom:… » pour un client sans compte ; `le` = date du masquage en ms).
// Un client masqué qui passe une NOUVELLE commande après son masquage réapparaît de lui-même.

/** Map id → date de masquage (ms), à partir de la valeur Firestore. */
export function normalizeHidden(raw) {
  const map = new Map();
  for (const e of Array.isArray(raw) ? raw : []) {
    const id = typeof e === "string" ? e : e?.id;
    if (typeof id === "string" && id) map.set(id, Number(e?.le) || 0);
  }
  return map;
}

/** Valeur à enregistrer dans Firestore. */
export const serializeHidden = (map) => [...map].map(([id, le]) => ({ id, le }));

/** Masqué = dans la liste, et aucune commande passée depuis le masquage. */
export function isAccountHidden(a, hidden) {
  if (!hidden?.has(a.uid)) return false;
  const le = hidden.get(a.uid);
  return !(le && a.derniereCommande > le);
}

/** Masque (ou ré-affiche si `hide` = false) une liste de comptes ; renvoie une nouvelle Map. */
export function setHidden(hidden, ids, hide = true, now = Date.now()) {
  const out = new Map(hidden || []);
  for (const id of ids) { if (hide) out.set(id, now); else out.delete(id); }
  return out;
}

/** Nettoyage : retire de la liste les clients réapparus (nouvelle commande). Un id inconnu est gardé (profils pas encore lus). */
export function pruneHidden(hidden, accounts) {
  const byId = new Map(accounts.map((a) => [a.uid, a]));
  const out = new Map();
  for (const [id, le] of hidden || []) {
    const a = byId.get(id);
    if (!a || isAccountHidden(a, hidden)) out.set(id, le);
  }
  return out;
}

const MOIS_MS = 30.44 * 86400000;

/**
 * Comptes inactifs à masquer en lot (jamais masqués, sans commande en cours) :
 * - `jamais` : aucune commande valable (jamais commandé, ou seulement des commandes refusées / annulées) ;
 * - `uneAncienne` : une seule commande valable, passée il y a plus de `mois` mois.
 */
export function inactiveAccounts(accounts, hidden, { jamais = true, uneAncienne = true, mois = 12 } = {}, now = Date.now()) {
  const limite = now - Math.max(1, Number(mois) || 12) * MOIS_MS;
  return accounts.filter((a) => {
    if (isAccountHidden(a, hidden) || a.nbEnCours) return false;
    if (jamais && a.nbValides === 0) return true;
    return uneAncienne && a.nbValides === 1 && a.derniereValide > 0 && a.derniereValide < limite;
  });
}

/** Mouvements de points, commande par commande (du plus récent au plus ancien). */
export function loyaltyLedger(orders) {
  return (orders || []).map((o) => {
    const statut = normalizeOrderStatut(o.statut);
    const annulee = isOrderVoid(o);
    const gagnes = pointsFor(o.total);
    const utilises = Math.floor(Number(o.remise?.points) || 0);
    return {
      order: o,
      statut,
      gagnes: annulee ? 0 : gagnes,
      utilises,
      etat: annulee
        ? (utilises ? "Commande annulée : points utilisés rendus" : "Commande annulée : aucun point")
        : statut === "En attente" ? "Points à venir (acceptation)" : "Points acquis",
      rendus: Boolean(o.remiseAnnulee) && !o.remise ? Math.floor(Number(o.remiseAnnulee.points) || 0) : 0
    };
  });
}
