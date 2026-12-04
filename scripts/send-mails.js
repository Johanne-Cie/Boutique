// E-mails de commande : nouvelle commande (admin + .ics, confirmation client), changements de statut (client),
// annulation / modification de date (admin + .ics). Lancé toutes les 10 min par .github/workflows/mails.yml.
//
// Garantie « jamais deux fois » : chaque e-mail a une clé (ex. client-acceptee). Avant l'envoi, la clé est
// réservée dans une transaction (mailLocks.<clé>) ; après l'envoi elle passe dans mailsSent. Une réservation
// restée orpheline (exécution coupée pendant l'envoi) est considérée comme envoyée : au pire un e-mail manque,
// jamais de doublon.
import { pathToFileURL } from "node:url";
import {
  DRY_RUN, loadConfig, initFirestore, sendMail as realSendMail, adminEmail, requireEnv, log, warn, safeError, writeReport
} from "./lib/runtime.js";
import {
  planNotifications, normalizeStatus, isValidEmail, shortId, OPEN_STATUSES, pickupSignature
} from "./lib/orders.js";
import { computeOrderEvents, storedEvents } from "./lib/schedule.js";
import { buildCalendar, icsAttachment } from "./lib/ics.js";
import { parisDateISO, formatShortFR } from "./lib/dates.js";
import { clientStatusEmail, adminNewOrderEmail, adminIcsUpdateEmail, adminCancelEmail } from "./templates.js";

/**
 * Une exécution complète. `ctx` permet aux tests d'injecter une base et un envoi factices.
 * @returns {Promise<{ errors: Array, sent: number }>}
 */
export async function runMails(ctx) {
  const { db, FieldValue, Timestamp, cfg, ADMIN, dryRun = false, now = new Date() } = ctx;
  const sendMail = ctx.sendMail || realSendMail;
  const errors = [];
  const orders = db.collection("commandes");
  const today = parisDateISO(now, cfg.timeZone);
  const DRY_RUN = dryRun;

  // ---------- Premier lancement : on prend acte de l'existant sans rien envoyer ----------
  const metaRef = db.collection("meta").doc("mailer");
  const meta = await metaRef.get();
  if (!meta.exists && !DRY_RUN) {
    const all = await orders.get();
    let batch = db.batch(), n = 0, marked = 0;
    for (const d of all.docs) {
      const o = { id: d.id, ...d.data() };
      if (o.lastNotifiedStatus) continue;
      batch.update(d.ref, {
        lastNotifiedStatus: normalizeStatus(o.statut),
        lastNotifiedPickupDate: pickupSignature(o),
        lastNotifiedAt: FieldValue.serverTimestamp(),
        mailsBaseline: true
      });
      marked++;
      if (++n === 450) { await batch.commit(); batch = db.batch(); n = 0; }
    }
    if (n) await batch.commit();
    await metaRef.set({ initializedAt: FieldValue.serverTimestamp(), baselineOrders: marked });
    log(`Premier lancement : ${marked} commande(s) existante(s) marquée(s) comme déjà notifiée(s), aucun e-mail envoyé.`);
    return { errors, sent: 0, baseline: marked };
  }
  if (!meta.exists) log("DRY_RUN avant le premier lancement réel : seules les commandes récentes sont simulées.");

  // ---------- Requêtes filtrées (index simples, créés automatiquement par Firestore) ----------
  // A. commandes dont le dernier statut notifié est « en cours » : changements de statut et de date
  // B. commandes récentes : nouvelles commandes (pas encore de lastNotifiedStatus)
  const since = Timestamp.fromMillis(now.getTime() - Math.max(1, Number(cfg.newOrderLookbackDays) || 7) * 86400000);
  const [a, b] = await Promise.all([
    orders.where("lastNotifiedStatus", "in", OPEN_STATUSES).get(),
    orders.where("createdAt", ">=", since).get()
  ]);
  const byId = new Map();
  for (const d of [...a.docs, ...b.docs]) byId.set(d.id, d);
  log(`${byId.size} commande(s) examinée(s).`);

  let products = null;
  const productsById = async () => {
    if (!products) {
      const snap = await db.collection("patisseries").get();
      products = Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]));
    }
    return products;
  };

  let sentCount = 0;
  for (const doc of byId.values()) {
    const order = { id: doc.id, ...doc.data() };
    const num = shortId(order.id);
    const plan = planNotifications(order);
    if (!plan.needsUpdate) continue;
    try {
      const ok = await processOrder(doc.ref, order, plan, { ADMIN, db, FieldValue, today, productsById, cfg, sendMail, dryRun: DRY_RUN, errors });
      sentCount += ok.sent;
      if (ok.done && !DRY_RUN) {
        await doc.ref.update({
          lastNotifiedStatus: plan.status,
          lastNotifiedPickupDate: plan.signature,
          lastNotifiedAt: FieldValue.serverTimestamp()
        });
      }
      if (plan.mails.length) log(`#${num} : ${plan.status}${ok.done ? " → traité" : " → à reprendre au prochain passage"}`);
    } catch (e) {
      errors.push({ code: e.code || "COMMANDE", order: num, message: safeError(e) });
      warn(`#${num} : erreur ${safeError(e)}`);
    }
  }
  log(`Terminé : ${sentCount} e-mail(s) ${DRY_RUN ? "simulé(s)" : "envoyé(s)"}, ${errors.length} erreur(s).`);
  return { errors, sent: sentCount };
}

