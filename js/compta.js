// Comptabilité (onglet admin « Comptabilité ») : ventes au global, par semaine, mois ou année,
// en chiffre d'affaires ou « sans le coût de revient » (marge brute = CA − prix de revient).
// Calculs purs, sans dépendance au navigateur (testés sous Node : scripts/tests/compta.test.js).
//
// Règles :
// - une commande compte si elle n'est ni refusée ni annulée (isOrderVoid) ; les commandes
//   « En attente » ne comptent que si on le demande (option « Inclure les commandes en attente ») ;
// - le montant retenu est le total réellement facturé (remise fidélité, « Modifier le prix » et
//   modifications compris), réparti entre les articles au prorata de leur prix × quantité ;
// - le coût d'un article = prix de revient de la pâtisserie EN VIGUEUR à la date de la vente
//   (historique de la collection privée `couts`) × quantité. Vente antérieure au premier relevé :
//   on prend le premier relevé (coût « estimé »). Pâtisserie sans aucun relevé : coût inconnu,
//   la vente est signalée (« dont X € sans prix de revient ») et compte pour 0 dans le coût ;
// - date d'une vente : date de retrait de l'article (par défaut) ou date de la commande.
import { normalizeOrderStatut, isOrderVoid, toISODate, parseISODate, MOIS } from "./catalog.js";
import { sortHistory } from "./costs.js";

export const GRANULARITES = [
  { id: "global", label: "Global" },
  { id: "semaine", label: "Par semaine" },
  { id: "mois", label: "Par mois" },
  { id: "annee", label: "Par année" }
];
export const MONTANTS = [
  { id: "ca", label: "Chiffre d'affaires" },
  { id: "marge", label: "Sans le coût de revient" }
];
export const DATES_REF = [
  { id: "retrait", label: "Date de retrait" },
  { id: "commande", label: "Date de commande" }
];

const round2 = (n) => Math.round(Number(n) * 100) / 100;
const createdMillis = (o) => o?.createdAt?.toMillis?.() ?? (typeof o?.createdAt === "number" ? o.createdAt : null);
const isISO = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));

/** Prix de revient en vigueur à une date : { valeur, estime } ou null si aucun relevé. */
export function costAt(historique, iso) {
  const h = sortHistory(historique);
  if (!h.length) return null;
  let v = null;
  for (const e of h) { if (e.date <= iso) v = e.valeur; else break; }
  return v == null ? { valeur: h[0].valeur, estime: true } : { valeur: v, estime: false };
}

/** La commande entre-t-elle dans les ventes ? */
export function orderCounts(o, { inclureEnAttente = false } = {}) {
  if (isOrderVoid(o)) return false;
  if (normalizeOrderStatut(o.statut) === "En attente") return inclureEnAttente;
  return true;
}

/**
 * Lignes de vente, une par article : { orderId, date, id, nom, parfum, quantity, brut, montant, cout, coutConnu, coutEstime }.
 * `couts` = { [idPâtisserie]: { historique } } ; `today` sert aux commandes sans date (écriture en cours).
 */
export function saleLines(orders, couts = {}, { dateRef = "retrait", inclureEnAttente = false, today = toISODate(new Date()) } = {}) {
  const out = [];
  for (const o of orders || []) {
    if (!orderCounts(o, { inclureEnAttente })) continue;
    const arts = (Array.isArray(o.articles) ? o.articles : []).filter((a) => Number(a?.quantity) > 0);
    if (!arts.length) continue;
    const brutTotal = arts.reduce((s, a) => s + (Number(a.prix) || 0) * Number(a.quantity), 0);
    const total = Number(o.total);
    const factor = brutTotal > 0 && Number.isFinite(total) ? total / brutTotal : 1;
    const ms = createdMillis(o);
    const dateCommande = ms ? toISODate(new Date(ms)) : today;
    // Total facturé sans prix d'article (cas limite) : tout sur le premier article
    const forceFirst = !(brutTotal > 0) && Number.isFinite(total) && total > 0;
    arts.forEach((a, i) => {
      const quantity = Number(a.quantity);
      const brut = (Number(a.prix) || 0) * quantity;
      const montant = forceFirst ? (i === 0 ? total : 0) : brut * factor;
      const date = dateRef === "commande" ? dateCommande : (isISO(a.dateRetrait) ? a.dateRetrait : isISO(o.dateRetrait) ? o.dateRetrait : dateCommande);
      const c = a.id ? costAt(couts[a.id]?.historique, date) : null;
      out.push({
        orderId: o.id,
        date,
        id: a.id || "",
        nom: a.nom || "Article",
        parfum: a.parfum || "",
        quantity,
        brut,
        montant,
        cout: c ? c.valeur * quantity : 0,
        coutConnu: Boolean(c),
        coutEstime: Boolean(c?.estime)
      });
    });
  }
  return out;
}

