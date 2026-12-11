import { db, auth, authReady } from "./config.js";
import {
  ADMIN_EMAIL, EMAIL_LINK_KEY, ALLERGENES, BEST_ID, DRAFT_ID, isDraft, AUTRE_ID, AUTRE_LABEL, MOIS, ORDER_STATUTS,
  esc, formatPrice, formatDateFR, todayISO, tomorrowISO, catName, isCategoryActive,
  groupByCategory, normalizeStatut, hasSeason, seasonLabel, isInSeason, formatPrixPour,
  normalizeOrderStatut, isOrderOpen, normalizeShopSettings, cleanTag, tagKey, productTags, allTags,
  productParfums, cleanParfumName, parfumKey, articleLabel, formatDisplayPrice, PARFUM_MAX_LENGTH,
  isSpecialCategory, isSpecialLive, SPECIAL_ANIMATIONS, DEFAULT_SPECIAL_PERIOD, normalizeSpecialPeriod,
  specialPeriodLabel, nextSpecialStart, productSpecialIds, monthDay, cleanMonthDay, formatMonthDay,
  prepDays, formatPrepDays, productImages, isOrderable, isPreorder, findParfum
} from "./catalog.js";
import {
  newOrderDraft, lineFromProduct, applyParfum, draftTotal, draftWarnings, validateNewOrder,
  buildNewOrder, resolveClient, isRealUid, CREATE_STATUTS, MAX_QTY as CREATE_MAX_QTY
} from "./order-create.js";
import { DEFAULT_TAB_ORDER, TAB_ORDER_CACHE_KEY, normalizeTabOrder, moveTab, moveTabTo, sameOrder } from "./admin-tabs.js";
import {
  imageToDataUrl, uploadErrorMessage, logUploadError, looksLikeImage,
  isImageSrc, isDataImage, imageChars, formatKo, PHOTO_BUDGET, TARGET_CHARS, DOC_LIMIT
} from "./image-upload.js";
import {
  currentCost, sortHistory, upsertEntry, removeEntry, marginOf, lastChange, pctChange,
  formatPct, formatNum, formatDateShort, globalIndexSeries, lineChartSVG,
  suggestSellingPrice, targetPrice, markupPct, pricingRuleLabel, normalizePricing, DEFAULT_PRICING
} from "./costs.js";
import { normalizeLoyalty, DEFAULT_LOYALTY, pointsFor } from "./loyalty.js";
import { draftFromOrder, editedArticles, editedTotals, describeChanges, validateDraft, buildOrderUpdate, MAX_QTY } from "./order-edit.js";
import {
  buildAccounts, filterAccounts, loyaltyLedger, ACCOUNT_SORTS, orderAccountKey,
  normalizeHidden, serializeHidden, isAccountHidden, setHidden, pruneHidden, inactiveAccounts
} from "./admin-clients.js";
import {
  GRANULARITES, MONTANTS, DATES_REF, saleLines, totals, byPeriod, byProduct, yearsOf, inYear, toCSV, barChartSVG
} from "./compta.js";
import { normalizeConges, closureOn, orderBlock, periodLabel, periodDays } from "./conges.js";
import { createOrderWatcher, showAlert, mountNotifOptIn, notifPermission, orderNumber } from "./web-notify.js";
import {
  collection, onSnapshot, addDoc, updateDoc, setDoc, deleteDoc, doc, serverTimestamp, deleteField
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import {
  GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged,
  sendSignInLinkToEmail, isSignInWithEmailLink, signInWithEmailLink
} from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";

const $ = (id) => document.getElementById(id);
const state = {
  user: null,
  categories: [],
  products: [],
  couts: {},          // prix de revient privés : { [idPâtisserie]: { historique: [...] } }
  recettes: {},       // liens vers les recettes, privés : { [idPâtisserie]: { url } }
  costProduct: null,  // pâtisserie dont le détail est ouvert
  orders: [],
  tab: "commandes",
  orderView: "commande",
  orderFilter: "ACTIVES",
  prodCat: "ALL",
  prodSearch: "",
  pricing: { ...DEFAULT_PRICING },            // réglages du prix suggéré (parametres/prix, privé)
  loyalty: normalizeLoyalty(DEFAULT_LOYALTY), // programme de fidélité (parametres/fidelite, public)
  loyaltyDraft: null,                         // paliers en cours d'édition
  shop: normalizeShopSettings(null),          // réglages de la boutique (parametres/boutique, public)
  dirty: { pricing: false, loyalty: false, shop: false },  // un formulaire en cours d'édition n'est pas écrasé par le temps réel
  priceEdit: null,                            // ajustement de prix en cours : { id, total, motif, annulerRemise }
  clients: [],                                // profils clients/{uid} (e-mail, nom, dates, favoris)
  clientsSearch: "",
  clientsSort: "recent",
  clientSel: null,                            // compte dont la fiche est ouverte (uid)
  hiddenClients: new Map(),                   // clients masqués : id → date du masquage (parametres/admin.clientsMasques)
  clientsShowHidden: false,                   // « Afficher les clients masqués »
  clientsBulk: null,                          // panneau « Masquer les inactifs » : { jamais, uneAncienne, mois }
  compta: { gran: "mois", montant: "ca", annee: null, dateRef: "retrait", attente: false }, // onglet Comptabilité (null = année en cours)
  edit: null,                                 // modification de commande en cours (voir js/order-edit.js)
  create: null,                               // nouvelle commande saisie par l'atelier (voir js/order-create.js)
  tabOrder: [...DEFAULT_TAB_ORDER],           // ordre des onglets (parametres/admin, privé ; voir js/admin-tabs.js)
  conges: []                                  // périodes de fermeture (parametres/conges, voir js/conges.js)
};
let unsubscribers = [];

function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.remove("translate-y-20", "opacity-0");
  clearTimeout(window.__t);
  // Messages longs (erreurs d'envoi détaillées) : affichés plus longtemps pour pouvoir les lire
  window.__t = setTimeout(() => t.classList.add("translate-y-20", "opacity-0"), Math.min(12000, Math.max(2600, String(msg).length * 70)));
}

const isAdmin = (u) => Boolean(u) && u.email === ADMIN_EMAIL && u.emailVerified;
const run = async (fn, okMsg, errMsg) => {
  try { await fn(); if (okMsg) toast(okMsg); }
  catch (err) { console.error(err); toast(errMsg || "Une erreur est survenue"); }
};

// ---------------- Auth ----------------
$("admin-login-google").addEventListener("click", async () => {
  try { await signInWithPopup(auth, new GoogleAuthProvider()); }
  catch { toast("Connexion Google impossible"); }
});
$("signout-btn").addEventListener("click", () => signOut(auth));

// Connexion par lien e-mail (sans mot de passe) : le lien prouve la propriété de l'adresse
$("admin-email-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = $("admin-email").value.trim();
  try {
    await sendSignInLinkToEmail(auth, email, { url: new URL("admin.html", window.location.href).href, handleCodeInApp: true });
    localStorage.setItem(EMAIL_LINK_KEY, email);
    $("admin-info").textContent = `Lien envoyé à ${email}. Ouvrez-le depuis votre messagerie.`;
    $("admin-info").classList.remove("hidden");
  } catch (err) {
    console.error(err);
    toast("Envoi du lien impossible");
  }
});

let linkPending = isSignInWithEmailLink(auth, window.location.href);

async function completeEmailLinkSignIn() {
  if (!linkPending) return;
  try {
    let email = localStorage.getItem(EMAIL_LINK_KEY);
    if (!email) email = window.prompt("Pour confirmer votre connexion, saisissez votre adresse e-mail :");
    if (!email) throw new Error("email manquant");
    await signInWithEmailLink(auth, email.trim(), window.location.href);
    localStorage.removeItem(EMAIL_LINK_KEY);
  } catch (err) {
    console.error(err);
    toast("Lien invalide ou expiré");
  } finally {
    linkPending = false;
    window.history.replaceState(null, "", "admin.html");
    applyUser(auth.currentUser);
  }
}

// Session conservée en cache : restaurée automatiquement au chargement
onAuthStateChanged(auth, (user) => {
  if (!linkPending) applyUser(user);
});
authReady.then(completeEmailLinkSignIn);

function applyUser(user) {
  state.user = user;
  const ok = isAdmin(user);
  $("admin-locked").classList.toggle("hidden", ok);
  $("admin-dashboard").classList.toggle("hidden", !ok);
  $("signout-btn").classList.toggle("hidden", !user);
  $("admin-user-badge").textContent = user?.email || "";
  $("admin-user-badge").classList.toggle("hidden", !user);

  if (!user) {
    $("admin-lock-msg").textContent = "Connectez-vous avec Google ou par lien e-mail avec l'adresse de l'administrateur.";
  } else if (!ok) {
    $("admin-lock-msg").innerHTML = `Compte connecté : <strong>${esc(user.email)}</strong>.<br>L'accès est réservé à l'administrateur.`;
  }

  unsubscribers.forEach((u) => u());
  unsubscribers = [];
  if (ok) startListeners();
}

function startListeners() {
  const handle = (key, after) => (snap) => {
    state[key] = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    after();
  };
  unsubscribers.push(
    onSnapshot(collection(db, "categories"), handle("categories", () => { renderCategories(); renderProductForm(); renderProducts(); renderCosts(); })),
    onSnapshot(collection(db, "patisseries"), handle("products", () => { renderCategories(); renderProducts(); renderCosts(); renderFormTags(); renderCompta(); })),
    onSnapshot(
      collection(db, "couts"),
      (snap) => {
        state.couts = Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]));
        $("costs-error").classList.add("hidden");
        renderCosts();
        renderProducts();
        renderCompta();
      },
      (err) => { console.error(err); $("costs-error").classList.remove("hidden"); }
    ),
    onSnapshot(
      collection(db, "recettes"),
      (snap) => {
        state.recettes = Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]));
        $("recettes-error").classList.add("hidden");
        renderProducts();
        renderOrders();
      },
      (err) => { console.error(err); $("recettes-error").classList.remove("hidden"); }
    ),
    onSnapshot(
      collection(db, "clients"),
      (snap) => {
        state.clients = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        $("clients-error").classList.add("hidden");
        renderClients();
      },
      (err) => { console.error(err); $("clients-error").classList.remove("hidden"); }
    ),
    onSnapshot(
      collection(db, "commandes"),
      (snap) => {
        state.orders = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => (b.createdAt?.toMillis?.() ?? Date.now()) - (a.createdAt?.toMillis?.() ?? Date.now()));
        renderOrders();
        renderClients();
        renderConges();
        renderCompta();
        if (state.edit) renderEditSummary();
        if (state.create) renderCreateSummary();
        if (!snap.metadata.hasPendingWrites) alertAdmin(watchAdminOrders(state.orders));
      },
      (err) => {
        console.error(err);
        $("orders-list").innerHTML = `<p class="text-xs text-red-700">Lecture des commandes refusée. Vérifiez que les règles Firestore (firestore.rules) sont déployées.</p>`;
      }
    ),
    onSnapshot(doc(db, "parametres", "conges"), (snap) => {
      state.conges = normalizeConges(snap.data());
      $("conges-error").classList.add("hidden");
      renderConges();
      if (state.edit) renderEditSummary();
    }, (err) => { console.error(err); $("conges-error").classList.remove("hidden"); }),
    onSnapshot(doc(db, "parametres", "prix"), (snap) => {
      state.pricing = normalizePricing(snap.data());
      renderSettings();
    }, (err) => console.warn("Paramètres de prix :", err)),
    onSnapshot(doc(db, "parametres", "fidelite"), (snap) => {
      state.loyalty = normalizeLoyalty(snap.exists() ? snap.data() : DEFAULT_LOYALTY);
      renderSettings();
      renderClients();
    }, (err) => console.warn("Paramètres de fidélité :", err)),
    onSnapshot(doc(db, "parametres", "boutique"), (snap) => {
      state.shop = normalizeShopSettings(snap.data());
      renderSettings();
    }, (err) => console.warn("Paramètres de la boutique :", err)),
    onSnapshot(doc(db, "parametres", "admin"), (snap) => {
      const order = normalizeTabOrder(snap.data()?.ordreOnglets);
      if (!sameOrder(order, state.tabOrder)) setTabOrder(order);
      state.hiddenClients = normalizeHidden(snap.data()?.clientsMasques);
      renderClients();
    }, (err) => console.warn("Réglages de l'administration (onglets, clients masqués) :", err))
  );
}

// ---------------- Alertes navigateur (nouvelle commande, annulation par un client) ----------------
const watchAdminOrders = createOrderWatcher("johanne_alertes_admin");
const ADMIN_URL = "admin.html#commandes";

function alertAdmin(changes) {
  const events = changes.filter(({ order, before, now }) =>
    (before === undefined && now === "En attente" && !order.creeeParAtelier) ||
    (now === "Annulée" && order.annuleePar === "client"));
  if (events.length > 3) {
    const nouvelles = events.filter((e) => e.now === "En attente").length;
    const annulees = events.length - nouvelles;
    const parts = [nouvelles && `${nouvelles} nouvelle${nouvelles > 1 ? "s" : ""} commande${nouvelles > 1 ? "s" : ""}`, annulees && `${annulees} annulation${annulees > 1 ? "s" : ""}`].filter(Boolean);
    showAlert("Johanne & Cie — commandes", { body: parts.join(" et "), url: ADMIN_URL, tag: "admin-resume" });
    return;
  }
  for (const { order, now } of events) {
    const annulee = now === "Annulée";
    const articles = (order.articles || []).map((a) => `${a.quantity} × ${articleLabel(a)}`).join(", ");
    showAlert(annulee ? `Commande annulée #${orderNumber(order)}` : `Nouvelle commande #${orderNumber(order)}`, {
      body: `${clientLabel(order)} — ${formatPrice(order.total || 0)}${articles ? `\n${articles}` : ""}`,
      url: ADMIN_URL,
      tag: `admin-${order.id}-${now}`
    });
  }
}

mountNotifOptIn($("notif-admin"), {
  texte: "Recevez une alerte à chaque nouvelle commande et à chaque annulation par un client, tant qu'un onglet de l'administration est ouvert (même réduit). Un clic sur l'alerte ouvre les commandes.",
  onTest: () => showAlert("Alerte de test", { body: "Les alertes de commande fonctionnent sur cet appareil.", url: ADMIN_URL, tag: "admin-test" })
});
mountNotifOptIn($("notif-admin-banner"), { texte: "Être alerté à chaque nouvelle commande ou annulation ?" });
if (notifPermission() !== "default") $("notif-admin-banner")?.classList.add("hidden");

// ---------------- Onglets (ordre réglable dans Paramètres) ----------------
const TABS = [...DEFAULT_TAB_ORDER];
const TAB_LABELS = Object.fromEntries([...document.querySelectorAll(".tab-btn")]
  .map((b) => [b.dataset.tab, (b.firstChild?.textContent || b.textContent).trim()]));
const hashTab = () => (TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : null);
let tabChosen = Boolean(hashTab()); // onglet demandé (lien direct ou clic) : l'ordre chargé ensuite ne le change pas

function showTab(tab) {
  state.tab = tab;
  TABS.forEach((t) => $(`tab-${t}`).classList.toggle("hidden", t !== tab));
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("is-active", b.dataset.tab === tab));
  history.replaceState(null, "", `#${tab}`);
}

/** Réordonne la barre d'onglets et la liste des Paramètres ; le 1er onglet est celui ouvert par défaut. */
function applyTabOrder() {
  const nav = $("admin-tabs");
  for (const t of state.tabOrder) {
    const b = nav.querySelector(`.tab-btn[data-tab="${t}"]`);
    if (b) nav.appendChild(b);
  }
  renderTabsOrder();
}

function setTabOrder(order) {
  state.tabOrder = normalizeTabOrder(order);
  try { localStorage.setItem(TAB_ORDER_CACHE_KEY, JSON.stringify(state.tabOrder)); } catch { /* stockage indisponible */ }
  applyTabOrder();
  if (!tabChosen) showTab(state.tabOrder[0]);
}

function saveTabOrder(order) {
  const next = normalizeTabOrder(order);
  if (sameOrder(next, state.tabOrder)) return;
  tabChosen = true; // on est dans Paramètres : on y reste
  setTabOrder(next);
  run(() => setDoc(doc(db, "parametres", "admin"), { ordreOnglets: next, updatedAt: serverTimestamp() }, { merge: true }),
    "Ordre des onglets enregistré", "Erreur d'enregistrement de l'ordre des onglets (règles Firestore déployées ?)");
}

function renderTabsOrder() {
  const box = $("tabs-order-list");
  if (!box) return;
  const n = state.tabOrder.length;
  const arrow = (t, step, i) => {
    const off = (step < 0 && i === 0) || (step > 0 && i === n - 1);
    return `<button type="button" data-action="tabs-move" data-tab="${t}" data-step="${step}" ${off ? "disabled" : ""} class="w-8 h-8 border border-[#2C2A29]/30 hover:border-[#2C2A29] disabled:opacity-30 disabled:cursor-not-allowed" aria-label="${step < 0 ? "Monter" : "Descendre"} l'onglet ${esc(TAB_LABELS[t] || t)}">${step < 0 ? "↑" : "↓"}</button>`;
  };
  box.innerHTML = state.tabOrder.map((t, i) => `
    <li draggable="true" data-tab-row="${t}" class="tab-row flex items-center gap-3 px-3 py-2 bg-white cursor-grab select-none">
      <span class="text-[#7F7973] text-lg leading-none" aria-hidden="true">⠿</span>
      <span class="w-5 text-xs text-[#7F7973] text-right">${i + 1}.</span>
      <span class="flex-1 text-sm">${esc(TAB_LABELS[t] || t)}${i === 0 ? ` <span class="ml-2 text-[10px] uppercase tracking-[0.12em] border border-[#2C2A29]/30 px-1.5 py-0.5 text-[#7F7973]">Ouvert par défaut</span>` : ""}</span>
      ${arrow(t, -1, i)}${arrow(t, 1, i)}
    </li>`).join("");
}

// Glisser-déposer dans la liste des Paramètres (souris ; sur mobile, les flèches)
let dragTab = null;
const tabsList = $("tabs-order-list");
const clearDropMarks = () => tabsList.querySelectorAll(".tab-row").forEach((r) => r.classList.remove("drop-before", "drop-after", "is-dragging"));
const dropAfter = (row, e) => { const r = row.getBoundingClientRect(); return e.clientY > r.top + r.height / 2; };
tabsList.addEventListener("dragstart", (e) => {
  const row = e.target.closest("[data-tab-row]");
  if (!row) return;
  dragTab = row.dataset.tabRow;
  row.classList.add("is-dragging");
  e.dataTransfer.effectAllowed = "move";
  try { e.dataTransfer.setData("text/plain", dragTab); } catch { /* Firefox exige une donnée */ }
});
tabsList.addEventListener("dragover", (e) => {
  const row = e.target.closest("[data-tab-row]");
  if (!dragTab || !row) return;
  e.preventDefault();
  const after = dropAfter(row, e);
  tabsList.querySelectorAll(".tab-row").forEach((r) => r.classList.remove("drop-before", "drop-after"));
  if (row.dataset.tabRow !== dragTab) row.classList.add(after ? "drop-after" : "drop-before");
});
tabsList.addEventListener("drop", (e) => {
  const row = e.target.closest("[data-tab-row]");
  if (!dragTab || !row) return;
  e.preventDefault();
  const next = moveTabTo(state.tabOrder, dragTab, row.dataset.tabRow, dropAfter(row, e));
  dragTab = null;
  clearDropMarks();
  saveTabOrder(next);
});
tabsList.addEventListener("dragend", () => { dragTab = null; clearDropMarks(); });

document.querySelectorAll(".tab-btn").forEach((b) => b.addEventListener("click", () => { tabChosen = true; showTab(b.dataset.tab); }));
// Ordre connu de ce navigateur (cache) appliqué tout de suite ; Firestore le confirme ou le corrige ensuite
state.tabOrder = normalizeTabOrder((() => { try { return JSON.parse(localStorage.getItem(TAB_ORDER_CACHE_KEY)); } catch { return null; } })());
applyTabOrder();
showTab(hashTab() || state.tabOrder[0]);
// Lien direct / retour navigateur : l'onglet suit le hash
window.addEventListener("hashchange", () => {
  const t = hashTab();
  if (t && t !== state.tab) { tabChosen = true; showTab(t); }
});

// =============================================================
// RECETTES (liens privés, collection « recettes » réservée à l'admin)
// =============================================================
/** Lien http(s) valide, sinon "" (refuse javascript:, data:… pour éviter toute injection). */
function cleanRecipeUrl(raw) {
  const v = String(raw || "").trim();
  if (!v) return "";
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : `https://${v}`);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : "";
  } catch { return ""; }
}
const recipeUrl = (id) => cleanRecipeUrl(state.recettes[id]?.url);
/** Petit lien « Recette » (nouvel onglet), ou "" si la pâtisserie n'a pas de recette. */
function recipeLink(id, cls = "") {
  const url = id ? recipeUrl(id) : "";
  return url
    ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="Ouvrir la recette dans un nouvel onglet" class="inline-flex items-center gap-1 text-[10px] uppercase tracking-[0.15em] underline text-[#2C2A29] hover:text-[#7F7973] ${cls}">Recette&nbsp;&#8599;</a>`
    : "";
}
const writeRecipe = (id, url) =>
  url ? setDoc(doc(db, "recettes", id), { url, updatedAt: serverTimestamp() }) : deleteDoc(doc(db, "recettes", id));

// =============================================================
// COMMANDES
// =============================================================
const STATUT_STYLE = {
  "En attente": "bg-amber-50 text-amber-800 border-amber-200",
  "Acceptée": "bg-sky-50 text-sky-800 border-sky-200",
  "En préparation": "bg-violet-50 text-violet-800 border-violet-200",
  "Prête": "bg-emerald-50 text-emerald-800 border-emerald-200",
  "Retrait partiel": "bg-teal-50 text-teal-800 border-teal-200",
  "Retirée": "bg-stone-100 text-stone-600 border-stone-300",
  "Refusée": "bg-red-50 text-red-800 border-red-200",
  "Annulée": "bg-red-50 text-red-800 border-red-200"
};

// Étapes proposées selon le statut : [libellé du bouton, statut visé, style]
const NEXT_STEPS = {
  "En attente": [["Accepter", "Acceptée", "primary"], ["Refuser", "Refusée", "danger"]],
  "Acceptée": [["En préparation", "En préparation", "primary"], ["Refuser", "Refusée", "danger"]],
  "En préparation": [["Marquer prête", "Prête", "primary"]],
  "Prête": [["Marquer retirée", "Retirée", "primary"]],
  "Retrait partiel": [["Marquer retirée", "Retirée", "primary"]]
};
const STEP_CLS = {
  primary: "bg-[#2C2A29] text-[#FDFBF7] hover:bg-[#43403E]",
  danger: "border border-red-300 text-red-700 hover:bg-red-700 hover:text-white"
};
// Horodatage enregistré à chaque étape
const STEP_FIELD = { "Acceptée": "accepteeLe", "Refusée": "refuseeLe", "En préparation": "preparationLe", "Prête": "preteLe", "Retrait partiel": "retraitPartielLe", "Retirée": "retireeLe", "Annulée": "annuleeLe" };

// Chaque article porte sa propre date ; les anciennes commandes n'ont qu'une date globale
const orderArticles = (o) =>
  (o.articles || []).map((a) => ({ ...a, date: a.dateRetrait || o.dateRetrait || "" }));

const shortId = (o) => o.id.slice(0, 8).toUpperCase();
/** Client d'une commande : e-mail, sinon nom (client sans compte, commande saisie par l'atelier). */
const clientLabel = (o) => o?.userEmail || o?.clientNom || "Client";
// Retrait partiel : chaque article peut être remis séparément (ex. précommande retirée plus tard)
const REMISE_STATUTS = ["Acceptée", "En préparation", "Prête", "Retrait partiel", "Retirée"];
const remisCount = (o) => (o.articles || []).filter((a) => a.remis).length;
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const fmtIso = (iso) => (iso ? new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short" }) : "");
const statutOf = (o) => normalizeOrderStatut(o.statut);
const isOpen = isOrderOpen;
const fmtTs = (ts) => (ts?.toDate ? ts.toDate().toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) : "");

function initOrderControls() {
  $("order-filter").innerHTML =
    `<option value="ACTIVES">À traiter (en cours)</option><option value="TOUTES">Toutes</option>` +
    ORDER_STATUTS.map((s) => `<option value="${s}">${s}</option>`).join("");
  $("order-filter").value = state.orderFilter;
  document.querySelectorAll(".order-view-btn").forEach((b) => b.classList.toggle("is-active", b.dataset.orderView === state.orderView));
}
initOrderControls();

$("order-filter").addEventListener("change", (e) => { state.orderFilter = e.target.value; renderOrders(); });
document.querySelectorAll(".order-view-btn").forEach((b) =>
  b.addEventListener("click", () => {
    state.orderView = b.dataset.orderView;
    initOrderControls();
    renderOrders();
  })
);

function renderOrders() {
  const pending = state.orders.filter((o) => statutOf(o) === "En attente").length;
  $("pending-badge").textContent = pending;
  $("pending-badge").classList.toggle("hidden", pending === 0);
  $("order-filter").classList.toggle("hidden", state.orderView === "jour");

  // Le temps réel peut redessiner pendant la saisie d'un ajustement de prix : on garde le curseur
  const active = document.activeElement?.closest?.("[data-action='price-field']");
  const field = active?.dataset.field, caret = active?.selectionStart;
  $("orders-list").innerHTML = state.orderView === "jour" ? renderByDay() : renderByOrder();
  if (field) {
    const el = $("orders-list").querySelector(`[data-action='price-field'][data-field='${field}']`);
    el?.focus();
    try { if (caret != null) el.setSelectionRange(caret, caret); } catch { /* champ numérique */ }
  }
}

