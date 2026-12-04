// Environnement d'exécution : configuration, Firebase Admin, envoi Gmail (ou DRY_RUN), rapport d'erreurs.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isValidEmail, maskEmails, oneLine } from "./orders.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, "..", "..");          // racine du dépôt
export const OUT_DIR = path.resolve(HERE, "..", "out");       // scripts/out (ignoré par git)

export const DRY_RUN = /^(1|true|yes|oui)$/i.test(process.env.DRY_RUN || "");

// ---------- Configuration (config/emails.json, modifiable sans toucher au code) ----------
const DEFAULTS = {
  shopName: "Johanne & Cie",
  siteUrl: "",
  courseLeadDays: 3,
  defaultPrepLeadDays: 1,
  digestHour: 19,
  digestCatchUpHours: 1,
  digestUpcomingDays: 7,
  newOrderLookbackDays: 7,
  maxSendAttempts: 5,
  timeZone: "Europe/Paris"
};

export function loadConfig(file = path.join(ROOT, "config", "emails.json")) {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { log(`config/emails.json illisible (${e.message}) : valeurs par défaut utilisées`); }
  const cfg = { ...DEFAULTS, ...raw };
  cfg.siteUrl = String(cfg.siteUrl || "").replace(/\/+$/, "");
  if (cfg.siteUrl && !/^https:\/\//.test(cfg.siteUrl)) cfg.siteUrl = "";
  return cfg;
}

// ---------- Journaux (jamais d'adresse e-mail : les logs d'un dépôt public sont publics) ----------
export function log(...args) { console.log(maskEmails(args.join(" "))); }
export function warn(...args) { console.warn(maskEmails(args.join(" "))); }

/** Message d'erreur sans donnée personnelle. */
export const safeError = (e) => oneLine(maskEmails(String(e?.message || e)), 300);

// ---------- Secrets ----------
export function requireEnv(names) {
  const missing = names.filter((n) => !process.env[n]);
  if (missing.length) throw Object.assign(new Error(`Secret(s) manquant(s) : ${missing.join(", ")}`), { code: "CONFIG" });
}

export function adminEmail() {
  const e = (process.env.ADMIN_EMAIL || "").trim();
  if (!isValidEmail(e)) throw Object.assign(new Error("ADMIN_EMAIL absent ou invalide"), { code: "CONFIG" });
  return e;
}

// ---------- Firebase Admin ----------
export async function initFirestore() {
  requireEnv(["FIREBASE_SERVICE_ACCOUNT"]);
  let creds;
  try { creds = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT); }
  catch { throw Object.assign(new Error("FIREBASE_SERVICE_ACCOUNT n'est pas un JSON valide"), { code: "CONFIG" }); }
  const { initializeApp, cert, getApps } = await import("firebase-admin/app");
  const { getFirestore, FieldValue, FieldPath, Timestamp } = await import("firebase-admin/firestore");
  if (!getApps().length) initializeApp({ credential: cert(creds) });
  return { db: getFirestore(), FieldValue, FieldPath, Timestamp };
}

// ---------- E-mail ----------
let transporter = null;

async function getTransport() {
  if (transporter) return transporter;
  requireEnv(["GMAIL_USER", "GMAIL_APP_PASSWORD"]);
  const nodemailer = (await import("nodemailer")).default;
  transporter = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD }
  });
  return transporter;
}

let dryCount = 0;

/**
 * Envoie un e-mail. En DRY_RUN : rien n'est envoyé ; le HTML, le texte et les .ics sont écrits dans
 * scripts/out/dry-run/ et un résumé (adresses masquées) est affiché dans la console.
 */
export async function sendMail({ to, subject, html, text, attachments = [], replyTo }, cfg) {
  if (!isValidEmail(to)) throw Object.assign(new Error("Adresse destinataire invalide"), { code: "BAD_RECIPIENT" });
  const safeSubject = oneLine(subject, 180);
  if (DRY_RUN) {
    const dir = path.join(OUT_DIR, "dry-run");
    fs.mkdirSync(dir, { recursive: true });
    const base = `${String(++dryCount).padStart(2, "0")}-${safeSubject.normalize("NFD").replace(/[^\w]+/g, "-").slice(0, 60)}`;
    fs.writeFileSync(path.join(dir, `${base}.html`), html);
    fs.writeFileSync(path.join(dir, `${base}.txt`), text || "");
    for (const a of attachments) fs.writeFileSync(path.join(dir, a.filename), a.content);
    log(`\n[DRY_RUN] ─── E-mail #${dryCount} ───`);
    log(`[DRY_RUN] À : ${to}  |  Sujet : ${safeSubject}`);
    log(`[DRY_RUN] Pièces jointes : ${attachments.map((a) => `${a.filename} (${a.contentType})`).join(", ") || "aucune"}`);
    log(`[DRY_RUN] Fichiers : scripts/out/dry-run/${base}.html${attachments.length ? " + .ics" : ""}`);
    log(text || "");
    return { dryRun: true };
  }
  const t = await getTransport();
  const from = `"${oneLine(cfg.shopName, 60).replace(/"/g, "")}" <${process.env.GMAIL_USER}>`;
  return t.sendMail({ from, to, subject: safeSubject, html, text, attachments, ...(replyTo ? { replyTo } : {}) });
}

// ---------- Rapport d'exécution (lu par scripts/alert.js en cas d'échec) ----------
export function writeReport(script, errors) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, "run-report.json"), JSON.stringify({
    script, at: new Date().toISOString(), errors: errors.map((e) => ({ ...e, message: oneLine(maskEmails(e.message), 300) }))
  }, null, 2));
}
