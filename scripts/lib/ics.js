// Génération .ics « à la main » (RFC 5545 / RFC 5546), sans dépendance.
// Pourquoi pas la lib `ics` : elle convertit les heures en UTC et ne gère ni VTIMEZONE, ni METHOD:CANCEL
// avec nos propres UID / SEQUENCE ; il faudrait la contourner. Le format utile ici tient en ~100 lignes testées.
import { addDays } from "./dates.js";

const DOMAIN = "johanne-cie";

/** Échappement des valeurs TEXT (RFC 5545 §3.3.11) + suppression des caractères de contrôle. */
export function escapeText(v) {
  return String(v ?? "")
    .replace(/\r\n|\r/g, "\n")
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n");
}

/** Pliage des lignes à 75 octets (UTF-8), sans couper un caractère multi-octets. */
export function foldLine(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out = [];
  let cur = "";
  let bytes = 0;
  let limit = 75;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > limit) {
      out.push(cur);
      cur = "";
      bytes = 0;
      limit = 74; // les lignes de continuation commencent par une espace
    }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join("\r\n ");
}

// Europe/Paris : heure d'été du dernier dimanche de mars (02:00 → 03:00) au dernier dimanche d'octobre (03:00 → 02:00).
const VTIMEZONE = [
  "BEGIN:VTIMEZONE",
  "TZID:Europe/Paris",
  "X-LIC-LOCATION:Europe/Paris",
  "BEGIN:DAYLIGHT",
  "TZOFFSETFROM:+0100",
  "TZOFFSETTO:+0200",
  "TZNAME:CEST",
  "DTSTART:19700329T020000",
  "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU",
  "END:DAYLIGHT",
  "BEGIN:STANDARD",
  "TZOFFSETFROM:+0200",
  "TZOFFSETTO:+0100",
  "TZNAME:CET",
  "DTSTART:19701025T030000",
  "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU",
  "END:STANDARD",
  "END:VTIMEZONE"
];

const compact = (iso) => iso.replace(/-/g, "");
const pad = (n) => String(n).padStart(2, "0");
const utcStamp = (d) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

export const fullUid = (uid) => `${uid}@${DOMAIN}`;

/** Lignes DTSTART / DTEND d'un événement (journée entière, ou horaire en heure de Paris, 30 min). */
function timing(ev) {
  if (ev.time) {
    const start = `${compact(ev.date)}T${pad(ev.time.hour)}${pad(ev.time.minute)}00`;
    const endMin = ev.time.hour * 60 + ev.time.minute + 30;
    const endDate = endMin >= 24 * 60 ? addDays(ev.date, 1) : ev.date;
    const m = endMin % (24 * 60);
    const end = `${compact(endDate)}T${pad(Math.floor(m / 60))}${pad(m % 60)}00`;
    return [`DTSTART;TZID=Europe/Paris:${start}`, `DTEND;TZID=Europe/Paris:${end}`];
  }
  return [`DTSTART;VALUE=DATE:${compact(ev.date)}`, `DTEND;VALUE=DATE:${compact(addDays(ev.date, 1))}`];
}

/**
 * Rappel : 8h00 le jour même. Pour un événement « toute la journée », le début est minuit → +8 h.
 * Pour un événement horaire : 8h00 le jour même si possible, sinon 1 h avant.
 */
function alarmTrigger(ev) {
  if (!ev.time) return "TRIGGER;RELATED=START:PT8H";
  const before = ev.time.hour * 60 + ev.time.minute - 8 * 60;
  if (before >= 60) return `TRIGGER;RELATED=START:-PT${Math.floor(before / 60)}H${before % 60 ? `${before % 60}M` : ""}`;
  return "TRIGGER;RELATED=START:-PT1H";
}

/**
 * Construit un calendrier.
 * @param {"PUBLISH"|"CANCEL"} method
 * @param {Array} events  { uid, date, time?, title, lines?[] }
 * @param {number} sequence  numéro de version (0 au premier envoi, +1 à chaque modification / annulation)
 */
export function buildCalendar({ method = "PUBLISH", events, sequence = 0, now = new Date(), calName = "Johanne & Cie" }) {
  const stamp = utcStamp(now);
  const L = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:-//Johanne & Cie//Commandes//FR`,
    "CALSCALE:GREGORIAN",
    `METHOD:${method}`,
    `X-WR-CALNAME:${escapeText(calName)}`,
    "X-WR-TIMEZONE:Europe/Paris",
    ...VTIMEZONE
  ];
  for (const ev of events) {
    const cancel = method === "CANCEL";
    L.push(
      "BEGIN:VEVENT",
      `UID:${fullUid(ev.uid)}`,
      `DTSTAMP:${stamp}`,
      `SEQUENCE:${Math.max(0, Math.floor(Number(sequence) || 0))}`,
      ...timing(ev),
      `SUMMARY:${escapeText(cancel ? `Annulé – ${ev.title || "commande"}` : ev.title)}`,
      ...(ev.lines?.length ? [`DESCRIPTION:${escapeText(ev.lines.join("\n"))}`] : []),
      `STATUS:${cancel ? "CANCELLED" : "CONFIRMED"}`,
      `TRANSP:${ev.time ? "OPAQUE" : "TRANSPARENT"}`
    );
    if (!cancel) {
      L.push(
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        `DESCRIPTION:${escapeText(ev.title)}`,
        alarmTrigger(ev),
        "END:VALARM"
      );
    }
    L.push("END:VEVENT");
  }
  L.push("END:VCALENDAR");
  return L.map(foldLine).join("\r\n") + "\r\n";
}

/** Pièce jointe nodemailer : Content-Type text/calendar; method=… (Gmail propose alors l'ajout à l'agenda). */
export function icsAttachment(filename, content, method = "PUBLISH") {
  return {
    filename,
    content,
    contentType: `text/calendar; charset=utf-8; method=${method}`
  };
}
