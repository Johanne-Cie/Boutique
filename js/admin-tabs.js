// Ordre des onglets de l'administration (Paramètres → Ordre des onglets).
// Stocké dans parametres/admin = { ordreOnglets: [...] } (privé : lu et écrit par l'admin seul)
// et mis en cache dans le navigateur pour éviter un saut d'affichage au chargement.
// Calcul pur : admin.js applique l'ordre à la barre d'onglets.

export const DEFAULT_TAB_ORDER = ["commandes", "clients", "conges", "patisseries", "categories", "couts", "compta", "parametres"];
export const TAB_ORDER_CACHE_KEY = "johanne_admin_onglets";

/**
 * Ordre valide : onglets connus seulement, sans doublon ; les onglets absents de l'ordre
 * enregistré (ex. un onglet ajouté dans une version ultérieure) sont ajoutés à la fin,
 * dans l'ordre par défaut.
 */
export function normalizeTabOrder(raw, known = DEFAULT_TAB_ORDER) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const t of list) if (known.includes(t) && !out.includes(t)) out.push(t);
  for (const t of known) if (!out.includes(t)) out.push(t);
  return out;
}

/** Déplace un onglet d'un cran (delta −1 = vers la gauche / le haut, +1 = vers la droite / le bas). */
export function moveTab(order, tab, delta) {
  const out = [...order];
  const i = out.indexOf(tab);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= out.length) return out;
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}

/** Glisser-déposer : place `tab` juste avant `target` (ou après si `after`). */
export function moveTabTo(order, tab, target, after = false) {
  if (tab === target || !order.includes(tab) || !order.includes(target)) return [...order];
  const out = order.filter((t) => t !== tab);
  const k = out.indexOf(target) + (after ? 1 : 0);
  out.splice(k, 0, tab);
  return out;
}

export const sameOrder = (a, b) => a.length === b.length && a.every((t, i) => t === b[i]);
