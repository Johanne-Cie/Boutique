import { test } from "node:test";
import assert from "node:assert/strict";
import { computeOrderEvents, taskDate, leadDays } from "../lib/schedule.js";
import { cfg, TODAY, products, order } from "./fixtures.js";

const byKind = (evs, k) => evs.filter((e) => e.kind === k);

test("retrait dans 10 jours : courses J-3, fourneaux J-1, retrait J", () => {
  const evs = computeOrderEvents(order(), products, cfg, TODAY);
  assert.equal(byKind(evs, "courses")[0].date, "2026-12-11");
  assert.equal(byKind(evs, "courses")[0].clamped, false);
  assert.equal(byKind(evs, "fourneaux")[0].date, "2026-12-13");
  assert.equal(byKind(evs, "retrait")[0].date, "2026-12-14");
  assert.deepEqual(evs.map((e) => e.uid), ["AbCdEf123456-courses", "AbCdEf123456-fourneaux-j1", "AbCdEf123456-retrait"]);
});

test("retrait dans 2 jours : courses ramenées à aujourd'hui (jamais dans le passé)", () => {
  const o = order({ articles: [{ id: "tarte", nom: "Tarte citron", prix: 20, quantity: 1, dateRetrait: "2026-12-06" }], dateRetrait: "2026-12-06" });
  const evs = computeOrderEvents(o, products, cfg, TODAY);
  const c = byKind(evs, "courses")[0];
  assert.equal(c.rawDate, "2026-12-03");
  assert.equal(c.date, TODAY);
  assert.equal(c.clamped, true);
  assert.equal(byKind(evs, "fourneaux")[0].date, "2026-12-05");
});

test("retrait le jour même : tout tombe aujourd'hui", () => {
  const o = order({ articles: [{ id: "tarte", nom: "Tarte citron", prix: 20, quantity: 1, dateRetrait: TODAY }], dateRetrait: TODAY });
  const evs = computeOrderEvents(o, products, cfg, TODAY);
  assert.ok(evs.every((e) => e.date === TODAY));
  assert.equal(byKind(evs, "fourneaux")[0].clamped, true);
});

test("bûche avec prepLeadDays = 4 : fourneaux 4 jours avant", () => {
  const o = order({ articles: [{ id: "buche", nom: "Bûche glacée", prix: 35, quantity: 1, dateRetrait: "2026-12-24" }], dateRetrait: "2026-12-24" });
  const f = byKind(computeOrderEvents(o, products, cfg, TODAY), "fourneaux");
  assert.equal(f.length, 1);
  assert.equal(f[0].date, "2026-12-20");
  assert.equal(f[0].uid, "AbCdEf123456-fourneaux-j4");
});

test("multi-gâteaux : un événement fourneaux par délai distinct, regroupés par date", () => {
  const o = order({
    articles: [
      { id: "buche", nom: "Bûche glacée", prix: 35, quantity: 1, dateRetrait: "2026-12-24" },
      { id: "tarte", nom: "Tarte citron", prix: 20, quantity: 1, dateRetrait: "2026-12-24" },
      { id: "choux", nom: "Choux", prix: 12, quantity: 6, dateRetrait: "2026-12-24" }
    ], dateRetrait: "2026-12-24"
  });
  const f = byKind(computeOrderEvents(o, products, cfg, TODAY), "fourneaux");
  assert.deepEqual(f.map((e) => [e.date, e.articles.length]), [["2026-12-20", 1], ["2026-12-23", 2]]);
});

test("multi-gâteaux près du retrait : délais différents ramenés au même jour = un seul événement", () => {
  const o = order({
    articles: [
      { id: "buche", nom: "Bûche glacée", prix: 35, quantity: 1, dateRetrait: "2026-12-06" },
      { id: "tarte", nom: "Tarte citron", prix: 20, quantity: 1, dateRetrait: "2026-12-06" },
      { id: "choux", nom: "Choux", prix: 12, quantity: 1, dateRetrait: "2026-12-06" }
    ], dateRetrait: "2026-12-06"
  });
  const f = byKind(computeOrderEvents(o, { ...products, choux: { prepLeadDays: 2 } }, cfg, TODAY), "fourneaux");
  // bûche (J-4 → aujourd'hui) et choux (J-2 = aujourd'hui) fusionnés ; tarte J-1 à part
  assert.deepEqual(f.map((e) => [e.date, e.articles.length, e.uid]), [
    ["2026-12-04", 2, "AbCdEf123456-fourneaux-j4"],
    ["2026-12-05", 1, "AbCdEf123456-fourneaux-j1"]
  ]);
});

