// Données de test partagées
export const cfg = { shopName: "Johanne & Cie", siteUrl: "https://example.org", courseLeadDays: 3, defaultPrepLeadDays: 1, digestUpcomingDays: 7, timeZone: "Europe/Paris" };
export const TODAY = "2026-12-04";
export const products = {
  buche: { nom: "Bûche glacée", prepLeadDays: 4, composition: "Glace vanille, sorbet framboise, meringue" },
  tarte: { nom: "Tarte citron", composition: "Pâte sucrée, crème citron, meringue italienne" },
  choux: { nom: "Choux", prepLeadDays: 1 }
};
export function order(over = {}) {
  return {
    id: "AbCdEf123456",
    userId: "u1",
    userEmail: "client@example.com",
    statut: "En attente",
    total: 42.5,
    sousTotal: 42.5,
    articles: [{ id: "tarte", nom: "Tarte citron", prix: 21.25, quantity: 2, dateRetrait: "2026-12-14" }],
    dateRetrait: "2026-12-14",
    datesRetrait: ["2026-12-14"],
    notes: "",
    ...over
  };
}