// ---------- Périodes ----------
/** Lundi de la semaine d'une date (AAAA-MM-JJ). */
export function mondayOf(iso) {
  const d = parseISODate(iso);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return toISODate(d);
}

/** Semaine ISO 8601 : { annee, semaine } (la semaine 1 contient le premier jeudi de l'année). */
export function isoWeek(iso) {
  const d = parseISODate(iso);
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7)); // jeudi de la même semaine
  const annee = d.getFullYear();
  const jan4 = new Date(annee, 0, 4);
  const semaine = 1 + Math.round(((d - jan4) / 86400000 - 3 + ((jan4.getDay() + 6) % 7)) / 7);
  return { annee, semaine };
}

const shortDay = (iso) => parseISODate(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });

/** Période d'une date : { key, debut (AAAA-MM-JJ), label, court }. */
export function periodOf(iso, gran) {
  if (gran === "annee") {
    const y = iso.slice(0, 4);
    return { key: y, debut: `${y}-01-01`, label: y, court: y };
  }
  if (gran === "mois") {
    const [y, m] = iso.split("-");
    const nom = MOIS[Number(m) - 1];
    const Nom = nom.charAt(0).toUpperCase() + nom.slice(1);
    const abr = nom.length > 4 ? `${Nom.slice(0, nom.startsWith("juil") ? 4 : 3)}.` : Nom;
    return { key: `${y}-${m}`, debut: `${y}-${m}-01`, label: `${Nom} ${y}`, court: `${abr} ${y.slice(2)}` };
  }
  if (gran === "semaine") {
    const lundi = mondayOf(iso);
    const dim = parseISODate(lundi);
    dim.setDate(dim.getDate() + 6);
    const { annee, semaine } = isoWeek(lundi);
    const s = String(semaine).padStart(2, "0");
    return {
      key: `${annee}-S${s}`,
      debut: lundi,
      label: `Semaine ${semaine} ${annee} · du ${shortDay(lundi)} au ${shortDay(toISODate(dim))}`,
      court: `S${s}`
    };
  }
  return { key: "total", debut: "", label: "Total", court: "Total" };
}

/** Période suivante (pour combler les trous du graphique). */
function nextStart(debut, gran) {
  const d = parseISODate(debut);
  if (gran === "semaine") d.setDate(d.getDate() + 7);
  else if (gran === "mois") d.setMonth(d.getMonth() + 1);
  else d.setFullYear(d.getFullYear() + 1);
  return toISODate(d);
}

function emptyBucket(p) {
  return { ...p, ca: 0, cout: 0, caSansCout: 0, caCoutEstime: 0, commandes: new Set(), articles: 0 };
}

function finish(b) {
  const ca = round2(b.ca);
  const cout = round2(b.cout);
  const marge = round2(ca - cout);
  return {
    key: b.key, debut: b.debut, label: b.label, court: b.court,
    ca, cout, marge,
    margePct: ca > 0 ? (marge / ca) * 100 : null,
    caSansCout: round2(b.caSansCout),
    caCoutEstime: round2(b.caCoutEstime),
    nbCommandes: b.commandes.size,
    nbArticles: b.articles,
    panierMoyen: b.commandes.size ? round2(ca / b.commandes.size) : 0
  };
}

function add(b, l) {
  b.ca += l.montant;
  b.cout += l.cout;
  if (!l.coutConnu) b.caSansCout += l.montant;
  else if (l.coutEstime) b.caCoutEstime += l.montant;
  b.commandes.add(l.orderId);
  b.articles += l.quantity;
}

/** Totaux d'un ensemble de lignes. */
export function totals(lines) {
  const b = emptyBucket(periodOf("", "global"));
  for (const l of lines) add(b, l);
  return finish(b);
}

/**
 * Ventes regroupées par période, de la plus ancienne à la plus récente.
 * `fill` : ajoute les périodes sans vente entre la première et la dernière (graphique continu).
 */
export function byPeriod(lines, gran, { fill = false } = {}) {
  if (gran === "global") return [totals(lines)];
  const map = new Map();
  for (const l of lines) {
    const p = periodOf(l.date, gran);
    if (!map.has(p.key)) map.set(p.key, emptyBucket(p));
    add(map.get(p.key), l);
  }
  let list = [...map.values()].sort((a, b) => a.debut.localeCompare(b.debut));
  if (fill && list.length > 1) {
    const filled = [];
    let d = list[0].debut;
    const last = list.at(-1).debut;
    for (let guard = 0; d <= last && guard < 5000; guard++) {
      const p = periodOf(d, gran);
      filled.push(map.get(p.key) || emptyBucket(p));
      d = nextStart(p.debut, gran);
    }
    list = filled;
  }
  return list.map(finish);
}

