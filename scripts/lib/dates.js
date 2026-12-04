// Dates « calendrier » au format AAAA-MM-JJ et heure de Paris.
// Les dates de retrait du site sont des chaînes AAAA-MM-JJ (heure locale de la boutique) :
// on calcule donc sur des jours entiers, sans jamais passer par l'heure du serveur (UTC sur GitHub).

export const TZ = "Europe/Paris";
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const isISODate = (s) => typeof s === "string" && ISO_RE.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"));

/** Composantes de l'instant `date` vues depuis le fuseau `tz` (Paris par défaut). */
export function zonedParts(date = new Date(), tz = TZ) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(date);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

const pad = (n, l = 2) => String(n).padStart(l, "0");

/** Date du jour à Paris, AAAA-MM-JJ. */
export function parisDateISO(date = new Date(), tz = TZ) {
  const p = zonedParts(date, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** Heure (0-23) à Paris. */
export const parisHour = (date = new Date(), tz = TZ) => zonedParts(date, tz).hour;

/** AAAA-MM-JJ + n jours (n peut être négatif). */
export function addDays(iso, n) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Nombre de jours de a vers b (b - a). */
export const diffDays = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);

export const maxISO = (a, b) => (a > b ? a : b);
export const minISO = (a, b) => (a < b ? a : b);

/** Décalage du fuseau (minutes) à l'instant donné : +60 l'hiver, +120 l'été pour Paris. */
export function tzOffsetMinutes(date, tz = TZ) {
  const p = zonedParts(date, tz);
  const asUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUTC - Math.floor(date.getTime() / 1000) * 1000) / 60000);
}

/** Instant (Date) correspondant à minuit, heure de Paris, du jour `iso`. */
export function startOfZonedDay(iso, tz = TZ) {
  const [y, m, d] = iso.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - tzOffsetMinutes(new Date(guess), tz) * 60000;
  t = guess - tzOffsetMinutes(new Date(t), tz) * 60000; // 2e passe : changement d'heure
  return new Date(t);
}

const JOURS = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const MOIS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];

/** « mercredi 24 décembre 2026 » */
export function formatLongFR(iso) {
  if (!isISODate(iso)) return "";
  const d = new Date(iso + "T00:00:00Z");
  const jour = d.getUTCDate() === 1 ? "1er" : String(d.getUTCDate());
  return `${JOURS[d.getUTCDay()]} ${jour} ${MOIS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** « 24/12 » */
export function formatShortFR(iso) {
  if (!isISODate(iso)) return "";
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

/** « HH:MM » valide (ex. heure de retrait), sinon null. */
export function parseTime(v) {
  const m = /^([01]?\d|2[0-3])[:hH]([0-5]\d)$/.exec(String(v ?? "").trim());
  return m ? { hour: Number(m[1]), minute: Number(m[2]), label: `${pad(Number(m[1]))}:${m[2]}` } : null;
}
