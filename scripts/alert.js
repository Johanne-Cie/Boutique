// Alerte d'échec : appelé par les workflows quand une étape a échoué.
// Envoie à ADMIN_EMAIL un e-mail SANS donnée personnelle (codes et messages d'erreur masqués),
// seulement au premier échec d'une série (PREVIOUS_CONCLUSION = conclusion de l'exécution précédente),
// pour ne pas recevoir une alerte toutes les 10 minutes.
import fs from "node:fs";
import path from "node:path";
import { loadConfig, sendMail, adminEmail, OUT_DIR, log, warn, safeError } from "./lib/runtime.js";
import { errorAlertEmail } from "./templates.js";

const cfg = loadConfig();
const previous = (process.env.PREVIOUS_CONCLUSION || "").trim();

async function main() {
  if (previous === "failure") {
    log("L'exécution précédente avait déjà échoué : alerte déjà envoyée, pas de nouvel e-mail.");
    return;
  }
  let report = null;
  try { report = JSON.parse(fs.readFileSync(path.join(OUT_DIR, "run-report.json"), "utf8")); } catch { /* rapport absent */ }
  if (report && !report.errors?.length) report = { ...report, errors: [{ code: "WORKFLOW", message: "Une étape du workflow a échoué (voir le journal de l'exécution)." }] };
  const runUrl = process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
    ? `https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}` : "";
  await sendMail({ ...errorAlertEmail(report, cfg, runUrl), to: adminEmail() }, cfg);
  log("Alerte d'erreur envoyée à l'admin.");
}

main().catch((e) => {
  // Si l'envoi lui-même échoue (ex. mot de passe Gmail révoqué), seul l'e-mail d'échec de GitHub préviendra.
  warn(`Impossible d'envoyer l'alerte : ${safeError(e)}`);
  process.exitCode = 1;
});