/** Ventes par pâtisserie (et parfum confondu), de la plus vendue (en CA) à la moins vendue. */
export function byProduct(lines) {
  const map = new Map();
  for (const l of lines) {
    const k = l.id || `nom:${l.nom}`;
    if (!map.has(k)) map.set(k, { ...emptyBucket({ key: k, debut: "", label: l.nom, court: l.nom }), id: l.id });
    add(map.get(k), l);
  }
  return [...map.values()].map((b) => ({ ...finish(b), id: b.id })).sort((a, b) => b.ca - a.ca);
}

/** Années présentes dans les lignes (la plus récente d'abord). */
export const yearsOf = (lines) => [...new Set(lines.map((l) => l.date.slice(0, 4)))].sort().reverse();

/** Filtre les lignes sur une année ("" = toutes). */
export const inYear = (lines, annee) => (annee ? lines.filter((l) => l.date.startsWith(`${annee}-`)) : lines);

// ---------- Export CSV (Excel français : « ; » et virgule décimale) ----------
const csvNum = (n) => (n == null || !Number.isFinite(n) ? "" : n.toFixed(2).replace(".", ","));
const csvCell = (v) => (/[";\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

export function toCSV(rows) {
  const head = ["Période", "Commandes", "Articles", "Chiffre d'affaires (€)", "Coût de revient (€)", "Sans le coût de revient (€)", "Marge (%)", "Dont CA sans prix de revient (€)"];
  const body = rows.map((r) => [r.label, r.nbCommandes, r.nbArticles, csvNum(r.ca), csvNum(r.cout), csvNum(r.marge), csvNum(r.margePct), csvNum(r.caSansCout)]);
  return "﻿" + [head, ...body].map((r) => r.map(csvCell).join(";")).join("\r\n");
}

// ---------- Graphique en barres (SVG, sans dépendance) ----------
/**
 * bars : [{ label, court, v }] ; fmt : formatage des valeurs (infobulles), fmtAxis : graduations. Les valeurs négatives
 * (marge négative) sont dessinées sous l'axe, en rouge.
 */
export function barChartSVG(bars, { fmt = String, fmtAxis = fmt, label = "Ventes", esc = (s) => s } = {}) {
  if (!bars.length) return "";
  const W = 720, H = 280, m = { l: 74, r: 16, t: 20, b: 40 };
  const vals = bars.map((b) => b.v);
  const vMax = Math.max(0, ...vals), vMin = Math.min(0, ...vals);
  const step = niceStep((vMax - vMin) / 4 || 1);
  const yMax = Math.ceil(vMax / step) * step || step;
  const yMin = Math.floor(vMin / step) * step;
  const Y = (v) => m.t + ((yMax - v) / (yMax - yMin)) * (H - m.t - m.b);
  const slot = (W - m.l - m.r) / bars.length;
  const bw = Math.max(2, Math.min(48, slot * 0.7));
  const f = (n) => n.toFixed(1);
  const ticks = [];
  for (let v = yMin; v <= yMax + step / 2; v += step) ticks.push(Number(v.toFixed(6)));
  const grid = ticks.map((v) => `
    <line x1="${m.l}" x2="${W - m.r}" y1="${f(Y(v))}" y2="${f(Y(v))}" stroke="#2C2A29" stroke-opacity="${v === 0 ? 0.35 : 0.1}" />
    <text x="${m.l - 8}" y="${f(Y(v) + 4)}" text-anchor="end">${esc(fmtAxis(v))}</text>`).join("");
  const every = Math.ceil(bars.length / 12); // au plus ~12 étiquettes sous l'axe
  const rects = bars.map((b, i) => {
    const x = m.l + slot * i + (slot - bw) / 2;
    const y0 = Y(Math.max(0, b.v)), y1 = Y(Math.min(0, b.v));
    const h = Math.max(b.v === 0 ? 0 : 1, y1 - y0);
    const lbl = i % every === 0
      ? `<text x="${f(x + bw / 2)}" y="${H - m.b + 18}" text-anchor="middle">${esc(b.court)}</text>` : "";
    return `<rect x="${f(x)}" y="${f(y0)}" width="${f(bw)}" height="${f(h)}" fill="${b.v < 0 ? "#B91C1C" : "#2C2A29"}" fill-opacity="${i === bars.length - 1 ? 1 : 0.8}"><title>${esc(b.label)} — ${esc(fmt(b.v))}</title></rect>${lbl}`;
  }).join("");
  return `<svg viewBox="0 0 ${W} ${H}" class="w-full h-auto" role="img" aria-label="${esc(label)}" font-family="Montserrat, sans-serif" font-size="11" fill="#7F7973">
    ${grid}
    ${rects}
  </svg>`;
}

function niceStep(raw) {
  const mag = 10 ** Math.floor(Math.log10(raw));
  const r = raw / mag;
  return (r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * mag;
}