function renderByOrder() {
  const list = state.orders.filter((o) => {
    if (state.orderFilter === "TOUTES") return true;
    if (state.orderFilter === "ACTIVES") return isOpen(o);
    return statutOf(o) === state.orderFilter;
  });
  if (!list.length) return `<p class="text-xs text-[#7F7973]">Aucune commande dans cette vue.</p>`;

  return list.map((o) => {
    const placed = o.createdAt?.toDate ? o.createdAt.toDate().toLocaleString("fr-FR") : "À l'instant";
    const statut = statutOf(o);
    const canRemit = REMISE_STATUTS.includes(statut) && (o.articles || []).length > 1;
    const nRemis = remisCount(o), nArt = (o.articles || []).length;
    const lines = orderArticles(o).map((a, i) => `
      <li class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 ${a.remis ? "opacity-60" : ""}">
        <span>${a.quantity} &times; ${a.remis ? `<s>${esc(articleLabel(a))}</s>` : esc(articleLabel(a))} <span class="text-[#7F7973]">(${formatPrice(a.prix * a.quantity)})</span>${a.precommande ? ` <span class="text-[10px] uppercase tracking-[0.12em] border border-[#2C2A29]/30 px-1.5 py-0.5 ml-1">Précommande</span>` : ""}${a.remis ? ` <span class="text-[10px] uppercase tracking-[0.12em] bg-emerald-50 text-emerald-800 border border-emerald-200 px-1.5 py-0.5 ml-1">Remis${a.remisLe ? ` le ${esc(fmtIso(a.remisLe))}` : ""}</span>` : ""}</span>
        <span class="flex items-baseline gap-3">
          ${recipeLink(a.id)}
          <span class="text-[#2C2A29] font-medium">${esc(formatDateFR(a.date))}</span>
          ${canRemit ? `<button type="button" data-action="article-remis" data-id="${esc(o.id)}" data-idx="${i}" class="text-[10px] uppercase tracking-[0.15em] underline ${a.remis ? "text-[#7F7973]" : "text-[#2C2A29]"}">${a.remis ? "Annuler la remise" : "Marquer remis"}</button>` : ""}
        </span>
      </li>`).join("");
    const steps = (NEXT_STEPS[statut] || []).map(([label, to, kind]) =>
      `<button type="button" data-action="order-set" data-id="${esc(o.id)}" data-statut="${esc(to)}" class="px-4 py-2 text-[11px] uppercase tracking-[0.15em] transition-colors ${STEP_CLS[kind]}">${label}</button>`).join("");
    const cancelledByClient = statut === "Annulée" && o.annuleePar === "client";

    return `
      <article id="order-${esc(o.id)}" class="border ${statut === "En attente" ? "border-[#2C2A29]" : "border-[#2C2A29]/15"} bg-white p-5 sm:p-6 space-y-4 scroll-mt-6">
        <div class="flex flex-wrap items-start justify-between gap-3 border-b border-[#2C2A29]/10 pb-3">
          <div>
            <span class="text-[10px] uppercase tracking-[0.2em] text-[#7F7973]">Commande #${esc(shortId(o))}</span>
            <p class="text-sm font-medium mt-0.5"><button type="button" data-action="client-open" data-id="${esc(accountKey(o))}" class="hover:underline underline-offset-4 text-left" title="Voir le compte, la fidélité et les commandes de ce client">${esc(clientLabel(o))}</button></p>
            ${o.clientNom && o.userEmail ? `<p class="text-xs text-[#7F7973]">${esc(o.clientNom)}</p>` : ""}
            <p class="text-[10px] text-[#7F7973] mt-0.5">${o.creeeParAtelier ? "Saisie par l'atelier" : "Passée"} le ${esc(placed)}${o.creeeParAtelier && !o.userId ? " &bull; client sans compte boutique" : ""}</p>
          </div>
          <div class="text-right space-y-2">
            <span class="font-serif text-xl">${formatPrice(o.total)}</span>
            <div><span class="inline-block text-[11px] px-2 py-0.5 border ${STATUT_STYLE[statut] || ""}">${esc(statut)}${statut === "Retrait partiel" ? ` ${nRemis}/${nArt}` : ""}</span></div>
            ${statut !== "Retrait partiel" && nRemis && nRemis < nArt ? `<div><span class="inline-block text-[11px] px-2 py-0.5 border bg-emerald-50 text-emerald-800 border-emerald-200">Retrait partiel ${nRemis}/${nArt}</span></div>` : ""}
          </div>
        </div>
        <ul class="text-xs space-y-1.5">${lines}</ul>
        ${o.remise?.montant ? `<p class="text-xs text-[#7F7973]">Sous-total ${formatPrice(o.sousTotal ?? (o.total + o.remise.montant))} &bull; remise fidélité −${formatPrice(o.remise.montant)} (−${o.remise.pct} %, ${o.remise.points} pts)</p>` : ""}
        ${o.remiseAnnulee ? `<p class="text-xs text-[#7F7973]">Remise fidélité annulée (−${o.remiseAnnulee.pct} %, ${o.remiseAnnulee.points} pts rendus au client).</p>` : ""}
        ${o.prixAjuste ? `<p class="text-xs text-[#7F7973]">Prix ajusté${fmtTs(o.prixAjuste.le) ? ` le ${esc(fmtTs(o.prixAjuste.le))}` : ""} : ${formatPrice(o.prixAjuste.ancien)} → ${formatPrice(o.total)}${o.prixAjuste.motif ? ` &bull; ${esc(o.prixAjuste.motif)}` : ""}</p>` : ""}
        ${modificationsHtml(o)}
        ${state.priceEdit?.id === o.id ? priceEditor(o) : ""}
        ${o.notes ? `<div class="bg-[#FDFBF7] p-3 border border-[#2C2A29]/10 text-xs text-[#7F7973]"><strong class="text-[#2C2A29]">Note atelier :</strong> ${esc(o.notes)}</div>` : ""}
        ${cancelledByClient ? `<p class="text-xs bg-red-50 border border-red-200 text-red-800 p-3">Annulée par le client${fmtTs(o.annuleeLe) ? ` le ${esc(fmtTs(o.annuleeLe))}` : ""}.</p>` : ""}
        ${statut === "Refusée" && o.motifRefus ? `<p class="text-xs text-[#7F7973]"><strong class="text-[#2C2A29]">Motif du refus :</strong> ${esc(o.motifRefus)}</p>` : ""}
        <div class="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div class="flex flex-wrap gap-2">${steps}</div>
          <div class="flex items-center gap-4">
            <label class="text-[10px] uppercase tracking-[0.15em] text-[#7F7973] flex items-center gap-2">Statut
              <select data-action="order-status" data-id="${esc(o.id)}" class="px-2 py-1 text-xs border border-[#2C2A29]/30 bg-[#FDFBF7] normal-case tracking-normal focus:outline-none">
                ${ORDER_STATUTS.map((s) => `<option ${s === statut ? "selected" : ""}>${s}</option>`).join("")}
              </select>
            </label>
            <button type="button" data-action="order-edit" data-id="${esc(o.id)}" class="text-[10px] uppercase tracking-[0.15em] underline">Modifier la commande</button>
            ${state.priceEdit?.id === o.id ? "" : `<button type="button" data-action="price-edit" data-id="${esc(o.id)}" class="text-[10px] uppercase tracking-[0.15em] underline">Modifier le prix</button>`}
            <button type="button" data-action="order-delete" data-id="${esc(o.id)}" class="text-[10px] uppercase tracking-[0.15em] text-red-700 underline">Supprimer</button>
          </div>
        </div>
      </article>`;
  }).join("");
}

/** Change le statut d'une commande (avec motif facultatif en cas de refus). */
function setOrderStatus(id, statut) {
  const extra = {};
  if (statut === "Refusée") {
    const motif = window.prompt("Motif du refus (facultatif, affiché au client) :", "");
    if (motif === null) return; // abandon
    if (motif.trim()) extra.motifRefus = motif.trim();
  }
  if (statut === "Retirée" || statut === "Retrait partiel") {
    // Plusieurs articles encore à remettre : l'atelier choisit lesquels partent aujourd'hui
    const o = state.orders.find((x) => x.id === id);
    const restants = (o?.articles || []).filter((a) => !a.remis).length;
    if ((o?.articles || []).length > 1 && restants > 0) return openPickupModal(id, statut);
    if (statut === "Retrait partiel") return toast("Retrait partiel impossible : choisissez « Retirée »");
  }
  if (STEP_FIELD[statut]) extra[STEP_FIELD[statut]] = serverTimestamp();
  if (statut === "Retirée") {
    // Retrait global : les articles pas encore remis le sont maintenant
    const o = state.orders.find((x) => x.id === id);
    const now = new Date().toISOString();
    if (o?.articles?.some((a) => !a.remis)) {
      extra.articles = o.articles.map((a) => (a.remis ? a : { ...a, remis: true, remisLe: now }));
    }
    extra.retraitPartiel = false;
  }
  run(() => updateDoc(doc(db, "commandes", id), { statut, ...extra }), `Commande : ${statut.toLowerCase()}`);
}

// ---------- Retrait : choix des articles remis au client ----------
let pickup = null; // { id, statut visé, checked: Set des index cochés }
let focusBeforePickup = null;

/** Ouvre la popup de retrait ; les articles à retirer aujourd'hui sont cochés d'office. */
function openPickupModal(id, statutVise) {
  const o = state.orders.find((x) => x.id === id);
  if (!o) return;
  const today = todayISO();
  const checked = new Set();
  orderArticles(o).forEach((a, i) => { if (!a.remis && a.date === today) checked.add(i); });
  pickup = { id, statutVise, checked, nbArticles: o.articles.length };
  focusBeforePickup = document.activeElement;
  renderPickupModal();
  $("pickup-modal").classList.remove("hidden");
  $("pickup-modal-body").querySelector("input[type=checkbox]:not(:disabled)")?.focus();
}

function renderPickupModal() {
  const o = state.orders.find((x) => x.id === pickup?.id);
  if (!o) return closePickupModal();
  const today = todayISO();
  const arts = orderArticles(o);
  const dejaRemis = arts.filter((a) => a.remis).length;
  const total = dejaRemis + pickup.checked.size;
  const toutes = total === arts.length;
  const dateTag = (d) => !d ? "" : d === today ? "Aujourd'hui" : d < today ? "En retard" : "";

  const ligne = (a, i) => {
    const tag = dateTag(a.date);
    if (a.remis) {
      return `
        <li class="flex items-start gap-3 p-3 opacity-60">
          <input type="checkbox" checked disabled class="mt-0.5 accent-[#2C2A29]" aria-label="${esc(articleLabel(a))} : déjà retiré" />
          <span class="flex-1">${a.quantity} &times; ${esc(articleLabel(a))}<span class="block text-[11px] text-[#7F7973]">Déjà retiré${a.remisLe ? ` le ${esc(fmtIso(a.remisLe))}` : ""}</span></span>
        </li>`;
    }
    return `
      <li>
        <label class="flex items-start gap-3 p-3 cursor-pointer hover:bg-[#FDFBF7]">
          <input type="checkbox" data-action="pickup-check" data-idx="${i}" ${pickup.checked.has(i) ? "checked" : ""} class="mt-0.5 accent-[#2C2A29]" />
          <span class="flex-1">${a.quantity} &times; ${esc(articleLabel(a))}${a.precommande ? ` <span class="text-[10px] uppercase tracking-[0.12em] border border-[#2C2A29]/30 px-1.5 py-0.5 ml-1">Précommande</span>` : ""}
            <span class="block text-[11px] text-[#7F7973]">Retrait prévu ${esc(formatDateFR(a.date))}</span></span>
          ${tag ? `<span class="text-[10px] uppercase tracking-[0.12em] px-1.5 py-0.5 border ${tag === "En retard" ? "bg-red-50 text-red-800 border-red-200" : "bg-[#2C2A29] text-[#FDFBF7] border-[#2C2A29]"}">${tag}</span>` : ""}
        </label>
      </li>`;
  };

  const issue = !pickup.checked.size
    ? "Cochez au moins un article."
    : toutes ? "Tous les articles seront retirés : la commande passera « Retirée »."
    : `${total} article${total > 1 ? "s" : ""} sur ${arts.length} retiré${total > 1 ? "s" : ""} : la commande passera « Retrait partiel ».`;

  $("pickup-modal-body").innerHTML = `
    <div class="space-y-1">
      <h3 id="pickup-modal-title" class="font-serif text-2xl">Qu'est-ce qui part aujourd'hui ?</h3>
      <p class="text-sm text-[#7F7973]">Commande #${esc(shortId(o))} &bull; ${esc(clientLabel(o))}. Les articles prévus aujourd'hui sont cochés.</p>
    </div>
    <ul class="border border-[#2C2A29]/15 bg-white divide-y divide-[#2C2A29]/10 text-sm">${arts.map(ligne).join("")}</ul>
    <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
      <p class="${pickup.checked.size ? "text-[#2C2A29]" : "text-amber-800"}" aria-live="polite">${issue}</p>
      <button type="button" data-action="pickup-all" class="text-[10px] uppercase tracking-[0.15em] underline">${arts.some((a, i) => !a.remis && !pickup.checked.has(i)) ? "Tout cocher" : "Tout décocher"}</button>
    </div>
    <div class="flex flex-col-reverse sm:flex-row gap-3">
      <button type="button" data-action="pickup-cancel" class="flex-1 px-4 py-3 border border-[#2C2A29] text-xs uppercase tracking-[0.15em] hover:bg-[#2C2A29] hover:text-[#FDFBF7] transition-colors">Annuler</button>
      <button type="button" data-action="pickup-save" ${pickup.checked.size ? "" : "disabled"} class="flex-1 px-4 py-3 bg-[#2C2A29] text-[#FDFBF7] text-xs uppercase tracking-[0.15em] hover:bg-[#43403E] transition-colors disabled:opacity-40 disabled:cursor-not-allowed">${toutes ? "Marquer retirée" : "Valider le retrait partiel"}</button>
    </div>`;
}

function closePickupModal() {
  pickup = null;
  $("pickup-modal").classList.add("hidden");
  $("pickup-modal-body").innerHTML = "";
  focusBeforePickup?.focus?.();
  focusBeforePickup = null;
}

function savePickup() {
  const o = state.orders.find((x) => x.id === pickup?.id);
  if (!o || !pickup.checked.size) return;
  if ((o.articles || []).length !== pickup.nbArticles) {
    toast("La commande a changé entre-temps : vérifiez la sélection");
    return renderPickupModal();
  }
  const now = new Date().toISOString();
  const articles = o.articles.map((a, i) => (pickup.checked.has(i) && !a.remis ? { ...a, remis: true, remisLe: now } : a));
  const n = articles.filter((a) => a.remis).length;
  const upd = { articles };
  let msg;
  if (n === articles.length) {
    Object.assign(upd, { statut: "Retirée", retireeLe: serverTimestamp(), retraitPartiel: false });
    msg = "Commande : retirée";
  } else {
    Object.assign(upd, { statut: "Retrait partiel", retraitPartielLe: serverTimestamp(), retraitPartiel: true });
    msg = `Retrait partiel ${n}/${articles.length}`;
  }
  const id = o.id;
  closePickupModal();
  run(() => updateDoc(doc(db, "commandes", id), upd), msg);
}

/** Remise (ou annulation de la remise) d'un seul article. Tout remis → « Retirée », une partie → « Retrait partiel ». */
function toggleArticleRemis(id, idx) {
  const o = state.orders.find((x) => x.id === id);
  if (!o?.articles?.[idx]) return;
  const articles = o.articles.map((a) => ({ ...a }));
  const a = articles[idx];
  if (a.remis) { delete a.remis; delete a.remisLe; }
  else { a.remis = true; a.remisLe = new Date().toISOString(); }
  const n = articles.filter((x) => x.remis).length;
  const upd = { articles, retraitPartiel: n > 0 && n < articles.length };
  let msg = a.remis ? `« ${articleLabel(a)} » remis` : `Remise de « ${articleLabel(a)} » annulée`;
  if (n === articles.length) {
    upd.statut = "Retirée";
    upd.retireeLe = serverTimestamp();
    msg = "Tout est remis : commande retirée";
  } else if (n > 0) {
    if (statutOf(o) !== "Retrait partiel") {
      upd.statut = "Retrait partiel";
      upd.retraitPartielLe = serverTimestamp();
    }
  } else if (["Retrait partiel", "Retirée"].includes(statutOf(o))) {
    upd.statut = "Prête"; // plus rien n'est parti
  }
  run(() => updateDoc(doc(db, "commandes", id), upd), msg);
}

/** Formulaire d'ajustement du prix d'une commande. */
function priceEditor(o) {
  const d = state.priceEdit;
  return `
    <div class="border border-[#2C2A29] bg-[#FDFBF7] p-4 space-y-3 text-xs">
      <p class="text-[11px] uppercase tracking-[0.15em]">Modifier le prix de la commande</p>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label class="space-y-1"><span class="block text-[10px] uppercase tracking-[0.15em] text-[#7F7973]">Nouveau total (€)</span>
          <input type="number" min="0" step="0.01" value="${esc(d.total)}" data-action="price-field" data-field="total" class="w-full px-3 py-2 text-sm border border-[#2C2A29]/30 bg-white focus:outline-none focus:border-[#2C2A29]" /></label>
        <label class="space-y-1"><span class="block text-[10px] uppercase tracking-[0.15em] text-[#7F7973]">Motif (affiché au client, facultatif)</span>
          <input type="text" maxlength="200" value="${esc(d.motif)}" data-action="price-field" data-field="motif" placeholder="Ex : remise non valable" class="w-full px-3 py-2 text-sm border border-[#2C2A29]/30 bg-white focus:outline-none focus:border-[#2C2A29]" /></label>
      </div>
      ${o.remise ? `<label class="flex items-center gap-2"><input type="checkbox" data-action="price-remise" ${d.annulerRemise ? "checked" : ""} class="accent-[#2C2A29]" /> Annuler la remise fidélité (−${formatPrice(o.remise.montant)}) et rendre les ${o.remise.points} pts au client</label>` : ""}
      <p class="text-[#7F7973]">Actuel : ${formatPrice(o.total)}${o.sousTotal != null ? ` (sous-total ${formatPrice(o.sousTotal)})` : ""}. Les points de fidélité gagnés suivent le nouveau total.</p>
      <div class="flex gap-3">
        <button type="button" data-action="price-save" data-id="${esc(o.id)}" class="px-4 py-2 bg-[#2C2A29] text-[#FDFBF7] text-[11px] uppercase tracking-[0.15em] hover:bg-[#43403E]">Enregistrer</button>
        <button type="button" data-action="price-cancel" class="px-4 py-2 border border-[#2C2A29]/40 text-[11px] uppercase tracking-[0.15em]">Annuler</button>
      </div>
    </div>`;
}

function savePriceEdit(id) {
  const o = state.orders.find((x) => x.id === id);
  const d = state.priceEdit;
  if (!o || d?.id !== id) return;
  const raw = String(d.total).replace(",", ".").trim();
  const total = round2(raw);
  if (raw === "" || !(total >= 0)) return toast("Total invalide");
  const upd = {};
  if (d.annulerRemise && o.remise) { upd.remise = null; upd.remiseAnnulee = o.remise; }
  if (total !== round2(o.total)) {
    upd.total = total;
    upd.prixAjuste = { ancien: o.prixAjuste?.ancien ?? o.total, motif: d.motif.trim(), le: serverTimestamp() };
  } else if (o.prixAjuste && d.motif.trim() !== (o.prixAjuste.motif || "")) {
    upd.prixAjuste = { ...o.prixAjuste, motif: d.motif.trim() };
  }
  if (!Object.keys(upd).length) { state.priceEdit = null; renderOrders(); return; }
  run(async () => {
    await updateDoc(doc(db, "commandes", id), upd);
    state.priceEdit = null;
    renderOrders();
  }, "Prix de la commande mis à jour", "Erreur lors de la mise à jour du prix");
}

// Planning de production : tout ce qu'il faut préparer, jour par jour
function renderByDay() {
  const days = new Map();
  for (const o of state.orders.filter(isOpen)) {
    for (const a of orderArticles(o)) {
      if (a.remis) continue; // déjà remis au client
      if (!days.has(a.date)) days.set(a.date, []);
      days.get(a.date).push({ ...a, order: o });
    }
  }
  if (!days.size) return `<p class="text-xs text-[#7F7973]">Rien à préparer pour le moment.</p>`;

  const today = todayISO(), tomorrow = tomorrowISO();
  const keys = [...days.keys()].sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));

  return keys.map((date) => {
    const lines = days.get(date);
    const totals = new Map();
    // une ligne par recette ET par parfum (« Bûche roulée — Praliné »), triées pour que les parfums d'une recette se suivent
    lines.forEach((l) => {
      const t = totals.get(articleLabel(l)) || { q: 0, id: l.id };
      t.q += l.quantity;
      totals.set(articleLabel(l), t);
    });
    const sortedTotals = [...totals].sort((a, b) => a[0].localeCompare(b[0], "fr"));
    const tag = !date ? "" : date < today ? "En retard" : date === today ? "Aujourd'hui" : date === tomorrow ? "Demain" : "";
    const tagCls = date && date < today ? "bg-red-50 text-red-800 border-red-200" : "bg-[#2C2A29] text-[#FDFBF7] border-[#2C2A29]";

    return `
      <article class="border border-[#2C2A29]/15 bg-white p-5 sm:p-6 space-y-4">
        <div class="flex flex-wrap items-center gap-3 border-b border-[#2C2A29]/10 pb-3">
          <h3 class="font-serif text-xl capitalize">${esc(formatDateFR(date))}</h3>
          ${tag ? `<span class="text-[10px] uppercase tracking-[0.15em] px-2 py-0.5 border ${tagCls}">${tag}</span>` : ""}
        </div>
        <div>
          <p class="text-[10px] uppercase tracking-[0.18em] text-[#7F7973] mb-1">À préparer</p>
          <p class="text-sm">${sortedTotals.map(([n, t]) => `<strong>${t.q}&times;</strong> ${esc(n)}${recipeLink(t.id, "ml-1")}`).join(" &nbsp;&bull;&nbsp; ")}</p>
        </div>
        <ul class="text-xs space-y-1 text-[#7F7973]">
          ${lines.map((l) => `<li>${l.quantity} &times; ${esc(articleLabel(l))} &mdash; #${esc(shortId(l.order))} &middot; ${esc(clientLabel(l.order))} &middot; <em>${esc(statutOf(l.order))}</em></li>`).join("")}
        </ul>
      </article>`;
  }).join("");
}

// ---------- Modification d'une commande (quantités, prix, dates, articles) ----------
// Possible à tout moment, même après coup : ex. 2 fournées de cookies acceptées, plus assez de beurre → 1.
// Calculs : js/order-edit.js. Le total, la remise fidélité (même %) et donc les points suivent.
const accountKey = orderAccountKey;
let focusBeforeEdit = null;

/** Historique des modifications d'une commande (admin). */
function modificationsHtml(o) {
  const mods = Array.isArray(o.modifications) ? o.modifications : [];
  if (!mods.length) return "";
  return `
    <details class="text-xs border border-[#2C2A29]/10 bg-[#FDFBF7] p-3" ${mods.length === 1 ? "open" : ""}>
      <summary class="cursor-pointer text-[#7F7973]">Commande modifiée ${mods.length} fois &mdash; dernière le ${esc(new Date(mods.at(-1).le).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }))}</summary>
      <ul class="mt-2 space-y-2">
        ${mods.slice().reverse().map((m) => `
          <li class="border-l-2 border-[#2C2A29]/20 pl-3">
            <span class="text-[#7F7973]">${esc(new Date(m.le).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }))} &bull; ${formatPrice(m.ancienTotal)} → ${formatPrice(m.nouveauTotal)}${m.motif ? ` &bull; « ${esc(m.motif)} »` : ""}</span>
            <ul class="list-disc pl-4">${(m.changes || []).map((c) => `<li>${esc(c)}</li>`).join("")}</ul>
          </li>`).join("")}
      </ul>
    </details>`;
}

function openEditModal(id) {
  const o = state.orders.find((x) => x.id === id);
  if (!o) return;
  if ($("edit-modal").classList.contains("hidden")) focusBeforeEdit = document.activeElement;
  state.edit = draftFromOrder(o);
  $("edit-modal").classList.remove("hidden");
  renderEditModal();
  $("edit-modal-body").querySelector("[data-action='edit-field'][data-field='quantity']")?.focus();
}

function closeEditModal() {
  state.edit = null;
  $("edit-modal").classList.add("hidden");
  $("edit-modal-body").innerHTML = "";
  focusBeforeEdit?.focus?.();
  focusBeforeEdit = null;
}

const editLine = (kind, idx) => (kind === "ajout" ? state.edit?.ajouts[idx] : state.edit?.lignes[idx]);

/** Reporte un champ saisi dans le brouillon (quantité, prix, date, pâtisserie ou parfum ajoutés). */
function applyEditField(el) {
  const l = editLine(el.dataset.kind, Number(el.dataset.idx));
  if (!l) return;
  const f = el.dataset.field;
  if (f === "quantity") l.quantity = el.value === "" ? "" : Math.max(0, Math.min(MAX_QTY, Math.floor(Number(el.value) || 0)));
  else if (f === "prix") l.prix = el.value.replace(",", ".");
  else if (f === "dateRetrait") l.dateRetrait = el.value;
  else if (f === "id") {
    const p = state.products.find((x) => x.id === el.value);
    const pf = p ? productParfums(p) : [];
    const first = pf.find((x) => x.dispo) || pf[0];
    Object.assign(l, {
      id: p?.id || "", nom: p?.nom || "", parfum: first?.nom || "",
      prix: p ? String(first ? first.prix : Number(p.prix) || 0) : "",
      prepLeadDays: p ? prepDays(p) : null,
      precommande: p ? isPreorder(p) : false
    });
  } else if (f === "parfum") {
    const p = state.products.find((x) => x.id === l.id);
    const pf = p ? findParfum(p, el.value) : null;
    l.parfum = pf?.nom || "";
    if (pf) l.prix = String(pf.prix);
  }
}

function renderEditModal() {
  const d = state.edit;
  const o = d && state.orders.find((x) => x.id === d.id);
  if (!o) { if (d) toast("Commande introuvable (supprimée ?)"); return closeEditModal(); }
  const statut = statutOf(o);
  const changed = JSON.stringify(o.articles || []) !== d.empreinte;
  const inp = "px-2 py-1.5 text-sm border border-[#2C2A29]/30 bg-white focus:outline-none focus:border-[#2C2A29]";
  const stepBtn = (kind, i, step, label) =>
    `<button type="button" data-action="edit-step" data-kind="${kind}" data-idx="${i}" data-step="${step}" class="w-8 h-8 border border-[#2C2A29]/30 hover:border-[#2C2A29] text-base leading-none" aria-label="${label}">${step > 0 ? "+" : "&minus;"}</button>`;
  const qtyCtl = (kind, i, q, label) => `
    <div class="flex items-center gap-1">
      ${stepBtn(kind, i, -1, `Une de moins : ${esc(label)}`)}
      <input type="number" min="0" max="${MAX_QTY}" step="1" inputmode="numeric" value="${esc(q)}" data-action="edit-field" data-kind="${kind}" data-idx="${i}" data-field="quantity" class="${inp} w-14 text-center" aria-label="Quantité : ${esc(label)}" />
      ${stepBtn(kind, i, 1, `Une de plus : ${esc(label)}`)}
    </div>`;

  const lignes = d.lignes.map((l, i) => {
    const a = o.articles?.[l.orig];
    if (!a) return "";
    const label = articleLabel(a);
    const removed = Number(l.quantity) === 0;
    const q0 = Number(a.quantity) || 1;
    return `
      <li class="p-3 space-y-2 ${removed ? "bg-red-50/60" : ""}">
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <span class="text-sm ${removed ? "line-through text-[#7F7973]" : ""}">${esc(label)}${a.remis ? ` <span class="text-[10px] uppercase tracking-[0.12em] bg-emerald-50 text-emerald-800 border border-emerald-200 px-1.5 py-0.5 ml-1">Déjà remis</span>` : ""}${a.precommande ? ` <span class="text-[10px] uppercase tracking-[0.12em] border border-[#2C2A29]/30 px-1.5 py-0.5 ml-1">Précommande</span>` : ""}</span>
          <span class="text-[11px] text-[#7F7973]">Commandé : ${q0} &times; ${formatPrice(a.prix)}</span>
        </div>
        <div class="flex flex-wrap items-end gap-3">
          <div><span class="block text-[10px] uppercase tracking-[0.15em] text-[#7F7973] mb-1">Quantité</span>${qtyCtl("ligne", i, l.quantity, label)}</div>
          <label><span class="block text-[10px] uppercase tracking-[0.15em] text-[#7F7973] mb-1">Prix unitaire (€)</span>
            <input type="number" min="0" step="0.01" value="${esc(l.prix)}" data-action="edit-field" data-kind="ligne" data-idx="${i}" data-field="prix" class="${inp} w-24" /></label>
          <label><span class="block text-[10px] uppercase tracking-[0.15em] text-[#7F7973] mb-1">Retrait</span>
            <input type="date" value="${esc(l.dateRetrait)}" data-action="edit-field" data-kind="ligne" data-idx="${i}" data-field="dateRetrait" class="${inp}" /></label>
          <button type="button" data-action="edit-remove" data-kind="ligne" data-idx="${i}" class="ml-auto text-[10px] uppercase tracking-[0.15em] underline ${removed ? "" : "text-red-700"}">${removed ? "Remettre" : "Retirer"}</button>
        </div>
      </li>`;
  }).join("");

  const products = [...state.products].sort((a, b) => String(a.nom).localeCompare(String(b.nom), "fr"));
  const ajouts = d.ajouts.map((x, i) => {
    const p = state.products.find((y) => y.id === x.id);
    const pf = p ? productParfums(p) : [];
    const warn = p && !isOrderable(p) ? `<p class="text-[11px] text-amber-800">Attention : « ${esc(p.nom)} » est ${esc(normalizeStatut(p.statut).toLowerCase())} en boutique.</p>` : "";
    return `
      <li class="p-3 space-y-2 bg-emerald-50/40">
        <div class="flex flex-wrap items-end gap-3">
          <label class="flex-1 min-w-[12rem]"><span class="block text-[10px] uppercase tracking-[0.15em] text-[#7F7973] mb-1">Pâtisserie ajoutée</span>
            <select data-action="edit-field" data-kind="ajout" data-idx="${i}" data-field="id" class="${inp} w-full">
              <option value="">Choisir…</option>
              ${products.map((p) => `<option value="${esc(p.id)}" ${p.id === x.id ? "selected" : ""}>${esc(p.nom)}${isDraft(p) ? " (brouillon)" : ""}</option>`).join("")}
            </select></label>
          ${pf.length ? `<label><span class="block text-[10px] uppercase tracking-[0.15em] text-[#7F7973] mb-1">Parfum</span>
            <select data-action="edit-field" data-kind="ajout" data-idx="${i}" data-field="parfum" class="${inp}">
              ${pf.map((y) => `<option value="${esc(y.nom)}" ${parfumKey(y.nom) === parfumKey(x.parfum) ? "selected" : ""}>${esc(y.nom)} — ${formatPrice(y.prix)}${y.dispo ? "" : " (épuisé)"}</option>`).join("")}
            </select></label>` : ""}
          <button type="button" data-action="edit-remove" data-kind="ajout" data-idx="${i}" class="text-[10px] uppercase tracking-[0.15em] underline text-red-700">Enlever</button>
        </div>
        <div class="flex flex-wrap items-end gap-3">
          <div><span class="block text-[10px] uppercase tracking-[0.15em] text-[#7F7973] mb-1">Quantité</span>${qtyCtl("ajout", i, x.quantity, x.nom || "article ajouté")}</div>
          <label><span class="block text-[10px] uppercase tracking-[0.15em] text-[#7F7973] mb-1">Prix unitaire (€)</span>
            <input type="number" min="0" step="0.01" value="${esc(x.prix)}" data-action="edit-field" data-kind="ajout" data-idx="${i}" data-field="prix" class="${inp} w-24" /></label>
          <label><span class="block text-[10px] uppercase tracking-[0.15em] text-[#7F7973] mb-1">Retrait</span>
            <input type="date" value="${esc(x.dateRetrait)}" data-action="edit-field" data-kind="ajout" data-idx="${i}" data-field="dateRetrait" class="${inp}" /></label>
        </div>
        ${warn}
      </li>`;
  }).join("");

  const apres = ["Prête", "Retrait partiel", "Retirée"].includes(statut);
  const vide = ["Refusée", "Annulée"].includes(statut);
  $("edit-modal-body").innerHTML = `
    <div class="space-y-1">
      <h3 id="edit-modal-title" class="font-serif text-2xl">Modifier la commande #${esc(shortId(o))}</h3>
      <p class="text-sm text-[#7F7973]">${esc(clientLabel(o))} &bull; <span class="inline-block text-[11px] px-2 py-0.5 border ${STATUT_STYLE[statut] || ""}">${esc(statut)}</span></p>
    </div>
    ${changed ? `<div class="text-xs bg-amber-50 border border-amber-200 text-amber-900 p-3 flex flex-wrap items-center justify-between gap-2"><span>La commande a changé entre-temps (autre onglet, retrait…).</span><button type="button" data-action="order-edit" data-id="${esc(o.id)}" class="underline uppercase tracking-[0.12em] text-[10px]">Repartir de la version actuelle</button></div>` : ""}
    ${apres ? `<p class="text-xs bg-white border border-[#2C2A29]/15 p-3 text-[#7F7973]">Commande déjà « ${esc(statut)} » : la modification après coup reste possible (ex. un article non fourni). Un article ajouté et pas encore remis repasse la commande en retrait partiel.</p>` : ""}
    ${vide ? `<p class="text-xs bg-red-50 border border-red-200 text-red-800 p-3">Commande « ${esc(statut)} » : elle ne compte ni dans le planning ni dans la fidélité, même modifiée.</p>` : ""}
    <ul class="border border-[#2C2A29]/15 bg-white divide-y divide-[#2C2A29]/10">${lignes}${ajouts}</ul>
    <button type="button" data-action="edit-add" class="px-3 py-1.5 border border-[#2C2A29] text-[11px] uppercase tracking-[0.12em] hover:bg-[#2C2A29] hover:text-[#FDFBF7] transition-colors">+ Ajouter un article</button>
    <label class="block"><span class="block text-[10px] uppercase tracking-[0.15em] text-[#7F7973] mb-1">Motif (affiché au client, facultatif)</span>
      <input type="text" maxlength="300" value="${esc(d.motif)}" data-action="edit-motif" placeholder="Ex : plus assez de beurre pour la 2e fournée" class="${inp} w-full" /></label>
    ${o.remise ? `<label class="flex items-start gap-2 text-xs"><input type="checkbox" data-action="edit-remise" ${d.garderRemise ? "" : "checked"} class="mt-0.5 accent-[#2C2A29]" /> <span>Annuler la remise fidélité et rendre les ${esc(o.remise.points)} pts au client <span class="block text-[#7F7973]">Sinon, la remise de −${esc(o.remise.pct)} % est recalculée sur le nouveau sous-total.</span></span></label>` : ""}
    <div id="edit-summary" aria-live="polite"></div>
    <div class="flex flex-col-reverse sm:flex-row gap-3">
      <button type="button" data-action="edit-cancel" class="flex-1 px-4 py-3 border border-[#2C2A29] text-xs uppercase tracking-[0.15em] hover:bg-[#2C2A29] hover:text-[#FDFBF7] transition-colors">Annuler</button>
      <button type="button" id="edit-save-btn" data-action="edit-save" class="flex-1 px-4 py-3 bg-[#2C2A29] text-[#FDFBF7] text-xs uppercase tracking-[0.15em] hover:bg-[#43403E] transition-colors disabled:opacity-40 disabled:cursor-not-allowed">Enregistrer la modification</button>
    </div>`;
  renderEditSummary();
}

/** Récapitulatif (changements, nouveau total, points) : mis à jour à chaque frappe. */
function renderEditSummary() {
  const d = state.edit;
  const o = d && state.orders.find((x) => x.id === d.id);
  const box = $("edit-summary");
  if (!o || !box) return;
  const error = validateDraft(o, d);
  const arts = editedArticles(o, d);
  const t = editedTotals(o, d, arts);
  const changes = describeChanges(o, d);
  if (o.remise && !d.garderRemise) changes.push(`Remise fidélité annulée (${o.remise.points} pts rendus)`);
  const pts0 = pointsFor(o.total), pts1 = pointsFor(t.total);
  box.innerHTML = `
    <div class="border border-[#2C2A29]/15 bg-white p-4 space-y-2 text-xs">
      ${changes.length ? `<ul class="list-disc pl-4 space-y-0.5">${changes.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : `<p class="text-[#7F7973]">Aucun changement pour l'instant.</p>`}
      <div class="border-t border-[#2C2A29]/10 pt-2 space-y-0.5">
        <p>Sous-total : ${formatPrice(t.sousTotal)}${t.remiseActive ? ` &bull; remise fidélité −${formatPrice(t.montantRemise)} (−${esc(o.remise.pct)} %)` : ""}</p>
        <p class="text-sm"><strong>Total : ${formatPrice(o.total)} → ${formatPrice(t.total)}</strong>${t.total !== round2(o.total) ? ` <span class="text-[#7F7973]">(${t.total > o.total ? "+" : "−"}${formatPrice(Math.abs(t.total - o.total))})</span>` : ""}</p>
        ${state.loyalty.actif && pts0 !== pts1 ? `<p class="text-[#7F7973]">Points de fidélité rapportés : ${pts0} → ${pts1}</p>` : ""}
        ${o.prixAjuste ? `<p class="text-amber-800">Le prix ajusté à la main (${formatPrice(o.total)}) sera remplacé par le total recalculé : utilisez ensuite « Modifier le prix » si besoin.</p>` : ""}
      </div>
      ${congesWarning(arts)}
      ${error ? `<p class="text-red-700">${esc(error)}</p>` : ""}
    </div>`;
  const btn = $("edit-save-btn");
  if (btn) btn.disabled = Boolean(error) || !changes.length;
}

/** Articles à retirer pendant des congés (avertissement, non bloquant : l'atelier reste maître). */
function congesWarning(arts) {
  const hits = arts.filter((a) => !a.remis && closureOn(a.dateRetrait, state.conges));
  if (!hits.length) return "";
  return `<p class="text-amber-800">Attention, retrait pendant vos congés : ${hits.map((a) => `${esc(articleLabel(a))} le ${esc(formatDateFR(a.dateRetrait, false))}`).join(", ")}.</p>`;
}

function saveEdit() {
  const d = state.edit;
  const o = d && state.orders.find((x) => x.id === d.id);
  if (!o) return;
  if (JSON.stringify(o.articles || []) !== d.empreinte) {
    toast("La commande a changé entre-temps : repartez de la version actuelle");
    return renderEditModal();
  }
  const r = buildOrderUpdate(o, d);
  if (r.error) return toast(r.error);
  if (!r.upd) return closeEditModal();
  const upd = { ...r.upd, modifieeLe: serverTimestamp() };
  if (upd.prixAjuste === null) upd.prixAjuste = deleteField();
  if (upd.statut && STEP_FIELD[upd.statut]) upd[STEP_FIELD[upd.statut]] = serverTimestamp();
  const id = o.id;
  closeEditModal();
  run(() => updateDoc(doc(db, "commandes", id), upd),
    `Commande modifiée : ${formatPrice(r.totals.total)}`, "Erreur lors de la modification de la commande");
}

// =============================================================
// CLIENTS : comptes, fidélité, commandes
// =============================================================
function initClientsControls() {
  $("clients-sort").innerHTML = Object.entries(ACCOUNT_SORTS).map(([k, v]) => `<option value="${k}">Tri : ${esc(v.label)}</option>`).join("");
  $("clients-sort").value = state.clientsSort;
  $("clients-sort").dataset.action = "clients-sort";
}
initClientsControls();

const fmtDate = (ms) => (ms ? new Date(ms).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" }) : "—");

function renderClients() {
  const accounts = buildAccounts(state.orders, state.clients, state.loyalty);
  const hidden = state.hiddenClients;
  const isHidden = (a) => isAccountHidden(a, hidden);
  const nbHidden = accounts.filter(isHidden).length;
  if (!nbHidden) state.clientsShowHidden = false;
  const nbVisible = accounts.length - nbHidden;
  $("clients-count").textContent = nbVisible ? `(${nbVisible})` : "";
  $("clients-count").classList.toggle("hidden", !nbVisible);

  // Barre « Afficher les clients masqués »
  $("clients-hidden-bar").classList.toggle("hidden", !nbHidden);
  $("clients-show-hidden").checked = state.clientsShowHidden;
  $("clients-hidden-count").textContent = `(${nbHidden})`;
  const q = state.clientsSearch.trim();
  const hiddenMatches = q && !state.clientsShowHidden
    ? filterAccounts(accounts, q, state.clientsSort).filter(isHidden).length : 0;
  $("clients-hidden-hint").textContent = hiddenMatches
    ? `${hiddenMatches} client${hiddenMatches > 1 ? "s" : ""} masqué${hiddenMatches > 1 ? "s" : ""} correspond${hiddenMatches > 1 ? "ent" : ""} aussi à la recherche.` : "";

  renderClientsBulk(accounts);

  const sel = state.clientSel && accounts.find((a) => a.uid === state.clientSel);
  $("clients-detail").classList.toggle("hidden", !sel);
  $("clients-detail").innerHTML = sel ? clientDetailHtml(sel, isHidden(sel)) : "";

  const list = filterAccounts(accounts, state.clientsSearch, state.clientsSort, { hidden, showHidden: state.clientsShowHidden });
  const loyaltyOn = state.loyalty.actif;
  if (!accounts.length) {
    $("clients-list").innerHTML = `<p class="text-xs text-[#7F7973]">Aucun compte pour le moment.</p>`;
    return;
  }
  const emptyMsg = q ? "Aucun compte ne correspond à la recherche." : "Tous les clients sont masqués. Cochez « Afficher les clients masqués » pour les voir.";
  const smallBtn = "px-3 py-1.5 border border-[#2C2A29] text-[11px] uppercase tracking-[0.12em] hover:bg-[#2C2A29] hover:text-[#FDFBF7] transition-colors";
  $("clients-list").innerHTML = !list.length ? `<p class="text-xs text-[#7F7973]">${emptyMsg}</p>` : `
    <div class="overflow-x-auto border border-[#2C2A29]/15 bg-white">
      <table class="w-full text-xs">
        <thead class="text-[10px] uppercase tracking-[0.15em] text-[#7F7973] border-b border-[#2C2A29]/15">
          <tr><th class="text-left p-3">Client</th><th class="text-right p-3">Commandes</th><th class="text-right p-3">Dépensé</th><th class="text-right p-3">Fidélité</th><th class="text-left p-3">Dernière commande</th><th class="p-3"></th></tr>
        </thead>
        <tbody class="divide-y divide-[#2C2A29]/10">
          ${list.map((a) => {
            const h = isHidden(a);
            return `
            <tr class="${a.uid === state.clientSel ? "bg-[#FDFBF7]" : ""} ${h ? "clients-row-hidden" : ""}">
              <td class="p-3"><span class="font-medium">${esc(a.email || a.nom || "(e-mail inconnu)")}</span>${a.nom && a.email ? `<span class="block text-[#7F7973]">${esc(a.nom)}</span>` : ""}${a.sansCompte ? `<span class="block text-[10px] uppercase tracking-[0.12em] text-[#7F7973]">Sans compte boutique</span>` : ""}${h ? `<span class="inline-block mt-1 text-[10px] uppercase tracking-[0.12em] border border-[#2C2A29]/30 px-1.5 py-0.5 text-[#7F7973]">Masqué${hidden.get(a.uid) ? ` le ${esc(fmtDate(hidden.get(a.uid)))}` : ""}</span>` : ""}</td>
              <td class="p-3 text-right">${a.nbCommandes}${a.nbEnCours ? `<span class="block text-[#7F7973]">${a.nbEnCours} en cours</span>` : ""}</td>
              <td class="p-3 text-right">${formatPrice(a.depense)}</td>
              <td class="p-3 text-right"><strong>${a.fidelite.solde} pt${a.fidelite.solde > 1 ? "s" : ""}</strong>${a.fidelite.enAttente ? `<span class="block text-[#7F7973]">+${a.fidelite.enAttente} à venir</span>` : ""}${loyaltyOn ? "" : `<span class="block text-[#7F7973]">programme inactif</span>`}</td>
              <td class="p-3">${a.derniereCommande ? esc(fmtDate(a.derniereCommande)) : `<span class="text-[#7F7973]">Aucune</span>`}</td>
              <td class="p-3 text-right whitespace-nowrap"><button type="button" data-action="client-open" data-id="${esc(a.uid)}" class="${smallBtn}">Voir</button>
                <button type="button" data-action="create-open" data-id="${esc(a.uid)}" class="ml-1 ${smallBtn}" title="Créer une commande pour ${esc(a.email || a.nom)}">+ Commande</button>
                <button type="button" data-action="${h ? "client-unhide" : "client-hide"}" data-id="${esc(a.uid)}" class="ml-2 text-[10px] uppercase tracking-[0.12em] underline text-[#7F7973] hover:text-[#2C2A29]" title="${h ? "Remettre ce client dans la liste" : "Retirer ce client de la liste (il reste consultable via « Afficher les clients masqués »)"}">${h ? "Ré-afficher" : "Masquer"}</button></td>
            </tr>`;
          }).join("")}
        </tbody>
      </table>
    </div>`;
}

// ---------- Clients masqués (parametres/admin.clientsMasques, voir js/admin-clients.js) ----------
function writeHiddenClients(next, okMsg) {
  const clean = pruneHidden(next, accountsNow());
  state.hiddenClients = clean;
  renderClients();
  run(() => setDoc(doc(db, "parametres", "admin"), { clientsMasques: serializeHidden(clean), updatedAt: serverTimestamp() }, { merge: true }),
    okMsg, "Erreur d'enregistrement des clients masqués (règles Firestore déployées ?)");
}

function hideClients(ids, hide) {
  if (!ids.length) return;
  if (hide && !state.clientsShowHidden && ids.includes(state.clientSel)) state.clientSel = null;
  const n = ids.length;
  writeHiddenClients(setHidden(state.hiddenClients, ids, hide),
    hide ? `${n} client${n > 1 ? "s" : ""} masqué${n > 1 ? "s" : ""}` : `Client ré-affiché`);
}

function renderClientsBulk(accounts) {
  const box = $("clients-bulk");
  const b = state.clientsBulk;
  box.classList.toggle("hidden", !b);
  if (!b) { box.innerHTML = ""; return; }
  const hidden = state.hiddenClients;
  const nJamais = inactiveAccounts(accounts, hidden, { jamais: true, uneAncienne: false }).length;
  const nAncienne = inactiveAccounts(accounts, hidden, { jamais: false, uneAncienne: true, mois: b.mois }).length;
  const cibles = inactiveAccounts(accounts, hidden, b);
  const noms = cibles.slice(0, 8).map((a) => esc(a.email || a.nom || "(e-mail inconnu)"));
  box.innerHTML = `
    <section class="border border-[#2C2A29] bg-white p-5 sm:p-6 space-y-4" aria-labelledby="clients-bulk-title">
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id="clients-bulk-title" class="font-serif text-xl">Masquer les clients inactifs</h3>
          <p class="text-xs text-[#7F7973] mt-1 max-w-2xl leading-relaxed">Les clients masqués disparaissent de la liste, sans rien supprimer : ils restent consultables avec « Afficher les clients masqués », et réapparaissent d'eux-mêmes s'ils commandent de nouveau. Un client qui a une commande en cours n'est jamais masqué en lot.</p>
        </div>
        <button type="button" data-action="clients-bulk-close" class="text-[11px] uppercase tracking-[0.15em] underline text-[#7F7973] hover:text-[#2C2A29]">Fermer</button>
      </div>
      <div class="space-y-3 text-sm">
        <label class="flex items-start gap-3"><input type="checkbox" data-action="clients-bulk-field" data-field="jamais" ${b.jamais ? "checked" : ""} class="w-4 h-4 mt-0.5 accent-[#2C2A29]" />
          <span>N'a jamais commandé <span class="text-[#7F7973]">(${nJamais})</span><span class="block text-xs text-[#7F7973]">Ou seulement des commandes refusées / annulées.</span></span></label>
        <label class="flex flex-wrap items-center gap-3"><input type="checkbox" data-action="clients-bulk-field" data-field="uneAncienne" ${b.uneAncienne ? "checked" : ""} class="w-4 h-4 accent-[#2C2A29]" />
          <span>Une seule commande, il y a plus de</span>
          <input type="number" min="1" max="120" step="1" value="${esc(b.mois)}" data-action="clients-bulk-field" data-field="mois" aria-label="Nombre de mois" class="w-20 px-2 py-1 text-sm border border-[#2C2A29]/30 bg-[#FDFBF7] focus:outline-none focus:border-[#2C2A29]" />
          <span>mois <span class="text-[#7F7973]">(${nAncienne})</span></span></label>
      </div>
      <p class="text-xs text-[#7F7973]">${cibles.length ? `Concernés : ${noms.join(", ")}${cibles.length > noms.length ? ` et ${cibles.length - noms.length} autre${cibles.length - noms.length > 1 ? "s" : ""}` : ""}.` : "Aucun client ne correspond à ces critères."}</p>
      <div class="flex flex-wrap gap-3">
        <button type="button" data-action="clients-bulk-apply" ${cibles.length ? "" : "disabled"} class="px-5 py-2.5 bg-[#2C2A29] text-[#FDFBF7] text-[11px] uppercase tracking-[0.15em] hover:bg-[#43403E] transition-colors disabled:opacity-40 disabled:cursor-not-allowed">Masquer ${cibles.length} client${cibles.length > 1 ? "s" : ""}</button>
        <button type="button" data-action="clients-bulk-close" class="px-5 py-2.5 border border-[#2C2A29] text-[11px] uppercase tracking-[0.15em] hover:bg-[#2C2A29] hover:text-[#FDFBF7] transition-colors">Annuler</button>
      </div>
    </section>`;
}

function clientDetailHtml(a, masque = false) {
  const f = a.fidelite;
  const cfg = state.loyalty;
  const next = cfg.paliers.find((p) => p.points > f.solde);
  const dispo = cfg.paliers.filter((p) => p.points <= f.solde);
  const favs = a.favoris.map((id) => state.products.find((p) => p.id === id)?.nom).filter(Boolean);
  const ledger = loyaltyLedger(a.orders);
  const placed = (o) => (o.createdAt?.toDate ? o.createdAt.toDate().toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" }) : "À l'instant");

  return `
    <section class="border border-[#2C2A29] bg-white p-5 sm:p-6 space-y-6" aria-labelledby="client-detail-title">
      <div class="flex flex-wrap items-start justify-between gap-3 border-b border-[#2C2A29]/10 pb-4">
        <div>
          <span class="text-[10px] uppercase tracking-[0.2em] text-[#7F7973]">Compte client</span>
          <h3 id="client-detail-title" class="font-serif text-2xl break-all">${esc(a.email || a.nom || "(e-mail inconnu)")}</h3>
          ${masque ? `<p class="text-xs text-[#7F7973] mt-1">Client masqué de la liste${state.hiddenClients.get(a.uid) ? ` le ${esc(fmtDate(state.hiddenClients.get(a.uid)))}` : ""} : il réapparaîtra s'il commande de nouveau.</p>` : ""}
          ${a.sansCompte ? `<p class="text-xs text-amber-800 mt-1">Client sans compte boutique : commandes saisies par l'atelier, invisibles dans « Mon compte » tant qu'il ne commande pas avec un compte à cette adresse.</p>` : ""}
          <p class="text-xs text-[#7F7973] mt-1">${[a.nom && a.email && esc(a.nom), a.inscritLe && `Inscrit le ${esc(fmtDate(a.inscritLe))}`, a.derniereVisite && `dernière visite le ${esc(fmtDate(a.derniereVisite))}`].filter(Boolean).join(" &bull; ") || (a.sansCompte ? "" : "Profil non renseigné (pas de visite depuis la mise en place des profils)")}</p>
          ${favs.length ? `<p class="text-xs text-[#7F7973] mt-1">♥ Favoris : ${favs.map(esc).join(", ")}</p>` : ""}
        </div>
        <div class="flex items-center gap-4">
          <button type="button" data-action="create-open" data-id="${esc(a.uid)}" class="px-4 py-2 bg-[#2C2A29] text-[#FDFBF7] text-[11px] uppercase tracking-[0.15em] hover:bg-[#43403E] transition-colors">+ Créer une commande</button>
          <button type="button" data-action="${masque ? "client-unhide" : "client-hide"}" data-id="${esc(a.uid)}" class="px-4 py-2 border border-[#2C2A29] text-[11px] uppercase tracking-[0.15em] hover:bg-[#2C2A29] hover:text-[#FDFBF7] transition-colors">${masque ? "Ré-afficher dans la liste" : "Masquer de la liste"}</button>
          <button type="button" data-action="client-close" class="text-[11px] uppercase tracking-[0.15em] underline text-[#7F7973] hover:text-[#2C2A29]">Fermer</button>
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div class="border border-[#2C2A29]/15 p-4"><p class="text-[10px] uppercase tracking-[0.18em] text-[#7F7973]">Points</p><p class="font-serif text-3xl">${f.solde}</p>${f.enAttente ? `<p class="text-[11px] text-[#7F7973]">+${f.enAttente} à venir</p>` : ""}</div>
        <div class="border border-[#2C2A29]/15 p-4"><p class="text-[10px] uppercase tracking-[0.18em] text-[#7F7973]">Récompense</p><p class="text-sm mt-1">${dispo.length ? `Peut utiliser −${dispo.at(-1).remisePct} % (${dispo.at(-1).points} pts)` : next ? `Encore ${next.points - f.solde} pts pour −${next.remisePct} %` : "—"}</p></div>
        <div class="border border-[#2C2A29]/15 p-4"><p class="text-[10px] uppercase tracking-[0.18em] text-[#7F7973]">Expiration</p><p class="text-sm mt-1">${f.prochaineExpiration ? `${f.prochaineExpiration.points} pts le ${esc(f.prochaineExpiration.date.toLocaleDateString("fr-FR"))}` : "Aucune"}</p></div>
        <div class="border border-[#2C2A29]/15 p-4"><p class="text-[10px] uppercase tracking-[0.18em] text-[#7F7973]">Dépensé</p><p class="font-serif text-3xl">${formatPrice(a.depense)}</p><p class="text-[11px] text-[#7F7973]">${a.nbCommandes} commande${a.nbCommandes > 1 ? "s" : ""}</p></div>
      </div>
      ${cfg.actif ? "" : `<p class="text-xs text-amber-800">Le programme de fidélité est désactivé (Paramètres) : les points sont calculés mais le client ne les voit pas.</p>`}

      ${ledger.length ? `
      <div class="space-y-2">
        <h4 class="text-[11px] uppercase tracking-[0.18em]">Mouvements de points</h4>
        <div class="overflow-x-auto"><table class="w-full text-xs">
          <thead class="text-[10px] uppercase tracking-[0.15em] text-[#7F7973] border-b border-[#2C2A29]/15"><tr><th class="text-left py-2 pr-3">Date</th><th class="text-left py-2 pr-3">Commande</th><th class="text-right py-2 pr-3">Total</th><th class="text-right py-2 pr-3">Gagnés</th><th class="text-right py-2 pr-3">Utilisés</th><th class="text-left py-2">État</th></tr></thead>
          <tbody class="divide-y divide-[#2C2A29]/10">
            ${ledger.map((l) => `<tr>
              <td class="py-2 pr-3 whitespace-nowrap">${esc(placed(l.order))}</td>
              <td class="py-2 pr-3">#${esc(shortId(l.order))}</td>
              <td class="py-2 pr-3 text-right">${formatPrice(l.order.total)}</td>
              <td class="py-2 pr-3 text-right ${l.gagnes ? "text-emerald-800" : "text-[#7F7973]"}">${l.gagnes ? `+${l.gagnes}` : "0"}</td>
              <td class="py-2 pr-3 text-right ${l.utilises ? "text-red-700" : "text-[#7F7973]"}">${l.utilises ? `−${l.utilises}` : (l.rendus ? `0 <span class="text-[#7F7973]">(${l.rendus} rendus)</span>` : "0")}</td>
              <td class="py-2 text-[#7F7973]">${esc(l.etat)}</td>
            </tr>`).join("")}
          </tbody>
        </table></div>
      </div>` : ""}

      <div class="space-y-3">
        <h4 class="text-[11px] uppercase tracking-[0.18em]">Commandes</h4>
        ${a.orders.length ? a.orders.map((o) => {
          const st = statutOf(o);
          return `
          <div class="border border-[#2C2A29]/15 p-4 space-y-2">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              <span class="text-sm font-medium">#${esc(shortId(o))} <span class="text-[11px] text-[#7F7973] font-normal">${o.creeeParAtelier ? "saisie par l'atelier" : "passée"} le ${esc(placed(o))}</span></span>
              <span class="flex items-center gap-3"><span class="inline-block text-[11px] px-2 py-0.5 border ${STATUT_STYLE[st] || ""}">${esc(st)}</span><span class="font-serif text-lg">${formatPrice(o.total)}</span></span>
            </div>
            <ul class="text-xs space-y-0.5">${orderArticles(o).map((x) => `<li class="${x.remis ? "opacity-60" : ""}">${x.quantity} &times; ${esc(articleLabel(x))} <span class="text-[#7F7973]">&mdash; ${esc(formatDateFR(x.date, false))}${x.remis ? " (remis)" : ""}</span></li>`).join("")}</ul>
            ${o.remise?.montant ? `<p class="text-[11px] text-[#7F7973]">Remise fidélité −${formatPrice(o.remise.montant)} (${o.remise.points} pts)</p>` : ""}
            ${Array.isArray(o.modifications) && o.modifications.length ? `<p class="text-[11px] text-[#7F7973]">Modifiée ${o.modifications.length} fois par l'atelier.</p>` : ""}
            <div class="flex flex-wrap gap-4 pt-1">
              <button type="button" data-action="order-edit" data-id="${esc(o.id)}" class="text-[10px] uppercase tracking-[0.15em] underline">Modifier la commande</button>
              <button type="button" data-action="order-goto" data-id="${esc(o.id)}" class="text-[10px] uppercase tracking-[0.15em] underline text-[#7F7973]">Voir dans les commandes</button>
            </div>
          </div>`;
        }).join("") : `<p class="text-xs text-[#7F7973]">Aucune commande.</p>`}
      </div>
    </section>`;
}

// =============================================================
// NOUVELLE COMMANDE saisie par l'atelier pour un client (onglet Clients)
// Calculs : js/order-create.js. Même forme qu'une commande passée en boutique (planning, e-mails,
// fidélité, « Mon compte »), marquée `creeeParAtelier`. Acceptée d'office, ou « En attente ».
// =============================================================
let focusBeforeCreate = null;
let createSaving = false;
const accountsNow = () => buildAccounts(state.orders, state.clients, state.loyalty);

function openCreateModal(uid = "") {
  const accounts = accountsNow();
  const acct = uid ? accounts.find((a) => a.uid === uid) : null;
  if ($("create-modal").classList.contains("hidden")) focusBeforeCreate = document.activeElement;
  const day = tomorrowISO();
  state.create = newOrderDraft(acct, day);
  // Client sans compte déjà connu : on repart de son e-mail / nom (le compte n'existe pas côté Firebase)
  if (acct && !isRealUid(acct.uid)) Object.assign(state.create, { mode: "nouveau", uid: "" });
  state.create.lignes.push(lineFromProduct(null, day));
  $("create-modal").classList.remove("hidden");
  renderCreateModal();
  const first = acct ? "[data-action='create-line'][data-field='id']" : "[data-action='create-client']";
  $("create-modal-body").querySelector(first)?.focus();
}

function closeCreateModal() {
  state.create = null;
  $("create-modal").classList.add("hidden");
  $("create-modal-body").innerHTML = "";
  focusBeforeCreate?.focus?.();
  focusBeforeCreate = null;
}

/** Reporte un champ d'une ligne dans le brouillon. */
function applyCreateLine(el) {
  const l = state.create?.lignes[Number(el.dataset.idx)];
  if (!l) return;
  const f = el.dataset.field;
  if (f === "quantity") l.quantity = el.value === "" ? "" : Math.max(0, Math.min(CREATE_MAX_QTY, Math.floor(Number(el.value) || 0)));
  else if (f === "prix") l.prix = el.value.replace(",", ".");
  else if (f === "dateRetrait") l.dateRetrait = el.value;
  else if (f === "id") {
    const p = state.products.find((x) => x.id === el.value);
    Object.assign(l, lineFromProduct(p, l.dateRetrait || state.create.dateDefaut), { quantity: l.quantity || 1 });
  } else if (f === "parfum") applyParfum(l, state.products.find((x) => x.id === l.id), el.value);
}

function applyCreateClient(el) {
  const d = state.create;
  if (!d) return;
  const f = el.dataset.field;
  if (f === "mode") d.mode = el.value;
  else if (f === "uid") {
    const a = accountsNow().find((x) => x.uid === el.value);
    d.uid = el.value;
    d.email = a?.email || "";
    d.nom = a?.nom || "";
  } else if (f === "email") d.email = el.value;
  else if (f === "nom") d.nom = el.value;
}

function renderCreateModal() {
  const d = state.create;
  if (!d) return;
  const accounts = accountsNow().filter((a) => isRealUid(a.uid))
    .sort((a, b) => (a.email || a.nom).localeCompare(b.email || b.nom, "fr"));
  const inp = "px-2 py-1.5 text-sm border border-[#2C2A29]/30 bg-white focus:outline-none focus:border-[#2C2A29]";
  const lbl = (t) => `<span class="block text-[10px] uppercase tracking-[0.15em] text-[#7F7973] mb-1">${t}</span>`;
  const products = [...state.products].sort((a, b) => String(a.nom).localeCompare(String(b.nom), "fr"));
  const stepBtn = (i, step, label) =>
    `<button type="button" data-action="create-step" data-idx="${i}" data-step="${step}" class="w-8 h-8 border border-[#2C2A29]/30 hover:border-[#2C2A29] text-base leading-none" aria-label="${label}">${step > 0 ? "+" : "&minus;"}</button>`;

  const clientBlock = d.mode === "compte" ? `
      <label class="block">${lbl("Compte client")}
        <select data-action="create-client" data-field="uid" class="${inp} w-full">
          <option value="">Choisir un client…</option>
          ${accounts.map((a) => `<option value="${esc(a.uid)}" ${a.uid === d.uid ? "selected" : ""}>${esc(a.email || "(sans e-mail)")}${a.nom ? ` — ${esc(a.nom)}` : ""}</option>`).join("")}
        </select></label>
      <p class="text-[11px] text-[#7F7973]">La commande apparaîtra dans « Mon compte » du client et comptera pour sa fidélité.</p>` : `
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label class="block">${lbl("E-mail du client")}
          <input type="email" value="${esc(d.email)}" data-action="create-client" data-field="email" autocomplete="off" placeholder="client@exemple.fr" class="${inp} w-full" /></label>
        <label class="block">${lbl("Nom")}
          <input type="text" maxlength="120" value="${esc(d.nom)}" data-action="create-client" data-field="nom" autocomplete="off" placeholder="Ex : Mme Martin" class="${inp} w-full" /></label>
      </div>
      <p id="create-client-hint" class="text-[11px] text-[#7F7973]"></p>`;

  const lignes = d.lignes.map((l, i) => {
    const p = state.products.find((y) => y.id === l.id);
    const pf = p ? productParfums(p) : [];
    return `
      <li class="p-3 space-y-2">
        <div class="flex flex-wrap items-end gap-3">
          <label class="flex-1 min-w-[12rem]">${lbl("Pâtisserie")}
            <select data-action="create-line" data-idx="${i}" data-field="id" class="${inp} w-full">
              <option value="">Choisir…</option>
              ${products.map((x) => `<option value="${esc(x.id)}" ${x.id === l.id ? "selected" : ""}>${esc(x.nom)} — ${formatPrice(x.prix)}${isDraft(x) ? " (brouillon)" : !isOrderable(x) ? ` (${esc(normalizeStatut(x.statut).toLowerCase())})` : ""}</option>`).join("")}
            </select></label>
          ${pf.length ? `<label>${lbl("Parfum")}
            <select data-action="create-line" data-idx="${i}" data-field="parfum" class="${inp}">
              ${pf.map((y) => `<option value="${esc(y.nom)}" ${parfumKey(y.nom) === parfumKey(l.parfum) ? "selected" : ""}>${esc(y.nom)} — ${formatPrice(y.prix)}${y.dispo ? "" : " (épuisé)"}</option>`).join("")}
            </select></label>` : ""}
          <button type="button" data-action="create-remove" data-idx="${i}" class="text-[10px] uppercase tracking-[0.15em] underline text-red-700">Enlever</button>
        </div>
        <div class="flex flex-wrap items-end gap-3">
          <div>${lbl("Quantité")}
            <div class="flex items-center gap-1">
              ${stepBtn(i, -1, "Une de moins")}
              <input type="number" min="0" max="${CREATE_MAX_QTY}" step="1" inputmode="numeric" value="${esc(l.quantity)}" data-action="create-line" data-idx="${i}" data-field="quantity" class="${inp} w-14 text-center" aria-label="Quantité" />
              ${stepBtn(i, 1, "Une de plus")}
            </div></div>
          <label>${lbl("Prix unitaire (€)")}
            <input type="number" min="0" step="0.01" value="${esc(l.prix)}" data-action="create-line" data-idx="${i}" data-field="prix" class="${inp} w-24" /></label>
          <label>${lbl("Retrait")}
            <input type="date" value="${esc(l.dateRetrait)}" data-action="create-line" data-idx="${i}" data-field="dateRetrait" class="${inp}" /></label>
          ${p ? `<span class="text-[11px] text-[#7F7973] pb-2">Préparation : ${esc(formatPrepDays(prepDays(p)))}</span>` : ""}
        </div>
      </li>`;
  }).join("");

  $("create-modal-body").innerHTML = `
    <div class="space-y-1">
      <h3 id="create-modal-title" class="font-serif text-2xl">Nouvelle commande</h3>
      <p class="text-sm text-[#7F7973]">Commande prise par l'atelier (téléphone, boutique, message…) pour un client.</p>
    </div>
    <fieldset class="border border-[#2C2A29]/15 bg-white p-4 space-y-3">
      <legend class="px-1 text-[11px] uppercase tracking-[0.18em]">Client</legend>
      <div class="flex flex-wrap gap-4 text-sm">
        <label class="flex items-center gap-2"><input type="radio" name="create-mode" value="compte" data-action="create-client" data-field="mode" ${d.mode === "compte" ? "checked" : ""} class="accent-[#2C2A29]" /> Client avec un compte</label>
        <label class="flex items-center gap-2"><input type="radio" name="create-mode" value="nouveau" data-action="create-client" data-field="mode" ${d.mode === "nouveau" ? "checked" : ""} class="accent-[#2C2A29]" /> Client sans compte</label>
      </div>
      ${clientBlock}
    </fieldset>
    <ul class="border border-[#2C2A29]/15 bg-white divide-y divide-[#2C2A29]/10">${lignes || `<li class="p-3 text-xs text-[#7F7973]">Aucune pâtisserie pour l'instant.</li>`}</ul>
    <button type="button" data-action="create-add" class="px-3 py-1.5 border border-[#2C2A29] text-[11px] uppercase tracking-[0.12em] hover:bg-[#2C2A29] hover:text-[#FDFBF7] transition-colors">+ Ajouter une pâtisserie</button>
    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <label class="block sm:col-span-2">${lbl("Note sur la commande (facultatif)")}
        <textarea rows="2" maxlength="2000" data-action="create-notes" placeholder="Ex : commandé par téléphone, bougies 30 ans" class="${inp} w-full">${esc(d.notes)}</textarea></label>
      <label class="block">${lbl("Statut initial")}
        <select data-action="create-statut" class="${inp} w-full">
          ${CREATE_STATUTS.map((st) => `<option ${st === d.statut ? "selected" : ""}>${st}</option>`).join("")}
        </select></label>
    </div>
    <div id="create-summary" aria-live="polite"></div>
    <div class="flex flex-col-reverse sm:flex-row gap-3">
      <button type="button" data-action="create-cancel" class="flex-1 px-4 py-3 border border-[#2C2A29] text-xs uppercase tracking-[0.15em] hover:bg-[#2C2A29] hover:text-[#FDFBF7] transition-colors">Annuler</button>
      <button type="button" id="create-save-btn" data-action="create-save" class="flex-1 px-4 py-3 bg-[#2C2A29] text-[#FDFBF7] text-xs uppercase tracking-[0.15em] hover:bg-[#43403E] transition-colors disabled:opacity-40 disabled:cursor-not-allowed">Créer la commande</button>
    </div>`;
  renderCreateSummary();
}

/** Récapitulatif (total, points, avertissements, erreurs) : mis à jour à chaque frappe. */
function renderCreateSummary() {
  const d = state.create;
  const box = $("create-summary");
  if (!d || !box) return;
  const accounts = accountsNow();
  const error = validateNewOrder(d, accounts);
  const total = draftTotal(d);
  const client = resolveClient(d, accounts);
  const warns = draftWarnings(d, state.products, { closedOn: (iso) => Boolean(closureOn(iso, state.conges)) });
  const hint = $("create-client-hint");
  if (hint) {
    hint.textContent = d.mode !== "nouveau" ? "" : client.linked
      ? `Cet e-mail correspond au compte existant de ${client.userEmail} : la commande y sera rattachée (visible dans « Mon compte », fidélité comprise).`
      : "Sans compte boutique, le client ne voit pas la commande en ligne ; avec un e-mail, il reçoit les e-mails de suivi (si les e-mails automatiques sont en place).";
  }
  const pts = pointsFor(total);
  box.innerHTML = `
    <div class="border border-[#2C2A29]/15 bg-white p-4 space-y-2 text-xs">
      <p class="text-sm"><strong>Total : ${formatPrice(total)}</strong></p>
      ${state.loyalty.actif && pts && client.userId ? `<p class="text-[#7F7973]">${d.statut === "Acceptée" ? "Rapporte" : "Rapportera à l'acceptation"} ${pts} pt${pts > 1 ? "s" : ""} de fidélité au client.</p>` : ""}
      ${d.statut === "Acceptée" ? `<p class="text-[#7F7973]">Créée directement « Acceptée » : elle entre aussitôt dans le planning par jour.</p>` : `<p class="text-[#7F7973]">Créée « En attente » : à accepter ensuite dans l'onglet Commandes.</p>`}
      ${warns.length ? `<ul class="list-disc pl-4 space-y-0.5 text-amber-800">${warns.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>` : ""}
      ${error ? `<p class="text-red-700">${esc(error)}</p>` : ""}
    </div>`;
  const btn = $("create-save-btn");
  if (btn) btn.disabled = Boolean(error) || createSaving;
}

async function saveCreate() {
  const d = state.create;
  if (!d || createSaving) return;
  const accounts = accountsNow();
  const r = buildNewOrder(d, accounts);
  if (r.error) { renderCreateSummary(); return toast(r.error); }
  const data = { ...r.order, createdAt: serverTimestamp(), ...(r.order.statut === "Acceptée" ? { accepteeLe: serverTimestamp() } : {}) };
  createSaving = true;
  renderCreateSummary();
  try {
    const ref = await addDoc(collection(db, "commandes"), data);
    closeCreateModal();
    toast(`Commande #${ref.id.slice(0, 8).toUpperCase()} créée : ${formatPrice(r.order.total)}`);
    state.clientSel = orderAccountKey(r.order);
    showTab("clients");
    renderClients();
    $("clients-detail").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    console.error(err);
    toast("Erreur lors de la création de la commande (règles Firestore déployées ?)");
  } finally {
    createSaving = false;
    renderCreateSummary();
  }
}

// =============================================================
// CONGÉS : périodes de fermeture (parametres/conges, public) — règles dans js/conges.js
// =============================================================
const congesCal = { offset: 0, pick: null }; // offset en mois ; pick = 1er jour cliqué en attente du 2e

const writeConges = (periodes) =>
  setDoc(doc(db, "parametres", "conges"), {
    periodes: periodes.map(({ id, debut, fin, motif, bloquerCommandes }) => ({ id, debut, fin, motif, bloquerCommandes })),
    updatedAt: serverTimestamp()
  });

/** Commandes en cours dont un article (pas encore remis) est à retirer pendant des congés. */
function congesConflicts() {
  const out = [];
  for (const o of state.orders.filter(isOpen)) {
    const arts = orderArticles(o).filter((a) => !a.remis && closureOn(a.date, state.conges));
    if (arts.length) out.push({ o, arts });
  }
  return out;
}

function renderConges() {
  if (!$("conges-list")) return;
  const today = todayISO();
  const list = state.conges;
  const block = orderBlock(list, today);
  const live = list.filter((p) => p.fin >= today);
  $("conges-badge").textContent = block ? "fermé" : live.length;
  $("conges-badge").classList.toggle("hidden", !live.length);

  // Liste des périodes
  $("conges-list").innerHTML = list.length ? list.slice().reverse().map((p) => {
    const passee = p.fin < today, enCours = p.debut <= today && today <= p.fin;
    return `
      <div class="border ${enCours ? "border-amber-400 bg-amber-50/60" : "border-[#2C2A29]/15 bg-white"} p-4 flex flex-wrap items-center justify-between gap-3 ${passee ? "opacity-50" : ""}">
        <div>
          <p class="text-sm font-medium first-letter:uppercase">${esc(periodLabel(p))} <span class="text-xs text-[#7F7973] font-normal">(${periodDays(p)} jour${periodDays(p) > 1 ? "s" : ""})</span></p>
          <p class="text-xs text-[#7F7973]">${p.motif ? `${esc(p.motif)} &bull; ` : ""}${enCours ? "<strong class='text-amber-800'>En cours</strong> &bull; " : passee ? "Passée &bull; " : ""}${p.bloquerCommandes ? "Retraits et commandes fermés" : "Retraits fermés, commandes ouvertes"}</p>
        </div>
        <div class="flex items-center gap-4">
          ${passee ? "" : `<button type="button" data-action="conges-toggle" data-id="${esc(p.id)}" class="text-[10px] uppercase tracking-[0.15em] underline">${p.bloquerCommandes ? "Rouvrir les commandes" : "Fermer les commandes"}</button>`}
          <button type="button" data-action="conges-delete" data-id="${esc(p.id)}" class="text-[10px] uppercase tracking-[0.15em] text-red-700 underline">Supprimer</button>
        </div>
      </div>`;
  }).join("") : `<p class="text-xs text-[#7F7973]">Aucune période de congés.</p>`;

  // Commandes déjà passées qui tombent pendant des congés
  const conflicts = congesConflicts();
  $("conges-conflicts").innerHTML = conflicts.length ? `
    <div class="border border-red-200 bg-red-50 p-5 space-y-3">
      <p class="text-sm text-red-800"><strong>${conflicts.length} commande${conflicts.length > 1 ? "s" : ""} en cours ${conflicts.length > 1 ? "ont" : "a"} un retrait pendant vos congés</strong> (passée${conflicts.length > 1 ? "s" : ""} avant la fermeture). Modifiez la date ou prévenez le client.</p>
      <ul class="text-xs space-y-2">${conflicts.map(({ o, arts }) => `
        <li class="flex flex-wrap items-baseline justify-between gap-2 bg-white border border-red-100 p-3">
          <span>#${esc(shortId(o))} &bull; ${esc(clientLabel(o))} &bull; ${arts.map((a) => `${a.quantity} &times; ${esc(articleLabel(a))} le ${esc(formatDateFR(a.date, false))}`).join(", ")}</span>
          <button type="button" data-action="order-edit" data-id="${esc(o.id)}" class="text-[10px] uppercase tracking-[0.15em] underline">Modifier la commande</button>
        </li>`).join("")}</ul>
    </div>` : "";

  // Calendrier : 3 mois à partir du mois courant (+ décalage)
  const pickups = new Map();
  for (const o of state.orders.filter(isOpen)) for (const a of orderArticles(o)) if (!a.remis && a.date) pickups.set(a.date, (pickups.get(a.date) || 0) + Number(a.quantity || 0));
  const start = new Date();
  start.setDate(1);
  start.setMonth(start.getMonth() + congesCal.offset);
  const months = [0, 1, 2].map((i) => new Date(start.getFullYear(), start.getMonth() + i, 1));
  const p2 = (n) => String(n).padStart(2, "0");
  const fmtM = (d) => d.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  $("conges-cal-title").textContent = `${fmtM(months[0])} — ${fmtM(months[2])}`;
  const debutSel = $("conges-debut").value, finSel = $("conges-fin").value;
  $("conges-calendar").innerHTML = months.map((m) => {
    const y = m.getFullYear(), mo = m.getMonth();
    const nb = new Date(y, mo + 1, 0).getDate();
    const lead = (m.getDay() + 6) % 7; // lundi en premier
    const cells = Array.from({ length: lead }, () => `<span></span>`);
    for (let d = 1; d <= nb; d++) {
      const iso = `${y}-${p2(mo + 1)}-${p2(d)}`;
      const ferme = closureOn(iso, list);
      const n = pickups.get(iso) || 0;
      const sel = debutSel && iso >= debutSel && iso <= (finSel || debutSel);
      const cls = [
        "relative h-8 text-xs border",
        ferme ? (ferme.bloquerCommandes ? "bg-red-200 border-red-300" : "bg-amber-100 border-amber-300") : "border-transparent hover:border-[#2C2A29]/40",
        sel ? "ring-2 ring-[#2C2A29]" : "",
        iso === today ? "font-semibold underline" : "",
        iso < today ? "text-[#7F7973]/60" : ""
      ].join(" ");
      const title = [ferme ? `Fermé${ferme.motif ? ` : ${ferme.motif}` : ""}` : "", n ? `${n} article${n > 1 ? "s" : ""} à retirer` : ""].filter(Boolean).join(" — ");
      cells.push(`<button type="button" data-action="conges-day" data-date="${iso}" class="${cls}" ${title ? `title="${esc(title)}"` : ""} aria-label="${esc(formatDateFR(iso))}${title ? ` : ${esc(title)}` : ""}">${d}${n ? `<span class="absolute bottom-0.5 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full ${ferme ? "bg-red-700" : "bg-[#2C2A29]"}"></span>` : ""}</button>`);
    }
    return `
      <div>
        <p class="text-xs uppercase tracking-[0.15em] mb-2 capitalize">${esc(m.toLocaleDateString("fr-FR", { month: "long", year: "numeric" }))}</p>
        <div class="grid grid-cols-7 gap-0.5 text-center text-[10px] text-[#7F7973] mb-1">${["L", "M", "M", "J", "V", "S", "D"].map((j) => `<span>${j}</span>`).join("")}</div>
        <div class="grid grid-cols-7 gap-0.5 text-center">${cells.join("")}</div>
      </div>`;
  }).join("");
}

$("conges-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const debut = $("conges-debut").value, fin = $("conges-fin").value || debut;
  if (!debut) return toast("Choisissez la date de début");
  if (fin < debut) return toast("La fin doit être après le début");
  const chevauche = state.conges.find((p) => p.debut <= fin && debut <= p.fin);
  if (chevauche && !confirm(`Cette période chevauche les congés ${periodLabel(chevauche)}. Ajouter quand même ?`)) return;
  const p = { id: `${debut}_${Date.now().toString(36)}`, debut, fin, motif: $("conges-motif").value.trim().slice(0, 120), bloquerCommandes: $("conges-bloquer").checked };
  run(async () => {
    await writeConges(normalizeConges({ periodes: [...state.conges, p] }));
    $("conges-form").reset();
    $("conges-bloquer").checked = true;
    congesCal.pick = null;
    renderConges();
  }, `Congés ajoutés : ${periodLabel(p)}`, "Erreur lors de l'enregistrement des congés");
});
["conges-debut", "conges-fin"].forEach((id) => $(id).addEventListener("change", () => renderConges()));

// =============================================================
// PÂTISSERIES
// =============================================================
const productForm = $("product-form");

function monthOptions(selected) {
  return MOIS.map((m, i) => `<option value="${i + 1}" ${i + 1 === selected ? "selected" : ""}>${m[0].toUpperCase() + m.slice(1)}</option>`).join("");
}
$("prod-allergenes").innerHTML = ALLERGENES
  .map((a) => `<label class="flex items-center gap-2"><input type="checkbox" value="${esc(a)}" class="prod-allergene accent-[#2C2A29]" /> ${esc(a)}</label>`)
  .join("");
const checkedAllergenes = () => [...document.querySelectorAll(".prod-allergene:checked")].map((c) => c.value);
// ---------- Tags du formulaire ----------
let formTags = [];

function addFormTags(raw) {
  const known = allTags(state.products);
  for (const part of String(raw).split(",")) {
    const t = cleanTag(part);
    if (!t || formTags.some((x) => tagKey(x) === tagKey(t))) continue;
    // reprend la graphie déjà utilisée dans le catalogue (« Chocolat » plutôt que « chocolat »)
    formTags.push(known.find((k) => tagKey(k) === tagKey(t)) || t);
  }
  renderFormTags();
}

function renderFormTags() {
  $("prod-tags").innerHTML = formTags.map((t, i) => `
    <span class="inline-flex items-center gap-1 pl-2.5 pr-1 py-0.5 border border-[#2C2A29]/30 bg-white text-xs">
      ${esc(t)}
      <button type="button" data-remove-tag="${i}" aria-label="Retirer le tag ${esc(t)}" class="w-5 h-5 leading-none text-[#7F7973] hover:text-[#2C2A29]">&times;</button>
    </span>`).join("");
  const unused = allTags(state.products).filter((t) => !formTags.some((x) => tagKey(x) === tagKey(t)));
  $("prod-tag-suggestions").innerHTML = unused.map((t) => `<option value="${esc(t)}"></option>`).join("");
  const existing = $("prod-tag-existing");
  existing.classList.toggle("hidden", !unused.length);
  existing.innerHTML = unused.length
    ? `<span class="text-[#7F7973] mr-1">Déjà utilisés :</span>` + unused.map((t) =>
        `<button type="button" data-add-tag="${esc(t)}" class="px-2 py-0.5 border border-dashed border-[#2C2A29]/30 text-[#2C2A29] hover:border-[#2C2A29]">+ ${esc(t)}</button>`).join("")
    : "";
}

const tagInput = $("prod-tag-input");
tagInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === ",") {
    e.preventDefault(); // Entrée n'envoie pas le formulaire
    addFormTags(tagInput.value);
    tagInput.value = "";
  } else if (e.key === "Backspace" && !tagInput.value && formTags.length) {
    formTags.pop();
    renderFormTags();
  }
});
// Choix dans la liste de suggestions, ou collage de « a, b, c »
tagInput.addEventListener("input", () => {
  const v = tagInput.value;
  if (v.includes(",") || allTags(state.products).some((t) => t === v)) {
    addFormTags(v);
    tagInput.value = "";
  }
});
tagInput.addEventListener("blur", () => { if (tagInput.value.trim()) { addFormTags(tagInput.value); tagInput.value = ""; } });
$("prod-tags").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-remove-tag]");
  if (!b) return;
  formTags.splice(Number(b.dataset.removeTag), 1);
  renderFormTags();
  tagInput.focus();
});
$("prod-tag-existing").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-add-tag]");
  if (b) addFormTags(b.dataset.addTag);
});

// ---------- Parfums du formulaire ----------
// Lignes éditées : { nom, prix, image, dispo, description, composition }
// (prix "" = prix de la pâtisserie ; description / composition vides = celles de la fiche générale)
let formParfums = [];
const pfUploads = new Map(); // clé de ligne → progression de l'envoi de sa photo
let photoKey = 0;            // clés stables des lignes de parfum et des photos en cours d'envoi
let pendingUploads = 0;      // photos (galerie + parfums) en cours d'envoi : bloque l'enregistrement

/** Relit les champs (la saisie n'est pas redessinée à chaque frappe). */
function readFormParfums() {
  document.querySelectorAll("#prod-parfums [data-parfum-row]").forEach((row) => {
    const i = Number(row.dataset.parfumRow);
    if (!formParfums[i]) return;
    formParfums[i] = {
      _k: formParfums[i]._k, // clé stable de la ligne (envoi de photo en cours)
      nom: row.querySelector("[data-pf='nom']").value,
      prix: row.querySelector("[data-pf='prix']").value.trim(),
      image: row.querySelector("[data-pf='image']").value.trim(), // lien https ou photo base64
      dispo: row.querySelector("[data-pf='dispo']").checked,
      description: row.querySelector("[data-pf='description']").value.trim(),
      composition: row.querySelector("[data-pf='composition']").value.trim()
    };
  });
}

/** Noms de parfums déjà utilisés sur d'autres pâtisseries (une graphie par parfum). */
function knownParfumNames() {
  const byKey = new Map();
  state.products.forEach((p) => productParfums(p).forEach((x) => { if (!byKey.has(parfumKey(x.nom))) byKey.set(parfumKey(x.nom), x.nom); }));
  return [...byKey.values()].sort((a, b) => a.localeCompare(b, "fr", { sensitivity: "base" }));
}

function renderFormParfums() {
  const box = $("prod-parfums");
  box.innerHTML = formParfums.length
    ? formParfums.map((x, i) => `
      <div data-parfum-row="${i}" data-pf-key="${x._k}" class="border border-[#2C2A29]/15 bg-white p-3 flex gap-3">
        <div class="w-16 h-16 shrink-0 bg-[#F4F0E8] border border-[#2C2A29]/10 overflow-hidden">
          <img data-pf-preview src="${esc(isImageSrc(x.image) ? x.image : "assets/logo.svg")}" alt="" class="w-full h-full ${isImageSrc(x.image) ? "object-cover" : "object-contain p-1 opacity-60"}" />
        </div>
        <div class="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-6 gap-2">
          <div class="sm:col-span-3"><label class="lbl" for="pf-nom-${i}">Parfum</label><input id="pf-nom-${i}" data-pf="nom" type="text" maxlength="${PARFUM_MAX_LENGTH}" value="${esc(x.nom)}" placeholder="Ex : Praliné" class="inp" /></div>
          <div class="sm:col-span-2"><label class="lbl" for="pf-prix-${i}">Prix (&euro;)</label><input id="pf-prix-${i}" data-pf="prix" type="number" step="0.01" min="0" value="${esc(x.prix)}" placeholder="${esc($("prod-prix").value || "Prix de base")}" class="inp" /></div>
          <label class="sm:col-span-1 flex items-center gap-2 text-xs sm:pt-6"><input data-pf="dispo" type="checkbox" ${x.dispo ? "checked" : ""} class="accent-[#2C2A29]" /> Disponible</label>
          <div class="sm:col-span-6"><label class="lbl" for="pf-image-${i}">Image du parfum (lien ou photo, optionnel)</label>
            <div class="flex flex-wrap gap-2">
              <input data-pf="image" type="hidden" value="${esc(x.image)}" />
              <input id="pf-image-${i}" data-pf-link type="url" value="${esc(isDataImage(x.image) ? "" : x.image)}" placeholder="${isDataImage(x.image) ? `Photo importée (${formatKo(imageChars(x.image))}) – ou collez un lien` : "https://..."}" class="inp w-full min-w-0 sm:w-auto sm:flex-1" />
              <button type="button" data-pf-img-clear aria-label="Retirer l'image du parfum ${esc(x.nom)}" class="${x.image ? "" : "hidden "}shrink-0 px-3 py-2 border border-red-300 text-red-700 hover:bg-red-700 hover:text-white">&times;</button>
              <label data-pf-upload class="shrink-0 cursor-pointer px-3 py-2 border border-[#2C2A29] text-[11px] uppercase tracking-[0.12em] hover:bg-[#2C2A29] hover:text-[#FDFBF7] transition-colors focus-within:ring-2 focus-within:ring-[#2C2A29]/40 ${pfUploads.has(x._k) ? "opacity-60 pointer-events-none" : ""}">
                <input type="file" accept="image/*" data-pf-file class="sr-only" aria-label="Photo du parfum ${esc(x.nom)}" ${pfUploads.has(x._k) ? "disabled" : ""} />
                <span data-pf-upload-label>${pfUploads.has(x._k) ? `Compression… ${Math.round(pfUploads.get(x._k) * 100)} %` : "&#128247; Photo"}</span>
              </label>
            </div></div>
          <div class="sm:col-span-6"><label class="lbl" for="pf-desc-${i}">Description courte du parfum (optionnel)</label><textarea id="pf-desc-${i}" data-pf="description" rows="2" placeholder="Vide = description de la pâtisserie" class="inp">${esc(x.description)}</textarea></div>
          <div class="sm:col-span-6"><label class="lbl" for="pf-compo-${i}">Composition du parfum (optionnel)</label><textarea id="pf-compo-${i}" data-pf="composition" rows="2" placeholder="Vide = composition de la pâtisserie" class="inp">${esc(x.composition)}</textarea></div>
        </div>
        <div class="flex flex-col gap-1 shrink-0">
          <button type="button" data-pf-up="${i}" ${i === 0 ? "disabled" : ""} aria-label="Monter ${esc(x.nom || "ce parfum")}" class="w-8 h-8 border border-[#2C2A29]/30 hover:border-[#2C2A29] disabled:opacity-30">&uarr;</button>
          <button type="button" data-pf-down="${i}" ${i === formParfums.length - 1 ? "disabled" : ""} aria-label="Descendre ${esc(x.nom || "ce parfum")}" class="w-8 h-8 border border-[#2C2A29]/30 hover:border-[#2C2A29] disabled:opacity-30">&darr;</button>
          <button type="button" data-pf-remove="${i}" aria-label="Retirer ${esc(x.nom || "ce parfum")}" class="w-8 h-8 border border-red-300 text-red-700 hover:bg-red-700 hover:text-white">&times;</button>
        </div>
      </div>`).join("")
    : `<p class="text-xs text-[#7F7973]">Aucun parfum : pas de choix proposé au client.</p>`;

  renderParfumSuggestions();
  // Jauge des photos (parfums retirés / chargés) ; différée : au chargement du module, la galerie n'existe pas encore
  queueMicrotask(renderPhotoBudget);
}

/** Boutons « Déjà utilisés » (mis à jour sans redessiner la saisie en cours). */
function renderParfumSuggestions() {
  readFormParfums();
  const used = new Set(formParfums.map((x) => parfumKey(x.nom)));
  const unused = knownParfumNames().filter((n) => !used.has(parfumKey(n)));
  $("prod-parfum-existing").innerHTML = unused.length
    ? `<span class="text-[#7F7973] mr-1">Déjà utilisés :</span>` + unused.map((n) =>
        `<button type="button" data-add-parfum="${esc(n)}" class="px-2 py-0.5 border border-dashed border-[#2C2A29]/30 hover:border-[#2C2A29]">+ ${esc(n)}</button>`).join("")
    : "";
}

function addFormParfum(nom = "") {
  readFormParfums();
  formParfums.push({ _k: ++photoKey, nom, prix: "", image: "", dispo: true, description: "", composition: "" });
  renderFormParfums();
  const inputs = document.querySelectorAll("#prod-parfums [data-pf='" + (nom ? "prix" : "nom") + "']");
  inputs[inputs.length - 1]?.focus();
}

renderFormParfums();
$("prod-parfum-add").addEventListener("click", () => addFormParfum());
$("prod-parfum-existing").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-add-parfum]");
  if (b) addFormParfum(b.dataset.addParfum);
});
$("prod-parfums").addEventListener("click", (e) => {
  const clear = e.target.closest("button[data-pf-img-clear]");
  if (clear) {
    const row = clear.closest("[data-parfum-row]");
    setParfumImage(row, "");
    return;
  }
  const up = e.target.closest("button[data-pf-up]");
  const down = e.target.closest("button[data-pf-down]");
  const rm = e.target.closest("button[data-pf-remove]");
  if (!up && !down && !rm) return;
  readFormParfums();
  if (rm) formParfums.splice(Number(rm.dataset.pfRemove), 1);
  else {
    const i = Number((up || down).dataset[up ? "pfUp" : "pfDown"]);
    const j = up ? i - 1 : i + 1;
    if (j < 0 || j >= formParfums.length) return;
    [formParfums[i], formParfums[j]] = [formParfums[j], formParfums[i]];
  }
  renderFormParfums();
});
// Aperçu de l'image : champ caché data-pf="image" (lien ou base64) ; le champ visible ne montre que les liens
function updateParfumPreview(row) {
  const val = row.querySelector("[data-pf='image']").value.trim();
  const img = row.querySelector("img[data-pf-preview]");
  const ok = isImageSrc(val);
  img.src = ok ? val : "assets/logo.svg";
  img.className = `w-full h-full ${ok ? "object-cover" : "object-contain p-1 opacity-60"}`;
  row.querySelector("button[data-pf-img-clear]")?.classList.toggle("hidden", !val);
}
function setParfumImage(row, val) {
  row.querySelector("[data-pf='image']").value = val;
  const link = row.querySelector("[data-pf-link]");
  link.value = isDataImage(val) ? "" : val;
  link.placeholder = isDataImage(val) ? `Photo importée (${formatKo(imageChars(val))}) – ou collez un lien` : "https://...";
  updateParfumPreview(row);
  renderPhotoBudget();
}
$("prod-parfums").addEventListener("input", (e) => {
  const link = e.target.closest("[data-pf-link]");
  if (!link) return;
  const row = link.closest("[data-parfum-row]");
  const hidden = row.querySelector("[data-pf='image']");
  // Lien saisi : il remplace la photo importée ; champ vidé : la photo importée (s'il y en a une) reste
  if (link.value.trim() || !isDataImage(hidden.value)) hidden.value = link.value.trim();
  updateParfumPreview(row);
  renderPhotoBudget();
});
// Photo d'un parfum envoyée depuis l'ordinateur ou le téléphone : remplit le champ lien
$("prod-parfums").addEventListener("change", async (e) => {
  const fileInp = e.target.closest("input[data-pf-file]");
  if (!fileInp) return;
  const file = fileInp.files?.[0];
  fileInp.value = "";
  if (!file) return;
  const key = Number(fileInp.closest("[data-parfum-row]").dataset.pfKey);
  // La ligne peut être redessinée (ordre, ajout…) pendant l'envoi : on la retrouve par sa clé
  const rowOf = () => document.querySelector(`#prod-parfums [data-pf-key="${key}"]`);
  const setLabel = (txt) => { const l = rowOf()?.querySelector("[data-pf-upload-label]"); if (l) l.textContent = txt; };
  const setBusy = (busy) => {
    const lab = rowOf()?.querySelector("label[data-pf-upload]");
    lab?.classList.toggle("opacity-60", busy);
    lab?.classList.toggle("pointer-events-none", busy);
    const inp = lab?.querySelector("input[data-pf-file]");
    if (inp) inp.disabled = busy;
  };
  pfUploads.set(key, 0);
  pendingUploads++;
  setBusy(true);
  setLabel("Compression… 0 %");
  try {
    // La photo remplace celle du parfum : sa place actuelle est libérée dans le budget
    const current = rowOf()?.querySelector("[data-pf='image']")?.value || "";
    const url = await imageToDataUrl(file, {
      maxChars: Math.min(TARGET_CHARS, photoRoom() + (isDataImage(current) ? imageChars(current) : 0)),
      onProgress: (r) => { pfUploads.set(key, r); setLabel(`Compression… ${Math.round(r * 100)} %`); }
    });
    const row = rowOf();
    if (row) { setParfumImage(row, url); toast(`Photo du parfum ajoutée (${formatKo(imageChars(url))})`); }
  } catch (err) {
    logUploadError("Photo (parfum)", err);
    toast(uploadErrorMessage(err));
  } finally {
    pfUploads.delete(key);
    pendingUploads--;
    setBusy(false);
    setLabel("\u{1F4F7} Photo");
  }
});
// Le prix de base sert d'indication dans les prix de parfum laissés vides
$("prod-prix").addEventListener("input", () => {
  document.querySelectorAll("#prod-parfums [data-pf='prix']").forEach((i) => { i.placeholder = $("prod-prix").value || "Prix de base"; });
});

