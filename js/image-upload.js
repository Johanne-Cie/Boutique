// Envoi de photos depuis l'admin (fichier de l'ordinateur, galerie ou appareil photo du téléphone)
// 1. l'image est réduite et compressée dans le navigateur (1600 px max, WebP ou JPEG) :
//    une photo de téléphone de 4 à 8 Mo devient ~150 à 400 Ko, rapide à envoyer et à afficher ;
// 2. elle est envoyée dans Firebase Storage (dossier produits/AAAA-MM/) ;
// 3. on récupère son adresse publique https://… : elle s'enregistre exactement comme un lien
//    collé à la main (imageUrl, images[], parfums[].image). La boutique n'a rien à changer.
// Le SDK Storage n'est chargé qu'au premier envoi (aucun poids en plus pour la boutique).
import { app } from "./config.js";

const SDK_URL = "https://www.gstatic.com/firebasejs/11.0.2/firebase-storage.js";
export const MAX_SIDE = 1600;          // plus grand côté après réduction (px)
const QUALITY = 0.85;                  // qualité WebP / JPEG
const KEEP_ORIGINAL_UNDER = 350 * 1024; // un JPEG / WebP déjà léger et petit est envoyé tel quel
export const MAX_INPUT_BYTES = 40 * 1024 * 1024; // fichier d'origine accepté (avant compression)
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;        // même limite que storage.rules

let sdkPromise = null;
async function storageApi() {
  sdkPromise ??= import(SDK_URL);
  const m = await sdkPromise;
  return { m, storage: m.getStorage(app) };
}

/** Le fichier ressemble-t-il à une image ? (certains téléphones n'indiquent pas le type) */
export function looksLikeImage(file) {
  if (!file) return false;
  if (file.type) return file.type.startsWith("image/") && file.type !== "image/svg+xml";
  return /\.(jpe?g|png|webp|gif|avif|heic|heif)$/i.test(file.name || "");
}

/** Décode l'image (orientation EXIF des photos de téléphone respectée). */
async function decode(file) {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bmp, width: bmp.width, height: bmp.height, done: () => bmp.close?.() };
    } catch { /* format non pris en charge par createImageBitmap : on essaie <img> */ }
  }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.decoding = "async";
  img.src = url;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(url);
    const err = new Error("decode");
    err.code = "image/decode";
    throw err;
  }
  return { source: img, width: img.naturalWidth, height: img.naturalHeight, done: () => URL.revokeObjectURL(url) };
}

const toBlob = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));

/** Réduit et compresse l'image ; renvoie le Blob à envoyer. */
export async function prepareImage(file) {
  if (!looksLikeImage(file)) {
    const err = new Error("type");
    err.code = "image/type";
    throw err;
  }
  if (file.size > MAX_INPUT_BYTES) {
    const err = new Error("size");
    err.code = "image/too-big";
    throw err;
  }
  // GIF : envoyé tel quel (on garderait sinon une seule image de l'animation)
  if (file.type === "image/gif") {
    if (file.size > MAX_UPLOAD_BYTES) { const e = new Error("size"); e.code = "image/too-big"; throw e; }
    return file;
  }
  const img = await decode(file);
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
    if (scale === 1 && file.size <= KEEP_ORIGINAL_UNDER && /^image\/(jpeg|webp)$/.test(file.type)) return file;
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    // Fond clair : les zones transparentes d'un PNG ne deviennent pas noires en JPEG
    ctx.fillStyle = "#FDFBF7";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img.source, 0, 0, w, h);
    // WebP si le navigateur sait l'encoder (sinon il renvoie du PNG), sinon JPEG
    let blob = await toBlob(canvas, "image/webp", QUALITY);
    if (!blob || blob.type !== "image/webp") blob = await toBlob(canvas, "image/jpeg", QUALITY);
    if (!blob) { const e = new Error("encode"); e.code = "image/decode"; throw e; }
    if (blob.size > MAX_UPLOAD_BYTES) { const e = new Error("size"); e.code = "image/too-big"; throw e; }
    return blob;
  } finally {
    img.done();
  }
}

const EXT = { "image/webp": "webp", "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/avif": "avif" };

/**
 * Compresse puis envoie une image dans Storage.
 * @param {File} file
 * @param {{ folder?: string, onProgress?: (ratio: number) => void }} [opts]
 * @returns {Promise<string>} adresse publique https://firebasestorage.googleapis.com/…
 */
export async function uploadImage(file, { folder = "produits", onProgress } = {}) {
  const blob = await prepareImage(file);
  const type = blob.type || "image/jpeg";
  const { m, storage } = await storageApi();
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const rand = Math.random().toString(36).slice(2, 8);
  const ref = m.ref(storage, `${folder}/${month}/${now.getTime().toString(36)}-${rand}.${EXT[type] || "jpg"}`);
  const task = m.uploadBytesResumable(ref, blob, {
    contentType: type,
    cacheControl: "public, max-age=31536000, immutable" // nom unique : l'image ne change jamais
  });
  await new Promise((resolve, reject) => {
    task.on("state_changed",
      (s) => onProgress?.(s.totalBytes ? s.bytesTransferred / s.totalBytes : 0),
      reject,
      resolve);
  });
  return m.getDownloadURL(ref);
}

/** Message clair pour l'admin selon l'erreur. */
export function uploadErrorMessage(err) {
  const code = String(err?.code || "");
  const raw = `${err?.message || ""} ${err?.customData?.serverResponse || ""}`;
  if (code === "image/type") return "Ce fichier n'est pas une image (JPEG, PNG, WebP, GIF…)";
  if (code === "image/too-big") return "Image trop lourde (40 Mo maximum avant compression, 8 Mo pour un GIF)";
  if (code === "image/decode") return "Format non lu par ce navigateur (photo HEIC ?) : exportez-la en JPEG, ou ajoutez-la depuis le téléphone";
  if (/402|Spark|Blaze|billing/i.test(raw) || code === "storage/project-not-found" || code === "storage/bucket-not-found" || code === "storage/no-default-bucket")
    return "Stockage des photos non activé sur Firebase (Storage, plan Blaze requis) : utilisez un lien en attendant. Voir README › Photos";
  if (code === "storage/unauthorized" || code === "storage/unauthenticated")
    return "Envoi refusé : règles storage.rules non déployées, ou session admin expirée (reconnectez-vous)";
  if (code === "storage/quota-exceeded") return "Quota de stockage Firebase dépassé";
  if (code === "storage/retry-limit-exceeded" || code === "storage/canceled" || !navigator.onLine)
    return "Connexion interrompue pendant l'envoi : réessayez";
  if (/Failed to fetch|dynamically imported module|import/i.test(raw)) return "Module d'envoi non chargé (connexion ?) : réessayez";
  return "Échec de l'envoi de l'image";
}
