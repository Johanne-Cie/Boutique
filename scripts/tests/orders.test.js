import { test } from "node:test";
import assert from "node:assert/strict";
import { planNotifications, pickupSignature, isValidEmail, maskEmails, normalizeStatus } from "../lib/orders.js";
import { order } from "./fixtures.js";

const kinds = (p) => p.mails.map((m) => m.kind);

test("nouvelle commande : admin (.ics) + confirmation client", () => {
  const p = planNotifications(order());
  assert.equal(p.isNew, true);
  assert.deepEqual(kinds(p), ["admin-new", "client-status"]);
  assert.deepEqual(p.mails.map((m) => m.key), ["admin-new", "client-en-attente"]);
});

test("statut inchangé : rien à faire", () => {
  const p = planNotifications(order({ lastNotifiedStatus: "En attente", lastNotifiedPickupDate: "2026-12-14" }));
  assert.equal(p.needsUpdate, false);
  assert.deepEqual(p.mails, []);
});

test("changement de statut : un e-mail client", () => {
  const p = planNotifications(order({ statut: "Acceptée", lastNotifiedStatus: "En attente", lastNotifiedPickupDate: "2026-12-14" }));
  assert.deepEqual(p.mails.map((m) => m.key), ["client-acceptee"]);
});

test("jamais deux fois le même statut (retour en arrière puis retour)", () => {
  const p = planNotifications(order({ statut: "Prête", lastNotifiedStatus: "Retrait partiel", lastNotifiedPickupDate: "2026-12-14", mailsSent: ["client-prete"] }));
  assert.deepEqual(p.mails, []);
  assert.equal(p.needsUpdate, true, "lastNotifiedStatus est tout de même mis à jour");
});

test("annulation : e-mail client + .ics d'annulation pour l'admin", () => {
  const p = planNotifications(order({ statut: "Annulée", lastNotifiedStatus: "Acceptée", lastNotifiedPickupDate: "2026-12-14", icsEvents: [{ uid: "x" }] }));
  assert.deepEqual(kinds(p), ["client-status", "admin-ics-cancel"]);
});

test("commande refusée : annulation des événements également", () => {
  const p = planNotifications(order({ statut: "Refusée", lastNotifiedStatus: "En attente", lastNotifiedPickupDate: "2026-12-14", icsEvents: [{ uid: "x" }] }));
  assert.deepEqual(kinds(p), ["client-status", "admin-ics-cancel"]);
});

test("annulée avant le premier passage : aucun e-mail, mais marquée", () => {
  const p = planNotifications(order({ statut: "Annulée" }));
  assert.deepEqual(p.mails, []);
  assert.equal(p.needsUpdate, true);
});

test("date de retrait modifiée : .ics mis à jour avec SEQUENCE+1", () => {
  const p = planNotifications(order({ lastNotifiedStatus: "Acceptée", statut: "Acceptée", lastNotifiedPickupDate: "2026-12-12", icsEvents: [{ uid: "x" }], icsSequence: 0 }));
  assert.deepEqual(p.mails.map((m) => m.key), ["admin-ics-update-1"]);
  const p2 = planNotifications(order({ lastNotifiedStatus: "Acceptée", statut: "Acceptée", lastNotifiedPickupDate: "2026-12-12", icsEvents: [{ uid: "x" }], icsSequence: 1 }));
  assert.deepEqual(p2.mails.map((m) => m.key), ["admin-ics-update-2"]);
});

test("ancien statut « Confirmée » = « Acceptée »", () => {
  assert.equal(normalizeStatus("Confirmée"), "Acceptée");
  const p = planNotifications(order({ statut: "Confirmée", lastNotifiedStatus: "Acceptée", lastNotifiedPickupDate: "2026-12-14" }));
  assert.equal(p.needsUpdate, false);
});

test("empreinte des dates de retrait", () => {
  assert.equal(pickupSignature(order()), "2026-12-14");
  assert.equal(pickupSignature(order({ articles: [{ dateRetrait: "2026-12-24" }, { dateRetrait: "2026-12-14" }, { dateRetrait: "2026-12-24" }] })), "2026-12-14,2026-12-24");
});

test("e-mails invalides ignorés, adresses masquées dans les logs", () => {
  assert.equal(isValidEmail("client@example.com"), true);
  for (const bad of ["", "pas-un-mail", "a@b", "x@y.com\r\nBcc: z@w.com", "<a@b.com>"]) assert.equal(isValidEmail(bad), false, bad);
  assert.equal(maskEmails("erreur pour jean.d@ex.fr ok"), "erreur pour [e-mail masqué] ok");
});
