// Gabarits des e-mails (HTML + texte brut).
// HTML « e-mail » : tableaux, styles inline, 600 px max, aucune image (le logo SVG du site n'est pas affiché
// par Gmail : il est reproduit en HTML). Toute donnée saisie par un client passe par esc().
import {
  esc, formatPrice, articleLabel, articleDate, shortId, normalizeStatus, pickupDates, oneLine
} from "./lib/orders.js";
import { formatLongFR, formatShortFR } from "./lib/dates.js";

// Couleurs et polices du site (css/styles.css, assets/logo.svg)
const C = { bg: "#F4EFE7", paper: "#FDFBF7", ink: "#2C2A29", muted: "#7F7973", line: "#E4DED6" };
const SERIF = "'Cormorant Garamond', Georgia, 'Times New Roman', Times, serif";
const SANS = "Montserrat, 'Helvetica Neue', Helvetica, Arial, sans-serif";

// Libellés et messages par statut : ceux de compte.html (CLIENT_STATUT) et du panier.
export const STATUS_INFO = {
  "En attente": {
    badge: "En attente de confirmation", bg: "#FFFBEB", fg: "#92400E", border: "#FDE68A",
    subject: "commande reçue",
    title: "Merci pour votre commande !",
    message: "Votre commande a bien été transmise à la maison. Elle sera confirmée par l'atelier très prochainement ; vous recevrez un e-mail à chaque étape."
  },
  "Acceptée": {
    badge: "Acceptée", bg: "#F0F9FF", fg: "#075985", border: "#BAE6FD",
    subject: "commande acceptée",
    title: "Votre commande est acceptée",
    message: "Bonne nouvelle : l'atelier a accepté votre commande. Nous vous préviendrons dès qu'elle passera aux fourneaux."
  },
  "En préparation": {
    badge: "En préparation", bg: "#F5F3FF", fg: "#5B21B6", border: "#DDD6FE",
    subject: "en préparation",
    title: "Votre commande est aux fourneaux",
    message: "L'atelier prépare votre commande avec soin. Nous vous écrirons dès qu'elle sera prête."
  },
  "Prête": {
    badge: "Prête à retirer", bg: "#ECFDF5", fg: "#065F46", border: "#A7F3D0",
    subject: "prête à retirer",
    title: "Votre commande est prête",
    message: "Votre commande vous attend à l'atelier à la date prévue. À très vite !"
  },
  "Retrait partiel": {
    badge: "Retirée en partie", bg: "#F0FDFA", fg: "#115E59", border: "#99F6E4",
    subject: "retirée en partie",
    title: "Une partie de votre commande a été retirée",
    message: "Merci ! Les articles restants vous attendent aux dates indiquées ci-dessous."
  },
  "Retirée": {
    badge: "Retirée", bg: "#F5F5F4", fg: "#57534E", border: "#D6D3D1",
    subject: "merci !",
    title: "Merci et bonne dégustation !",
    message: "Votre commande a bien été retirée. Merci de votre confiance, au plaisir de vous régaler à nouveau."
  },
  "Refusée": {
    badge: "Refusée par l'atelier", bg: "#FEF2F2", fg: "#991B1B", border: "#FECACA",
    subject: "commande non acceptée",
    title: "Votre commande n'a pas pu être acceptée",
    message: "Nous sommes désolés : l'atelier ne peut pas honorer cette commande."
  },
  "Annulée": {
    badge: "Annulée", bg: "#F5F5F4", fg: "#57534E", border: "#D6D3D1",
    subject: "commande annulée",
    title: "Votre commande est annulée",
    message: "Votre commande a été annulée."
  }
};

