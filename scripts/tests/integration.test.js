// Scénarios complets avec une base Firestore en mémoire et un envoi factice.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakeDb, FieldValue, Timestamp } from "./fake-firestore.js";
import { runMails } from "../send-mails.js";
import { runDigest } from "../daily-digest.js";
import { cfg as baseCfg, products } from "./fixtures.js";

const cfg = { ...baseCfg, maxSendAttempts: 3, newOrderLookbackDays: 7 };
const ADMIN = "admin@example.org";
const NOW = new Date("2026-12-04T10:00:00Z");

function setup(orders = {}, meta = { mailer: { initializedAt: 1 } }) {
  const db = createFakeDb({ commandes: orders, patisseries: products, meta });
  const outbox = [];
  let failures = 0;
  const sendMail = async (msg) => {
    if (failures > 0) { failures--; throw Object.assign(new Error("SMTP indisponible"), { code: "ECONNECTION" }); }
    outbox.push(msg);
  };
  const run = () => runMails({ db, FieldValue, Timestamp, cfg, ADMIN, sendMail, now: NOW });
  return { db, outbox, run, failNext: (n = 1) => { failures = n; } };
}

const newOrder = (over = {}) => ({
  userId: "u1", userEmail: "client@example.com", statut: "En attente", total: 40, sousTotal: 40,
  articles: [{ id: "tarte", nom: "Tarte citron", prix: 20, quantity: 2, dateRetrait: "2026-12-14" }],
  dateRetrait: "2026-12-14", datesRetrait: ["2026-12-14"], notes: "",
  createdAt: Timestamp.fromMillis(NOW.getTime() - 60000), ...over
});

test("premier lancement : l'existant est marqué sans aucun e-mail", async () => {
  const { db, outbox, run } = setup({ old1: newOrder({ statut: "Retirée" }), old2: newOrder() }, {});
  const r = await run();
  assert.equal(r.baseline, 2);
  assert.equal(outbox.length, 0);
  assert.equal(db._doc("commandes", "old2").lastNotifiedStatus, "En attente");
  assert.ok(db._doc("meta", "mailer"));
  await run();
  assert.equal(outbox.length, 0, "rien au passage suivant");
});

test("nouvelle commande → admin (+ .ics) et client, puis plus rien", async () => {
  const { db, outbox, run } = setup({ o1: newOrder() });
  await run();
  assert.equal(outbox.length, 2);
  const [admin, client] = outbox;
  assert.equal(admin.to, ADMIN);
  assert.equal(admin.subject, "Nouvelle commande #O1 – retrait le 14/12");
  assert.equal(admin.attachments[0].filename, "commande-o1.ics");
  assert.match(admin.attachments[0].contentType, /^text\/calendar; charset=utf-8; method=PUBLISH$/);
  assert.match(admin.attachments[0].content, /UID:o1-retrait@johanne-cie/);
  assert.equal(client.to, "client@example.com");
  const d = db._doc("commandes", "o1");
  assert.equal(d.lastNotifiedStatus, "En attente");
  assert.equal(d.lastNotifiedPickupDate, "2026-12-14");
  assert.deepEqual(d.mailsSent.sort(), ["admin-new", "client-en-attente"]);
  assert.equal(d.icsEvents.length, 3);
  assert.deepEqual(d.mailLocks, {});
  await run(); await run();
  assert.equal(outbox.length, 2, "aucun doublon");
});

test("changements de statut : un e-mail client par statut, jamais deux fois", async () => {
  const { db, outbox, run } = setup({ o1: newOrder() });
  await run();
  for (const s of ["Acceptée", "En préparation", "Prête", "Retrait partiel", "Prête", "Retrait partiel", "Retirée"]) {
    db._store.set("commandes/o1", { ...db._doc("commandes", "o1"), statut: s });
    await run();
  }
  const subjects = outbox.slice(2).map((m) => m.subject);
  assert.deepEqual(subjects, [
    "Commande #O1 : commande acceptée", "Commande #O1 : en préparation", "Commande #O1 : prête à retirer",
    "Commande #O1 : retirée en partie", "Commande #O1 : merci !"
  ]);
  assert.equal(db._doc("commandes", "o1").lastNotifiedStatus, "Retirée");
});

test("annulation → e-mail client + .ics METHOD:CANCEL à l'admin avec les mêmes UID", async () => {
  const { db, outbox, run } = setup({ o1: newOrder() });
  await run();
  db._store.set("commandes/o1", { ...db._doc("commandes", "o1"), statut: "Annulée", annuleePar: "client" });
  await run();
  const cancel = outbox.find((m) => m.attachments?.[0]?.filename === "commande-o1-annulation.ics");
  assert.ok(cancel, "e-mail d'annulation admin");
  assert.match(cancel.attachments[0].contentType, /method=CANCEL/);
  assert.match(cancel.attachments[0].content, /METHOD:CANCEL/);
  assert.match(cancel.attachments[0].content, /UID:o1-courses@johanne-cie/);
  assert.match(cancel.attachments[0].content, /SEQUENCE:1/);
  assert.ok(outbox.some((m) => m.to === "client@example.com" && /annulée/.test(m.subject)));
});

