import { test } from "node:test";
import assert from "node:assert/strict";
import { clientStatusEmail, adminNewOrderEmail, adminCancelEmail, errorAlertEmail, STATUS_INFO } from "../templates.js";
import { computeOrderEvents } from "../lib/schedule.js";
import { ORDER_STATUSES } from "../lib/orders.js";
import { cfg, TODAY, products, order } from "./fixtures.js";

const evil = order({
  notes: `<script>alert(1)</script>"><img src=x onerror=alert(2)>`,
  motifRefus: "<b>non</b>",
  articles: [{ id: "tarte", nom: "Tarte <i>citron</i>", parfum: "\"><svg onload=x>", prix: 20, quantity: 1, dateRetrait: "2026-12-14" }]
});

test("un libellé et un message pour chaque statut du site", () => {
  for (const s of ORDER_STATUSES) {
    assert.ok(STATUS_INFO[s]?.title && STATUS_INFO[s]?.message, s);
    const m = clientStatusEmail(order({ statut: s }), cfg);
    assert.match(m.subject, /^Commande #ABCDEF12 : /);
    assert.match(m.html, /max-width:600px/);
  }
});

test("données client échappées dans le HTML", () => {
  for (const m of [clientStatusEmail({ ...evil, statut: "Refusée" }, cfg), adminNewOrderEmail(evil, computeOrderEvents(evil, products, cfg, TODAY), cfg), adminCancelEmail({ ...evil, statut: "Annulée" }, cfg)]) {
    assert.ok(!m.html.includes("<script>"), "pas de <script>");
    assert.ok(!m.html.includes("<svg onload"), "pas de <svg>");
    assert.ok(!m.html.includes("<img src=x"), "pas d'<img> injectée");
    assert.ok(!m.html.includes("<i>citron"), "pas de balise du nom");
  }
});

test("sujet admin explicite", () => {
  const m = adminNewOrderEmail(order(), computeOrderEvents(order(), products, cfg, TODAY), cfg);
  assert.equal(m.subject, "Nouvelle commande #ABCDEF12 – retrait le 14/12");
  const multi = order({ articles: [{ id: "a", nom: "A", prix: 1, quantity: 1, dateRetrait: "2026-12-14" }, { id: "b", nom: "B", prix: 1, quantity: 1, dateRetrait: "2026-12-24" }] });
  assert.equal(adminNewOrderEmail(multi, [], cfg).subject, "Nouvelle commande #ABCDEF12 – retrait les 14/12 et 24/12");
});

test("alerte d'erreur sans donnée personnelle", () => {
  const m = errorAlertEmail({ script: "send-mails", errors: [{ code: "SMTP", order: "ABCD1234", message: "Invalid login" }] }, cfg, "https://github.com/x/y/actions/runs/1");
  assert.match(m.html, /SMTP/);
  assert.ok(!/@example\.com/.test(m.html));
});
