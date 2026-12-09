/**
 * Navneforslag fra Kartverkets stedsnavn når man lager en ny lokalitet.
 *
 * Kilden er Sentralt stedsnavnregister (CC BY 4.0) via /api/stedsnavn, og
 * offline de stedsnavnene som ble lastet ned sammen med et offline-område.
 * Aldri AO-lokaliteter: forslaget skal ikke lekke andres private navn.
 *
 * Forslagene er bare et hint. Navnefeltet fylles KUN når brukeren trykker på
 * et forslag, aldri stille. Se docs/stedsnavn-forslag.md.
 */

import { haversine } from './utils.js';
import { getNetworkMode } from './offline-db.js?v=v1.76.11';
import { t } from './i18n.js?v=v1.76.11';

// PoC: lagring av stedsnavn i offline-områder er ikke med ennå (krever ny
// IndexedDB-versjon, se docs/stedsnavn-forslag.md). Uten nett gir dette ingen
// forslag — samme oppførsel som i dag.
async function getOfflineStedsnavnNear() { return []; }

export const MAKS_FORSLAG = 3;
/** Lenger unna enn dette er et navn ikke lenger et rimelig navn på stedet. */
export const MAKS_FORSLAG_AVSTAND_M = 5000;
/** Nærmere enn dette er retningen bare støy. */
const MIN_AVSTAND_FOR_RETNING_M = 150;
/**
 * Kartverkets avstand gjelder nærmeste del av navnets geometri, men retningen
 * kan vi bare regne mot ETT punkt (representasjonspunktet). For navn med flere
 * punkter eller en flate kan de to ligge langt fra hverandre: Bukkafjellet i
 * Samnanger er to punkter, avstanden var 440 m til det ene og «NV» pekte mot
 * det andre (feltmelding 04.12.2026). Spriker de mer enn dette, vises bare
 * avstanden.
 */
const MAKS_SPRIK_FOR_RETNING_M = 100;
const MAKS_SPRIK_FOR_RETNING_ANDEL = 0.25;

const RETNINGER = ['N', 'NØ', 'Ø', 'SØ', 'S', 'SV', 'V', 'NV'];

/**
 * Kompassretning (åtte streker) fra ett punkt til et annet.
 * @returns {string|null} f.eks. 'NØ', eller null ved ugyldige koordinater
 */
export function kompassretning(fraLat, fraLon, tilLat, tilLon) {
  const verdier = [fraLat, fraLon, tilLat, tilLon].map(Number);
  if (!verdier.every(Number.isFinite)) return null;
  const [φ1, λ1, φ2, λ2] = verdier.map((v) => (v * Math.PI) / 180);
  const y = Math.sin(λ2 - λ1) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(λ2 - λ1);
  const grader = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
  return RETNINGER[Math.round(grader / 45) % 8];
}

/**
 * «85 m», «350 m», «1,2 km», «12 km».
 * @param {number} meter
 */
export function formaterAvstand(meter) {
  const m = Number(meter);
  if (!Number.isFinite(m) || m < 0) return '';
  if (m < 1000) return `${Math.round(m / 10) * 10 || Math.round(m)} m`;
  if (m < 10000) return `${(m / 1000).toFixed(1).replace('.', ',')} km`;
  return `${Math.round(m / 1000)} km`;
}

/**
 * Velg de beste forslagene: nærmest først, ett per navn, innenfor maksavstand.
 * Bruker `avstand` fra Kartverket når den finnes (målt til selve geometrien, f.eks.
 * strandlinja på et vann), ellers luftlinje til representasjonspunktet.
 *
 * @param {Array<{ navn: string, type?: string, lat: number, lon: number, avstand?: number }>} navn
 * @param {number} lat
 * @param {number} lon
 * @param {number} [maks=MAKS_FORSLAG]
 * @returns {Array<{ navn: string, type: string, avstand: number, retning: string|null }>}
 */
export function velgStedsnavnForslag(navn, lat, lon, maks = MAKS_FORSLAG) {
  if (!Array.isArray(navn)) return [];
  const kandidater = [];
  for (const n of navn) {
    if (!n || typeof n.navn !== 'string' || !n.navn.trim()) continue;
    const tilPunktet = haversine(Number(lat), Number(lon), Number(n.lat), Number(n.lon));
    const avstand = Number.isFinite(Number(n.avstand)) && n.avstand !== null
      ? Number(n.avstand)
      : tilPunktet;
    if (avstand == null || !Number.isFinite(avstand) || avstand > MAKS_FORSLAG_AVSTAND_M) continue;
    kandidater.push({
      navn: n.navn.trim(),
      type: n.type ? String(n.type) : '',
      avstand,
      retning: retningErTroverdig(avstand, tilPunktet) ? kompassretning(lat, lon, n.lat, n.lon) : null,
    });
  }
  kandidater.sort((a, b) => a.avstand - b.avstand);
  const sett = new Set();
  const ut = [];
  for (const k of kandidater) {
    const nokkel = k.navn.toLocaleLowerCase('nb');
    if (sett.has(nokkel)) continue;
    sett.add(nokkel);
    ut.push(k);
    if (ut.length >= maks) break;
  }
  return ut;
}

/**
 * Peker retningen mot det samme stedet som avstanden gjelder?
 * @param {number} avstand - vist avstand (Kartverkets, til nærmeste geometri)
 * @param {number} tilPunktet - luftlinje til representasjonspunktet
 */
export function retningErTroverdig(avstand, tilPunktet) {
  if (!(avstand >= MIN_AVSTAND_FOR_RETNING_M) || !Number.isFinite(tilPunktet)) return false;
  const sprik = Math.abs(tilPunktet - avstand);
  return sprik <= Math.max(MAKS_SPRIK_FOR_RETNING_M, MAKS_SPRIK_FOR_RETNING_ANDEL * avstand);
}