/** Envoie les e-mails prévus pour une commande, chacun au plus une fois. */
async function processOrder(ref, order, plan, ctx) {
  const { ADMIN, db, FieldValue, today, productsById, cfg, sendMail, dryRun: DRY_RUN, errors } = ctx;
  const num = shortId(order.id);
  let sent = 0;

  for (const mail of plan.mails) {
    // Construction du message (et des champs à enregistrer avec la clé une fois l'envoi réussi)
    const build = async () => {
      if (mail.kind === "client-status") {
        if (!isValidEmail(order.userEmail)) return { skip: "e-mail client invalide ou absent : ignoré" };
        return { msg: { ...clientStatusEmail(order, cfg), to: order.userEmail.trim(), replyTo: ADMIN } };
      }
      if (mail.kind === "admin-new") {
        const events = computeOrderEvents(order, await productsById(), cfg, today);
        const ics = buildCalendar({ method: "PUBLISH", events, sequence: 0 });
        return {
          msg: { ...adminNewOrderEmail(order, events, cfg), to: ADMIN, replyTo: isValidEmail(order.userEmail) ? order.userEmail.trim() : undefined,
            attachments: [icsAttachment(`commande-${order.id}.ics`, ics, "PUBLISH")] },
          save: { icsEvents: storedEvents(events), icsSequence: 0 }
        };
      }
      if (mail.kind === "admin-ics-update") {
        const seq = (Number(order.icsSequence) || 0) + 1;
        const events = computeOrderEvents(order, await productsById(), cfg, today);
        const keep = new Set(events.map((e) => e.uid));
        const removed = (order.icsEvents || []).filter((e) => !keep.has(e.uid)).map((e) => ({ ...e, time: null, title: `commande #${num}` }));
        const attachments = [icsAttachment(`commande-${order.id}.ics`, buildCalendar({ method: "PUBLISH", events, sequence: seq }), "PUBLISH")];
        if (removed.length) attachments.push(icsAttachment(`commande-${order.id}-annulations.ics`, buildCalendar({ method: "CANCEL", events: removed, sequence: seq }), "CANCEL"));
        const previous = String(order.lastNotifiedPickupDate || "").split(",").map((d) => formatShortFR(d.slice(0, 10))).join(", ");
        return {
          msg: { ...adminIcsUpdateEmail(order, events, cfg, { previous, removedCount: removed.length }), to: ADMIN, attachments },
          save: { icsEvents: storedEvents(events), icsSequence: seq }
        };
      }
      if (mail.kind === "admin-ics-cancel") {
        const seq = (Number(order.icsSequence) || 0) + 1;
        const evs = (order.icsEvents || []).map((e) => ({ ...e, time: null, title: `commande #${num}` }));
        return {
          msg: { ...adminCancelEmail(order, cfg), to: ADMIN,
            attachments: [icsAttachment(`commande-${order.id}-annulation.ics`, buildCalendar({ method: "CANCEL", events: evs, sequence: seq }), "CANCEL")] },
          save: { icsSequence: seq }
        };
      }
      throw new Error(`type d'e-mail inconnu : ${mail.kind}`);
    };

    if (DRY_RUN) {
      const b = await build();
      if (b.skip) log(`#${num} : ${b.skip}`);
      else { await sendMail(b.msg, cfg); sent++; }
      continue;
    }

    const r = await sendOnce(db, ref, mail.key, build, { FieldValue, cfg, sendMail });
    if (r.status === "sent") sent++;
    if (r.status === "skipped") log(`#${num} : ${r.reason}`);
    if (r.status === "orphan") warn(`#${num} : envoi « ${mail.key} » interrompu lors d'un passage précédent : considéré comme envoyé (pas de doublon).`);
    if (r.status === "failed") {
      errors.push({ code: r.code || "SMTP", order: num, message: r.message });
      return { done: false, sent };
    }
    if (r.status === "gave-up") {
      errors.push({ code: "ABANDON", order: num, message: `e-mail « ${mail.key} » abandonné après ${cfg.maxSendAttempts} essais : ${r.message}` });
    }
  }
  return { done: true, sent };
}

