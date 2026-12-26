/**
 * Gult banner øverst når Artsobservasjoner er nede (2026-12-08).
 *
 * Spør /api/ao-status hvert 2. minutt, og hvert 20. sekund mens AO er nede, så
 * banneret forsvinner raskt når AO virker igjen. Serveren mellomlagrer svaret
 * (60 s når oppe, 15 s når nede), så AO får høyst fire kall i minuttet totalt.
 * Er AO 2 varig nede, går e-postbrukere over til AO 3 (ao-modus.js), og banneret sier det.
 * Er AO 2 oppe, kan forsiden i stedet be brukere uten e-postinnlogging om å legge den inn.
 * Lukkes banneret, holder det seg borte til AO har vært oppe igjen og går ned på nytt. I Offline-modus spørres det aldri.
 */

import { t } from './i18n.js?v=v1.83.0';
import { settAo2Nede, erValgtAo3, harEpostinnlogging } from './ao-modus.js?v=v1.83.0';

const LUKKET_KEY = 'aoNedeLukket_v1';
const INTERVALL_MS = 2 * 60 * 1000;
// Når AO er nede, spør oftere: banneret skal bort så snart AO virker igjen
const INTERVALL_NEDE_MS = 20 * 1000;

// Oppfordringen om e-post kommer tilbake etter to uker, ikke ved hvert besøk.
const EPOST_LUKKET_KEY = 'aoEpostTipsLukket_v1';
const EPOST_PAUSE_MS = 14 * 24 * 60 * 60 * 1000;

function erOffline() {
  try { return localStorage.getItem('network_mode_v1') === 'offline'; } catch { return false; }
}

function skalBeOmEpost() {
  try {
    const navn = (localStorage.getItem('ao_username') || '').trim();
    return Boolean(navn) && !navn.includes('@') && Boolean(localStorage.getItem('ao_password'))
      && Date.now() - Number(localStorage.getItem(EPOST_LUKKET_KEY) || 0) > EPOST_PAUSE_MS;
  } catch { return false; }
}

/** Hva banneret skal si nå, eller null. Ren funksjon av status og innlogging. */
export function bannernokkel(nede, varig, medEpostTips) {
  if (nede && !erValgtAo3()) {
    if (harEpostinnlogging()) return varig ? 'ao_nede.via_ao3' : 'ao_nede.tekst';
    let navn = '';
    try { navn = localStorage.getItem('ao_username') || ''; } catch { /* */ }
    return navn && !navn.includes('@') ? 'ao_nede.trenger_epost' : 'ao_nede.tekst';
  }
  return !nede && medEpostTips && skalBeOmEpost() ? 'ao_epost.tips' : null;
}

function lagBanner() {
  let el = document.getElementById('ao-nede-banner');
  if (el) return el;
  el = document.createElement('div');
  el.id = 'ao-nede-banner';
  el.className = 'ao-nede-banner';
  el.setAttribute('role', 'status');
  el.hidden = true;
  el.innerHTML = `
    <span class="ao-nede-tekst"></span>
    <button type="button" class="ao-nede-lukk" aria-label="${t('ao_nede.lukk')}">✕</button>`;
  el.querySelector('.ao-nede-lukk').addEventListener('click', () => {
    el.hidden = true;
    try {
      if (el.dataset.nokkel === 'ao_epost.tips') localStorage.setItem(EPOST_LUKKET_KEY, String(Date.now()));
      else sessionStorage.setItem(LUKKET_KEY, '1');
    } catch { /* valgfritt */ }
  });
  document.addEventListener('i18n:language-changed', () => {
    if (el.dataset.nokkel) el.querySelector('.ao-nede-tekst').innerHTML = t(el.dataset.nokkel);
    el.querySelector('.ao-nede-lukk').setAttribute('aria-label', t('ao_nede.lukk'));
  });
  document.body.prepend(el);
  return el;
}

/** Siste kjente status, for andre moduler (null = vet ikke). */
export let aoErNede = null;

let epostTips = false;

export async function sjekkAoStatus() {
  if (erOffline()) return null;
  let varig = false;
  try {
    const r = await fetch('/api/ao-status', { cache: 'no-store' });
    if (!r.ok) return null;
    const data = await r.json();
    aoErNede = !!data.nede;
    varig = aoErNede && data.varig === true;
    // En enkelt feil endrer ingenting: verken inn i eller ut av AO 3.
    if (varig || !aoErNede) settAo2Nede(varig);
  } catch {
    return null; // vår egen server svarer ikke — ikke AOs feil
  }
  const el = lagBanner();
  const nokkel = bannernokkel(aoErNede, varig, epostTips);
  if (nokkel && el.dataset.nokkel !== nokkel) {
    el.dataset.nokkel = nokkel;
    el.querySelector('.ao-nede-tekst').innerHTML = t(nokkel);
  }
  let lukket = false;
  try {
    if (!aoErNede) sessionStorage.removeItem(LUKKET_KEY);
    lukket = sessionStorage.getItem(LUKKET_KEY) === '1';
  } catch { /* */ }
  el.hidden = !nokkel || lukket;
  return aoErNede;
}

let timer = null;
function planleggNeste() {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    if (document.visibilityState === 'visible') await sjekkAoStatus();
    planleggNeste();
  }, aoErNede ? INTERVALL_NEDE_MS : INTERVALL_MS);
}

/** @param {{medEpostTips?: boolean}} [valg] - bare forsiden ber om e-postadressen */
export function initAoStatus({ medEpostTips = false } = {}) {
  epostTips = medEpostTips;
  sjekkAoStatus().then(planleggNeste);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sjekkAoStatus().then(planleggNeste);
  });
}
