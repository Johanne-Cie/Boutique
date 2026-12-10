// Modules de l'administration (navigateur) testés sous Node : nouvelle commande saisie par l'atelier,
// ordre des onglets, regroupement des comptes clients.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as oc from "../../js/order-create.js";
import * as at from "../../js/admin-tabs.js";
import * as ac from "../../js/admin-clients.js";

const products = [
  { id: "p1", nom: "Bûche", prix: 30, statut: "Disponible", prepLeadDays: 4, parfums: [{ nom: "Chocolat", prix: 32, dispo: false }, { nom: "Praliné", prix: 35 }] },
  { id: "p2", nom: "Cookies", prix: 12, statut: "Disponible" }
];
const accounts = ac.buildAccounts(
  [{ id: "o1", userId: "U1", userEmail: "a@b.fr", total: 10, statut: "Retirée", articles: [] }],
  [{ id: "U1", email: "a@b.fr", nom: "Anne" }], null);

test("commande pour un compte existant : rattachée au compte, parfum et prix du 1er parfum disponible", () => {
  const d = oc.newOrderDraft(accounts[0], "2026-12-20");
  assert.equal(oc.validateNewOrder(d, accounts), "Ajoutez au moins une pâtisserie.");
  d.lignes.push(oc.lineFromProduct(products[0], "2026-12-20"));
  assert.equal(d.lignes[0].parfum, "Praliné");
  assert.equal(d.lignes[0].prix, "35");
  d.lignes[0].quantity = 2;
  d.lignes.push(oc.lineFromProduct(products[1], "2026-12-22"));
  const { order } = oc.buildNewOrder(d, accounts);
  assert.equal(order.userId, "U1");
  assert.equal(order.userEmail, "a@b.fr");
  assert.equal(order.total, 82);
  assert.deepEqual(order.datesRetrait, ["2026-12-20", "2026-12-22"]);
  assert.equal(order.statut, "Acceptée");
  assert.equal(order.creeeParAtelier, true);
  assert.equal(order.articles[0].parfum, "Praliné");
});

test("nouveau client dont l'e-mail a déjà un compte : rattaché à ce compte", () => {
  const d = oc.newOrderDraft(null, "2026-12-20");
  d.email = "A@B.fr";
  d.lignes.push(oc.lineFromProduct(products[1], "2026-12-20"));
  const r = oc.buildNewOrder(d, accounts);
  assert.equal(r.order.userId, "U1");
  assert.ok(r.client.linked);
});

test("client sans compte (nom seul) : regroupé par son nom dans l'onglet Clients", () => {
  const d = oc.newOrderDraft(null, "2026-12-20");
  d.nom = "Mme Martin";
  d.lignes.push(oc.lineFromProduct(products[1], "2026-12-20"));
  const { order } = oc.buildNewOrder(d, accounts);
  assert.ok(!("userId" in order));
  assert.equal(order.clientNom, "Mme Martin");
  assert.equal(ac.orderAccountKey(order), "nom:mme martin");
  const [a] = ac.buildAccounts([{ id: "o2", ...order }], [], null);
  assert.equal(a.nom, "Mme Martin");
  assert.ok(a.sansCompte);
  d.email = "pas-un-email";
  assert.equal(oc.validateNewOrder(d, accounts), "Adresse e-mail invalide.");
  d.email = ""; d.nom = "";
  assert.equal(oc.validateNewOrder(d, accounts), "Indiquez au moins l'e-mail ou le nom du client.");
});

test("avertissements non bloquants : temps de préparation, parfum épuisé, congés", () => {
  const l = { ...oc.lineFromProduct(products[0], "2026-12-11"), parfum: "Chocolat" };
  const w = oc.draftWarnings({ lignes: [l] }, products, { today: "2026-12-10", closedOn: () => true });
  assert.equal(w.length, 3);
});

test("ordre des onglets : normalisation, flèches, glisser-déposer", () => {
  assert.deepEqual(at.normalizeTabOrder(["parametres", "inconnu", "clients", "clients"]),
    ["parametres", "clients", "commandes", "conges", "patisseries", "categories", "couts"]);
  assert.deepEqual(at.normalizeTabOrder(null), at.DEFAULT_TAB_ORDER);
  assert.deepEqual(at.moveTab(at.DEFAULT_TAB_ORDER, "clients", -1).slice(0, 2), ["clients", "commandes"]);
  assert.deepEqual(at.moveTab(at.DEFAULT_TAB_ORDER, "commandes", -1), at.DEFAULT_TAB_ORDER);
  assert.deepEqual(at.moveTabTo(at.DEFAULT_TAB_ORDER, "parametres", "commandes").slice(0, 2), ["parametres", "commandes"]);
  assert.deepEqual(at.moveTabTo(at.DEFAULT_TAB_ORDER, "commandes", "clients", true).slice(0, 2), ["clients", "commandes"]);
});
