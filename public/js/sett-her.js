/**
 * Lenken «Se hva andre har sett her» i «Tidligere sendt». Den åpner Dagens funn for samme
 * lokalitet. Bare lokalitets-ID-en sendes med, aldri art, dato, funn eller bruker.
 */

// Dagens funn viser høyst de siste ti dagene.
const DAGER = 10;

/**
 * Adressen, eller null når lenken ikke skal vises.
 * @param {Set<string>|null} egnePrivate - ID-ene til brukerens private lokaliteter.
 *   null = vet ikke, og da vises ingen lenke: ID-en kunne røpet et privat sted.
 */
export function settHerUrl({ siteId, date }, egnePrivate, naa = new Date()) {
  const id = Number(siteId);
  if (!Number.isInteger(id) || id <= 0 || !egnePrivate || egnePrivate.has(String(id))) return null;
  const [aar, mnd, dag] = String(date || '').split('-').map(Number);
  const eldste = new Date(naa.getFullYear(), naa.getMonth(), naa.getDate() - (DAGER - 1));
  if (!(new Date(aar, mnd - 1, dag) >= eldste)) return null;
  return `https://dagens.efugl.no/lokalitet?site=${id}&dager=${DAGER}&fra=enkel-ao`;
}