test("plusieurs dates de retrait (précommande) : un jeu d'événements par date, UID suffixés", () => {
  const o = order({
    articles: [
      { id: "tarte", nom: "Tarte citron", prix: 20, quantity: 1, dateRetrait: "2026-12-14" },
      { id: "buche", nom: "Bûche glacée", prix: 35, quantity: 1, dateRetrait: "2026-12-24" }
    ]
  });
  const evs = computeOrderEvents(o, products, cfg, TODAY);
  assert.deepEqual(byKind(evs, "retrait").map((e) => e.uid), ["AbCdEf123456-retrait", "AbCdEf123456-2-retrait"]);
  // bûche (4 jours de préparation) : courses la veille des fourneaux, donc J-5
  assert.deepEqual(byKind(evs, "courses").map((e) => e.date), ["2026-12-11", "2026-12-19"]);
});

test("temps de préparation long : courses toujours avant les fourneaux", () => {
  const o = order({ articles: [{ id: "buche", nom: "Bûche glacée", prix: 35, quantity: 1, dateRetrait: "2026-12-24" }], dateRetrait: "2026-12-24" });
  const evs = computeOrderEvents(o, products, cfg, TODAY);
  assert.equal(byKind(evs, "courses")[0].date, "2026-12-19");
  assert.equal(byKind(evs, "fourneaux")[0].date, "2026-12-20");
  assert.ok(byKind(evs, "courses")[0].date < byKind(evs, "fourneaux")[0].date);
});

test("pâtisserie supprimée : temps de préparation repris de l'article de la commande", () => {
  const o = order({ articles: [{ id: "disparue", nom: "Entremets", prix: 30, quantity: 1, dateRetrait: "2026-12-24", prepLeadDays: 3 }], dateRetrait: "2026-12-24" });
  const f = byKind(computeOrderEvents(o, products, cfg, TODAY), "fourneaux");
  assert.equal(f[0].date, "2026-12-21");
  // la valeur actuelle de la pâtisserie prime sur celle enregistrée à la commande
  const o2 = order({ articles: [{ id: "buche", nom: "Bûche glacée", prix: 35, quantity: 1, dateRetrait: "2026-12-24", prepLeadDays: 2 }], dateRetrait: "2026-12-24" });
  assert.equal(byKind(computeOrderEvents(o2, products, cfg, TODAY), "fourneaux")[0].date, "2026-12-20");
});

test("UID stables quand la date de retrait change", () => {
  const a = computeOrderEvents(order(), products, cfg, TODAY).map((e) => e.uid);
  const o2 = order({ articles: [{ ...order().articles[0], dateRetrait: "2026-12-16" }], dateRetrait: "2026-12-16" });
  assert.deepEqual(computeOrderEvents(o2, products, cfg, TODAY).map((e) => e.uid), a);
});

test("courses : composition utilisée comme liste d'ingrédients, sinon récap", () => {
  const evs = computeOrderEvents(order(), products, cfg, TODAY);
  assert.match(byKind(evs, "courses")[0].lines.join("\n"), /crème citron/);
  const sans = computeOrderEvents(order(), {}, cfg, TODAY);
  assert.doesNotMatch(byKind(sans, "courses")[0].lines.join("\n"), /Ingrédients/);
  assert.match(byKind(sans, "courses")[0].lines.join("\n"), /2 × Tarte citron/);
});

test("heure de retrait (si le champ existe) et articles déjà remis ignorés", () => {
  const o = order({ heureRetrait: "15h30", articles: [...order().articles, { id: "choux", nom: "Choux", prix: 1, quantity: 1, dateRetrait: "2026-12-14", remis: true }] });
  const evs = computeOrderEvents(o, products, cfg, TODAY);
  assert.equal(byKind(evs, "retrait")[0].time.label, "15:30");
  assert.equal(byKind(evs, "fourneaux")[0].articles.length, 1);
});

test("délais invalides → valeur par défaut", () => {
  assert.equal(leadDays("abc", 1), 1);
  assert.equal(leadDays(-2, 1), 1);
  assert.equal(leadDays(2.5, 1), 1);
  assert.equal(leadDays("3", 1), 3);
  assert.deepEqual(taskDate("2026-12-10", 3, TODAY), { raw: "2026-12-07", date: "2026-12-07", clamped: false });
});