/** Parfums à enregistrer, ou { error } si la saisie est incomplète. */
function collectFormParfums() {
  readFormParfums();
  const out = [], seen = new Set();
  for (const x of formParfums) {
    const nom = cleanParfumName(x.nom);
    if (!nom && !x.prix && !x.image && !x.description && !x.composition) continue; // ligne laissée vide
    if (!nom) return { error: "Chaque parfum doit avoir un nom" };
    if (seen.has(parfumKey(nom))) return { error: `Parfum en double : « ${nom} »` };
    seen.add(parfumKey(nom));
    const prix = x.prix === "" ? null : Number(x.prix);
    if (prix !== null && !(prix >= 0)) return { error: `Prix invalide pour « ${nom} »` };
    if (x.image && !isImageSrc(x.image)) return { error: `Image invalide pour « ${nom} » (lien https://… ou photo importée)` };
    out.push({ nom, prix, image: x.image || "", dispo: x.dispo !== false, description: x.description || "", composition: x.composition || "" });
  }
  return { parfums: out };
}

/** Liens collés : un par ligne, ou séparés par des espaces / virgules suivies d'un espace. */
const parseUrls = (txt) => String(txt || "").split(/\s+|,\s+/).map((u) => u.trim()).filter(Boolean);
const isHttpUrl = (u) => /^https?:\/\/\S+$/i.test(u);

