// Récap du soir : décision d'envoi (heure de Paris + anti-doublon) et contenu (fonctions pures, testées).
import { parisDateISO, zonedParts, addDays, parseTime } from "./dates.js";
import { normalizeStatus, isOpenStatus, OPEN_STATUSES, shortId, articleDate, articleTime, articleLabel } from "./orders.js";
import { computeOrderEvents } from "./schedule.js";

/**
 * Faut-il envoyer le récap maintenant ?
 * - heure de Paris = digestHour (19 h) ; `catchUpHours` (1 par défaut) accepte aussi 20 h en rattrapage
 *   si l'exécution de 19 h a été sautée ou très retardée par GitHub ;
 * - jamais deux fois le même jour (date de Paris), même relancé à la main ;
 * - `force` (lancement manuel) ignore l'heure, pas l'anti-doublon.
 */
export function shouldSendDigest({ now = new Date(), lastSentDate = null, pendingDate = null, hour = 19, catchUpHours = 1, force = false, tz }) {
  const today = parisDateISO(now, tz);
  const h = zonedParts(now, tz).hour;
  if (lastSentDate === today) return { send: false, today, reason: "déjà envoyé aujourd'hui" };
  if (pendingDate === today) return { send: false, today, reason: "envoi déjà tenté aujourd'hui (interrompu) : pas de second envoi" };
  if (!force && (h < hour || h > hour + Math.max(0, catchUpHours))) {
    return { send: false, today, reason: `il est ${h} h à Paris (envoi à ${hour} h)` };
  }
  return { send: true, today, reason: force && h !== hour ? "envoi forcé" : "c'est l'heure" };
}

/**
 * Données du récap.
 * @param openOrders     commandes ouvertes (En attente → Retrait partiel)
 * @param newTodayCount  commandes créées aujourd'hui (heure de Paris)
 */
export function buildDigest({ openOrders, newTodayCount, productsById, cfg, today }) {
  const tomorrow = addDays(today, 1);
  const upcomingDays = Math.max(2, Number(cfg.digestUpcomingDays) || 7);
  const last = addDays(today, upcomingDays);
  const orders = openOrders.filter((o) => isOpenStatus(o.statut));

  const byStatus = {};
  for (const s of OPEN_STATUSES) {
    const n = orders.filter((o) => normalizeStatus(o.statut) === s).length;
    if (n) byStatus[s] = n;
  }

  // Retraits : un élément par (commande, date), articles pas encore remis
  const pickups = [];
  for (const o of orders) {
    const byDate = new Map();
    for (const a of o.articles || []) {
      if (a.remis) continue;
      const d = articleDate(a, o);
      if (!d) continue;
      if (!byDate.has(d)) byDate.set(d, []);
      byDate.get(d).push(a);
    }
    for (const [date, arts] of byDate) {
      const t = parseTime(arts.map((a) => articleTime(a, o)).find(Boolean));
      pickups.push({
        num: shortId(o.id), contact: o.userEmail || "", status: normalizeStatus(o.statut),
        date, time: t?.label || null,
        items: arts.map((a) => `${Number(a.quantity) || 1} × ${articleLabel(a)}`)
      });
    }
  }
  pickups.sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")) || a.num.localeCompare(b.num));
  const tomorrowPickups = pickups.filter((x) => x.date === tomorrow);
  const weekPickups = pickups.filter((x) => x.date > tomorrow && x.date <= last);

  // Tâches de demain : même calcul que le .ics (courseLeadDays / prepLeadDays), date « théorique » = demain
  const courses = [];
  const fourneaux = [];
  for (const o of orders) {
    for (const e of computeOrderEvents(o, productsById, cfg, today)) {
      if (e.rawDate !== tomorrow) continue;
      const num = shortId(o.id);
      if (e.kind === "courses") courses.push(`Courses pour #${num} (retrait le ${e.pickup.slice(8, 10)}/${e.pickup.slice(5, 7)})`);
      if (e.kind === "fourneaux") fourneaux.push(`${e.articles.map((a) => `${Number(a.quantity) || 1} × ${articleLabel(a)}`).join(", ")} — #${num}, retrait le ${e.pickup.slice(8, 10)}/${e.pickup.slice(5, 7)}`);
    }
  }

  return {
    today, tomorrow, upcomingDays,
    newToday: newTodayCount,
    openCount: orders.length,
    byStatus,
    tomorrowPickups, weekPickups,
    tasksTomorrow: { courses, fourneaux }
  };
}
