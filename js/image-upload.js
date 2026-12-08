// Photos importées depuis l'admin (fichier de l'ordinateur, galerie ou appareil photo du téléphone)
// SANS Firebase Storage (pas de plan Blaze) : l'image est enregistrée en base64 dans Firestore.
// 1. l'image est réduite et compressée dans le navigateur (WebP, sinon JPEG), avec une taille
//    cible : la qualité puis les dimensions baissent jusqu'à tenir dans le budget ;
// 2. on obtient une adresse « data:image/webp;base64,… » qui s'enregistre exactement comme un lien
//    collé à la main (imageUrl, images[], parfums[].image) et s'affiche telle quelle dans <img src>.
// Limite Firestore : 1 Mio par document. Toutes les photos d'une pâtisserie (galerie + parfums)
// partagent donc PHOTO_BUDGET ; les liens https://… collés ne comptent presque pas.

export const MAX_SIDE = 1280;                     // plus grand côté au départ (px)
export const MIN_SIDE = 480;                      // on ne descend pas en dessous
export const MAX_INPUT_BYTES = 40 * 1024 * 1024;  // fichier d'origine accepté (avant compression)
export const TARGET_CHARS = 140 * 1024;           // taille visée d'une photo en base64 (~105 Ko d'image)
export const MIN_CHARS = 24 * 1024;               // en dessous, plus assez de place pour une photo correcte
export const PHOTO_BUDGET = 880 * 1024;           // toutes les photos base64 d'une pâtisserie
export const DOC_LIMIT = 1000 * 1000;             // marge sous la limite Firestore (1 048 576 octets)

const SIDES = [1280, 1024, 860, 720, 600, 480];
const QUALITIES = [0.82, 0.72, 0.62, 0.52];

/** Le fichier ressemble-t-il à une image ? (certains téléphones n'indiquent pas le type) */
export function looksLikeImage(file) {
  if (!file) return false;
  if (file.type) return file.type.startsWith("image/") && file.type !== "image/svg+xml";
  return /\.(jpe?g|png|webp|gif|avif|heic|heif)$/i.test(file.name || "");
}

/** Image affichable : lien http(s) ou photo base64 (data:image/…;base64,…). Pas de SVG (script possible). */
export const isDataImage = (u) => /^data:image\/(jpeg|png|webp|gif|avif);base64,[A-Za-z0-9+/=]+$/.test(String(u || "").trim());
export const isImageSrc = (u) => /^https?:\/\/\S+$/i.test(String(u || "").trim()) || isDataImage(u);

/** Place prise dans le document par une image (les liens https comptent peu). */
export const imageChars = (u) => String(u || "").length;

/** Taille lisible (« 312 Ko »). */
export const formatKo = (chars) => `${Math.max(1, Math.round(chars / 1024))} Ko`;

const fail = (code) => { const e = new Error(code); e.code = code; return e; };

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
    throw fail("image/decode");
  }
  return { source: img, width: img.naturalWidth, height: img.naturalHeight, done: () => URL.revokeObjectURL(url) };
}

const toBlob = (canvas, type, quality) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));
const base64Chars = (bytes, type) => `data:${type};base64,`.length + Math.ceil(bytes / 3) * 4;
const toDataUrl = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result));
  r.onerror = () => reject(fail("image/decode"));
  r.readAsDataURL(blob);
});
const nextFrame = () => new Promise((r) => setTimeout(r, 0)); // laisse l'interface se rafraîchir

/**
 * Compresse une image et renvoie sa version base64 (data:image/…;base64,…).
 * @param {File} file
 * @param {{ maxChars?: number, onProgress?: (ratio: number) => void }} [opts]
 * @returns {Promise<string>}
 */
export async function imageToDataUrl(file, { maxChars = TARGET_CHARS, onProgress } = {}) {
  if (!looksLikeImage(file)) throw fail("image/type");
  if (file.size > MAX_INPUT_BYTES) throw fail("image/too-big");
  if (maxChars < MIN_CHARS) throw fail("image/no-room");
  onProgress?.(0.05);
  const img = await decode(file);
  try {
    // Petite photo JPEG / WebP déjà légère : gardée telle quelle
    const type0 = file.type;
    if (/^image\/(jpeg|webp)$/.test(type0) && Math.max(img.width, img.height) <= MAX_SIDE
        && base64Chars(file.size, type0) <= maxChars) {
      onProgress?.(1);
      return toDataUrl(file);
    }
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    const longest = Math.max(img.width, img.height);
    const sides = SIDES.filter((s) => s < longest);
    if (longest <= MAX_SIDE) sides.unshift(longest);
    if (!sides.length) sides.push(longest);
    let webp = true;
    const steps = sides.length * QUALITIES.length;
    let step = 0;
    for (const side of sides) {
      const scale = Math.min(1, side / longest);
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      canvas.width = w;
      canvas.height = h;
      ctx.imageSmoothingQuality = "high";
      // Fond clair : les zones transparentes d'un PNG ne deviennent pas noires en JPEG
      ctx.fillStyle = "#FDFBF7";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img.source, 0, 0, w, h);
      for (const q of QUALITIES) {
        step++;
        onProgress?.(0.1 + 0.85 * (step / steps));
        await nextFrame();
        // WebP si le navigateur sait l'encoder (sinon il renvoie du PNG), sinon JPEG
        let blob = webp ? await toBlob(canvas, "image/webp", q) : null;
        if (!blob || blob.type !== "image/webp") { webp = false; blob = await toBlob(canvas, "image/jpeg", q); }
        if (!blob) throw fail("image/decode");
        if (base64Chars(blob.size, blob.type) <= maxChars) {
          onProgress?.(1);
          return toDataUrl(blob);
        }
      }
      if (side <= MIN_SIDE) break;
    }
    throw fail("image/no-room");
  } finally {
    img.done();
  }
}

/** Compatibilité : ancien nom (l'image n'est plus « envoyée », elle est convertie en base64). */
export const uploadImage = imageToDataUrl;

/** Message clair pour l'admin selon l'erreur. */
export function uploadErrorMessage(err) {
  const code = String(err?.code || "");
  if (code === "image/type") return "Ce fichier n'est pas une image (JPEG, PNG, WebP, GIF…)";
  if (code === "image/too-big") return "Image trop lourde (40 Mo maximum)";
  if (code === "image/decode") return "Format non lu par ce navigateur (photo HEIC ?) : exportez-la en JPEG, ou ajoutez-la depuis le téléphone";
  if (code === "image/no-room") return "Plus de place pour cette photo : une pâtisserie tient dans 1 Mo (photos comprises). Retirez une photo ou utilisez un lien https://…";
  return "Impossible de préparer cette image";
}

/** Trace console. */
export function logUploadError(context, err) {
  console.error(`${context} :`, err?.code || "", err);
}
