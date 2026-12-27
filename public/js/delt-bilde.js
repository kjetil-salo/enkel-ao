/**
 * Bilder delt til appen fra Bilder på iPhone (`docs/delt-bilde.md`).
 *
 * Skallet (enkel-ao-ios) legger bildene i sessionStorage og åpner /sendt.html, som
 * foreslår hvilket funn de hører til. Forslagene bygger på når bildet ble tatt.
 */

export const DELTE_BILDER_KEY = 'delteBilder_v1';
export const DELTE_BILDER_EVENT = 'deltebilder:nye';

const DOGN = 24 * 60;

/** @returns {Array<{url: string, tatt: string|null}>} `tatt` er lokal tid uten sone */
export function lesDelteBilder() {
  try {
    const liste = JSON.parse(sessionStorage.getItem(DELTE_BILDER_KEY) || '[]');
    return Array.isArray(liste) ? liste.filter((b) => b && typeof b.url === 'string') : [];
  } catch {
    return [];
  }
}

export function lagreDelteBilder(liste) {
  if (liste.length) sessionStorage.setItem(DELTE_BILDER_KEY, JSON.stringify(liste));
  else sessionStorage.removeItem(DELTE_BILDER_KEY);
}

function tid(verdi) {
  const d = verdi ? new Date(verdi) : null;
  return d && !isNaN(d) ? d : null;
}

/** Minutter fra bildet til funnet. 0 = innenfor besøket, null = en annen dag. */
export function minutterFra(tatt, { dato, fra, til }) {
  const t = tid(tatt);
  if (!t || String(tatt).slice(0, 10) !== dato) return null;
  const start = tid(fra);
  if (!start) return DOGN;  // samme dag, men funnet har ikke klokkeslett
  const slutt = tid(til) || start;
  if (t >= start && t <= slutt) return 0;
  return Math.round(Math.min(Math.abs(t - start), Math.abs(t - slutt)) / 60000);
}

function fraArbeidslista(obs, indeks) {
  return {
    type: 'liste', indeks, obs, harBilde: Boolean(obs.photo),
    dato: String(obs.timestamp || '').slice(0, 10), fra: obs.timestamp, til: obs.tilKlokkeslett,
  };
}

function fraAo(funn) {
  const [fra, til] = String(funn.time || '').match(/\d{2}:\d{2}/g) || [];
  return {
    type: 'ao', funn, harBilde: Boolean(funn.hasImage), dato: funn.date,
    fra: fra && `${funn.date}T${fra}`, til: til && `${funn.date}T${til}`,
  };
}

/**
 * Funnene bildet mest sannsynlig hører til: samme dag, nærmest i tid først, og de uten
 * bilde foran når tiden er lik. Mangler bildet klokkeslett, vises de usendte funnene.
 */
export function foreslaFunn(tatt, usendteOgSendte, aoFunn, maks = 6) {
  const liste = usendteOgSendte.map(fraArbeidslista).filter((k) => !k.obs.sentTs);
  if (!tid(tatt)) return liste.slice(0, maks);
  return [...liste, ...aoFunn.map(fraAo)]
    .map((k) => ({ ...k, minutter: minutterFra(tatt, k) }))
    .filter((k) => k.minutter !== null)
    .sort((a, b) => a.minutter - b.minutter || a.harBilde - b.harBilde)
    .slice(0, maks);
}

/** Minste tidsrom i nedtrekkslista som dekker dagen bildet ble tatt. */
export function dagerSomDekker(tatt, valg, naa = new Date()) {
  const t = tid(tatt);
  if (!t) return valg[0];
  const midnatt = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const alder = Math.round((midnatt(naa) - midnatt(t)) / 86400000);
  return valg.find((v) => v > alder) || valg[valg.length - 1];
}