// ---------- Briques ----------
const p = (html, extra = "") => `<p style="margin:0 0 14px;font-family:${SANS};font-size:14px;line-height:1.6;color:${C.ink};${extra}">${html}</p>`;
const small = (html) => `<p style="margin:0 0 8px;font-family:${SANS};font-size:12px;line-height:1.5;color:${C.muted};">${html}</p>`;
const h2 = (html) => `<h2 style="margin:24px 0 10px;font-family:${SANS};font-size:11px;letter-spacing:2px;text-transform:uppercase;font-weight:500;color:${C.ink};">${html}</h2>`;
const badge = (s) => `<span style="display:inline-block;padding:4px 10px;font-family:${SANS};font-size:11px;letter-spacing:1.5px;text-transform:uppercase;background:${s.bg};color:${s.fg};border:1px solid ${s.border};">${esc(s.badge)}</span>`;
const button = (href, label) => href ? `
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 6px;"><tr>
    <td style="background:${C.ink};"><a href="${esc(href)}" style="display:inline-block;padding:13px 26px;font-family:${SANS};font-size:11px;letter-spacing:2px;text-transform:uppercase;color:${C.paper};text-decoration:none;">${esc(label)}</a></td>
  </tr></table>` : "";

/** En-tête : reproduction du logo (double cadre, MAISON / JOHANNE & CIE / PÂTISSERIE FINES). */
const logo = () => `
  <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto;border:2px solid ${C.ink};">
    <tr><td style="padding:3px;"><table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${C.ink};">
      <tr><td class="logo-in" align="center" style="padding:14px 34px 12px;">
        <div style="font-family:${SERIF};font-size:10px;letter-spacing:6px;color:${C.ink};">MAISON</div>
        <div class="logo-t" style="font-family:${SERIF};font-size:26px;letter-spacing:4px;color:${C.ink};line-height:1.25;white-space:nowrap;">JOHANNE &amp; CIE</div>
        <div style="border-top:1px solid ${C.ink};width:120px;margin:6px auto 6px;font-size:0;line-height:0;">&nbsp;</div>
        <div style="font-family:${SERIF};font-size:9px;letter-spacing:6px;color:${C.ink};">PÂTISSERIE FINES</div>
      </td></tr>
    </table></td></tr>
  </table>`;

/** Mise en page commune, responsive (600 px max, 100 % sur mobile). */
function layout({ preheader, title, body, cfg, footer }) {
  return `<!DOCTYPE html>
<html lang="fr" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="x-apple-disable-message-reformatting" />
<meta name="color-scheme" content="light only" />
<title>${esc(title)}</title>
<style>
  @media only screen and (max-width:620px){ .wrap{width:100% !important;} .pad{padding:22px 18px !important;} .logo-in{padding:12px 16px 10px !important;} .logo-t{font-size:20px !important;letter-spacing:2px !important;} .kind{width:84px !important;} }
</style>
</head>
<body style="margin:0;padding:0;background:${C.bg};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${C.bg};">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.bg};">
  <tr><td align="center" style="padding:24px 10px;">
    <!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
    <table role="presentation" class="wrap" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;background:${C.paper};border:1px solid ${C.line};">
      <tr><td align="center" style="padding:30px 20px 18px;border-bottom:1px solid ${C.line};">${logo()}</td></tr>
      <tr><td class="pad" style="padding:30px 36px;">
        <h1 style="margin:0 0 16px;font-family:${SERIF};font-size:28px;font-weight:500;line-height:1.2;color:${C.ink};">${esc(title)}</h1>
        ${body}
      </td></tr>
      <tr><td style="padding:18px 36px 26px;border-top:1px solid ${C.line};">
        ${small(footer ?? `${esc(cfg.shopName)} — Pâtisseries fines. Cet e-mail est envoyé automatiquement : pour toute question, répondez simplement à ce message.`)}
      </td></tr>
    </table>
    <!--[if mso]></td></tr></table><![endif]-->
  </td></tr>
</table>
</body>
</html>`;
}