// ---------- Photos du formulaire (liens et / ou fichiers envoyés) ----------
// Liste ordonnée : la 1re = imageUrl (principale), les suivantes = images[] (galerie).
// Élément : { url } (prête : lien https ou photo base64) ou { key, preview, progress } (compression en cours).
const MAX_PHOTOS = 12;
let formImages = [];

function renderGallery() {
  const box = $("prod-gallery");
  box.innerHTML = formImages.length
    ? formImages.map((x, i) => {
        const loading = !x.url;
        return `
      <div class="relative aspect-square bg-[#F4F0E8] border ${i === 0 ? "border-[#2C2A29] border-2" : "border-[#2C2A29]/15"} overflow-hidden group">
        <img src="${esc(x.url || x.preview)}" alt="" class="w-full h-full object-cover ${loading ? "opacity-50" : ""}" loading="lazy" />
        ${i === 0 ? `<span class="absolute top-1 left-1 px-1.5 py-0.5 bg-[#2C2A29] text-[#FDFBF7] text-[9px] uppercase tracking-[0.12em]">Principale</span>` : ""}
        ${loading
          ? `<div class="absolute inset-0 flex flex-col items-center justify-center gap-1 text-[11px] text-[#2C2A29]">
               <span>Compression… ${Math.round((x.progress || 0) * 100)}&nbsp;%</span>
               <span class="w-3/4 h-1 bg-white/70"><span class="block h-full bg-[#2C2A29]" style="width:${Math.round((x.progress || 0) * 100)}%"></span></span>
             </div>`
          : `<div class="absolute inset-x-0 bottom-0 flex justify-between bg-white/85 text-[#2C2A29]">
               <button type="button" data-img-move="${i}" data-dir="-1" ${i === 0 ? "disabled" : ""} aria-label="Déplacer la photo ${i + 1} vers la gauche" class="flex-1 py-1 hover:bg-[#2C2A29] hover:text-white disabled:opacity-25">&larr;</button>
               <button type="button" data-img-main="${i}" ${i === 0 ? "disabled" : ""} aria-label="Faire de la photo ${i + 1} l'image principale" title="Image principale" class="flex-1 py-1 hover:bg-[#2C2A29] hover:text-white disabled:opacity-25">&#9733;</button>
               <button type="button" data-img-move="${i}" data-dir="1" ${i === formImages.length - 1 ? "disabled" : ""} aria-label="Déplacer la photo ${i + 1} vers la droite" class="flex-1 py-1 hover:bg-[#2C2A29] hover:text-white disabled:opacity-25">&rarr;</button>
               <button type="button" data-img-remove="${i}" aria-label="Retirer la photo ${i + 1}" class="flex-1 py-1 text-red-700 hover:bg-red-700 hover:text-white">&times;</button>
             </div>`}
      </div>`;
      }).join("")
    : `<p class="col-span-full text-xs text-[#7F7973]">Aucune photo : le logo est affiché à la place.</p>`;
  renderPhotoBudget();
}