/**
 * Réserve la clé, envoie, puis enregistre. Retourne { status: "sent" | "already" | "orphan" | "skipped" | "failed" | "gave-up" }.
 */
async function sendOnce(db, ref, key, build, { FieldValue, cfg, sendMail }) {
  const claim = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.data() || {};
    if ((d.mailsSent || []).includes(key)) return "already";
    if (d.mailLocks?.[key]) return "orphan";
    tx.update(ref, { [`mailLocks.${key}`]: FieldValue.serverTimestamp() });
    return "claimed";
  });
  if (claim === "already") return { status: "already" };
  if (claim === "orphan") {
    await ref.update({ mailsSent: FieldValue.arrayUnion(key), [`mailLocks.${key}`]: FieldValue.delete() });
    return { status: "orphan" };
  }

  let built;
  try {
    built = await build();
    if (built.skip) {
      await ref.update({ mailsSkipped: FieldValue.arrayUnion(key), mailsSent: FieldValue.arrayUnion(key), [`mailLocks.${key}`]: FieldValue.delete() });
      return { status: "skipped", reason: built.skip };
    }
    await sendMail(built.msg, cfg);
  } catch (e) {
    // Échec certain (rien n'est parti) : on libère la clé et on compte l'essai
    const snap = await ref.get();
    const tries = (Number(snap.data()?.mailFailures?.[key]) || 0) + 1;
    const max = Math.max(1, Number(cfg.maxSendAttempts) || 5);
    const upd = { [`mailLocks.${key}`]: FieldValue.delete(), [`mailFailures.${key}`]: tries };
    if (tries >= max) Object.assign(upd, { mailsSent: FieldValue.arrayUnion(key), mailsGivenUp: FieldValue.arrayUnion(key) });
    await ref.update(upd);
    return { status: tries >= max ? "gave-up" : "failed", code: e.code, message: safeError(e) };
  }
  await ref.update({ ...(built.save || {}), mailsSent: FieldValue.arrayUnion(key), [`mailLocks.${key}`]: FieldValue.delete() });
  return { status: "sent" };
}

// ---------- Lancement en ligne de commande (GitHub Actions) ----------
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  const errors = [];
  (async () => {
    const cfg = loadConfig();
    if (!DRY_RUN) requireEnv(["GMAIL_USER", "GMAIL_APP_PASSWORD"]);
    const ADMIN = adminEmail();
    const fs = await initFirestore();
    log(`Démarrage${DRY_RUN ? " (DRY_RUN : aucun envoi, aucune écriture)" : ""}`);
    const r = await runMails({ ...fs, cfg, ADMIN, dryRun: DRY_RUN });
    errors.push(...r.errors);
  })()
    .catch((e) => {
      errors.push({ code: e.code || "FATAL", message: safeError(e) });
      warn(`Erreur fatale : ${safeError(e)}`);
    })
    .finally(() => {
      writeReport("send-mails", errors);
      if (errors.length) process.exitCode = 1;
    });
}
