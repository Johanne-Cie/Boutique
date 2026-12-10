// Commande créée par l'atelier pour un client (commande prise au téléphone, en boutique, par message…).
// Calcul pur, sans Firestore : admin.js tient le brouillon, appelle buildNewOrder() puis enregistre
// (createdAt et accepteeLe = heure du serveur).
import {
  articleLabel, prepDays, isPreorder, productParfums, findParfum,
  isOrderable, normalizeStatut, earliestPickupISO, isInSeason
} from "./catalog.js";

export const MAX_QTY = 99;
export const CREATE_STATUTS = ["Acceptée", "En attente"];
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const cleanQty = (q) => Math.max(0, Math.min(MAX_QTY, Math.floor(Number(q) || 0)));

/** Vrai identifiant de compte Firebase (pas une clé de regroupement « email:… » / « nom:… »). */
export const isRealUid = (uid) => Boolean(uid) && !/^(email|nom):/.test(String(uid));
export const isValidEmail = (e) => EMAIL.test(String(e || "").trim());

/**
 * Brouillon de création.
 * - account : compte existant (fiche client) ou null (client à choisir / nouveau client) ;
 * - mode : "compte" (compte existant) | "nouveau" (client sans compte : e-mail et/ou nom).
 */
export function newOrderDraft(account = null, dateDefaut = "") {
  return {
    mode: account ? "compte" : "nouveau",
    uid: account?.uid || "",
    email: account?.email || "",
    nom: account?.nom || "",
    lignes: [],          // { id, nom, parfum, prix, quantity, dateRetrait, prepLeadDays, precommande }
    notes: "",
    statut: "Acceptée",  // créée par l'atelier : acceptée d'office (modifiable : « En attente »)
    dateDefaut
  };
}

/** Ligne pour une pâtisserie : premier parfum disponible présélectionné, prix actuel. */
export function lineFromProduct(p, dateRetrait = "") {
  if (!p) return { id: "", nom: "", parfum: "", prix: "", quantity: 1, dateRetrait, prepLeadDays: null, precommande: false };
  const pf = productParfums(p);
  const first = pf.find((x) => x.dispo) || pf[0];
  return {
    id: p.id, nom: p.nom || "", parfum: first?.nom || "",
    prix: String(first ? first.prix : Number(p.prix) || 0),
    quantity: 1, dateRetrait,
    prepLeadDays: prepDays(p),
    precommande: isPreorder(p)
  };
}

/** Changement de parfum : le prix suit celui du parfum. */
export function applyParfum(line, p, nom) {
  const pf = p ? findParfum(p, nom) : null;
  line.parfum = pf?.nom || "";
  if (pf) line.prix = String(pf.prix);
  return line;
}

/** Articles de la commande (même forme que ceux du panier, marqués `ajouteParAtelier`). */
export function draftArticles(d) {
  return (d.lignes || [])
    .filter((l) => l.id && cleanQty(l.quantity) > 0)
    .map((l) => ({
      id: l.id, nom: l.nom, prix: round2(l.prix), quantity: cleanQty(l.quantity), dateRetrait: l.dateRetrait,
      ...(l.prepLeadDays ? { prepLeadDays: l.prepLeadDays } : {}),
      ...(l.parfum ? { parfum: l.parfum } : {}),
      ...(l.precommande ? { precommande: true } : {})
    }));
}

export const draftTotal = (d) => round2(draftArticles(d).reduce((s, a) => s + a.prix * a.quantity, 0));

/**
 * Client de la commande : { userId, userEmail, clientNom }.
 * Un nouveau client dont l'e-mail correspond à un compte existant y est rattaché
 * (il retrouve alors la commande dans « Mon compte »).
 */
export function resolveClient(d, accounts = []) {
  const email = String(d.email || "").trim();
  const nom = String(d.nom || "").trim().slice(0, 120);
  if (d.mode === "compte") {
    const a = accounts.find((x) => x.uid === d.uid);
    return {
      userId: isRealUid(d.uid) ? d.uid : "",
      userEmail: a?.email || email,
      clientNom: a?.nom || nom
    };
  }
  const match = email && accounts.find((a) => isRealUid(a.uid) && a.email && a.email.toLowerCase() === email.toLowerCase());
  return { userId: match ? match.uid : "", userEmail: match ? match.email : email, clientNom: nom || match?.nom || "", linked: Boolean(match) };
}