/** Place prise par les photos base64 de la pâtisserie (galerie + parfums). */
function photoCharsUsed() {
  let n = formImages.reduce((t, x) => t + (isDataImage(x.url) ? imageChars(x.url) : 0), 0);
  document.querySelectorAll("#prod-parfums [data-pf='image']").forEach((i) => { if (isDataImage(i.value)) n += imageChars(i.value); });
  return n;
}
const photoRoom = () => Math.max(0, PHOTO_BUDGET - photoCharsUsed());

/** Jauge sous la galerie : les photos sont stockées dans le document Firestore (1 Mo maximum). */
function renderPhotoBudget() {
  const el = $("prod-photo-budget");
  if (!el) return;
  const used = photoCharsUsed();
  const pct = Math.min(100, Math.round((used / PHOTO_BUDGET) * 100));
  el.classList.toggle("hidden", used === 0);
  el.innerHTML = `<span class="flex-1 h-1 bg-[#2C2A29]/10"><span class="block h-full ${pct >= 90 ? "bg-red-700" : "bg-[#2C2A29]"}" style="width:${pct}%"></span></span>
    <span class="shrink-0">Photos importées : ${formatKo(used)} / ${formatKo(PHOTO_BUDGET)}</span>`;
}

/** Ajoute des liens (doublons et liens invalides écartés). Renvoie le nombre ajouté. */
function addImageUrls(list) {
  const have = new Set(formImages.map((x) => x.url).filter(Boolean));
  let added = 0, bad = 0, full = false;
  for (const u of list) {
    if (!isHttpUrl(u)) { bad++; continue; }
    if (have.has(u)) continue;
    if (formImages.length >= MAX_PHOTOS) { full = true; break; }
    formImages.push({ url: u });
    have.add(u);
    added++;
  }
  renderGallery();
  if (full) toast(`${MAX_PHOTOS} photos maximum par pâtisserie`);
  else if (bad) toast(`${bad} lien${bad > 1 ? "s" : ""} ignoré${bad > 1 ? "s" : ""} (adresse https://… attendue)`);
  return added;
}

/** Compresse les fichiers en base64 les uns après les autres ; chaque photo apparaît dès sa sélection. */
async function addImageFiles(fileList) {
  const files = [...(fileList || [])].filter(looksLikeImage);
  if (!files.length) return toast("Aucune image dans la sélection");
  const room = MAX_PHOTOS - formImages.length;
  if (room <= 0) return toast(`${MAX_PHOTOS} photos maximum par pâtisserie`);
  if (files.length > room) toast(`${MAX_PHOTOS} photos maximum : ${files.length - room} photo${files.length - room > 1 ? "s" : ""} ignorée${files.length - room > 1 ? "s" : ""}`);
  const items = files.slice(0, room).map((file) => ({ key: ++photoKey, file, preview: URL.createObjectURL(file), progress: 0 }));
  formImages.push(...items);
  pendingUploads += items.length;
  renderGallery();
  let failed = 0, lastErr = null;
  for (const item of items) {
    try {
      // Chaque photo se compresse pour tenir dans la place restante (1 Mo par pâtisserie)
      const url = await imageToDataUrl(item.file, {
        maxChars: Math.min(TARGET_CHARS, photoRoom()),
        onProgress: (r) => { item.progress = r; if (formImages.includes(item)) renderGallery(); }
      });
      const i = formImages.indexOf(item);
      // Photo retirée ou formulaire réinitialisé pendant l'envoi : on n'y touche plus
      if (i >= 0) formImages[i] = { url };
    } catch (err) {
      logUploadError("Photo", err);
      failed++; lastErr = err;
      const i = formImages.indexOf(item);
      if (i >= 0) formImages.splice(i, 1);
    } finally {
      URL.revokeObjectURL(item.preview);
      pendingUploads--;
      renderGallery();
    }
  }
  if (failed) toast(`${failed > 1 ? `${failed} photos non ajoutées. ` : ""}${uploadErrorMessage(lastErr)}`);
  else toast(items.length > 1 ? `${items.length} photos ajoutées` : "Photo ajoutée");
}

function setFormImages(urls) {
  formImages = urls.map((url) => ({ url }));
  renderGallery();
}

renderGallery();
// Le bouton « Prendre une photo » n'est utile que sur téléphone / tablette
if (window.matchMedia?.("(pointer: coarse)").matches) $("prod-img-camera-btn").classList.remove("hidden");
["prod-img-files", "prod-img-camera"].forEach((id) => $(id).addEventListener("change", (e) => {
  const files = [...e.target.files];
  e.target.value = ""; // permet de reprendre la même photo
  if (files.length) addImageFiles(files);
}));
function addPastedUrls() {
  const inp = $("prod-img-url");
  const urls = parseUrls(inp.value);
  if (!urls.length) return inp.focus();
  addImageUrls(urls);
  inp.value = "";
}
$("prod-img-url-add").addEventListener("click", addPastedUrls);
$("prod-img-url").addEventListener("keydown", (e) => {
  // Entrée = ajouter (Maj+Entrée = nouvelle ligne), sans envoyer le formulaire
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); addPastedUrls(); }
});
// Coller une image copiée (capture d'écran, image d'une page web…) n'importe où dans la zone Photos
$("prod-img-zone").addEventListener("paste", (e) => {
  const files = [...(e.clipboardData?.files || [])].filter(looksLikeImage);
  if (!files.length) return;
  e.preventDefault();
  addImageFiles(files);
});
// Glisser-déposer des fichiers (ou un lien d'image depuis une autre page)
const imgZone = $("prod-img-zone");
imgZone.addEventListener("dragover", (e) => { e.preventDefault(); imgZone.classList.add("bg-[#F4F0E8]"); });
imgZone.addEventListener("dragleave", (e) => { if (!imgZone.contains(e.relatedTarget)) imgZone.classList.remove("bg-[#F4F0E8]"); });
imgZone.addEventListener("drop", (e) => {
  e.preventDefault();
  imgZone.classList.remove("bg-[#F4F0E8]");
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length) return addImageFiles(files);
  const txt = e.dataTransfer?.getData("text/uri-list") || e.dataTransfer?.getData("text/plain") || "";
  const urls = parseUrls(txt.split("\n").filter((l) => !l.startsWith("#")).join("\n"));
  if (urls.length) addImageUrls(urls);
});
$("prod-gallery").addEventListener("click", (e) => {
  const mv = e.target.closest("button[data-img-move]");
  const main = e.target.closest("button[data-img-main]");
  const rm = e.target.closest("button[data-img-remove]");
  if (mv) {
    const i = Number(mv.dataset.imgMove), j = i + Number(mv.dataset.dir);
    if (j < 0 || j >= formImages.length) return;
    [formImages[i], formImages[j]] = [formImages[j], formImages[i]];
  } else if (main) {
    const [x] = formImages.splice(Number(main.dataset.imgMain), 1);
    formImages.unshift(x);
  } else if (rm) {
    formImages.splice(Number(rm.dataset.imgRemove), 1);
  } else return;
  renderGallery();
});

$("prod-saison-debut").innerHTML = monthOptions(1);
$("prod-saison-fin").innerHTML = monthOptions(12);
$("prod-saison-mode").addEventListener("change", (e) =>
  $("prod-saison-range").classList.toggle("hidden", e.target.value !== "periode")
);

// ---------- Catégories spéciales d'une pâtisserie (cases à cocher du formulaire) ----------
let formSpecials = new Set();

/** Catégories spéciales, dans l'ordre d'affichage. */
function specialCategories() {
  return state.categories
    .filter(isSpecialCategory)
    .sort((a, b) => (Number(a.ordre) || 0) - (Number(b.ordre) || 0) || catName(a).localeCompare(catName(b), "fr"));
}

function renderSpecialChecks() {
  const box = $("prod-speciales");
  const list = specialCategories();
  if (!list.length) {
    box.innerHTML = `<p class="text-xs text-[#7F7973]">Aucune catégorie spéciale pour l'instant. Créez-en une dans l'onglet « Catégories » (ex. Noël).</p>`;
    return;
  }
  box.innerHTML = list.map((c) => {
    const status = !isCategoryActive(c) ? "masquée" : isSpecialLive(c) ? "en boutique en ce moment" : specialPeriodLabel(c.periode).toLowerCase();
    return `<label class="flex items-start gap-2 text-sm">
      <input type="checkbox" data-special-check value="${esc(c.id)}" ${formSpecials.has(c.id) ? "checked" : ""} class="w-4 h-4 mt-0.5 accent-[#2C2A29]" />
      <span>${esc(catName(c))}<span class="block text-[11px] text-[#7F7973]">${esc(status)}</span></span>
    </label>`;
  }).join("");
}
$("prod-speciales").addEventListener("change", (e) => {
  const cb = e.target.closest("input[data-special-check]");
  if (!cb) return;
  if (cb.checked) formSpecials.add(cb.value); else formSpecials.delete(cb.value);
});