/**
 * Teksten på en forslagsknapp: «Kvitanosi · topp · 1,2 km NØ».
 */
export function forslagEtikett(forslag) {
  if (!forslag || !forslag.navn) return '';
  const deler = [forslag.navn];
  if (forslag.type) deler.push(forslag.type.toLocaleLowerCase('nb'));
  const avstand = formaterAvstand(forslag.avstand);
  if (avstand) deler.push(forslag.retning ? `${avstand} ${forslag.retning}` : avstand);
  return deler.join(' · ');
}

/**
 * Hent navneforslag for et punkt etter aktiv nettverksmodus:
 * - offline: kun lokalt lagrede stedsnavn, aldri nettverkskall
 * - online/hybrid: /api/stedsnavn, med lokale navn som reserve når kallet feiler
 *   eller ikke gir noe (serveren svarer tomt også når Kartverket er nede)
 *
 * @param {number} lat
 * @param {number} lon
 * @param {Object} [deps]
 * @param {'online'|'hybrid'|'offline'} [deps.mode]
 * @param {Function} [deps.fetchFn]
 * @param {Function} [deps.hentLokalt] - async (lat, lon, radius) => Array
 * @returns {Promise<{ forslag: Array, kilde: 'nett'|'lokal' }>}
 */
export async function hentStedsnavnForslag(lat, lon, deps = {}) {
  const mode = deps.mode || getNetworkMode();
  const fetchFn = deps.fetchFn || (typeof fetch === 'function' ? fetch : null);
  const hentLokalt = deps.hentLokalt || getOfflineStedsnavnNear;

  if (mode !== 'offline' && fetchFn) {
    const kontroll = typeof AbortController === 'function' ? new AbortController() : null;
    const tidsavbrudd = kontroll ? setTimeout(() => kontroll.abort(), 8000) : null;
    try {
      const resp = await fetchFn(
        `/api/stedsnavn?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lon)}`,
        kontroll ? { signal: kontroll.signal } : undefined,
      );
      if (resp && resp.ok) {
        const data = await resp.json();
        const forslag = velgStedsnavnForslag(data && data.navn, lat, lon);
        if (forslag.length > 0) return { forslag, kilde: 'nett' };
      }
    } catch {
      // Faller tilbake på lokalt lagrede navn under
    } finally {
      if (tidsavbrudd) clearTimeout(tidsavbrudd);
    }
  }

  const lokale = await Promise.resolve()
    .then(() => hentLokalt(lat, lon, MAKS_FORSLAG_AVSTAND_M))
    .catch(() => []);
  return { forslag: velgStedsnavnForslag(lokale, lat, lon), kilde: 'lokal' };
}

/**
 * Koble forslagsknapper til et navnefelt.
 *
 * @param {Object} opts
 * @param {HTMLElement} opts.container - der knappene tegnes (skjules når tom)
 * @param {HTMLInputElement} opts.input - navnefeltet et trykk fyller
 * @param {number} [opts.debounceMs=500]
 * @param {Function} [opts.hent=hentStedsnavnForslag]
 * @returns {{ oppdater: (lat: number, lon: number) => void, tom: () => void }}
 */
export function initStedsnavnForslag({ container, input, debounceMs = 500, hent = hentStedsnavnForslag } = {}) {
  let timer = null;
  let seq = 0;

  function tom() {
    if (timer) clearTimeout(timer);
    timer = null;
    seq += 1;
    if (!container) return;
    container.innerHTML = '';
    container.hidden = true;
  }

  function vis(forslag) {
    if (!container) return;
    container.innerHTML = '';
    if (!Array.isArray(forslag) || forslag.length === 0) {
      container.hidden = true;
      return;
    }
    const etikett = document.createElement('div');
    etikett.className = 'stedsnavn-forslag-etikett';
    etikett.textContent = t('stedsnavn.forslag_label');
    etikett.style.cssText = 'font-size:12px;opacity:0.75;margin-bottom:4px;';
    container.appendChild(etikett);

    const rad = document.createElement('div');
    rad.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;';
    for (const f of forslag) {
      const knapp = document.createElement('button');
      knapp.type = 'button';
      knapp.className = 'stedsnavn-forslag';
      knapp.textContent = forslagEtikett(f);
      knapp.title = t('stedsnavn.bruk_navn', { navn: f.navn });
      knapp.style.cssText = 'padding:6px 10px;border:1px solid var(--accent, #2563eb);border-radius:999px;'
        + 'background:transparent;color:inherit;font-size:14px;cursor:pointer;text-align:left;max-width:100%;';
      knapp.addEventListener('click', () => {
        if (!input) return;
        input.value = f.navn;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
      });
      rad.appendChild(knapp);
    }
    container.appendChild(rad);

    const kilde = document.createElement('div');
    kilde.className = 'stedsnavn-kilde';
    kilde.textContent = t('stedsnavn.kilde');
    kilde.style.cssText = 'font-size:11px;opacity:0.6;margin-top:4px;';
    container.appendChild(kilde);
    container.hidden = false;
  }

  function oppdater(lat, lon) {
    if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) {
      tom();
      return;
    }
    if (timer) clearTimeout(timer);
    seq += 1;
    const minSeq = seq;
    timer = setTimeout(async () => {
      timer = null;
      let resultat;
      try {
        resultat = await hent(Number(lat), Number(lon));
      } catch {
        resultat = { forslag: [] };
      }
      // Et eldre svar skal ikke overskrive forslagene for der pinnen står nå
      if (minSeq !== seq) return;
      vis(resultat && resultat.forslag);
    }, debounceMs);
  }

  return { oppdater, tom };
}
