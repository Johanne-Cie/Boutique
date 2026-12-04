// Récap du soir pour l'admin (même à 0 commande : il sert de témoin que le système tourne).
// Lancé à 17:00 et 18:00 UTC par .github/workflows/digest.yml ; n'envoie qu'à 19 h, heure de Paris,
// et une seule fois par jour (meta/dailyDigest.lastSentDate).
import { pathToFileURL } from "node:url";
import {
  DRY_RUN, loadConfig, initFirestore, sendMail as realSendMail, adminEmail, requireEnv, log, warn, safeError, writeReport
} from "./lib/runtime.js";
import { OPEN_STATUSES } from "./lib/orders.js";
import { startOfZonedDay } from "./lib/dates.js";
import { shouldSendDigest, buildDigest } from "./lib/digest.js";
import { digestEmail } from "./templates.js";

/**
 * Une exécution. `ctx` permet aux tests d'injecter une base, une horloge et un envoi factices.
 * @returns {Promise<{ sent: boolean, reason: string }>}
 */
export async function runDigest(ctx) {
  const { db, FieldValue, Timestamp, cfg, ADMIN, dryRun: DRY_RUN = false, force: FORCE = false, now = new Date() } = ctx;
  const sendMail = ctx.sendMail || realSendMail;
  const metaRef = db.collection("meta").doc("dailyDigest");
  const meta = (await metaRef.get()).data() || {};

  const decision = shouldSendDigest({
    now, lastSentDate: DRY_RUN ? null : meta.lastSentDate, pendingDate: DRY_RUN ? null : meta.pendingDate,
    hour: Number(cfg.digestHour) || 19, catchUpHours: Number(cfg.digestCatchUpHours ?? 1), force: FORCE || DRY_RUN, tz: cfg.timeZone
  });
  if (!decision.send) { log(`Récap non envoyé : ${decision.reason}.`); return { sent: false, reason: decision.reason }; }
  const today = decision.today;

  // Réservation de la journée AVANT l'envoi (transaction) : deux exécutions ne peuvent pas envoyer le même jour
  if (!DRY_RUN) {
    const claimed = await db.runTransaction(async (tx) => {
      const d = (await tx.get(metaRef)).data() || {};
      if (d.lastSentDate === today || d.pendingDate === today) return false;
      tx.set(metaRef, { pendingDate: today, pendingAt: FieldValue.serverTimestamp() }, { merge: true });
      return true;
    });
    if (!claimed) { log("Récap déjà envoyé (ou en cours) aujourd'hui."); return { sent: false, reason: "déjà envoyé" }; }
  }

  try {
    const orders = db.collection("commandes");
    const [open, todays, prods] = await Promise.all([
      orders.where("statut", "in", [...OPEN_STATUSES, "Confirmée"]).get(),
      orders.where("createdAt", ">=", Timestamp.fromDate(startOfZonedDay(today, cfg.timeZone))).get(),
      db.collection("patisseries").get()
    ]);
    const data = buildDigest({
      openOrders: open.docs.map((d) => ({ id: d.id, ...d.data() })),
      newTodayCount: todays.size,
      productsById: Object.fromEntries(prods.docs.map((d) => [d.id, d.data()])),
      cfg, today
    });
    await sendMail({ ...digestEmail(data, cfg), to: ADMIN }, cfg);
    if (!DRY_RUN) await metaRef.set({ lastSentDate: today, lastSentAt: FieldValue.serverTimestamp(), pendingDate: FieldValue.delete() }, { merge: true });
    log(`Récap ${DRY_RUN ? "simulé" : "envoyé"} : ${data.openCount} commande(s) en cours, ${data.tomorrowPickups.length} retrait(s) demain.`);
    return { sent: true, reason: decision.reason, data };
  } catch (e) {
    // Rien n'est parti (ou échec certain) : on libère la journée pour permettre le rattrapage
    if (!DRY_RUN) await metaRef.set({ pendingDate: FieldValue.delete() }, { merge: true }).catch(() => {});
    throw e;
  }
}

// ---------- Lancement en ligne de commande (GitHub Actions) ----------
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const errors = [];
  (async () => {
    const cfg = loadConfig();
    if (!DRY_RUN) requireEnv(["GMAIL_USER", "GMAIL_APP_PASSWORD"]);
    const ADMIN = adminEmail();
    const fs = await initFirestore();
    await runDigest({ ...fs, cfg, ADMIN, dryRun: DRY_RUN, force: /^(1|true|yes|oui)$/i.test(process.env.FORCE_DIGEST || "") });
  })()
    .catch((e) => {
      errors.push({ code: e.code || "FATAL", message: safeError(e) });
      warn(`Erreur : ${safeError(e)}`);
    })
    .finally(() => {
      writeReport("daily-digest", errors);
      if (errors.length) process.exitCode = 1;
    });
}
