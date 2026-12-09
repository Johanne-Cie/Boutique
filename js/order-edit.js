// Modification d'une commande par l'atelier (quantités, dates, articles retirés ou ajoutés).
// Calcul pur, sans Firestore : admin.js construit le brouillon, appelle buildOrderUpdate() puis enregistre.
// Exemple : 2 fournées de cookies acceptées, plus assez de beurre → quantité 1, motif « plus de beurre ».
import { articleLabel, normalizeOrderStatut } from "./catalog.js";
import { rewardAmount } from "./loyalty.js";

export const MAX_QTY = 99;
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const fmtEUR = (v) => (Number(v) || 0).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
const fmtDay = (iso) => {
  if (!iso) return "sans date";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
};

/** Brouillon d'édition : une ligne par article d'origine (index conservé) ; `quantity` 0 = article retiré. */
export function draftFromOrder(o) {
  return {
    id: o.id,
    // Empreinte des articles à l'ouverture : si la commande change entre-temps (retrait, autre onglet), on le détecte
    empreinte: JSON.stringify(o.articles || []),
    lignes: (o.articles || []).map((a, i) => ({
      orig: i,
      quantity: Number(a.quantity) || 1,
      prix: Number(a.prix) || 0,
      dateRetrait: a.dateRetrait || o.dateRetrait || ""
    })),
    ajouts: [],          // { id, nom, parfum, prix, quantity, dateRetrait, prepLeadDays, precommande }
    motif: "",
    garderRemise: true   // la remise fidélité (en %) est recalculée sur le nouveau sous-total
  };
}

const cleanQty = (q) => Math.max(0, Math.min(MAX_QTY, Math.floor(Number(q) || 0)));

/** Articles après modification, dans l'ordre : articles d'origine conservés, puis ajouts. */
export function editedArticles(o, d) {
  const kept = [];
  for (const l of d.lignes) {
    const a = o.articles?.[l.orig];
    const q = cleanQty(l.quantity);
    if (!a || q === 0) continue;
    const next = { ...a, quantity: q, prix: round2(l.prix) };
    if (l.dateRetrait) next.dateRetrait = l.dateRetrait;
    kept.push(next);
  }
  for (const x of d.ajouts) {
    const q = cleanQty(x.quantity);
    if (!q) continue;
    kept.push({
      id: x.id, nom: x.nom, prix: round2(x.prix), quantity: q, dateRetrait: x.dateRetrait,
      ...(x.prepLeadDays ? { prepLeadDays: x.prepLeadDays } : {}),
      ...(x.parfum ? { parfum: x.parfum } : {}),
      ...(x.precommande ? { precommande: true } : {}),
      ajouteParAtelier: true
    });
  }
  return kept;
}

/** Montants recalculés : sous-total, remise fidélité (même % que choisi par le client) et total. */
export function editedTotals(o, d, articles = editedArticles(o, d)) {
  const sousTotal = round2(articles.reduce((s, a) => s + (Number(a.prix) || 0) * (Number(a.quantity) || 0), 0));
  const remiseActive = Boolean(o.remise?.pct) && d.garderRemise;
  const montant = remiseActive ? rewardAmount(sousTotal, { remisePct: o.remise.pct }) : 0;
  return { sousTotal, montantRemise: montant, total: round2(Math.max(0, sousTotal - montant)), remiseActive };
}

/** Changements lisibles (gardés dans l'historique de la commande et montrés au client). */
export function describeChanges(o, d) {
  const out = [];
  for (const l of d.lignes) {
    const a = o.articles?.[l.orig];
    if (!a) continue;
    const label = articleLabel(a);
    const q = cleanQty(l.quantity), q0 = Number(a.quantity) || 1;
    if (q === 0) { out.push(`${label} : retiré de la commande (${q0} prévu${q0 > 1 ? "s" : ""})`); continue; }
    if (q !== q0) out.push(`${label} : quantité ${q0} → ${q}`);
    if (round2(l.prix) !== round2(a.prix)) out.push(`${label} : prix unitaire ${fmtEUR(a.prix)} → ${fmtEUR(l.prix)}`);
    const d0 = a.dateRetrait || o.dateRetrait || "";
    if (l.dateRetrait && l.dateRetrait !== d0) out.push(`${label} : retrait le ${fmtDay(l.dateRetrait)} (au lieu du ${fmtDay(d0)})`);
  }
  for (const x of d.ajouts) {
    const q = cleanQty(x.quantity);
    if (q) out.push(`Ajout : ${q} × ${articleLabel(x)} (${fmtEUR(x.prix)} pièce), retrait le ${fmtDay(x.dateRetrait)}`);
  }
  return out;
}