/** Erreur bloquante ("" si la commande peut être créée). */
export function validateNewOrder(d, accounts = []) {
  if (d.mode === "compte") {
    if (!d.uid || !accounts.some((a) => a.uid === d.uid)) return "Choisissez le client.";
  } else {
    const email = String(d.email || "").trim();
    if (!email && !String(d.nom || "").trim()) return "Indiquez au moins l'e-mail ou le nom du client.";
    if (email && !isValidEmail(email)) return "Adresse e-mail invalide.";
  }
  const pleines = (d.lignes || []).filter((l) => cleanQty(l.quantity) > 0);
  if (!pleines.length) return "Ajoutez au moins une pâtisserie.";
  for (const l of pleines) {
    if (!l.id) return "Choisissez la pâtisserie de chaque ligne (ou enlevez la ligne).";
    if (!ISO.test(l.dateRetrait || "")) return `Date de retrait manquante pour « ${articleLabel(l)} ».`;
    if (!(String(l.prix).trim() !== "" && Number(l.prix) >= 0)) return `Prix invalide pour « ${articleLabel(l)} ».`;
  }
  if (!CREATE_STATUTS.includes(d.statut)) return "Statut initial invalide.";
  return "";
}

/**
 * Avertissements non bloquants (l'atelier reste maître) : date avant le temps de préparation,
 * création épuisée / hors-saison / brouillon, date hors de la saison. `closedOn(iso)` : congés.
 */
export function draftWarnings(d, products = [], { today, closedOn } = {}) {
  const out = [];
  for (const l of d.lignes || []) {
    if (!l.id || !cleanQty(l.quantity)) continue;
    const p = products.find((x) => x.id === l.id);
    const label = articleLabel(l);
    if (!p) { out.push(`« ${label} » n'existe plus au catalogue.`); continue; }
    if (p.brouillon === true) out.push(`« ${label} » est un brouillon (invisible en boutique).`);
    else if (!isOrderable(p)) out.push(`« ${label} » est ${normalizeStatut(p.statut).toLowerCase()} en boutique.`);
    const pf = l.parfum ? findParfum(p, l.parfum) : null;
    if (pf && !pf.dispo) out.push(`Parfum « ${pf.nom} » épuisé.`);
    if (ISO.test(l.dateRetrait || "")) {
      const min = earliestPickupISO(p, today);
      if (l.dateRetrait < min) out.push(`${label} : retrait le ${l.dateRetrait.split("-").reverse().join("/")}, avant le temps de préparation habituel (${prepDays(p)} j, dès le ${min.split("-").reverse().join("/")}).`);
      const [y, m, j] = l.dateRetrait.split("-").map(Number);
      if (!isInSeason(p.saison, new Date(y, m - 1, j))) out.push(`${label} : le ${l.dateRetrait.split("-").reverse().join("/")} est hors de sa saison.`);
      if (closedOn?.(l.dateRetrait)) out.push(`${label} : retrait pendant vos congés.`);
    }
  }
  return out;
}

/**
 * Document de la commande (sans horodatages serveur : admin.js ajoute createdAt et accepteeLe).
 * Retourne { order, client } ou { error }.
 */
export function buildNewOrder(d, accounts = []) {
  const error = validateNewOrder(d, accounts);
  if (error) return { error };
  const client = resolveClient(d, accounts);
  const articles = draftArticles(d);
  const dates = [...new Set(articles.map((a) => a.dateRetrait))].sort();
  const total = round2(articles.reduce((s, a) => s + a.prix * a.quantity, 0));
  const order = {
    ...(client.userId ? { userId: client.userId } : {}),
    userEmail: client.userEmail || "",
    ...(client.clientNom ? { clientNom: client.clientNom } : {}),
    articles,
    sousTotal: total,
    remise: null,
    total,
    dateRetrait: dates[0],
    datesRetrait: dates,
    notes: String(d.notes || "").trim().slice(0, 2000),
    statut: d.statut,
    creeeParAtelier: true
  };
  return { order, client };
}