test("date de retrait modifiée → .ics mis à jour (SEQUENCE+1, mêmes UID)", async () => {
  const { db, outbox, run } = setup({ o1: newOrder() });
  await run();
  const d = db._doc("commandes", "o1");
  db._store.set("commandes/o1", { ...d, statut: "Acceptée" });
  await run();
  db._store.set("commandes/o1", { ...db._doc("commandes", "o1"), dateRetrait: "2026-12-16", articles: [{ ...d.articles[0], dateRetrait: "2026-12-16" }] });
  await run();
  const upd = outbox.at(-1);
  assert.equal(upd.to, ADMIN);
  assert.match(upd.subject, /retrait modifié \(14\/12 → 16\/12\)/);
  assert.match(upd.attachments[0].content, /SEQUENCE:1/);
  assert.match(upd.attachments[0].content, /UID:o1-retrait@johanne-cie\r\n[\s\S]*?DTSTART;VALUE=DATE:20261216/);
  assert.equal(db._doc("commandes", "o1").icsSequence, 1);
  assert.equal(db._doc("commandes", "o1").lastNotifiedPickupDate, "2026-12-16");
  await run();
  assert.equal(outbox.at(-1), upd, "pas de second envoi");
});

test("échec SMTP : rien n'est marqué, nouvel essai au passage suivant, sans doublon de l'e-mail admin", async () => {
  const { db, outbox, run, failNext } = setup({ o1: newOrder() });
  failNext(1); // l'e-mail admin échoue
  const r1 = await run();
  assert.equal(r1.errors.length, 1);
  assert.equal(outbox.length, 0);
  assert.equal(db._doc("commandes", "o1").lastNotifiedStatus, undefined);
  await run();
  assert.equal(outbox.length, 2);
  await run();
  assert.equal(outbox.length, 2);
});

test("abandon après maxSendAttempts échecs (pas de boucle infinie)", async () => {
  const { db, outbox, run, failNext } = setup({ o1: newOrder() });
  failNext(3);
  for (let i = 0; i < 3; i++) await run();
  const d = db._doc("commandes", "o1");
  assert.deepEqual(d.mailsGivenUp, ["admin-new"]);
  assert.equal(outbox.length, 1, "le client est tout de même prévenu");
});

test("exécution coupée entre l'envoi et l'enregistrement : jamais de second envoi", async () => {
  const { db, outbox, run } = setup({ o1: newOrder() });
  db._failNextUpdate((key, patch) => "mailsSent" in patch); // l'e-mail admin part, l'enregistrement échoue
  await run();
  assert.equal(outbox.length, 1);
  assert.ok(db._doc("commandes", "o1").mailLocks["admin-new"], "réservation orpheline");
  await run();
  assert.equal(outbox.filter((m) => m.to === ADMIN).length, 1, "admin-new non renvoyé");
  assert.equal(outbox.length, 2, "le client reçoit sa confirmation");
  assert.ok(db._doc("commandes", "o1").mailsSent.includes("admin-new"));
});

test("e-mail client invalide : ignoré, l'admin est prévenu", async () => {
  const { db, outbox, run } = setup({ o1: newOrder({ userEmail: "pas-un-email" }) });
  await run();
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].to, ADMIN);
  assert.deepEqual(db._doc("commandes", "o1").mailsSkipped, ["client-en-attente"]);
});

test("récap du soir : 19 h Paris seulement, une seule fois par jour, même forcé", async () => {
  const db = createFakeDb({ commandes: {}, patisseries: products, meta: {} });
  const outbox = [];
  const go = (iso, force = false) => runDigest({ db, FieldValue, Timestamp, cfg: { ...cfg, digestHour: 19, digestCatchUpHours: 1 }, ADMIN, force, now: new Date(iso), sendMail: async (m) => outbox.push(m) });
  assert.equal((await go("2026-12-04T17:00:00Z")).sent, false, "18 h à Paris");
  assert.equal((await go("2026-12-04T18:07:00Z")).sent, true, "19 h à Paris");
  assert.equal(outbox[0].subject, "Récap du soir : 0 commande en cours, 0 retrait demain");
  assert.equal((await go("2026-12-04T18:30:00Z", true)).sent, false, "relance manuelle le même jour");
  assert.equal(db._doc("meta", "dailyDigest").lastSentDate, "2026-12-04");
  assert.equal((await go("2026-12-05T18:01:00Z")).sent, true, "le lendemain");
  assert.equal(outbox.length, 2);
});