/** Erreur bloquante ("" si le brouillon peut être enregistré). */
export function validateDraft(o, d) {
  const arts = editedArticles(o, d);
  if (!arts.length) return "La commande doit garder au moins un article. Pour tout annuler, refusez ou annulez la commande.";
  for (const l of d.lignes) {
    if (cleanQty(l.quantity) && !(Number(l.prix) >= 0)) return "Prix unitaire invalide.";
    if (cleanQty(l.quantity) && !/^\d{4}-\d{2}-\d{2}$/.test(l.dateRetrait || "")) return "Chaque article conservé doit avoir une date de retrait.";
  }
  for (const x of d.ajouts) {
    if (!cleanQty(x.quantity)) continue;
    if (!x.id) return "Choisissez la pâtisserie à ajouter.";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(x.dateRetrait || "")) return `Date de retrait manquante pour « ${articleLabel(x)} ».`;
    if (!(Number(x.prix) >= 0)) return `Prix invalide pour « ${articleLabel(x)} ».`;
  }
  return "";
}

/** Statut cohérent avec les articles déjà remis (un article ajouté rouvre une commande « Retirée »). */
function statutAfter(o, articles) {
  const s = normalizeOrderStatut(o.statut);
  if (!["Retrait partiel", "Retirée"].includes(s)) return null;
  const n = articles.filter((a) => a.remis).length;
  const next = n === articles.length ? "Retirée" : n > 0 ? "Retrait partiel" : "Prête";
  return next === s ? null : next;
}

/**
 * Mise à jour Firestore (sans horodatage serveur : admin.js ajoute les champs `…Le`).
 * Retourne { upd, changes, totals } ou { error }. `upd` est null s'il n'y a rien à enregistrer.
 * - articles, sousTotal, total, dateRetrait, datesRetrait recalculés ;
 * - remise fidélité : même pourcentage appliqué au nouveau sous-total (ou annulée, points rendus) ;
 * - un « Modifier le prix » antérieur est remplacé par le total recalculé (prixAjuste retiré) ;
 * - chaque modification est ajoutée à `modifications` (historique, visible du client).
 */
export function buildOrderUpdate(o, d, nowISO = new Date().toISOString()) {
  const error = validateDraft(o, d);
  if (error) return { error };
  const articles = editedArticles(o, d);
  const totals = editedTotals(o, d, articles);
  const changes = describeChanges(o, d);
  const remiseChange = Boolean(o.remise) && !d.garderRemise;
  if (remiseChange) changes.push(`Remise fidélité annulée (${o.remise.points} pts rendus)`);
  if (!changes.length) return { upd: null, changes, totals };

  const dates = [...new Set(articles.map((a) => a.dateRetrait).filter(Boolean))].sort();
  const ancienTotal = round2(o.total);
  const upd = {
    articles,
    sousTotal: totals.sousTotal,
    total: totals.total,
    dateRetrait: dates[0] || o.dateRetrait || "",
    datesRetrait: dates,
    modifications: [
      ...(Array.isArray(o.modifications) ? o.modifications : []),
      { le: nowISO, changes, motif: String(d.motif || "").trim().slice(0, 300), ancienTotal, nouveauTotal: totals.total }
    ]
  };
  if (o.remise) {
    if (totals.remiseActive) upd.remise = { ...o.remise, montant: totals.montantRemise };
    else { upd.remise = null; upd.remiseAnnulee = o.remise; }
  }
  if (o.prixAjuste) upd.prixAjuste = null;
  const n = articles.filter((a) => a.remis).length;
  upd.retraitPartiel = n > 0 && n < articles.length;
  const st = statutAfter(o, articles);
  if (st) upd.statut = st;
  return { upd, changes, totals };
}
