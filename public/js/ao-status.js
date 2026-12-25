/**
 * Gult banner øverst når Artsobservasjoner er nede (2026-12-08).
 *
 * Spør /api/ao-status hvert 2. minutt, og hvert 20. sekund mens AO er nede, så
 * banneret forsvinner raskt når AO virker igjen. Serveren mellomlagrer svaret
 * (60 s når oppe, 15 s når nede), så AO får høyst fire kall i minuttet totalt.
 * Lukkes banneret, holder det seg borte til AO har vært oppe igjen og går ned på nytt. I Offline-modus spørres det aldri.
 */

import { t } from './i18n.js?v=v1.81.0';

const LUKKET_KEY = 'aoNedeLukket_v1';
const INTERVALL_MS = 2 * 60 * 1000;
// Når AO er nede, spør oftere: banneret skal bort så snart AO virker igjen
const INTERVALL_NEDE_MS = 20 * 1000;

function erOffline() {
  try { return localStorage.getItem('network_mode_v1') === 'offline'; } catch { return false; }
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
    <span class="ao-nede-tekst">${t('ao_nede.tekst')}</span>
    <button type="button" class="ao-nede-lukk" aria-label="${t('ao_nede.lukk')}">✕</button>`;
  el.querySelector('.ao-nede-lukk').addEventListener('click', () => {
    el.hidden = true;
    try { sessionStorage.setItem(LUKKET_KEY, '1'); } catch { /* valgfritt */ }
  });
  document.addEventListener('i18n:language-changed', () => {
    el.querySelector('.ao-nede-tekst').innerHTML = t('ao_nede.tekst');
    el.querySelector('.ao-nede-lukk').setAttribute('aria-label', t('ao_nede.lukk'));
  });
  document.body.prepend(el);
  return el;
}

/** Siste kjente status, for andre moduler (null = vet ikke). */
export let aoErNede = null;

export async function sjekkAoStatus() {
  if (erOffline()) return null;
  try {
    const r = await fetch('/api/ao-status', { cache: 'no-store' });
    if (!r.ok) return null;
    const data = await r.json();
    aoErNede = !!data.nede;
  } catch {
    return null; // vår egen server svarer ikke — ikke AOs feil
  }
  const el = lagBanner();
  if (aoErNede) {
    let lukket = false;
    try { lukket = sessionStorage.getItem(LUKKET_KEY) === '1'; } catch { /* */ }
    el.hidden = lukket;
  } else {
    el.hidden = true;
    try { sessionStorage.removeItem(LUKKET_KEY); } catch { /* */ }
  }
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

export function initAoStatus() {
  sjekkAoStatus().then(planleggNeste);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sjekkAoStatus().then(planleggNeste);
  });
}
