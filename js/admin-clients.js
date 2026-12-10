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

export function filterAccounts(list, search, sort = "recent") {
  const q = String(search || "").trim().toLocaleLowerCase("fr");
  const out = q ? list.filter((a) => `${a.email} ${a.nom}`.toLocaleLowerCase("fr").includes(q)) : [...list];
  return out.sort(ACCOUNT_SORTS[sort]?.fn || ACCOUNT_SORTS.recent.fn);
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