function renderProductForm() {
  const sel = $("prod-categorie");
  const current = sel.value;
  sel.innerHTML =
    `<option value="">${AUTRE_LABEL} (sans catégorie)</option>` +
    state.categories
      .filter((c) => isCategoryActive(c) && !isSpecialCategory(c))
      .map((c) => `<option value="${esc(c.id)}">${esc(catName(c))}</option>`)
      .join("");
  sel.value = current;
  renderSpecialChecks();

  const f = $("prod-filter-cat");
  const fcur = state.prodCat;
  f.innerHTML =
    `<option value="ALL">Toutes les catégories</option><option value="${BEST_ID}">&#9733; Best-Sellers</option><option value="${DRAFT_ID}">&#9998; Brouillons</option>` +
    specialCategories().map((c) => `<option value="${esc(c.id)}">&#10022; ${esc(catName(c))}</option>`).join("") +
    groupByCategory(state.categories, [], { includeEmpty: true })
      .map((g) => `<option value="${esc(g.id)}">${esc(g.nom)}</option>`).join("");
  f.value = fcur;
  renderFormTags();
  renderParfumSuggestions();
}

// Proposition de prix dès la saisie du prix de revient (création ou modification) :
// « Valider » remplit le champ Prix du formulaire, qu'il reste à enregistrer.
let formOfferedCost = null; // dernier revient pour lequel la popup a été proposée dans ce formulaire

$("prod-revient").addEventListener("change", () => {
  const raw = $("prod-revient").value.trim();
  const cout = Number(raw);
  if (raw === "" || !(cout > 0)) return;
  const id = $("prod-edit-id").value;
  if (id && cout === currentCost(state.couts[id]?.historique)) return; // inchangé
  formOfferedCost = cout;
  const prixRaw = $("prod-prix").value.trim();
  offerSellingPrice({
    id: id || null,
    nom: $("prod-nom").value.trim() || "Nouvelle pâtisserie",
    cout,
    prix: prixRaw === "" ? null : Number(prixRaw),
    target: "form"
  });
});

function resetProductForm() {
  formOfferedCost = null;
  productForm.reset();
  formTags = [];
  renderFormTags();
  formParfums = [];
  renderFormParfums();
  setFormImages([]);
  formSpecials = new Set();
  renderSpecialChecks();
  $("prod-edit-id").value = "";
  $("prod-brouillon").checked = false;
  $("prod-saison-range").classList.add("hidden");
  $("product-form-title").textContent = "Ajouter une pâtisserie";
  $("prod-submit-btn").textContent = "Enregistrer la pâtisserie";
  $("prod-cancel-edit").classList.add("hidden");
}
$("prod-cancel-edit").addEventListener("click", resetProductForm);

productForm.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!isAdmin(state.user)) return;
  // La proposition de prix (ouverte par la saisie du revient) doit être tranchée avant d'enregistrer
  if (!$("price-modal").classList.contains("hidden")) return;
  const id = $("prod-edit-id").value;
  if (pendingUploads > 0) return toast("Préparation des photos en cours… patientez quelques secondes");
  // Lien collé mais pas encore ajouté : on l'ajoute plutôt que de le perdre
  if (parseUrls($("prod-img-url").value).length) { addImageUrls(parseUrls($("prod-img-url").value)); $("prod-img-url").value = ""; }
  const pf = collectFormParfums();
  if (pf.error) {
    $("prod-parfums").scrollIntoView({ behavior: "smooth", block: "center" });
    return toast(pf.error);
  }
  const periode = $("prod-saison-mode").value === "periode";
  const pourNombre = parseInt($("prod-pour-nombre").value, 10);
  const pourMax = parseInt($("prod-pour-max").value, 10);
  const data = {
    prixPour: pourNombre >= 1
      ? { nombre: pourNombre, nombreMax: pourMax > pourNombre ? pourMax : null, unite: $("prod-pour-unite").value }
      : null,
    unite: $("prod-pour-unite").value,
    nom: $("prod-nom").value.trim(),
    categorieId: $("prod-categorie").value,
    prix: Number($("prod-prix").value),
    statut: $("prod-statut").value,
    brouillon: $("prod-brouillon").checked,
    saison: periode ? { debut: Number($("prod-saison-debut").value), fin: Number($("prod-saison-fin").value) } : null,
    // Photos : la 1re est la principale, les suivantes forment la galerie (même format qu'avant)
    imageUrl: formImages[0]?.url || "",
    images: formImages.slice(1).map((x) => x.url),
    description: $("prod-desc").value.trim(),
    conservation: $("prod-conservation").value.trim(),
    composition: $("prod-composition").value.trim(),
    poids: $("prod-poids").value.trim(),
    // Temps de préparation (jours) : date de retrait minimale en boutique (js/panier.js) et rappel
    // « Fourneaux » des e-mails de l'atelier (scripts/lib/schedule.js) ; vide = défaut (1 jour)
    prepLeadDays: $("prod-prep").value.trim() === "" ? null : Number($("prod-prep").value),
    allergenes: checkedAllergenes(),
    tags: (addFormTags(tagInput.value), tagInput.value = "", [...formTags]),
    parfums: pf.parfums,
    // ids des catégories spéciales cochées (celles supprimées entre-temps sont écartées)
    categoriesSpeciales: [...formSpecials].filter((cid) => state.categories.some((c) => c.id === cid && isSpecialCategory(c)))
  };
  // Photos base64 comprises, le document Firestore ne doit pas dépasser 1 Mo
  const docSize = new Blob([JSON.stringify(data)]).size;
  if (docSize > DOC_LIMIT) {
    $("prod-img-zone").scrollIntoView({ behavior: "smooth", block: "center" });
    return toast(`Pâtisserie trop lourde (${formatKo(docSize)} / ${formatKo(DOC_LIMIT)}) : retirez une photo importée ou remplacez-la par un lien https://…`);
  }
  const revientRaw = $("prod-revient").value.trim();
  const revient = revientRaw === "" ? null : Number(revientRaw);
  if (revient !== null && !(revient >= 0)) return toast("Prix de revient invalide");
  if (data.prepLeadDays !== null && !(Number.isInteger(data.prepLeadDays) && data.prepLeadDays >= 1 && data.prepLeadDays <= 60)) {
    $("prod-prep").focus();
    return toast("Temps de préparation invalide (nombre entier de jours, de 1 à 60)");
  }
  const recetteRaw = $("prod-recette").value.trim();
  const recette = cleanRecipeUrl(recetteRaw);
  if (recetteRaw && !recette) {
    $("prod-recette").focus();
    return toast("Lien de recette invalide (adresse web http ou https attendue)");
  }
  run(async () => {
    let pid = id;
    let offer = null;
    // « parts » (ancien champ, doublon de « Le prix correspond à ») est effacé à la mise à jour
    if (id) await updateDoc(doc(db, "patisseries", id), { ...data, parts: deleteField() });
    else pid = (await addDoc(collection(db, "patisseries"), { ...data, createdAt: serverTimestamp() })).id;
    // Lien de recette : collection privée « recettes », jamais dans « patisseries » (lue par la boutique)
    if (recette !== recipeUrl(pid) && (recette || state.recettes[pid])) await writeRecipe(pid, recette);
    // Un prix de revient modifié s'ajoute à l'historique (daté d'aujourd'hui)
    if (revient !== null && revient !== currentCost(state.couts[pid]?.historique)) {
      const { isCurrent } = await saveCost(pid, revient, todayISO());
      // Popup après coup seulement si elle n'a pas déjà été proposée pendant la saisie
      if (isCurrent && revient > 0 && formOfferedCost !== revient) offer = { id: pid, nom: data.nom, cout: revient, prix: data.prix, target: "db" };
    }
    resetProductForm();
    if (offer) offerSellingPrice(offer); // popup : valider le prix de vente suggéré
  }, `${id ? "Pâtisserie mise à jour" : "Pâtisserie ajoutée"}${data.brouillon ? " (brouillon, invisible en boutique)" : ""}`, "Erreur lors de l'enregistrement");
});

$("prod-search").addEventListener("input", (e) => { state.prodSearch = e.target.value.trim().toLowerCase(); renderProducts(); });
$("prod-filter-cat").addEventListener("change", (e) => { state.prodCat = e.target.value; renderProducts(); });

function renderProducts() {
  const box = $("admin-products-list");
  if (!state.products.length) {
    box.innerHTML = `<p class="text-xs text-[#7F7973] md:col-span-2">Aucune pâtisserie enregistrée.</p>`;
    return;
  }
  const groups = groupByCategory(state.categories, state.products, { includeEmpty: true });
  const catOf = new Map();
  groups.forEach((g) => g.products.forEach((p) => catOf.set(p.id, g)));

  const bestCount = state.products.filter((p) => p.bestSeller === true).length;
  const draftCount = state.products.filter(isDraft).length;
  $("best-count").textContent = [
    bestCount && `\u2605 ${bestCount} best-seller${bestCount > 1 ? "s" : ""}`,
    draftCount && `\u270E ${draftCount} brouillon${draftCount > 1 ? "s" : ""}`
  ].filter(Boolean).join(" \u00B7 ");

  const items = (state.prodCat === BEST_ID
    ? groups.flatMap((g) => g.products).filter((p) => p.bestSeller === true)
    : state.prodCat === DRAFT_ID
    ? groups.flatMap((g) => g.products).filter(isDraft)
    : state.categories.some((c) => c.id === state.prodCat && isSpecialCategory(c))
    ? groups.flatMap((g) => g.products).filter((p) => productSpecialIds(p).includes(state.prodCat))
    : groups.filter((g) => state.prodCat === "ALL" || g.id === state.prodCat).flatMap((g) => g.products))
    .filter((p) => !state.prodSearch
      || String(p.nom || "").toLowerCase().includes(state.prodSearch)
      || productTags(p).some((t) => tagKey(t).includes(state.prodSearch)));

  if (!items.length) {
    box.innerHTML = `<p class="text-xs text-[#7F7973] md:col-span-2">Aucun résultat.</p>`;
    return;
  }

  box.innerHTML = items.map((p) => {
    const statut = normalizeStatut(p.statut);
    const g = catOf.get(p.id);
    const orphan = g.id === AUTRE_ID && p.categorieId;
    const autoOff = statut === "Disponible" && !isInSeason(p.saison);
    const chip =
      statut === "Disponible" ? "bg-emerald-50 text-emerald-800 border-emerald-200"
      : statut === "Épuisé" ? "bg-red-50 text-red-800 border-red-200"
      : "bg-stone-100 text-stone-700 border-stone-300";
    const season = seasonLabel(p.saison);
    const draft = isDraft(p);
    return `
      <article class="${draft ? "border border-dashed border-violet-300 bg-violet-50/40" : "border border-[#2C2A29]/15 bg-white"} p-4 flex gap-4">
        <div class="w-20 h-20 shrink-0 bg-[#F4F0E8] border border-[#2C2A29]/10 overflow-hidden">
          <img src="${esc(p.imageUrl || "assets/logo.svg")}" alt="" class="w-full h-full ${p.imageUrl ? "object-cover" : "object-contain p-1"}" loading="lazy" />
        </div>
        <div class="flex-1 min-w-0 flex flex-col justify-between gap-3">
          <div class="space-y-1">
            <div class="flex flex-wrap items-start justify-between gap-2">
              <h4 class="font-serif text-xl leading-tight">${esc(p.nom)}</h4>
              <span class="flex items-center gap-2 shrink-0">
                <button type="button" data-action="prod-best" data-id="${esc(p.id)}" aria-pressed="${p.bestSeller === true}"
                  title="${p.bestSeller === true ? "Retirer des Best-Sellers" : "Ajouter aux Best-Sellers"}"
                  class="text-2xl leading-none transition-colors ${p.bestSeller === true ? "text-amber-600" : "text-[#2C2A29]/30 hover:text-amber-600"}">${p.bestSeller === true ? "&#9733;" : "&#9734;"}</button>
                ${draft ? `<span class="text-[11px] px-2 py-0.5 border bg-violet-100 text-violet-800 border-violet-300" title="Invisible en boutique">Brouillon</span>` : ""}
                <span class="text-[11px] px-2 py-0.5 border ${chip}">${statut}</span>
              </span>
            </div>
            <p class="text-[10px] uppercase tracking-[0.18em] text-[#7F7973]">${esc(g.nom)}${orphan ? " (catégorie retirée)" : ""} &bull; ${formatDisplayPrice(p)}${formatPrixPour(p.prixPour) ? ` &bull; pour ${esc(formatPrixPour(p.prixPour))}` : ""}</p>
            ${(() => {
              const c = currentCost(state.couts[p.id]?.historique);
              const m = marginOf(p.prix, c);
              return c == null ? "" : `<p class="text-[11px] text-[#7F7973]">Revient ${formatPrice(c)}${m ? ` &bull; marge ${formatPct(m.pct)}` : ""}</p>`;
            })()}
            ${season ? `<p class="text-[11px] text-[#7F7973]">Saison : ${esc(season.toLowerCase())}</p>` : ""}
            <p class="text-[11px] text-[#7F7973]">Préparation : ${esc(formatPrepDays(prepDays(p)))}${p.prepLeadDays == null ? " (par défaut)" : ""}</p>
            ${(() => {
              const sp = productSpecialIds(p).map((cid) => state.categories.find((c) => c.id === cid && isSpecialCategory(c))).filter(Boolean);
              return sp.length ? `<p class="flex flex-wrap gap-1 pt-0.5">${sp.map((c) => `<span class="px-1.5 py-px border border-[#D9C29A] bg-[#FFFBF2] text-[10px] text-[#6B5225]" title="${esc(specialPeriodLabel(c.periode))}">&#10022; ${esc(catName(c))}</span>`).join("")}</p>` : "";
            })()}
            ${recipeLink(p.id) ? `<p>${recipeLink(p.id)}</p>` : ""}
            ${productTags(p).length ? `<p class="flex flex-wrap gap-1 pt-0.5">${productTags(p).map((t) => `<span class="px-1.5 py-px border border-[#2C2A29]/20 text-[10px] text-[#2C2A29]">${esc(t)}</span>`).join("")}</p>` : ""}
            ${productParfums(p).length ? `<div class="flex flex-wrap gap-1 pt-0.5" aria-label="Parfums (cliquer pour marquer épuisé / disponible)">${productParfums(p).map((x) => `
              <button type="button" data-action="parfum-toggle" data-id="${esc(p.id)}" data-parfum="${esc(x.nom)}"
                title="${x.dispo ? "Marquer ce parfum épuisé" : "Remettre ce parfum en stock"}"
                class="inline-flex items-center gap-1 pl-0.5 pr-1.5 py-0.5 border text-[10px] ${x.dispo ? "border-[#2C2A29]/30 text-[#2C2A29] hover:border-[#2C2A29]" : "border-red-200 bg-red-50 text-red-800 line-through"}">
                ${x.image ? `<img src="${esc(x.image)}" alt="" class="w-4 h-4 object-cover" loading="lazy" />` : `<span class="w-1"></span>`}${esc(x.nom)} &middot; ${formatPrice(x.prix)}
              </button>`).join("")}</div>` : ""}
            ${draft ? `<p class="text-[11px] text-violet-800">Brouillon : invisible des clients</p>` : ""}
            ${autoOff && !draft ? `<p class="text-[11px] text-amber-800">Actuellement hors-saison : non commandable</p>` : ""}
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" data-action="prod-stock" data-id="${esc(p.id)}" class="px-3 py-1.5 border border-[#2C2A29] text-[11px] uppercase tracking-[0.12em] hover:bg-[#2C2A29] hover:text-[#FDFBF7] transition-colors">${statut === "Disponible" ? "Marquer épuisé" : "Remettre en stock"}</button>
            <button type="button" data-action="prod-draft" data-id="${esc(p.id)}" class="px-3 py-1.5 border ${draft ? "border-violet-700 bg-violet-700 text-white hover:bg-violet-800" : "border-violet-300 text-violet-800 hover:border-violet-700"} text-[11px] uppercase tracking-[0.12em] transition-colors">${draft ? "Publier" : "Passer en brouillon"}</button>
            <button type="button" data-action="prod-cost" data-id="${esc(p.id)}" class="px-3 py-1.5 border border-[#2C2A29]/40 text-[11px] uppercase tracking-[0.12em] hover:border-[#2C2A29]">Revient</button>
            <button type="button" data-action="prod-edit" data-id="${esc(p.id)}" class="px-3 py-1.5 border border-[#2C2A29]/40 text-[11px] uppercase tracking-[0.12em] hover:border-[#2C2A29]">Modifier</button>
            <button type="button" data-action="prod-delete" data-id="${esc(p.id)}" class="px-3 py-1.5 border border-red-300 text-red-700 text-[11px] uppercase tracking-[0.12em] hover:bg-red-700 hover:text-white transition-colors">Supprimer</button>
          </div>
        </div>
      </article>`;
  }).join("");
}

function editProduct(p) {
  $("prod-edit-id").value = p.id;
  $("prod-nom").value = p.nom || "";
  $("prod-categorie").value = state.categories.some((c) => c.id === p.categorieId && isCategoryActive(c)) ? p.categorieId : "";
  $("prod-prix").value = p.prix ?? "";
  $("prod-statut").value = normalizeStatut(p.statut);
  $("prod-brouillon").checked = isDraft(p);
  $("prod-revient").value = currentCost(state.couts[p.id]?.historique) ?? "";
  $("prod-recette").value = recipeUrl(p.id);
  $("prod-pour-nombre").value = p.prixPour?.nombre ?? "";
  $("prod-pour-max").value = p.prixPour?.nombreMax ?? "";
  $("prod-pour-unite").value = (p.prixPour?.unite || p.unite) === "pieces" ? "pieces" : "personnes";
  setFormImages(productImages(p));
  $("prod-desc").value = p.description || "";
  $("prod-conservation").value = p.conservation || "";
  $("prod-composition").value = p.composition || "";
  $("prod-poids").value = p.poids || "";
  $("prod-prep").value = p.prepLeadDays ?? "";
  document.querySelectorAll(".prod-allergene").forEach((c) => { c.checked = (p.allergenes || []).includes(c.value); });
  formTags = productTags(p);
  tagInput.value = "";
  renderFormTags();
  formParfums = (Array.isArray(p.parfums) ? p.parfums : []).map((x) => ({
    _k: ++photoKey,
    nom: x?.nom || "", prix: x?.prix == null ? "" : String(x.prix), image: x?.image || "", dispo: x?.dispo !== false,
    description: x?.description || "", composition: x?.composition || ""
  }));
  renderFormParfums();
  formSpecials = new Set(productSpecialIds(p));
  renderSpecialChecks();
  const seasonal = hasSeason(p.saison);
  $("prod-saison-mode").value = seasonal ? "periode" : "toujours";
  $("prod-saison-range").classList.toggle("hidden", !seasonal);
  if (seasonal) {
    $("prod-saison-debut").value = p.saison.debut;
    $("prod-saison-fin").value = p.saison.fin;
  }
  $("product-form-title").textContent = "Modifier la pâtisserie";
  $("prod-submit-btn").textContent = "Mettre à jour";
  $("prod-cancel-edit").classList.remove("hidden");
  productForm.scrollIntoView({ behavior: "smooth", block: "start" });
}

// =============================================================
// CATÉGORIES
// =============================================================
// Jour / mois d'une période (catégorie spéciale)
const dayOptions = (sel) => Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}" ${i + 1 === sel ? "selected" : ""}>${i === 0 ? "1er" : i + 1}</option>`).join("");
const monthNameOptions = (sel) => MOIS.map((m, i) => `<option value="${i + 1}" ${i + 1 === sel ? "selected" : ""}>${m}</option>`).join("");
const animationOptions = (sel) => SPECIAL_ANIMATIONS.map((a) => `<option value="${a.id}" ${a.id === sel ? "selected" : ""}>${esc(a.label)}</option>`).join("");
const splitMD = (md) => { const [m, d] = md.split("-").map(Number); return { m, d }; };

(() => {
  const { debut, fin } = DEFAULT_SPECIAL_PERIOD;
  $("cat-debut-jour").innerHTML = dayOptions(splitMD(debut).d);
  $("cat-debut-mois").innerHTML = monthNameOptions(splitMD(debut).m);
  $("cat-fin-jour").innerHTML = dayOptions(splitMD(fin).d);
  $("cat-fin-mois").innerHTML = monthNameOptions(splitMD(fin).m);
  $("cat-animation").innerHTML = animationOptions("neige");
  const hint = () => { $("cat-animation-hint").textContent = SPECIAL_ANIMATIONS.find((a) => a.id === $("cat-animation").value)?.hint || ""; };
  hint();
  $("cat-animation").addEventListener("change", hint);
  $("cat-speciale").addEventListener("change", (e) => $("cat-speciale-fields").classList.toggle("hidden", !e.target.checked));
})();

/** Période saisie (jour + mois) -> { debut, fin } au format MM-JJ, ou { error }. */
function readPeriod(get) {
  const debut = cleanMonthDay(monthDay(get("debut-mois"), get("debut-jour")));
  const fin = cleanMonthDay(monthDay(get("fin-mois"), get("fin-jour")));
  if (!debut) return { error: "Date de début invalide (ce jour n'existe pas dans ce mois)" };
  if (!fin) return { error: "Date de fin invalide (ce jour n'existe pas dans ce mois)" };
  return { periode: { debut, fin } };
}

$("category-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!isAdmin(state.user)) return;
  const nom = $("cat-nom").value.trim();
  const speciale = $("cat-speciale").checked;
  let extra = {};
  if (speciale) {
    const r = readPeriod((k) => $(`cat-${k}`).value);
    if (r.error) return toast(r.error);
    extra = { speciale: true, periode: r.periode, animation: $("cat-animation").value };
  }
  if (nom.toLowerCase() === AUTRE_LABEL.toLowerCase()) {
    return toast("« Autre » est une catégorie automatique");
  }
  if (state.categories.some((c) => catName(c).toLowerCase() === nom.toLowerCase())) {
    return toast("Cette catégorie existe déjà");
  }
  run(async () => {
    await addDoc(collection(db, "categories"), { nom, ordre: Number($("cat-ordre").value) || 1, actif: true, ...extra });
    $("cat-nom").value = "";
    $("cat-speciale").checked = false;
    $("cat-speciale-fields").classList.add("hidden");
  }, speciale ? "Catégorie spéciale créée : cochez-la sur les pâtisseries concernées" : "Catégorie créée", "Erreur création catégorie");
});

function renderCategories() {
  const box = $("admin-categories-list");
  const sorted = groupByCategory(state.categories.map((c) => ({ ...c, actif: true })), [], { includeEmpty: true }).filter((g) => g.id !== AUTRE_ID);
  const countFor = (id) => state.products.filter((p) => p.categorieId === id).length;
  const ordered = sorted.map((g) => state.categories.find((c) => c.id === g.id));

  const maxOrdre = state.categories.reduce((m, c) => Math.max(m, Number(c.ordre) || 0), 0);
  if (document.activeElement !== $("cat-ordre")) $("cat-ordre").value = maxOrdre + 1;

  const orphans = groupByCategory(state.categories, state.products, { includeEmpty: true }).find((g) => g.id === AUTRE_ID).products.length;

  const cards = ordered.map((c) => {
    const n = countFor(c.id);
    const active = isCategoryActive(c);
    return `
      <div class="border border-[#2C2A29]/15 bg-white p-4 space-y-3 ${active ? "" : "opacity-70"}">
        <div class="flex items-start justify-between gap-3">
          <div>
            <h4 class="font-serif text-lg">${esc(catName(c))}</h4>
            <p class="text-[10px] text-[#7F7973] uppercase tracking-[0.15em]">${n} pâtisserie${n > 1 ? "s" : ""}${active ? "" : " &bull; masquée (→ Autre)"}</p>
          </div>
          <label class="text-[10px] uppercase tracking-[0.15em] text-[#7F7973] flex items-center gap-2">Ordre
            <input type="number" value="${Number(c.ordre) || 0}" data-action="cat-order" data-id="${esc(c.id)}" class="w-16 px-2 py-1 text-xs border border-[#2C2A29]/30 bg-[#FDFBF7]" />
          </label>
        </div>
        <div class="flex gap-4 pt-2 border-t border-[#2C2A29]/10">
          <button type="button" data-action="cat-toggle" data-id="${esc(c.id)}" class="text-[10px] uppercase tracking-[0.15em] underline">${active ? "Rendre indisponible" : "Rendre disponible"}</button>
          <button type="button" data-action="cat-delete" data-id="${esc(c.id)}" class="text-[10px] uppercase tracking-[0.15em] text-red-700 underline">Supprimer</button>
        </div>
      </div>`;
  }).join("");

  const autre = `
    <div class="border border-dashed border-[#2C2A29]/30 bg-[#FDFBF7] p-4">
      <h4 class="font-serif text-lg">${AUTRE_LABEL}</h4>
      <p class="text-[10px] text-[#7F7973] uppercase tracking-[0.15em]">Automatique &bull; toujours en dernier &bull; ${orphans} pâtisserie${orphans > 1 ? "s" : ""}</p>
    </div>`;

  box.innerHTML = cards + autre;
  renderSpecialCategories();
}

