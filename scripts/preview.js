// Aperçu hors ligne des e-mails et du .ics, avec des données fictives (aucun accès Firebase / Gmail).
// Usage : cd scripts && npm run preview   → fichiers dans scripts/out/preview/
import fs from "node:fs";
import path from "node:path";
import { loadConfig, OUT_DIR } from "./lib/runtime.js";
import { ORDER_STATUSES, slug } from "./lib/orders.js";
import { computeOrderEvents } from "./lib/schedule.js";
import { buildCalendar } from "./lib/ics.js";
import { addDays, parisDateISO } from "./lib/dates.js";
import { buildDigest } from "./lib/digest.js";
import { clientStatusEmail, adminNewOrderEmail, adminCancelEmail, digestEmail, errorAlertEmail } from "./templates.js";

const cfg = loadConfig();
const today = parisDateISO(new Date(), cfg.timeZone);
const dir = path.join(OUT_DIR, "preview");
fs.mkdirSync(dir, { recursive: true });

const products = {
  buche: { nom: "Bûche glacée", prepLeadDays: 4, composition: "Glace vanille de Madagascar, sorbet framboise, meringue" },
  roulee: { nom: "Bûche roulée", composition: "Biscuit roulé, crème praliné, éclats de noisette" },
  choux: { nom: "Choux à la crème" }
};
const order = {
  id: "DemoCommande42xyz",
  userEmail: "client.exemple@example.com",
  statut: "En attente",
  articles: [
    { id: "buche", nom: "Bûche glacée", prix: 38, quantity: 1, dateRetrait: addDays(today, 10) },
    { id: "roulee", nom: "Bûche roulée", parfum: "Praliné", prix: 32, quantity: 1, dateRetrait: addDays(today, 10) },
    { id: "choux", nom: "Choux à la crème", prix: 2.5, quantity: 6, dateRetrait: addDays(today, 10) }
  ],
  sousTotal: 85, remise: { points: 100, pct: 10, montant: 8.5 }, total: 76.5,
  dateRetrait: addDays(today, 10), notes: "Sans fruits à coque sur les choux, merci !"
};

const write = (name, mail) => {
  fs.writeFileSync(path.join(dir, `${name}.html`), mail.html);
  fs.writeFileSync(path.join(dir, `${name}.txt`), `Sujet : ${mail.subject}\n\n${mail.text}`);
};

const events = computeOrderEvents(order, products, cfg, today);
write("admin-nouvelle-commande", adminNewOrderEmail(order, events, cfg));
fs.writeFileSync(path.join(dir, `commande-${order.id}.ics`), buildCalendar({ events, sequence: 0 }));
fs.writeFileSync(path.join(dir, `commande-${order.id}-annulation.ics`), buildCalendar({ method: "CANCEL", events: events.map((e) => ({ uid: e.uid, date: e.date, title: "commande" })), sequence: 1 }));
for (const s of ORDER_STATUSES) write(`client-${slug(s)}`, clientStatusEmail({ ...order, statut: s, motifRefus: s === "Refusée" ? "Plus de créneau ce jour-là, désolée !" : undefined }, cfg));
write("admin-annulation", adminCancelEmail({ ...order, statut: "Annulée", annuleePar: "client" }, cfg));
write("recap-du-soir", digestEmail(buildDigest({
  openOrders: [
    { ...order, statut: "Acceptée" },
    { id: "DemainRetrait01", userEmail: "autre@example.com", statut: "Prête", total: 24, articles: [{ id: "roulee", nom: "Bûche roulée", parfum: "Chocolat", prix: 24, quantity: 1, dateRetrait: addDays(today, 1) }] }
  ],
  newTodayCount: 1, productsById: products, cfg, today
}), cfg));
write("recap-du-soir-vide", digestEmail(buildDigest({ openOrders: [], newTodayCount: 0, productsById: {}, cfg, today }), cfg));
write("alerte-erreur", errorAlertEmail({ script: "send-mails", errors: [{ code: "EAUTH", message: "Invalid login: 535-5.7.8 Username and Password not accepted" }] }, cfg, "https://github.com/maximemons/Johanne-Cie/actions"));
console.log(`Aperçus écrits dans ${path.relative(process.cwd(), dir) || dir}`);
