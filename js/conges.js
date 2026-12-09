// Calendrier des congés de la maison : périodes de fermeture réglées en admin (onglet « Congés »).
// Document public parametres/conges = { periodes: [{ id, debut, fin, motif, bloquerCommandes }] }
//   debut / fin : AAAA-MM-JJ inclus ;
//   bloquerCommandes : true = la boutique ne prend AUCUNE commande pendant la période (en plus des retraits).
// Pendant une période, aucun retrait n'est possible : le panier refuse ces dates.
// Calcul pur (sans Firestore) : utilisé par la boutique (panier, fiche produit, bandeau) et l'admin.
import { addDaysISO, todayISO, parseISODate } from "./catalog.js";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const MOTIF_MAX = 120;

/** Périodes valides, triées par date de début. */
export function normalizeConges(raw) {
  const list = Array.isArray(raw?.periodes) ? raw.periodes : [];
  return list
    .filter((p) => ISO.test(p?.debut || "") && ISO.test(p?.fin || "") && p.debut <= p.fin)
    .map((p, i) => ({
      id: String(p.id || `${p.debut}_${i}`),
      debut: p.debut,
      fin: p.fin,
      motif: String(p.motif || "").trim().slice(0, MOTIF_MAX),
      bloquerCommandes: p.bloquerCommandes !== false
    }))
    .sort((a, b) => a.debut.localeCompare(b.debut) || a.fin.localeCompare(b.fin));
}

/** Période de fermeture qui couvre la date `iso` (ou null). */
export const closureOn = (iso, periodes) => (iso ? (periodes || []).find((p) => p.debut <= iso && iso <= p.fin) || null : null);

/** Première date ≥ `iso` hors congés (les périodes qui se suivent ou se chevauchent sont enjambées). */
export function nextOpenISO(iso, periodes) {
  let d = iso;
  for (let guard = 0; guard < 50; guard++) {
    const p = closureOn(d, periodes);
    if (!p) return d;
    d = addDaysISO(p.fin, 1);
  }
  return d;
}

/** Période en cours qui bloque la prise de commande aujourd'hui (ou null). */
export const orderBlock = (periodes, today = todayISO()) =>
  (periodes || []).find((p) => p.bloquerCommandes && p.debut <= today && today <= p.fin) || null;

/** Périodes en cours ou à venir dans les `jours` prochains (bandeau de la boutique). */
export const upcomingClosures = (periodes, jours = 45, today = todayISO()) => {
  const horizon = addDaysISO(today, jours);
  return (periodes || []).filter((p) => p.fin >= today && p.debut <= horizon);
};

const day = (iso, year = false) => parseISODate(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "long", ...(year ? { year: "numeric" } : {}) });

/** « du 24 décembre au 2 janvier 2027 », « le 15 août 2026 ». */
export function periodLabel(p) {
  if (p.debut === p.fin) return `le ${day(p.debut, true)}`;
  const sameYear = p.debut.slice(0, 4) === p.fin.slice(0, 4);
  return `du ${day(p.debut, !sameYear)} au ${day(p.fin, true)}`;
}

/** Nombre de jours d'une période (bornes incluses). */
export const periodDays = (p) => Math.round((parseISODate(p.fin) - parseISODate(p.debut)) / 86400000) + 1;

/** Message pour un retrait demandé pendant une fermeture. */
export const closureMessage = (p, periodes) =>
  `La maison est fermée ${periodLabel(p)}${p.motif ? ` (${p.motif})` : ""} : pas de retrait possible. Prochaine date possible : ${day(nextOpenISO(p.debut, periodes), true)}.`;