/** Cartes des catégories spéciales : période, animation, état en boutique, aperçu. */
function renderSpecialCategories() {
  const list = specialCategories();
  $("admin-special-wrap").classList.toggle("hidden", list.length === 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  $("admin-special-list").innerHTML = list.map((c) => {
    const active = isCategoryActive(c);
    const live = isSpecialLive(c);
    const { debut, fin } = normalizeSpecialPeriod(c.periode);
    const members = state.products.filter((p) => productSpecialIds(p).includes(c.id));
    const next = nextSpecialStart(c.periode);
    const days = Math.round((next - today) / 86400000);
    const status = !active
      ? `<span class="text-stone-600">Masquée : n'apparaîtra pas, même pendant la période</span>`
      : live
        ? `<span class="text-emerald-800">&#9679; En boutique en ce moment, jusqu'au ${esc(formatMonthDay(fin))}</span>`
        : `<span class="text-[#7F7973]">Prochaine apparition le ${esc(formatMonthDay(debut))} ${next.getFullYear()} (dans ${days} jour${days > 1 ? "s" : ""})</span>`;
    const pick = (part, md) => {
      const { m, d } = splitMD(md);
      return `<div class="flex gap-1.5">
        <select data-action="cat-periode" data-id="${esc(c.id)}" data-part="${part}-jour" aria-label="Jour" class="px-2 py-1 text-xs border border-[#2C2A29]/30 bg-[#FDFBF7]">${dayOptions(d)}</select>
        <select data-action="cat-periode" data-id="${esc(c.id)}" data-part="${part}-mois" aria-label="Mois" class="px-2 py-1 text-xs border border-[#2C2A29]/30 bg-[#FDFBF7]">${monthNameOptions(m)}</select>
      </div>`;
    };
    return `
      <div data-special-card class="border ${live && active ? "border-[#B08948]" : "border-[#D9C29A]"} bg-[#FFFBF2] p-4 space-y-3 ${active ? "" : "opacity-70"}">
        <div class="flex items-start justify-between gap-3">
          <div class="min-w-0">
            <h4 class="font-serif text-lg">&#10022; ${esc(catName(c))}</h4>
            <p class="text-[11px]">${status}</p>
          </div>
          <label class="text-[10px] uppercase tracking-[0.15em] text-[#7F7973] flex items-center gap-2 shrink-0">Ordre
            <input type="number" value="${Number(c.ordre) || 0}" data-action="cat-order" data-id="${esc(c.id)}" class="w-16 px-2 py-1 text-xs border border-[#2C2A29]/30 bg-[#FDFBF7]" />
          </label>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[11px] text-[#7F7973]">
          <div class="space-y-1"><span class="block uppercase tracking-[0.15em] text-[10px]">Du</span>${pick("debut", debut)}</div>
          <div class="space-y-1"><span class="block uppercase tracking-[0.15em] text-[10px]">Au (inclus)</span>${pick("fin", fin)}</div>
        </div>
        <label class="block text-[10px] uppercase tracking-[0.15em] text-[#7F7973] space-y-1"><span class="block">Animation</span>
          <select data-action="cat-anim" data-id="${esc(c.id)}" class="w-full px-2 py-1 text-xs normal-case tracking-normal border border-[#2C2A29]/30 bg-[#FDFBF7] text-[#2C2A29]">${animationOptions(SPECIAL_ANIMATIONS.some((a) => a.id === c.animation) ? c.animation : "aucune")}</select>
        </label>
        <div>
          <p class="text-[10px] uppercase tracking-[0.15em] text-[#7F7973]">${members.length} pâtisserie${members.length > 1 ? "s" : ""}</p>
          ${members.length
            ? `<p class="flex flex-wrap gap-1 pt-1">${members.map((p) => `<span class="px-1.5 py-px border border-[#2C2A29]/20 bg-white text-[10px]">${esc(p.nom)}${isDraft(p) ? " (brouillon)" : ""}</span>`).join("")}</p>`
            : `<p class="text-[11px] text-[#7F7973] pt-1">Aucune pour l'instant : cochez cette catégorie dans le formulaire d'une pâtisserie.</p>`}
        </div>
        <div class="flex flex-wrap gap-4 pt-2 border-t border-[#2C2A29]/10">
          <a href="index.html?apercu=${encodeURIComponent(c.id)}#cat-${encodeURIComponent(c.id)}" target="_blank" rel="noopener" class="text-[10px] uppercase tracking-[0.15em] underline">Aperçu en boutique &#8599;</a>
          <button type="button" data-action="cat-toggle" data-id="${esc(c.id)}" class="text-[10px] uppercase tracking-[0.15em] underline">${active ? "Rendre indisponible" : "Rendre disponible"}</button>
          <button type="button" data-action="cat-delete" data-id="${esc(c.id)}" class="text-[10px] uppercase tracking-[0.15em] text-red-700 underline">Supprimer</button>
        </div>
      </div>`;
  }).join("");
}

// =============================================================
// Actions (délégation d'événements)
// =============================================================
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-action]");
  if (!el || el.tagName === "SELECT" || el.tagName === "INPUT") return;
  if (!isAdmin(state.user)) return;
  const { action, id } = el.dataset;

  if (action === "prod-stock") {
    const p = state.products.find((x) => x.id === id);
    if (!p) return;
    const next = normalizeStatut(p.statut) === "Disponible" ? "Épuisé" : "Disponible";
    run(() => updateDoc(doc(db, "patisseries", id), { statut: next }), next === "Épuisé" ? "Marquée épuisée" : "Remise en stock");
  } else if (action === "parfum-toggle") {
    const p = state.products.find((x) => x.id === id);
    if (!p || !Array.isArray(p.parfums)) return;
    const k = parfumKey(el.dataset.parfum);
    let nowDispo = true;
    const parfums = p.parfums.map((x) => {
      if (parfumKey(x?.nom) !== k) return x;
      nowDispo = x?.dispo === false;
      return { ...x, dispo: nowDispo };
    });
    run(() => updateDoc(doc(db, "patisseries", id), { parfums }),
      `« ${el.dataset.parfum} » ${nowDispo ? "remis en stock" : "marqué épuisé"}`);
  } else if (action === "prod-best") {
    const p = state.products.find((x) => x.id === id);
    if (!p) return;
    const next = p.bestSeller !== true;
    run(() => updateDoc(doc(db, "patisseries", id), { bestSeller: next }),
      next ? "Ajoutée aux Best-Sellers" : "Retirée des Best-Sellers");
  } else if (action === "prod-draft") {
    const p = state.products.find((x) => x.id === id);
    if (!p) return;
    const next = !isDraft(p);
    run(() => updateDoc(doc(db, "patisseries", id), { brouillon: next }),
      next ? "Passée en brouillon : invisible en boutique" : "Publiée : visible en boutique");
  } else if (action === "prod-edit") {
    const p = state.products.find((x) => x.id === id);
    if (p) editProduct(p);
  } else if (action === "prod-delete") {
    const p = state.products.find((x) => x.id === id);
    const hasCost = Boolean(state.couts[id]);
    const hasRecipe = Boolean(state.recettes[id]);
    const extras = [hasCost && "son historique de prix de revient", hasRecipe && "son lien de recette"].filter(Boolean).join(" et ");
    if (confirm(`Supprimer « ${p?.nom || "cette pâtisserie"} » ?${extras ? `\n\n${extras[0].toUpperCase() + extras.slice(1)} ${hasCost && hasRecipe ? "seront" : "sera"} aussi supprimé${hasCost && hasRecipe ? "s" : ""}.` : ""}`)) {
      run(async () => {
        await deleteDoc(doc(db, "patisseries", id));
        if (hasCost) await deleteDoc(doc(db, "couts", id));
        if (hasRecipe) await deleteDoc(doc(db, "recettes", id));
      }, "Pâtisserie supprimée", "Erreur lors de la suppression");
    }
  } else if (action === "price-apply") {
    applySellingPrice();
  } else if (action === "price-skip") {
    closePriceModal();
  } else if (action === "prod-cost" || action === "cost-open") {
    openCost(id);
  } else if (action === "cost-close") {
    state.costProduct = null;
    renderCosts();
  } else if (action === "cost-del") {
    if (confirm(`Supprimer le relevé du ${formatDateShort(el.dataset.date)} ?`)) {
      const next = removeEntry(state.couts[id]?.historique, el.dataset.date);
      run(() => (next.length ? writeCost(id, next) : deleteDoc(doc(db, "couts", id))), "Relevé supprimé", "Erreur lors de la suppression");
    }
  } else if (action === "cat-toggle") {
    const c = state.categories.find((x) => x.id === id);
    if (c) run(() => updateDoc(doc(db, "categories", id), { actif: !isCategoryActive(c) }), isCategoryActive(c) ? "Catégorie masquée" : "Catégorie réactivée");
  } else if (action === "cat-delete") {
    const c = state.categories.find((x) => x.id === id);
    if (isSpecialCategory(c)) {
      // Catégorie spéciale : les pâtisseries restent dans leur catégorie, on retire juste la case cochée
      const members = state.products.filter((p) => productSpecialIds(p).includes(id));
      const extra = members.length ? `\n\n${members.length} pâtisserie${members.length > 1 ? "s" : ""} y ${members.length > 1 ? "figurent" : "figure"} : ${members.length > 1 ? "elles restent" : "elle reste"} dans ${members.length > 1 ? "leur" : "sa"} catégorie habituelle.` : "";
      if (confirm(`Supprimer la catégorie spéciale « ${catName(c)} » ?${extra}`)) {
        run(async () => {
          await deleteDoc(doc(db, "categories", id));
          await Promise.all(members.map((p) => updateDoc(doc(db, "patisseries", p.id), {
            categoriesSpeciales: productSpecialIds(p).filter((x) => x !== id)
          })));
        }, "Catégorie spéciale supprimée", "Erreur suppression catégorie");
      }
      return;
    }
    const n = state.products.filter((p) => p.categorieId === id).length;
    const extra = n ? `\n\n${n} pâtisserie${n > 1 ? "s" : ""} rattachée${n > 1 ? "s" : ""} passeront dans « ${AUTRE_LABEL} ».` : "";
    if (confirm(`Supprimer la catégorie « ${catName(c)} » ?${extra}`)) {
      run(() => deleteDoc(doc(db, "categories", id)), "Catégorie supprimée", "Erreur suppression catégorie");
    }
  } else if (action === "order-edit") {
    openEditModal(id);
  } else if (action === "edit-cancel") {
    closeEditModal();
  } else if (action === "edit-save") {
    saveEdit();
  } else if (action === "edit-step" && state.edit) {
    const l = editLine(el.dataset.kind, Number(el.dataset.idx));
    if (l) l.quantity = Math.max(0, Math.min(MAX_QTY, (Number(l.quantity) || 0) + Number(el.dataset.step)));
    renderEditModal();
    $("edit-modal-body").querySelector(`[data-action='edit-step'][data-kind='${el.dataset.kind}'][data-idx='${el.dataset.idx}'][data-step='${el.dataset.step}']`)?.focus();
  } else if (action === "edit-remove" && state.edit) {
    const l = editLine(el.dataset.kind, Number(el.dataset.idx));
    if (el.dataset.kind === "ajout") state.edit.ajouts.splice(Number(el.dataset.idx), 1);
    else if (l) l.quantity = Number(l.quantity) > 0 ? 0 : (Number(state.orders.find((x) => x.id === state.edit.id)?.articles?.[l.orig]?.quantity) || 1);
    renderEditModal();
  } else if (action === "edit-add" && state.edit) {
    const o = state.orders.find((x) => x.id === state.edit.id);
    state.edit.ajouts.push({ id: "", nom: "", parfum: "", prix: "", quantity: 1, dateRetrait: o?.dateRetrait || todayISO() });
    renderEditModal();
    $("edit-modal-body").querySelector(`[data-action='edit-field'][data-kind='ajout'][data-idx='${state.edit.ajouts.length - 1}'][data-field='id']`)?.focus();
  } else if (action === "create-open") {
    openCreateModal(id || "");
  } else if (action === "create-cancel") {
    closeCreateModal();
  } else if (action === "create-save") {
    saveCreate();
  } else if (action === "create-add" && state.create) {
    const last = state.create.lignes.at(-1);
    state.create.lignes.push(lineFromProduct(null, last?.dateRetrait || state.create.dateDefaut));
    renderCreateModal();
    $("create-modal-body").querySelector(`[data-action='create-line'][data-idx='${state.create.lignes.length - 1}'][data-field='id']`)?.focus();
  } else if (action === "create-remove" && state.create) {
    state.create.lignes.splice(Number(el.dataset.idx), 1);
    renderCreateModal();
  } else if (action === "create-step" && state.create) {
    const l = state.create.lignes[Number(el.dataset.idx)];
    if (l) l.quantity = Math.max(0, Math.min(CREATE_MAX_QTY, (Number(l.quantity) || 0) + Number(el.dataset.step)));
    renderCreateModal();
    $("create-modal-body").querySelector(`[data-action='create-step'][data-idx='${el.dataset.idx}'][data-step='${el.dataset.step}']`)?.focus();
  } else if (action === "tabs-move") {
    saveTabOrder(moveTab(state.tabOrder, el.dataset.tab, Number(el.dataset.step)));
    $("tabs-order-list").querySelector(`[data-action='tabs-move'][data-tab='${el.dataset.tab}'][data-step='${el.dataset.step}']:not([disabled])`)?.focus();
  } else if (action === "tabs-reset") {
    if (!sameOrder(state.tabOrder, DEFAULT_TAB_ORDER)) saveTabOrder(DEFAULT_TAB_ORDER);
  } else if (action === "client-open") {
    state.clientSel = id;
    showTab("clients");
    renderClients();
    $("clients-detail").scrollIntoView({ behavior: "smooth", block: "start" });
  } else if (action === "client-close") {
    state.clientSel = null;
    renderClients();
  } else if (action === "client-hide") {
    hideClients([id], true);
  } else if (action === "client-unhide") {
    hideClients([id], false);
  } else if (action === "clients-bulk-open") {
    state.clientsBulk = state.clientsBulk ? null : { jamais: true, uneAncienne: true, mois: 12 };
    renderClients();
    if (state.clientsBulk) $("clients-bulk").scrollIntoView({ behavior: "smooth", block: "nearest" });
  } else if (action === "clients-bulk-close") {
    state.clientsBulk = null;
    renderClients();
  } else if (action === "clients-bulk-apply" && state.clientsBulk) {
    const cibles = inactiveAccounts(accountsNow(), state.hiddenClients, state.clientsBulk);
    if (cibles.length && confirm(`Masquer ${cibles.length} client${cibles.length > 1 ? "s" : ""} de la liste ?\n(Rien n'est supprimé : « Afficher les clients masqués » les montre à nouveau.)`)) {
      state.clientsBulk = null;
      hideClients(cibles.map((a) => a.uid), true);
    }
  } else if (action === "compta-gran" || action === "compta-montant") {
    state.compta[action === "compta-gran" ? "gran" : "montant"] = el.dataset.value;
    renderCompta();
  } else if (action === "compta-csv") {
    exportComptaCSV();
  } else if (action === "order-goto") {
    state.orderView = "commande";
    state.orderFilter = "TOUTES";
    initOrderControls();
    showTab("commandes");
    renderOrders();
    document.getElementById(`order-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  } else if (action === "conges-nav") {
    congesCal.offset += Number(el.dataset.step);
    renderConges();
  } else if (action === "conges-day") {
    // 1er clic = début, 2e clic = fin (dans l'ordre chronologique)
    const d = el.dataset.date;
    if (!congesCal.pick) { congesCal.pick = d; $("conges-debut").value = d; $("conges-fin").value = d; }
    else { const [a, b] = [congesCal.pick, d].sort(); $("conges-debut").value = a; $("conges-fin").value = b; congesCal.pick = null; }
    renderConges();
  } else if (action === "conges-toggle") {
    const periodes = state.conges.map((p) => (p.id === id ? { ...p, bloquerCommandes: !p.bloquerCommandes } : p));
    const p = periodes.find((x) => x.id === id);
    run(() => writeConges(periodes), p?.bloquerCommandes ? "Commandes fermées pendant ces congés" : "Commandes ouvertes pendant ces congés");
  } else if (action === "conges-delete") {
    const p = state.conges.find((x) => x.id === id);
    if (p && confirm(`Supprimer les congés ${periodLabel(p)} ?`)) {
      run(() => writeConges(state.conges.filter((x) => x.id !== id)), "Période supprimée", "Erreur lors de la suppression");
    }
  } else if (action === "order-set") {
    setOrderStatus(id, el.dataset.statut);
  } else if (action === "pickup-cancel") {
    closePickupModal();
  } else if (action === "pickup-save") {
    savePickup();
  } else if (action === "pickup-all" && pickup) {
    const o = state.orders.find((x) => x.id === pickup.id);
    const restants = (o?.articles || []).map((a, i) => (a.remis ? -1 : i)).filter((i) => i >= 0);
    const tout = restants.every((i) => pickup.checked.has(i));
    pickup.checked = new Set(tout ? [] : restants);
    renderPickupModal();
  } else if (action === "article-remis") {
    toggleArticleRemis(id, Number(el.dataset.idx));
  } else if (action === "price-edit") {
    const o = state.orders.find((x) => x.id === id);
    if (!o) return;
    state.priceEdit = { id, total: String(o.total ?? ""), motif: o.prixAjuste?.motif || "", annulerRemise: false };
    renderOrders();
  } else if (action === "price-cancel") {
    state.priceEdit = null;
    renderOrders();
  } else if (action === "price-save") {
    savePriceEdit(id);
  } else if (action === "loy-add") {
    loyaltyDraft().push({ points: "", remisePct: "" });
    state.dirty.loyalty = true;
    renderLoyaltyPaliers();
  } else if (action === "loy-del") {
    loyaltyDraft().splice(Number(el.dataset.idx), 1);
    state.dirty.loyalty = true;
    renderLoyaltyPaliers();
  } else if (action === "order-delete") {
    if (confirm("Supprimer définitivement cette commande ?")) {
      run(() => deleteDoc(doc(db, "commandes", id)), "Commande supprimée", "Erreur lors de la suppression");
    }
  }
});

document.addEventListener("change", (e) => {
  const el = e.target.closest("[data-action]");
  if (!el || !isAdmin(state.user)) return;
  const { action, id } = el.dataset;
  if (action === "order-status") {
    const o = state.orders.find((x) => x.id === id);
    if (o && el.value !== statutOf(o)) setOrderStatus(id, el.value);
    if (o) el.value = statutOf(o); // le temps réel affichera le nouveau statut
  } else if (action === "pickup-check" && pickup) {
    const i = Number(el.dataset.idx);
    if (el.checked) pickup.checked.add(i); else pickup.checked.delete(i);
    renderPickupModal();
    $("pickup-modal-body").querySelector(`[data-action='pickup-check'][data-idx='${i}']`)?.focus();
  } else if (action === "price-remise" && state.priceEdit) {
    const o = state.orders.find((x) => x.id === state.priceEdit.id);
    state.priceEdit.annulerRemise = el.checked;
    // Total proposé : sans la remise si on l'annule, sinon le total actuel
    if (o) state.priceEdit.total = String(el.checked ? round2(o.sousTotal ?? (o.total + (o.remise?.montant || 0))) : o.total);
    renderOrders();
  } else if (action === "edit-field" && state.edit) {
    // Listes et dates : on redessine (parfums proposés, prix) ; les champs texte sont déjà pris à la frappe
    if (el.tagName === "SELECT" || el.type === "date") { applyEditField(el); renderEditModal(); }
  } else if (action === "edit-remise" && state.edit) {
    state.edit.garderRemise = !el.checked;
    renderEditSummary();
  } else if (action === "create-line" && state.create) {
    // Listes et dates : on redessine (parfums proposés, prix) ; les champs texte sont déjà pris à la frappe
    if (el.tagName === "SELECT" || el.type === "date") { applyCreateLine(el); renderCreateModal(); }
  } else if (action === "create-client" && state.create) {
    if (el.tagName === "SELECT" || el.type === "radio") {
      applyCreateClient(el);
      renderCreateModal();
      $("create-modal-body").querySelector(`[data-action='create-client'][data-field='${el.type === "radio" ? (state.create.mode === "compte" ? "uid" : "email") : el.dataset.field}']`)?.focus();
    }
  } else if (action === "create-statut" && state.create) {
    state.create.statut = el.value;
    renderCreateSummary();
  } else if (action === "clients-sort") {
    state.clientsSort = el.value;
    renderClients();
  } else if (action === "clients-show-hidden") {
    state.clientsShowHidden = el.checked;
    renderClients();
  } else if (action === "clients-bulk-field" && state.clientsBulk) {
    const f = el.dataset.field;
    state.clientsBulk[f] = f === "mois" ? Math.max(1, Math.min(120, Math.round(Number(el.value)) || 12)) : el.checked;
    renderClients();
  } else if (action === "compta-annee") {
    state.compta.annee = el.value;
    renderCompta();
  } else if (action === "compta-dateref") {
    state.compta.dateRef = el.value;
    renderCompta();
  } else if (action === "compta-attente") {
    state.compta.attente = el.checked;
    renderCompta();
  } else if (action === "loy-palier") {
    const d = loyaltyDraft()[Number(el.dataset.idx)];
    if (d) d[el.dataset.field] = el.value;
  } else if (action === "cat-order") {
    run(() => updateDoc(doc(db, "categories", id), { ordre: Number(el.value) || 0 }), "Ordre mis à jour");
  } else if (action === "cat-periode") {
    const card = el.closest("[data-special-card]");
    const r = readPeriod((k) => card.querySelector(`[data-action="cat-periode"][data-part="${k}"]`).value);
    if (r.error) { toast(r.error); renderCategories(); return; }
    run(() => updateDoc(doc(db, "categories", id), { periode: r.periode }), `Période : ${specialPeriodLabel(r.periode).toLowerCase()}`);
  } else if (action === "cat-anim") {
    const label = SPECIAL_ANIMATIONS.find((a) => a.id === el.value)?.label || "";
    run(() => updateDoc(doc(db, "categories", id), { animation: el.value }), `Animation : ${label.toLowerCase()}`);
  }
});

// Saisie de l'ajustement de prix : gardée en mémoire (le temps réel peut redessiner la commande)
document.addEventListener("input", (e) => {
  const el = e.target.closest("[data-action='price-field']");
  if (el && state.priceEdit) state.priceEdit[el.dataset.field] = el.value;
  // Modification de commande : saisie gardée en mémoire, récapitulatif mis à jour sans redessiner les champs
  const ef = e.target.closest("[data-action='edit-field'], [data-action='edit-motif']");
  if (ef && state.edit) {
    if (ef.dataset.action === "edit-motif") state.edit.motif = ef.value;
    else if (ef.tagName === "INPUT" && ef.type !== "date") applyEditField(ef);
    renderEditSummary();
  }
  // Nouvelle commande : saisie gardée en mémoire, récapitulatif mis à jour sans redessiner les champs
  const cf = e.target.closest("[data-action='create-line'], [data-action='create-client'], [data-action='create-notes']");
  if (cf && state.create) {
    if (cf.dataset.action === "create-notes") state.create.notes = cf.value;
    else if (cf.dataset.action === "create-client" && cf.tagName === "INPUT" && cf.type !== "radio") applyCreateClient(cf);
    else if (cf.dataset.action === "create-line" && cf.tagName === "INPUT" && cf.type !== "date") applyCreateLine(cf);
    renderCreateSummary();
  }
  if (e.target.id === "clients-search") { state.clientsSearch = e.target.value; renderClients(); }
});

// =============================================================
// PRIX DE REVIENT (privé)
// =============================================================
const eur = formatPrice;
const costOf = (id) => currentCost(state.couts[id]?.historique);

const writeCost = (id, historique) => setDoc(doc(db, "couts", id), { historique, updatedAt: serverTimestamp() });

// Retourne { isCurrent } : le relevé est-il le plus récent ? (un relevé saisi avec une date passée ne change pas le revient actuel)
async function saveCost(id, valeur, date, note = "") {
  const entry = { date, valeur, ...(note ? { note } : {}) };
  const historique = upsertEntry(state.couts[id]?.historique, entry);
  await writeCost(id, historique);
  return { isCurrent: historique.at(-1).date === date };
}

function openCost(id) {
  state.costProduct = id;
  showTab("couts");
  renderCosts();
  $("costs-panel").scrollIntoView({ behavior: "smooth", block: "start" });
}

document.addEventListener("submit", (e) => {
  if (e.target.id !== "cost-form") return;
  e.preventDefault();
  if (!isAdmin(state.user) || !state.costProduct) return;
  const raw = $("cost-valeur").value.trim();
  const valeur = Number(raw);
  const date = $("cost-date").value;
  if (raw === "" || !(valeur >= 0)) return toast("Prix de revient invalide");
  if (!date || date > todayISO()) return toast("Date invalide");
  run(async () => {
    const id = state.costProduct;
    const { isCurrent } = await saveCost(id, valeur, date, $("cost-note").value.trim());
    $("cost-valeur").value = "";
    $("cost-note").value = "";
    const p = state.products.find((x) => x.id === id);
    if (isCurrent && p && valeur > 0) offerSellingPrice({ id, nom: p.nom, cout: valeur, prix: p.prix, target: "db" });
  }, "Prix de revient enregistré", "Erreur lors de l'enregistrement");
});

const tile = (label, value, sub = "") => `
  <div class="border border-[#2C2A29]/15 bg-white p-4">
    <p class="text-[10px] uppercase tracking-[0.18em] text-[#7F7973]">${label}</p>
    <p class="font-serif text-2xl mt-1">${value}</p>
    ${sub ? `<p class="text-[11px] text-[#7F7973] mt-0.5">${sub}</p>` : ""}
  </div>`;

const evolution = (chg) =>
  !chg || chg.pct == null ? `<span class="text-[#7F7973]">—</span>`
  : chg.pct === 0 ? `<span class="text-[#7F7973]">= stable</span>`
  : `<span class="${chg.pct > 0 ? "text-red-700" : "text-emerald-700"}">${chg.pct > 0 ? "▲" : "▼"} ${formatPct(chg.pct, true)}</span> <span class="text-[11px] text-[#7F7973]">le ${formatDateShort(chg.date)}</span>`;

function renderCosts() {
  const groups = groupByCategory(state.categories, state.products, { includeEmpty: true });
  const rows = groups.flatMap((g) => g.products.map((p) => {
    const hist = state.couts[p.id]?.historique;
    const cout = currentCost(hist);
    return { p, g, cout, m: marginOf(p.prix, cout), chg: lastChange(hist) };
  }));

  // Synthèse
  const known = rows.filter((r) => r.m);
  const avg = known.length ? known.reduce((s, r) => s + r.m.pct, 0) / known.length : null;
  const lowest = known.reduce((min, r) => (!min || r.m.pct < min.m.pct ? r : min), null);
  $("costs-summary").innerHTML =
    tile("Prix de revient renseignés", `${rows.filter((r) => r.cout != null).length} / ${rows.length}`) +
    tile("Marge moyenne", avg == null ? "—" : formatPct(avg)) +
    tile("Marge la plus faible", lowest ? formatPct(lowest.m.pct) : "—", lowest ? esc(lowest.p.nom) : "");

  // Évolution globale (indice chaîné, base 100 au premier relevé)
  const ids = new Set(state.products.map((p) => p.id));
  const index = globalIndexSeries(Object.entries(state.couts).filter(([id]) => ids.has(id)).map(([, c]) => c.historique));
  $("costs-global").innerHTML = index.length >= 2
    ? `${lineChartSVG({ points: index, fmt: (v) => formatNum(v, 1), label: "Indice global du prix de revient" })}
       <p class="text-xs text-[#7F7973] mt-3">Indice 100 = premier relevé (${formatDateShort(index[0].date)}). Il suit la variation moyenne des prix de revient de toute la carte : <strong class="text-[#2C2A29]">${formatNum(index.at(-1).v, 1)}</strong> aujourd'hui (${formatPct(index.at(-1).v - 100, true)}).</p>`
    : `<p class="text-xs text-[#7F7973]">Le graphique apparaîtra dès qu'au moins un prix de revient aura changé au fil du temps.</p>`;

  // Tableau
  $("costs-table").innerHTML = rows.length ? `
    <div class="overflow-x-auto border border-[#2C2A29]/15 bg-white">
      <table class="w-full text-sm">
        <thead class="text-[10px] uppercase tracking-[0.15em] text-[#7F7973] text-left border-b border-[#2C2A29]/15">
          <tr><th class="p-3 font-normal">Pâtisserie</th><th class="p-3 font-normal">Vente</th><th class="p-3 font-normal">Revient</th><th class="p-3 font-normal">Marge</th><th class="p-3 font-normal">Dernière évolution</th><th class="p-3"></th></tr>
        </thead>
        <tbody class="divide-y divide-[#2C2A29]/10">
          ${rows.map(({ p, g, cout, m, chg }) => `
            <tr class="${state.costProduct === p.id ? "bg-[#F4F0E8]" : ""}">
              <td class="p-3"><span class="font-serif text-base">${esc(p.nom)}</span><br><span class="text-[10px] uppercase tracking-[0.15em] text-[#7F7973]">${esc(g.nom)}</span></td>
              <td class="p-3 whitespace-nowrap">${eur(p.prix)}</td>
              <td class="p-3 whitespace-nowrap">${cout == null ? `<span class="text-[#7F7973]">—</span>` : eur(cout)}</td>
              <td class="p-3 whitespace-nowrap">${m ? `<span class="${m.eur < 0 ? "text-red-700" : ""}">${eur(m.eur)} <span class="text-[11px] text-[#7F7973]">(${formatPct(m.pct)})</span></span>` : `<span class="text-[#7F7973]">—</span>`}</td>
              <td class="p-3 whitespace-nowrap">${evolution(chg)}</td>
              <td class="p-3 text-right"><button type="button" data-action="cost-open" data-id="${esc(p.id)}" class="px-3 py-1.5 border border-[#2C2A29] text-[11px] uppercase tracking-[0.12em] hover:bg-[#2C2A29] hover:text-[#FDFBF7] transition-colors whitespace-nowrap">${cout == null ? "Saisir" : "Historique"}</button></td>
            </tr>`).join("")}
        </tbody>
      </table>
    </div>` : `<p class="text-xs text-[#7F7973]">Aucune pâtisserie.</p>`;

  renderCostPanel();
}

function renderCostPanel() {
  const box = $("costs-panel");
  const p = state.products.find((x) => x.id === state.costProduct);
  if (!p) {
    state.costProduct = null;
    box.classList.add("hidden");
    box.innerHTML = "";
    return;
  }

  // Conserve la saisie en cours si le panneau est redessiné (mise à jour temps réel)
  const keep = box.dataset.pid === p.id
    ? ["cost-valeur", "cost-date", "cost-note"].map((id) => $(id)?.value ?? "") : null;

  const hist = sortHistory(state.couts[p.id]?.historique);
  const cur = currentCost(hist);
  const m = marginOf(p.prix, cur);
  const vals = hist.map((e) => e.valeur);
  const sinceFirst = hist.length > 1 ? pctChange(hist[0].valeur, cur) : null;

  const chart = hist.length
    ? lineChartSVG({
        points: hist.map((e) => ({ date: e.date, v: e.valeur, note: e.note })),
        ref: Number(p.prix) > 0 ? { v: Number(p.prix), label: `Prix de vente ${eur(p.prix)}` } : null,
        fmt: eur,
        label: `Évolution du prix de revient — ${p.nom}`
      })
    : `<p class="text-xs text-[#7F7973]">Aucun relevé : saisissez un premier prix de revient ci-dessus.</p>`;

  const desc = [...hist].reverse();
  box.dataset.pid = p.id;
  box.classList.remove("hidden");
  box.innerHTML = `
    <div class="border border-[#2C2A29] bg-white p-5 sm:p-6 space-y-6">
      <div class="flex items-start justify-between gap-4">
        <div>
          <p class="text-[10px] uppercase tracking-[0.2em] text-[#7F7973]">Historique du prix de revient</p>
          <h3 class="font-serif text-2xl">${esc(p.nom)}</h3>
        </div>
        <button type="button" data-action="cost-close" class="text-[11px] uppercase tracking-[0.15em] underline text-[#7F7973] hover:text-[#2C2A29]">Fermer</button>
      </div>

      <div class="grid grid-cols-2 lg:grid-cols-5 gap-3">
        ${tile("Actuel", cur == null ? "—" : eur(cur), `Vente ${eur(p.prix)}`)}
        ${tile("Marge", m ? eur(m.eur) : "—", m ? formatPct(m.pct) : "")}
        ${tile("Coefficient", m?.coef ? `× ${formatNum(m.coef, 2)}` : "—", "vente ÷ revient")}
        ${tile("Depuis le 1er relevé", sinceFirst == null ? "—" : `<span class="${sinceFirst > 0 ? "text-red-700" : sinceFirst < 0 ? "text-emerald-700" : ""}">${formatPct(sinceFirst, true)}</span>`, hist.length ? `depuis le ${formatDateShort(hist[0].date)}` : "")}
        ${tile("Min – Max", vals.length ? `${eur(Math.min(...vals))} – ${eur(Math.max(...vals))}` : "—")}
      </div>

      <form id="cost-form" class="grid grid-cols-1 sm:grid-cols-12 gap-4 items-end border border-[#2C2A29]/15 bg-[#FDFBF7] p-4">
        <div class="sm:col-span-3"><label class="lbl" for="cost-valeur">Nouveau prix de revient (&euro;)</label><input type="number" step="0.01" min="0" id="cost-valeur" required placeholder="Ex : 14.50" class="inp" /></div>
        <div class="sm:col-span-3"><label class="lbl" for="cost-date">À la date du</label><input type="date" id="cost-date" required max="${todayISO()}" class="inp" /></div>
        <div class="sm:col-span-4"><label class="lbl" for="cost-note">Note (optionnel)</label><input type="text" id="cost-note" placeholder="Ex : hausse du beurre" class="inp" /></div>
        <div class="sm:col-span-2"><button type="submit" class="w-full px-4 py-2.5 bg-[#2C2A29] text-[#FDFBF7] text-xs uppercase tracking-[0.18em] hover:bg-[#43403E] transition-colors">Enregistrer</button></div>
      </form>

      <div>${chart}</div>

      ${hist.length ? `
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="text-[10px] uppercase tracking-[0.15em] text-[#7F7973] text-left border-b border-[#2C2A29]/15"><tr><th class="py-2 font-normal">Date</th><th class="py-2 font-normal">Prix de revient</th><th class="py-2 font-normal">Variation</th><th class="py-2 font-normal">Note</th><th></th></tr></thead>
          <tbody class="divide-y divide-[#2C2A29]/10">
            ${desc.map((e, i) => {
              const prev = desc[i + 1];
              const pc = prev ? pctChange(prev.valeur, e.valeur) : null;
              return `<tr>
                <td class="py-2 pr-4 whitespace-nowrap">${formatDateShort(e.date)}</td>
                <td class="py-2 pr-4 whitespace-nowrap">${eur(e.valeur)}</td>
                <td class="py-2 pr-4 whitespace-nowrap">${pc == null ? `<span class="text-[#7F7973]">relevé initial</span>` : `<span class="${pc > 0 ? "text-red-700" : pc < 0 ? "text-emerald-700" : "text-[#7F7973]"}">${pc > 0 ? "▲" : pc < 0 ? "▼" : "="} ${formatPct(pc, true)}</span>`}</td>
                <td class="py-2 pr-4 text-[#7F7973]">${esc(e.note || "")}</td>
                <td class="py-2 text-right"><button type="button" data-action="cost-del" data-id="${esc(p.id)}" data-date="${esc(e.date)}" class="text-[10px] uppercase tracking-[0.15em] text-red-700 underline">Supprimer</button></td>
              </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>` : ""}
    </div>`;

  $("cost-date").value = keep?.[1] || todayISO();
  if (keep) { $("cost-valeur").value = keep[0]; $("cost-note").value = keep[2]; }
}


// =============================================================
// POPUP : prix de vente suggéré (taux, mode et arrondi réglés dans « Paramètres »)
// target "form" : remplit le champ Prix du formulaire ; target "db" : met à jour la pâtisserie.
// =============================================================
let priceProposal = null;
let focusBeforeModal = null;

function offerSellingPrice({ id, nom, cout, prix, target = "db" }) {
  const pricing = state.pricing;
  const suggere = suggestSellingPrice(cout, pricing);
  if (suggere == null) return;
  const actuel = prix == null || prix === "" ? NaN : Number(prix);
  const hasActuel = Number.isFinite(actuel) && actuel > 0;
  if (hasActuel && Math.round(suggere * 100) === Math.round(actuel * 100)) return; // déjà au bon prix
  priceProposal = { id, suggere, target };

  const exact = targetPrice(cout, pricing);
  const detail = (v) => {
    const m = marginOf(v, cout), x = markupPct(v, cout);
    return m ? ` <span class="block text-[11px] text-[#7F7973]">marge ${formatPct(m.pct)} &bull; ${formatPct(x, true)} sur le revient</span>` : "";
  };

  $("price-modal-body").innerHTML = `
    <div class="space-y-1">
      <h3 id="price-modal-title" class="font-serif text-2xl">${hasActuel ? "Ajuster le prix de vente ?" : "Prix de vente proposé"}</h3>
      <p class="text-sm text-[#7F7973]">Prix de revient de <strong class="text-[#2C2A29]">« ${esc(nom)} »</strong> : ${formatPrice(cout)}.</p>
    </div>
    <div class="border border-[#2C2A29]/15 bg-white divide-y divide-[#2C2A29]/10 text-sm">
      <div class="flex items-start justify-between gap-3 p-3"><span class="text-[#7F7973]">Prix de vente actuel</span><span class="text-right">${hasActuel ? `${formatPrice(actuel)}${detail(actuel)}` : "—"}</span></div>
      <div class="flex items-start justify-between gap-3 p-3"><span class="font-medium">Prix proposé</span><span class="text-right"><span class="font-serif text-2xl">${formatPrice(suggere)}</span>${detail(suggere)}</span></div>
    </div>
    <p class="text-xs text-[#7F7973] leading-relaxed">Règle : ${esc(pricingRuleLabel(pricing))} (${formatPrice(exact)} avant arrondi). Modifiable dans l'onglet « Paramètres ».${target === "form" ? " Le prix sera placé dans le formulaire : pensez à l'enregistrer." : ""}</p>
    <div class="flex flex-col-reverse sm:flex-row gap-3">
      <button type="button" data-action="price-skip" class="flex-1 px-4 py-3 border border-[#2C2A29] text-xs uppercase tracking-[0.15em] hover:bg-[#2C2A29] hover:text-[#FDFBF7] transition-colors">${hasActuel ? `Garder ${formatPrice(actuel)}` : "Ignorer"}</button>
      <button type="button" id="price-apply-btn" data-action="price-apply" class="flex-1 px-4 py-3 bg-[#2C2A29] text-[#FDFBF7] text-xs uppercase tracking-[0.15em] hover:bg-[#43403E] transition-colors">Valider ${formatPrice(suggere)}</button>
    </div>`;

  focusBeforeModal = document.activeElement;
  $("price-modal").classList.remove("hidden");
  $("price-apply-btn").focus();
}

function closePriceModal() {
  priceProposal = null;
  $("price-modal").classList.add("hidden");
  $("price-modal-body").innerHTML = "";
  focusBeforeModal?.focus?.();
  focusBeforeModal = null;
}

function applySellingPrice() {
  if (!priceProposal) return;
  const { id, suggere, target } = priceProposal;
  closePriceModal();
  if (target === "form") {
    $("prod-prix").value = suggere.toFixed(2);
    toast(`Prix ${formatPrice(suggere)} placé dans le formulaire`);
    return;
  }
  run(() => updateDoc(doc(db, "patisseries", id), { prix: suggere }), `Prix de vente mis à jour : ${formatPrice(suggere)}`, "Erreur lors de la mise à jour du prix");
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("price-modal").classList.contains("hidden")) closePriceModal();
  if (e.key === "Escape" && pickup) closePickupModal();
  if (e.key === "Escape" && state.edit) closeEditModal();
  if (e.key === "Escape" && state.create) closeCreateModal();
});

// =============================================================
// PARAMÈTRES : prix suggéré, programme de fidélité, notifications
// =============================================================
const loyaltyDraft = () => (state.loyaltyDraft ??= state.loyalty.paliers.map((p) => ({ ...p })));

function renderPricingExample() {
  const p = normalizePricing({ tauxPct: $("set-taux").value, mode: $("set-mode").value, arrondi: $("set-arrondi").value });
  const ex = 14.5;
  const sug = suggestSellingPrice(ex, p);
  const m = marginOf(sug, ex);
  $("pricing-example").innerHTML = `Exemple : revient ${formatPrice(ex)} → ${formatPrice(targetPrice(ex, p))} → proposé <strong>${formatPrice(sug)}</strong>${m ? ` (marge ${formatPct(m.pct)}, ${formatPct(markupPct(sug, ex), true)} sur le revient)` : ""}.`;
}

function renderLoyaltyPaliers() {
  $("loy-paliers").innerHTML = loyaltyDraft().map((p, i) => `
    <div class="flex flex-wrap items-center gap-3 text-sm">
      <input type="number" min="1" step="1" value="${esc(p.points)}" data-action="loy-palier" data-field="points" data-idx="${i}" aria-label="Points nécessaires" class="inp !w-28" placeholder="100" />
      <span>points =</span>
      <input type="number" min="1" max="100" step="0.5" value="${esc(p.remisePct)}" data-action="loy-palier" data-field="remisePct" data-idx="${i}" aria-label="Remise en %" class="inp !w-24" placeholder="10" />
      <span>% de remise sur la commande</span>
      <button type="button" data-action="loy-del" data-idx="${i}" class="text-[10px] uppercase tracking-[0.15em] text-red-700 underline">Retirer</button>
    </div>`).join("") || `<p class="text-xs text-[#7F7973]">Aucune récompense : les clients cumulent des points sans pouvoir les utiliser.</p>`;
}

function renderSettings() {
  if (!state.dirty.pricing) {
    $("set-taux").value = state.pricing.tauxPct;
    $("set-mode").value = state.pricing.mode;
    $("set-arrondi").value = String(state.pricing.arrondi);
    renderPricingExample();
  }
  if (!state.dirty.loyalty) {
    $("loy-actif").checked = state.loyalty.actif;
    $("loy-description").value = state.loyalty.description;
    $("loy-validite").value = state.loyalty.validiteJours || "";
    state.loyaltyDraft = null;
    renderLoyaltyPaliers();
  }
  if (!state.dirty.shop) $("shop-filtre-tags").checked = state.shop.filtreTags;
}

$("pricing-form").addEventListener("input", () => { state.dirty.pricing = true; renderPricingExample(); });
$("pricing-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!isAdmin(state.user)) return;
  const tauxPct = Number($("set-taux").value);
  const mode = $("set-mode").value;
  if (!(tauxPct > 0) || (mode === "marge" && tauxPct >= 100)) return toast("Taux invalide (une marge doit rester sous 100 %)");
  const data = { tauxPct, mode, arrondi: Number($("set-arrondi").value) === 1 ? 1 : 0.5, updatedAt: serverTimestamp() };
  run(async () => {
    await setDoc(doc(db, "parametres", "prix"), data);
    state.dirty.pricing = false;
  }, "Réglages du prix enregistrés", "Erreur d'enregistrement (règles Firestore déployées ?)");
});

$("loyalty-form").addEventListener("input", () => { state.dirty.loyalty = true; });
$("loyalty-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!isAdmin(state.user)) return;
  // Lecture directe des champs (la valeur saisie compte même si le champ n'a pas encore perdu le focus)
  const rows = [...$("loy-paliers").querySelectorAll("div")].map((row) => ({
    points: Math.floor(Number(row.querySelector("[data-field='points']")?.value)),
    remisePct: Number(row.querySelector("[data-field='remisePct']")?.value)
  }));
  if (rows.some((r) => !(r.points > 0) || !(r.remisePct > 0 && r.remisePct <= 100))) {
    return toast("Récompense incomplète : points > 0 et remise entre 1 et 100 %");
  }
  if (new Set(rows.map((r) => r.points)).size !== rows.length) return toast("Deux récompenses ont le même nombre de points");
  const validite = Math.floor(Number($("loy-validite").value));
  const data = {
    actif: $("loy-actif").checked,
    description: $("loy-description").value.trim(),
    paliers: rows.sort((a, b) => a.points - b.points),
    validiteJours: validite > 0 ? validite : 0,
    updatedAt: serverTimestamp()
  };
  run(async () => {
    await setDoc(doc(db, "parametres", "fidelite"), data);
    state.dirty.loyalty = false;
    state.loyaltyDraft = null;
  }, "Programme de fidélité enregistré", "Erreur d'enregistrement (règles Firestore déployées ?)");
});

$("shop-form").addEventListener("input", () => { state.dirty.shop = true; });
$("shop-form").addEventListener("submit", (e) => {
  e.preventDefault();
  if (!isAdmin(state.user)) return;
  const data = { filtreTags: $("shop-filtre-tags").checked, updatedAt: serverTimestamp() };
  run(async () => {
    await setDoc(doc(db, "parametres", "boutique"), data);
    state.dirty.shop = false;
  }, data.filtreTags ? "Filtre par tag affiché" : "Filtre par tag masqué", "Erreur d'enregistrement (règles Firestore déployées ?)");
});

renderSettings();

// =============================================================
// COMPTABILITÉ (privé) : ventes au global, par semaine, mois ou année,
// en chiffre d'affaires ou sans le coût de revient. Calculs : js/compta.js.
// =============================================================
const segButtons = (box, list, current, action) => {
  $(box).innerHTML = list.map((x) => `<button type="button" data-action="${action}" data-value="${x.id}" aria-pressed="${x.id === current}" class="seg-btn px-3 py-2 ${x.id === current ? "is-active" : ""}">${esc(x.label)}</button>`).join("");
};

function comptaScope() {
  const c = state.compta;
  const all = saleLines(state.orders, state.couts, { dateRef: c.dateRef, inclureEnAttente: c.attente });
  const years = yearsOf(all);
  // Année en cours par défaut (choisie une fois les commandes chargées)
  if (c.annee === null && all.length) {
    const y = String(new Date().getFullYear());
    c.annee = years.includes(y) ? y : "";
  }
  return { all, years, lines: inYear(all, c.annee || "") };
}

function renderCompta() {
  if (!$("tab-compta")) return;
  const c = state.compta;
  segButtons("compta-gran", GRANULARITES, c.gran, "compta-gran");
  segButtons("compta-montant", MONTANTS, c.montant, "compta-montant");
  $("compta-dateref").innerHTML = DATES_REF.map((d) => `<option value="${d.id}" ${d.id === c.dateRef ? "selected" : ""}>${esc(d.label.toLowerCase())}</option>`).join("");
  $("compta-attente").checked = c.attente;

  const { all, years, lines } = comptaScope();
  const yearList = c.annee && !years.includes(c.annee) ? [c.annee, ...years] : years;
  $("compta-annee").innerHTML = `<option value="">Toutes les années</option>` +
    yearList.map((y) => `<option value="${y}" ${y === c.annee ? "selected" : ""}>${y}</option>`).join("");

  if (!all.length) {
    $("compta-summary").innerHTML = "";
    $("compta-warning").classList.add("hidden");
    $("compta-chart-wrap").classList.add("hidden");
    $("compta-table").innerHTML = `<p class="text-xs text-[#7F7973]">Aucune vente pour le moment : les commandes acceptées apparaîtront ici.</p>`;
    $("compta-products").innerHTML = "";
    $("compta-products-scope").textContent = "";
    return;
  }

  const key = c.montant === "marge" ? "marge" : "ca";
  const t = totals(lines);
  const hl = (k) => (k === key ? "border-[#2C2A29] border-2" : "");
  const tileHL = (k, label, value, sub) => tile(label, value, sub).replace("border border-[#2C2A29]/15", `border ${hl(k) || "border-[#2C2A29]/15"}`);
  $("compta-summary").innerHTML =
    tileHL("ca", "Chiffre d'affaires", eur(t.ca), `${t.nbCommandes} commande${t.nbCommandes > 1 ? "s" : ""} · panier moyen ${eur(t.panierMoyen)}`) +
    tile("Coût de revient", eur(t.cout), t.ca > 0 ? `${formatPct((t.cout / t.ca) * 100)} du chiffre d'affaires` : "") +
    tileHL("marge", "Sans le coût de revient", `<span class="${t.marge < 0 ? "text-red-700" : ""}">${eur(t.marge)}</span>`, t.margePct == null ? "" : `marge brute ${formatPct(t.margePct)}`) +
    tile("Articles vendus", String(t.nbArticles), c.annee ? `en ${esc(c.annee)}` : "toutes années");

  // Avertissements sur les coûts
  const warn = [];
  if (t.caSansCout > 0) warn.push(`<strong>${eur(t.caSansCout)}</strong> de ventes concernent des pâtisseries sans prix de revient : leur coût compte pour 0, le montant « sans le coût de revient » est donc surestimé. Renseignez-les dans l'onglet « Prix de revient ».`);
  if (t.caCoutEstime > 0) warn.push(`${eur(t.caCoutEstime)} de ventes sont antérieures au premier prix de revient saisi de la pâtisserie : ce premier relevé est utilisé.`);
  $("compta-warning").innerHTML = warn.join("<br>");
  $("compta-warning").classList.toggle("hidden", !warn.length);

  // Graphique : périodes choisies (vue « Global » : évolution mois par mois)
  const chartGran = c.gran === "global" ? (c.annee ? "mois" : (years.length > 1 ? "annee" : "mois")) : c.gran;
  let series = byPeriod(lines, chartGran, { fill: true });
  const cut = chartGran === "semaine" && series.length > 53;
  if (cut) series = series.slice(-53);
  const montantLabel = c.montant === "marge" ? "Sans le coût de revient" : "Chiffre d'affaires";
  const granLabel = { semaine: "par semaine", mois: "par mois", annee: "par année" }[chartGran];
  $("compta-chart-wrap").classList.toggle("hidden", !series.length);
  $("compta-chart-title").innerHTML = `${montantLabel} ${granLabel}${cut ? ` <span class="font-sans text-xs text-[#7F7973]">(53 dernières semaines)</span>` : ""}`;
  const fmtAxis = (v) => (Math.abs(v) >= 1000 ? `${formatNum(v / 1000, Math.abs(v) >= 10000 ? 0 : 1)} k€` : `${formatNum(v, 0)} €`);
  $("compta-chart").innerHTML = barChartSVG(series.map((p) => ({ label: p.label, court: p.court, v: p[key] })),
    { fmt: eur, fmtAxis, label: `${montantLabel} ${granLabel}`, esc });

  // Tableau par période (la plus récente en haut) + total
  const th = (k, label) => `<th class="p-3 font-normal text-right ${k === key ? "text-[#2C2A29] font-medium" : ""}">${label}</th>`;
  const row = (p, total = false) => `
    <tr class="${total ? "border-t-2 border-[#2C2A29]/40 font-medium bg-[#FDFBF7]" : ""}">
      <td class="p-3 ${total ? "uppercase text-[10px] tracking-[0.15em]" : ""}">${esc(p.label)}</td>
      <td class="p-3 text-right">${p.nbCommandes}</td>
      <td class="p-3 text-right whitespace-nowrap ${key === "ca" ? "font-medium" : ""}">${eur(p.ca)}</td>
      <td class="p-3 text-right whitespace-nowrap">${eur(p.cout)}${p.caSansCout > 0 ? ` <span class="text-amber-700" title="${esc(eur(p.caSansCout))} de ventes sans prix de revient">*</span>` : ""}</td>
      <td class="p-3 text-right whitespace-nowrap ${key === "marge" ? "font-medium" : ""} ${p.marge < 0 ? "text-red-700" : ""}">${eur(p.marge)}</td>
      <td class="p-3 text-right whitespace-nowrap text-[#7F7973]">${p.margePct == null ? "—" : formatPct(p.margePct)}</td>
    </tr>`;
  const head = `<thead class="text-[10px] uppercase tracking-[0.15em] text-[#7F7973] border-b border-[#2C2A29]/15">
      <tr><th class="p-3 font-normal text-left">${c.gran === "global" ? "" : "Période"}</th><th class="p-3 font-normal text-right">Commandes</th>${th("ca", "Chiffre d'affaires")}<th class="p-3 font-normal text-right">Coût de revient</th>${th("marge", "Sans le coût de revient")}<th class="p-3 font-normal text-right">Marge</th></tr>
    </thead>`;
  if (c.gran === "global") {
    $("compta-table").innerHTML = `<div class="overflow-x-auto border border-[#2C2A29]/15 bg-white"><table class="w-full text-xs">${head}<tbody>${row({ ...t, label: c.annee ? `Total ${c.annee}` : "Total, toutes années" }, true)}</tbody></table></div>`;
  } else {
    const periods = byPeriod(lines, c.gran).reverse();
    $("compta-table").innerHTML = periods.length ? `
      <div class="overflow-x-auto border border-[#2C2A29]/15 bg-white">
        <table class="w-full text-xs">${head}
          <tbody class="divide-y divide-[#2C2A29]/10">${periods.map((p) => row(p)).join("")}${row({ ...t, label: "Total" }, true)}</tbody>
        </table>
      </div>
      ${t.caSansCout > 0 ? `<p class="text-[11px] text-[#7F7973] mt-2"><span class="text-amber-700">*</span> période comprenant des ventes sans prix de revient.</p>` : ""}`
      : `<p class="text-xs text-[#7F7973]">Aucune vente sur cette période.</p>`;
  }

  // Par pâtisserie
  $("compta-products-scope").textContent = c.annee ? `(${c.annee})` : "(toutes années)";
  const prods = byProduct(lines);
  $("compta-products").innerHTML = prods.length ? `
    <div class="overflow-x-auto border border-[#2C2A29]/15 bg-white">
      <table class="w-full text-xs">
        <thead class="text-[10px] uppercase tracking-[0.15em] text-[#7F7973] border-b border-[#2C2A29]/15">
          <tr><th class="p-3 font-normal text-left">Pâtisserie</th><th class="p-3 font-normal text-right">Quantité</th>${th("ca", "Chiffre d'affaires")}<th class="p-3 font-normal text-right">Coût de revient</th>${th("marge", "Sans le coût de revient")}<th class="p-3 font-normal text-right">Marge</th><th class="p-3 font-normal text-right">Part du CA</th></tr>
        </thead>
        <tbody class="divide-y divide-[#2C2A29]/10">
          ${prods.map((p) => {
            const sansCout = p.caSansCout >= p.ca && p.ca > 0;
            const nom = state.products.find((x) => x.id === p.id)?.nom || p.label;
            return `<tr>
              <td class="p-3">${esc(nom)}${sansCout && p.id && state.products.some((x) => x.id === p.id) ? ` <button type="button" data-action="cost-open" data-id="${esc(p.id)}" class="ml-1 text-[10px] uppercase tracking-[0.12em] underline text-amber-700">Saisir le revient</button>` : ""}</td>
              <td class="p-3 text-right">${p.nbArticles}</td>
              <td class="p-3 text-right whitespace-nowrap ${key === "ca" ? "font-medium" : ""}">${eur(p.ca)}</td>
              <td class="p-3 text-right whitespace-nowrap">${sansCout ? `<span class="text-[#7F7973]">inconnu</span>` : eur(p.cout)}</td>
              <td class="p-3 text-right whitespace-nowrap ${key === "marge" ? "font-medium" : ""} ${p.marge < 0 ? "text-red-700" : ""}">${sansCout ? `<span class="text-[#7F7973]">—</span>` : eur(p.marge)}</td>
              <td class="p-3 text-right whitespace-nowrap text-[#7F7973]">${sansCout || p.margePct == null ? "—" : formatPct(p.margePct)}</td>
              <td class="p-3 text-right whitespace-nowrap text-[#7F7973]">${t.ca > 0 ? formatPct((p.ca / t.ca) * 100) : "—"}</td>
            </tr>`;
          }).join("")}
        </tbody>
      </table>
    </div>` : `<p class="text-xs text-[#7F7973]">Aucune vente sur cette période.</p>`;
}

function exportComptaCSV() {
  const c = state.compta;
  const { lines } = comptaScope();
  if (!lines.length) return toast("Aucune vente à exporter");
  const t = totals(lines);
  const rows = c.gran === "global" ? [{ ...t, label: c.annee ? `Total ${c.annee}` : "Total" }] : [...byPeriod(lines, c.gran), { ...t, label: "Total" }];
  const blob = new Blob([toCSV(rows)], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `comptabilite-${c.gran}-${c.annee || "toutes-annees"}.csv`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