/** Tableau des articles + totaux. `opts.showDates` : date de retrait par article. */
function itemsTable(order, { showDates = true, admin = false } = {}) {
  const rows = (order.articles || []).map((a) => {
    const d = articleDate(a, order);
    const meta = [
      showDates && d ? `Retrait ${esc(formatLongFR(d))}` : "",
      a.precommande ? "Précommande" : "",
      a.remis ? "Déjà retiré" : ""
    ].filter(Boolean).join(" · ");
    const line = (Number(a.prix) || 0) * (Number(a.quantity) || 1);
    return `
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid ${C.line};font-family:${SANS};font-size:14px;color:${C.ink};">
          ${esc(Number(a.quantity) || 1)} &times; ${esc(articleLabel(a))}
          ${meta ? `<div style="font-size:11px;color:${C.muted};margin-top:2px;">${meta}</div>` : ""}
        </td>
        <td align="right" style="padding:10px 0;border-bottom:1px solid ${C.line};font-family:${SANS};font-size:14px;color:${C.ink};white-space:nowrap;">${esc(formatPrice(line))}</td>
      </tr>`;
  }).join("");
  const tot = (label, value, strong = false) => `
    <tr><td style="padding:6px 0 0;font-family:${SANS};font-size:${strong ? 15 : 13}px;color:${strong ? C.ink : C.muted};${strong ? "font-weight:600;" : ""}">${label}</td>
    <td align="right" style="padding:6px 0 0;font-family:${SANS};font-size:${strong ? 15 : 13}px;color:${strong ? C.ink : C.muted};white-space:nowrap;${strong ? "font-weight:600;" : ""}">${value}</td></tr>`;
  const remise = order.remise?.montant ? tot(`Remise fidélité (${esc(order.remise.points)} pts, −${esc(order.remise.pct)} %)`, `−${esc(formatPrice(order.remise.montant))}`) : "";
  const sous = order.remise?.montant && order.sousTotal != null ? tot("Sous-total", esc(formatPrice(order.sousTotal))) : "";
  const ajust = order.prixAjuste ? tot(`Prix ajusté par l'atelier${order.prixAjuste.motif ? ` : ${esc(order.prixAjuste.motif)}` : ""}`, `<s>${esc(formatPrice(order.prixAjuste.ancien))}</s>`) : "";
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      ${rows}
      ${sous}${remise}${ajust}
      ${tot("Total", esc(formatPrice(order.total)), true)}
    </table>
    ${admin && order.notes ? `<div style="margin-top:16px;padding:12px 14px;background:#fff;border:1px solid ${C.line};font-family:${SANS};font-size:13px;color:${C.ink};"><strong>Note du client :</strong> ${esc(order.notes)}</div>` : ""}`;
}

const itemsText = (order) => (order.articles || []).map((a) => {
  const d = articleDate(a, order);
  return `- ${Number(a.quantity) || 1} x ${articleLabel(a)}${d ? ` (retrait ${formatShortFR(d)})` : ""}${a.remis ? " [déjà retiré]" : ""}`;
}).join("\n") + `\nTotal : ${formatPrice(order.total)}`;

const pickupSummary = (order) => {
  const ds = pickupDates(order);
  if (!ds.length) return "";
  return ds.length === 1 ? `le ${formatShortFR(ds[0])}` : `les ${ds.map(formatShortFR).join(", ").replace(/, ([^,]*)$/, " et $1")}`;
};

const accountUrl = (cfg) => (cfg.siteUrl ? `${cfg.siteUrl}/compte.html` : "");
const adminUrl = (cfg) => (cfg.siteUrl ? `${cfg.siteUrl}/admin.html#commandes` : "");

// ---------- E-mail client : changement de statut ----------
export function clientStatusEmail(order, cfg) {
  const status = normalizeStatus(order.statut);
  const s = STATUS_INFO[status];
  const num = shortId(order.id);
  let message = s.message;
  if (status === "Annulée" && order.annuleePar === "client") message = "Votre demande d'annulation a bien été prise en compte. À bientôt !";
  const dates = pickupDates(order);
  const extra = status === "Refusée" && order.motifRefus
    ? `<div style="margin:0 0 16px;padding:12px 14px;background:${s.bg};border:1px solid ${s.border};font-family:${SANS};font-size:13px;color:${s.fg};">Message de l'atelier : ${esc(order.motifRefus)}</div>`
    : "";
  const body = `
    <div style="margin:0 0 18px;">${badge(s)}</div>
    ${p(esc(message))}
    ${extra}
    ${h2(`Commande #${esc(num)}`)}
    ${dates.length ? small(`Retrait ${dates.length > 1 ? "prévu les" : "prévu le"} ${esc(dates.map(formatLongFR).join(", "))}`) : ""}
    ${itemsTable(order, { showDates: dates.length > 1 })}
    ${button(accountUrl(cfg), "Suivre ma commande")}`;
  const subject = `Commande #${num} : ${s.subject}`;
  const text = [
    `${cfg.shopName} — ${s.title}`, "", message,
    status === "Refusée" && order.motifRefus ? `Message de l'atelier : ${oneLine(order.motifRefus, 500)}` : "",
    "", `Commande #${num} — statut : ${s.badge}`,
    dates.length ? `Retrait : ${dates.map(formatLongFR).join(", ")}` : "",
    itemsText(order),
    accountUrl(cfg) ? `\nSuivre ma commande : ${accountUrl(cfg)}` : ""
  ].filter((l) => l !== null).join("\n");
  return { subject, html: layout({ preheader: `${s.badge} — commande #${num}`, title: s.title, body, cfg }), text };
}

// ---------- Planning (admin) ----------
const KIND_LABEL = { courses: "Courses", fourneaux: "Fourneaux", retrait: "Retrait" };
const byDate = (events) => events.slice().sort((a, b) => a.date.localeCompare(b.date) || ["courses", "fourneaux", "retrait"].indexOf(a.kind) - ["courses", "fourneaux", "retrait"].indexOf(b.kind));
function planningTable(events) {
  events = byDate(events);
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      ${events.map((e) => `
        <tr>
          <td class="kind" valign="top" style="padding:8px 8px 8px 0;border-bottom:1px solid ${C.line};font-family:${SANS};font-size:11px;letter-spacing:1px;text-transform:uppercase;color:${C.muted};width:110px;">${KIND_LABEL[e.kind]}</td>
          <td style="padding:8px 0;border-bottom:1px solid ${C.line};font-family:${SANS};font-size:13px;color:${C.ink};">
            ${esc(formatLongFR(e.date))}${e.time ? ` à ${esc(e.time.label)}` : ""}
            ${e.kind === "fourneaux" ? `<div style="font-size:11px;color:${C.muted};">${esc(e.articles.map((a) => articleLabel(a)).join(", "))}</div>` : ""}
            ${e.clamped ? `<div style="font-size:11px;color:#92400E;">Délai dépassé : ramené à aujourd'hui</div>` : ""}
          </td>
        </tr>`).join("")}
    </table>`;
}
const planningText = (events) => byDate(events).map((e) => `- ${KIND_LABEL[e.kind]} : ${formatLongFR(e.date)}${e.time ? ` à ${e.time.label}` : ""}${e.clamped ? " (délai dépassé)" : ""}`).join("\n");

// ---------- E-mail admin : nouvelle commande ----------
export function adminNewOrderEmail(order, events, cfg) {
  const num = shortId(order.id);
  const status = normalizeStatus(order.statut);
  const subject = `Nouvelle commande #${num} – retrait ${pickupSummary(order) || "date à vérifier"}`;
  const body = `
    <div style="margin:0 0 18px;">${badge(STATUS_INFO[status])}</div>
    ${p(`Client : <a href="mailto:${esc(order.userEmail)}" style="color:${C.ink};">${esc(order.userEmail || "non renseigné")}</a>`)}
    ${h2("Articles")}
    ${itemsTable(order, { showDates: true, admin: true })}
    ${h2("Planning (fichier .ics joint)")}
    ${planningTable(events)}
    ${small("Ouvrez la pièce jointe pour ajouter ces rappels à votre agenda.")}
    ${button(adminUrl(cfg), "Voir dans l'administration")}`;
  const text = [
    `Nouvelle commande #${num} (${STATUS_INFO[status].badge})`,
    `Client : ${order.userEmail || "non renseigné"}`, "",
    itemsText(order),
    order.notes ? `Note du client : ${order.notes}` : "",
    "", "Planning :", planningText(events),
    adminUrl(cfg) ? `\nAdministration : ${adminUrl(cfg)}` : ""
  ].join("\n");
  return { subject, html: layout({ preheader: `Commande #${num} – retrait ${pickupSummary(order)}`, title: `Nouvelle commande #${num}`, body, cfg, footer: "E-mail automatique (GitHub Actions)." }), text };
}

// ---------- E-mail admin : date de retrait modifiée ----------
export function adminIcsUpdateEmail(order, events, cfg, { previous, removedCount }) {
  const num = shortId(order.id);
  const subject = `Commande #${num} – retrait modifié (${previous} → ${pickupSummary(order).replace(/^les? /, "")})`;
  const body = `
    ${p(`La date de retrait de la commande #${esc(num)} a changé. Le fichier .ics joint <strong>remplace</strong> les événements déjà ajoutés (mêmes identifiants, version supérieure).`)}
    ${removedCount ? p(`${removedCount} événement(s) devenu(s) inutile(s) : ouvrez aussi le fichier d'annulation joint.`) : ""}
    ${h2("Nouveau planning")}
    ${planningTable(events)}
    ${h2("Articles")}
    ${itemsTable(order, { showDates: true, admin: true })}`;
  const text = [`Commande #${num} : retrait modifié (avant : ${previous}).`, "", "Nouveau planning :", planningText(events), "", itemsText(order)].join("\n");
  return { subject, html: layout({ preheader: `Nouveau planning pour la commande #${num}`, title: `Retrait modifié – #${num}`, body, cfg, footer: "E-mail automatique (GitHub Actions)." }), text };
}

// ---------- E-mail admin : commande annulée / refusée ----------
export function adminCancelEmail(order, cfg) {
  const num = shortId(order.id);
  const status = normalizeStatus(order.statut);
  const word = status === "Refusée" ? "refusée" : "annulée";
  const subject = `Commande #${num} ${word} – événements à retirer de l'agenda`;
  const body = `
    <div style="margin:0 0 18px;">${badge(STATUS_INFO[status])}</div>
    ${p(`La commande #${esc(num)} a été ${word}${status === "Annulée" && order.annuleePar === "client" ? " par le client" : ""}. Le fichier .ics joint (annulation) supprime les rappels Courses, Fourneaux et Retrait de votre agenda.`)}
    ${small("Si votre agenda ne les retire pas automatiquement, supprimez-les à la main.")}
    ${h2("Articles")}
    ${itemsTable(order, { showDates: true, admin: true })}`;
  const text = [`Commande #${num} ${word}.`, "Le .ics joint retire les événements de l'agenda.", "", itemsText(order)].join("\n");
  return { subject, html: layout({ preheader: `Commande #${num} ${word}`, title: `Commande #${num} ${word}`, body, cfg, footer: "E-mail automatique (GitHub Actions)." }), text };
}

// ---------- Récap du soir ----------
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

export function digestSubject(d) {
  return `Récap du soir : ${plural(d.openCount, "commande en cours", "commandes en cours")}, ${plural(d.tomorrowPickups.length, "retrait demain", "retraits demain")}`;
}

export function digestEmail(d, cfg) {
  const pickupRows = (list, withDate) => list.length ? `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      ${list.map((x) => `
        <tr>
          <td style="padding:8px 0;border-bottom:1px solid ${C.line};font-family:${SANS};font-size:13px;color:${C.ink};">
            <strong>#${esc(x.num)}</strong> · ${esc(x.contact || "client")}${x.status !== "Prête" && x.status !== "En préparation" ? ` <span style="color:${C.muted};">(${esc(x.status)})</span>` : ""}
            <div style="font-size:12px;color:${C.muted};">${esc(x.items.join(", "))}</div>
          </td>
          <td align="right" style="padding:8px 0;border-bottom:1px solid ${C.line};font-family:${SANS};font-size:12px;color:${C.ink};white-space:nowrap;">${withDate ? esc(formatLongFR(x.date)) : ""}${x.time ? ` ${esc(x.time)}` : ""}</td>
        </tr>`).join("")}
    </table>` : small("Aucun.");

  const taskList = (list) => list.length ? `<ul style="margin:0 0 6px;padding-left:18px;font-family:${SANS};font-size:13px;line-height:1.6;color:${C.ink};">${list.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : small("Rien de prévu.");

  const statusLine = Object.entries(d.byStatus).map(([s, n]) => `${esc(s)} : <strong>${n}</strong>`).join(" · ");

  const body = d.openCount === 0 && d.newToday === 0 ? `
      ${p("Aucune commande en cours. Bonne soirée !")}
      ${small(`Ce message quotidien confirme que les e-mails automatiques fonctionnent (${esc(formatLongFR(d.today))}).`)}`
    : `
      ${p(`<strong>${plural(d.newToday, "nouvelle commande", "nouvelles commandes")}</strong> aujourd'hui · <strong>${plural(d.openCount, "commande en cours", "commandes en cours")}</strong>`)}
      ${d.openCount ? small(statusLine) : p("Aucune commande en cours.")}
      ${h2(`Retraits demain (${esc(formatLongFR(d.tomorrow))})`)}
      ${pickupRows(d.tomorrowPickups, false)}
      ${h2(`Retraits des ${d.upcomingDays} prochains jours`)}
      ${pickupRows(d.weekPickups, true)}
      ${h2("À faire demain")}
      ${small("Courses")}
      ${taskList(d.tasksTomorrow.courses)}
      ${small("Aux fourneaux")}
      ${taskList(d.tasksTomorrow.fourneaux)}
      ${button(adminUrl(cfg), "Ouvrir l'administration")}`;

  const lines = (list) => list.length ? list.map((x) => `- #${x.num} ${x.contact || "client"} : ${x.items.join(", ")}${x.date ? ` (${formatShortFR(x.date)}${x.time ? ` ${x.time}` : ""})` : ""}`).join("\n") : "- aucun";
  const text = d.openCount === 0 && d.newToday === 0
    ? `Récap du soir (${formatLongFR(d.today)})\n\nAucune commande en cours.`
    : [
      `Récap du soir (${formatLongFR(d.today)})`, "",
      `Nouvelles commandes aujourd'hui : ${d.newToday}`,
      `Commandes en cours : ${d.openCount}${d.openCount ? ` (${Object.entries(d.byStatus).map(([s, n]) => `${s} : ${n}`).join(", ")})` : ""}`, "",
      `Retraits demain :`, lines(d.tomorrowPickups), "",
      `Retraits des ${d.upcomingDays} prochains jours :`, lines(d.weekPickups), "",
      "À faire demain — courses :", ...(d.tasksTomorrow.courses.length ? d.tasksTomorrow.courses.map((t) => `- ${t}`) : ["- rien"]),
      "À faire demain — fourneaux :", ...(d.tasksTomorrow.fourneaux.length ? d.tasksTomorrow.fourneaux.map((t) => `- ${t}`) : ["- rien"])
    ].join("\n");

  return { subject: digestSubject(d), html: layout({ preheader: digestSubject(d), title: "Récap du soir", body, cfg, footer: "E-mail automatique quotidien (GitHub Actions) : s'il n'arrive pas un soir, vérifiez l'onglet Actions du dépôt." }), text };
}

// ---------- Alerte d'erreur (aucune donnée personnelle) ----------
export function errorAlertEmail(report, cfg, runUrl) {
  const errs = report?.errors?.length ? report.errors : [{ code: "INCONNU", message: "Le script s'est arrêté avant d'écrire son rapport (installation, secret manquant…)." }];
  const subject = `⚠️ ${cfg.shopName} – erreur des e-mails automatiques (${report?.script || "workflow"})`;
  const body = `
    ${p("Une exécution automatique a échoué. Les e-mails concernés n'ont pas été marqués comme envoyés : ils repartiront au prochain passage une fois le problème réglé.")}
    ${h2("Détail")}
    <ul style="margin:0 0 12px;padding-left:18px;font-family:${SANS};font-size:13px;line-height:1.6;color:${C.ink};">
      ${errs.map((e) => `<li><strong>${esc(e.code || "ERREUR")}</strong>${e.order ? ` (commande #${esc(e.order)})` : ""} : ${esc(e.message)}</li>`).join("")}
    </ul>
    ${small("Vous ne recevrez pas d'autre alerte tant que les exécutions suivantes échouent : une seule alerte par série d'échecs.")}
    ${button(runUrl, "Voir l'exécution sur GitHub")}`;
  const text = ["Une exécution automatique a échoué.", "", ...errs.map((e) => `- ${e.code || "ERREUR"}${e.order ? ` (#${e.order})` : ""} : ${e.message}`), "", runUrl || ""].join("\n");
  return { subject, html: layout({ preheader: "Erreur des e-mails automatiques", title: "Erreur des e-mails automatiques", body, cfg, footer: "Alerte automatique (GitHub Actions)." }), text };
}
