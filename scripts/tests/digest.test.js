import { test } from "node:test";
import assert from "node:assert/strict";
import { shouldSendDigest, buildDigest } from "../lib/digest.js";
import { digestEmail } from "../templates.js";
import { cfg, products, order } from "./fixtures.js";

const at = (iso) => new Date(iso);

test("récap à 0 commande : envoyé quand même, message « Aucune commande en cours »", () => {
  const d = buildDigest({ openOrders: [], newTodayCount: 0, productsById: products, cfg, today: "2026-12-04" });
  assert.equal(d.openCount, 0);
  const mail = digestEmail(d, cfg);
  assert.equal(mail.subject, "Récap du soir : 0 commande en cours, 0 retrait demain");
  assert.match(mail.html, /Aucune commande en cours/);
});

test("heure d'hiver (UTC+1) : 17:00 UTC = 18 h → non ; 18:00 UTC = 19 h → oui", () => {
  assert.equal(shouldSendDigest({ now: at("2026-12-04T17:00:00Z"), catchUpHours: 0 }).send, false);
  assert.equal(shouldSendDigest({ now: at("2026-12-04T18:05:00Z"), catchUpHours: 0 }).send, true);
});

test("heure d'été (UTC+2) : 17:00 UTC = 19 h → oui ; 18:00 UTC = 20 h → non (sans rattrapage)", () => {
  assert.equal(shouldSendDigest({ now: at("2026-07-14T17:10:00Z"), catchUpHours: 0 }).send, true);
  assert.equal(shouldSendDigest({ now: at("2026-07-14T18:00:00Z"), catchUpHours: 0 }).send, false);
});

test("jours de changement d'heure (29/03 et 25/10/2026)", () => {
  assert.equal(shouldSendDigest({ now: at("2026-03-29T17:00:00Z"), catchUpHours: 0 }).send, true);  // déjà en été
  assert.equal(shouldSendDigest({ now: at("2026-03-28T18:00:00Z"), catchUpHours: 0 }).send, true);  // veille, hiver
  assert.equal(shouldSendDigest({ now: at("2026-10-25T18:00:00Z"), catchUpHours: 0 }).send, true);  // repassé en hiver
  assert.equal(shouldSendDigest({ now: at("2026-10-25T17:00:00Z"), catchUpHours: 0 }).send, false);
});

test("rattrapage (catchUpHours = 1) : à 20 h si rien n'est parti, mais pas avant 19 h", () => {
  assert.equal(shouldSendDigest({ now: at("2026-07-14T18:20:00Z"), catchUpHours: 1 }).send, true);
  assert.equal(shouldSendDigest({ now: at("2026-07-14T18:20:00Z"), catchUpHours: 1, lastSentDate: "2026-07-14" }).send, false);
  assert.equal(shouldSendDigest({ now: at("2026-07-14T15:00:00Z"), catchUpHours: 1 }).send, false);
});

test("anti-doublon le même jour, même relancé à la main (force)", () => {
  const now = at("2026-12-04T18:10:00Z");
  assert.equal(shouldSendDigest({ now, lastSentDate: "2026-12-04" }).send, false);
  assert.equal(shouldSendDigest({ now, lastSentDate: "2026-12-04", force: true }).send, false);
  assert.equal(shouldSendDigest({ now, pendingDate: "2026-12-04", force: true }).send, false);
  assert.equal(shouldSendDigest({ now, lastSentDate: "2026-12-03" }).send, true);
  assert.equal(shouldSendDigest({ now: at("2026-12-04T09:00:00Z"), force: true }).send, true, "force ignore l'heure");
});

test("retraits de demain, des 7 prochains jours, et tâches du lendemain", () => {
  const orders = [
    order({ id: "demain00001", statut: "Prête", articles: [{ id: "tarte", nom: "Tarte citron", prix: 20, quantity: 1, dateRetrait: "2026-12-05" }] }),
    order({ id: "semaine0001", statut: "Acceptée", articles: [{ id: "buche", nom: "Bûche glacée", prix: 35, quantity: 1, dateRetrait: "2026-12-09" }] }),
    order({ id: "loin0000001", statut: "Acceptée", articles: [{ id: "tarte", nom: "Tarte citron", prix: 20, quantity: 1, dateRetrait: "2026-12-20" }] }),
    order({ id: "fini0000001", statut: "Retirée", articles: [{ id: "tarte", nom: "Tarte citron", prix: 20, quantity: 1, dateRetrait: "2026-12-05" }] }),
    order({ id: "courses0001", statut: "En attente", articles: [{ id: "choux", nom: "Choux", prix: 2, quantity: 6, dateRetrait: "2026-12-08" }] })
  ];
  const d = buildDigest({ openOrders: orders, newTodayCount: 2, productsById: products, cfg, today: "2026-12-04" });
  assert.equal(d.openCount, 4);
  assert.deepEqual(d.byStatus, { "En attente": 1, "Acceptée": 2, "Prête": 1 });
  assert.deepEqual(d.tomorrowPickups.map((x) => x.num), ["DEMAIN00"]);
  assert.deepEqual(d.weekPickups.map((x) => x.num), ["COURSES0", "SEMAINE0"]);
  // demain (05/12) : courses pour le retrait du 08/12 (J-3) et fourneaux de la bûche du 09/12 (J-4)
  assert.equal(d.tasksTomorrow.courses.length, 1);
  assert.match(d.tasksTomorrow.courses[0], /#COURSES0/);
  assert.equal(d.tasksTomorrow.fourneaux.length, 1);
  assert.match(d.tasksTomorrow.fourneaux[0], /Bûche glacée/);
  assert.equal(digestEmail(d, cfg).subject, "Récap du soir : 4 commandes en cours, 1 retrait demain");
});
