// Profil du compte client (clients/{uid}) : e-mail, nom et dates, pour la liste des comptes de l'atelier.
// Écrit au plus une fois par session de navigation, sur toutes les pages boutique (importé par shop-common.js).
// Même document que les favoris (js/favorites.js), en fusion : rien d'autre n'est modifié.
import { db, auth } from "./config.js";
import { doc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";

const KEY = "johanne_profil_sync";

onAuthStateChanged(auth, (user) => {
  if (!user || user.isAnonymous) return;
  if (sessionStorage.getItem(KEY) === user.uid) return;
  const created = Date.parse(user.metadata?.creationTime || "");
  setDoc(doc(db, "clients", user.uid), {
    email: user.email || "",
    nom: user.displayName || "",
    ...(created ? { inscritLe: new Date(created).toISOString() } : {}),
    derniereVisite: serverTimestamp()
  }, { merge: true })
    .then(() => sessionStorage.setItem(KEY, user.uid))
    .catch((err) => console.warn("Profil client non enregistré :", err));
});
