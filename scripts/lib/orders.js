// Commandes : statuts du site, utilitaires et décision « quels e-mails envoyer ? » (fonction pure, testée).
import { isISODate } from "./dates.js";

// Même cycle que js/catalog.js (ORDER_STATUTS) côté site.
export const ORDER_STATUSES = ["En attente", "Acceptée", "En préparation", "Prête", "Retrait partiel", "Retirée", "Refusée", "Annulée"];
export const OPEN_STATUSES = ["En attente", "Acceptée", "En préparation", "Prête", "Retrait partiel"];
export const VOID_STATUSES = ["Refusée", "Annulée"]; // la commande n'aura pas lieu : on retire les événements d'agenda

/** Comme normalizeOrderStatut() du site : « Confirmée » (ancien) = « Acceptée », inconnu = « En attente ». */
export function normalizeStatus(s) {
  if (!s) return "En attente";
  if (s === "Confirmée") return "Acceptée";
  return ORDER_STATUSES.includes(s) ? s : "En attente";
}
export const isOpenStatus = (s) => OPEN_STATUSES.includes(normalizeStatus(s));
export const isVoidStatus = (s) => VOID_STATUSES.includes(normalizeStatus(s));

/** Numéro de commande affiché sur le site (8 premiers caractères de l'id, en majuscules). */
export const shortId = (id) => String(id || "").slice(0, 8).toUpperCase();

/** Clé technique sans accents ni espaces (« En préparation » → « en-preparation »). */
export const slug = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// ---------- Données saisies par les clients : validation / échappement ----------
const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[a-z]{2,}$/i;
export const isValidEmail = (e) => typeof e === "string" && e.length <= 254 && EMAIL_RE.test(e.trim());

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Échappement HTML de toute donnée saisie (nom de parfum, notes du client, e-mail...). */
export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

/** Texte sur une ligne, sans caractères de contrôle (sujets d'e-mail). */
export const oneLine = (v, max = 200) => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);

/** Masque les adresses e-mail dans un texte destiné aux journaux (logs publics sur un dépôt public). */
export const maskEmails = (s) => String(s ?? "").replace(/[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+/g, "[e-mail masqué]");

export const formatPrice = (v) =>
  (Number(v) || 0).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/ | /g, " ") + " €";

/** « Bûche roulée — Praliné » */
export const articleLabel = (a) => (a?.parfum ? `${a.nom} — ${a.parfum}` : String(a?.nom ?? "Article"));

/** Date de retrait d'un article (chaque article a la sienne ; à défaut, celle de la commande). */
export const articleDate = (a, order) => (isISODate(a?.dateRetrait) ? a.dateRetrait : isISODate(order?.dateRetrait) ? order.dateRetrait : null);

/** Heure de retrait éventuelle (champ absent du site aujourd'hui : pris en compte s'il apparaît). */
export const articleTime = (a, order) => a?.heureRetrait || order?.heureRetrait || null;

/** Dates de retrait distinctes, triées. */
export function pickupDates(order) {
  const set = new Set((order?.articles || []).map((a) => articleDate(a, order)).filter(Boolean));
  if (!set.size && isISODate(order?.dateRetrait)) set.add(order.dateRetrait);
  return [...set].sort();
}

/**
 * Empreinte des dates (et heures) de retrait, stockée dans `lastNotifiedPickupDate`.
 * Une seule date → « 2026-12-24 » ; plusieurs → « 2026-12-24,2026-12-31 » ; avec heure → « 2026-12-24T15:00 ».
 */
export function pickupSignature(order) {
  const set = new Set((order?.articles || []).map((a) => {
    const d = articleDate(a, order);
    const t = articleTime(a, order);
    return d ? (t ? `${d}T${t}` : d) : null;
  }).filter(Boolean));
  if (!set.size && isISODate(order?.dateRetrait)) set.add(order.dateRetrait);
  return [...set].sort().join(",");
}

export const clientKey = (status) => `client-${slug(normalizeStatus(status))}`;

/**
 * Décide des e-mails à envoyer pour une commande (aucun effet de bord).
 * Retourne { status, signature, isNew, mails: [{ key, kind }], needsUpdate }.
 * - kind : "admin-new" | "client-status" | "admin-ics-update" | "admin-ics-cancel"
 * - `key` est unique : une clé déjà présente dans `mailsSent` n'est jamais renvoyée
 *   (garantie « jamais deux fois le même e-mail », même si le statut revient en arrière).
 */
export function planNotifications(order) {
  const status = normalizeStatus(order.statut);
  const last = order.lastNotifiedStatus ? normalizeStatus(order.lastNotifiedStatus) : null;
  const signature = pickupSignature(order);
  const sent = new Set(order.mailsSent || []);
  const hasIcs = Array.isArray(order.icsEvents) && order.icsEvents.length > 0;
  const mails = [];

  if (!last) {
    // Nouvelle commande. Annulée / refusée avant même le premier passage : rien à annoncer.
    if (!isVoidStatus(status)) {
      mails.push({ key: "admin-new", kind: "admin-new" });
      mails.push({ key: clientKey(status), kind: "client-status" });
    }
  } else {
    if (status !== last) {
      mails.push({ key: clientKey(status), kind: "client-status" });
      if (isVoidStatus(status) && hasIcs) mails.push({ key: "admin-ics-cancel", kind: "admin-ics-cancel" });
    }
    const pickupChanged = Boolean(order.lastNotifiedPickupDate) && signature !== order.lastNotifiedPickupDate;
    if (pickupChanged && hasIcs && isOpenStatus(status)) {
      mails.push({ key: `admin-ics-update-${(Number(order.icsSequence) || 0) + 1}`, kind: "admin-ics-update" });
    }
  }

  const todo = mails.filter((m) => !sent.has(m.key));
  const needsUpdate = todo.length > 0 || status !== last || signature !== (order.lastNotifiedPickupDate || "");
  return { status, signature, isNew: !last, mails: todo, needsUpdate };
}
