// Calcul des événements d'agenda d'une commande : COURSES, FOURNEAUX, RETRAIT (fonctions pures, testées).
import { addDays, maxISO, minISO, formatShortFR, formatLongFR, parseTime } from "./dates.js";
import { articleDate, articleTime, articleLabel, formatPrice, shortId } from "./orders.js";

/** Entier >= 0 valide, sinon la valeur par défaut. */
export function leadDays(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 60 ? n : fallback;
}

/**
 * Temps de préparation d'un article (= délai « fourneaux ») : champ prepLeadDays de la pâtisserie
 * (Firestore, valeur actuelle), sinon celui enregistré sur l'article à la commande (pâtisserie supprimée
 * entre-temps), sinon défaut. C'est le même délai que la boutique impose au client (js/catalog.js).
 */
export const prepLeadFor = (article, productsById, cfg) => {
  const fallback = leadDays(cfg.defaultPrepLeadDays, 1);
  return leadDays(productsById?.[article.id]?.prepLeadDays, leadDays(article?.prepLeadDays, fallback));
};

/**
 * Date d'une tâche préparatoire : retrait − délai, jamais dans le passé (au plus tôt aujourd'hui),
 * et jamais après le retrait.
 */
export function taskDate(pickupISO, lead, todayISO) {
  const raw = addDays(pickupISO, -lead);
  const date = minISO(maxISO(raw, todayISO), pickupISO);
  return { raw, date, clamped: date !== raw };
}

const qtyLabel = (a) => `${Number(a.quantity) || 1} × ${articleLabel(a)}`;

/**
 * Événements d'agenda d'une commande.
 * - un groupe par date de retrait (une commande peut avoir plusieurs dates : précommandes) ;
 * - par groupe : 1 COURSES, 1 FOURNEAUX par délai distinct (regroupés s'ils tombent le même jour), 1 RETRAIT ;
 * - UID stables : `<id>-courses`, `<id>-fourneaux-j1`, `<id>-retrait` (suffixe -2, -3… pour les dates suivantes).
 * Les articles déjà remis au client sont ignorés.
 */
export function computeOrderEvents(order, productsById, cfg, todayISO) {
  const courseLead = leadDays(cfg.courseLeadDays, 3);
  const num = shortId(order.id);
  const contact = order.userEmail || "";
  const groups = new Map();
  for (const a of order.articles || []) {
    if (a.remis) continue;
    const d = articleDate(a, order);
    if (!d) continue;
    if (!groups.has(d)) groups.set(d, []);
    groups.get(d).push(a);
  }
  const dates = [...groups.keys()].sort();
  const multi = dates.length > 1;
  const events = [];

  dates.forEach((pickup, i) => {
    const arts = groups.get(pickup);
    const sfx = i === 0 ? "" : `-${i + 1}`;
    const recap = arts.map(qtyLabel);
    const when = formatShortFR(pickup);

    // ----- COURSES : au plus tard la veille du premier passage aux fourneaux -----
    // (bûche à 4 jours de préparation et courseLeadDays = 3 : courses à J-5, pas après la mise en route)
    const maxPrep = Math.max(...arts.map((a) => prepLeadFor(a, productsById, cfg)));
    const c = taskDate(pickup, Math.max(courseLead, maxPrep + 1), todayISO);
    const ingredients = arts
      .map((a) => ({ a, compo: String(productsById?.[a.id]?.composition || "").trim() }))
      .filter((x) => x.compo);
    events.push({
      kind: "courses",
      uid: `${order.id}${sfx}-courses`,
      date: c.date, rawDate: c.raw, clamped: c.clamped, pickup,
      title: `Courses – commande #${num} (retrait le ${when})`,
      lines: [
        `Courses pour la commande #${num}, retrait le ${formatLongFR(pickup)}.`,
        c.clamped ? `(Délai de ${Math.max(courseLead, maxPrep + 1)} j déjà dépassé : à faire dès que possible.)` : "",
        "",
        "Gâteaux commandés :", ...recap.map((r) => `• ${r}`),
        ...(ingredients.length
          ? ["", "Ingrédients (composition) :", ...ingredients.map((x) => `• ${articleLabel(x.a)} : ${x.compo}`)]
          : [])
      ].filter((l, k, arr) => l !== "" || (k > 0 && arr[k - 1] !== ""))
    });

    // ----- FOURNEAUX : un événement par délai distinct, fusionnés s'ils tombent le même jour -----
    const byLead = new Map();
    for (const a of arts) {
      const lead = prepLeadFor(a, productsById, cfg);
      if (!byLead.has(lead)) byLead.set(lead, []);
      byLead.get(lead).push(a);
    }
    const byDate = new Map();
    for (const [lead, list] of [...byLead.entries()].sort((x, y) => y[0] - x[0])) {
      const t = taskDate(pickup, lead, todayISO);
      if (!byDate.has(t.date)) byDate.set(t.date, { ...t, leads: [], articles: [] });
      const g = byDate.get(t.date);
      g.leads.push(lead);
      g.articles.push(...list);
      g.clamped = g.clamped || t.clamped;
      g.raw = g.raw < t.raw ? g.raw : t.raw;
    }
    for (const [date, g] of [...byDate.entries()].sort()) {
      const lead = Math.max(...g.leads);
      const names = g.articles.map(qtyLabel);
      events.push({
        kind: "fourneaux",
        uid: `${order.id}${sfx}-fourneaux-j${lead}`,
        date, rawDate: g.raw, clamped: g.clamped, pickup, leads: g.leads.slice().sort((x, y) => x - y),
        title: `Fourneaux – ${g.articles.length === 1 ? articleLabel(g.articles[0]) : `${g.articles.length} gâteaux`} (#${num}, retrait le ${when})`,
        lines: [
          `À préparer pour la commande #${num}, retrait le ${formatLongFR(pickup)} :`,
          ...names.map((n) => `• ${n}`),
          g.clamped ? "(Délai de préparation déjà entamé : à lancer dès que possible.)" : ""
        ].filter(Boolean),
        articles: g.articles
      });
    }

    // ----- RETRAIT (jour J) -----
    const time = parseTime(arts.map((a) => articleTime(a, order)).find(Boolean));
    events.push({
      kind: "retrait",
      uid: `${order.id}${sfx}-retrait`,
      date: pickup, rawDate: pickup, clamped: false, pickup, time,
      title: `Retrait – ${contact || "client"} (#${num})`,
      lines: [
        `Retrait de la commande #${num}${multi ? ` (partie ${i + 1}/${dates.length})` : ""}.`,
        "",
        ...recap.map((r) => `• ${r}`),
        "",
        `Contact : ${contact || "non renseigné"}`,
        `Total de la commande : ${formatPrice(order.total)}${order.remise?.montant ? ` (remise fidélité −${formatPrice(order.remise.montant)})` : ""}`,
        order.notes ? `Note du client : ${order.notes}` : ""
      ].filter((l, k, arr) => l !== "" || (k > 0 && arr[k - 1] !== ""))
    });
  });

  return events;
}

/** Version minimale à stocker sur la commande (pas de donnée personnelle) pour annuler / mettre à jour. */
export const storedEvents = (events) => events.map((e) => ({ uid: e.uid, kind: e.kind, date: e.date, time: e.time?.label || null }));
