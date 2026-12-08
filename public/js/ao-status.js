/**
 * Gult banner øverst når Artsobservasjoner er nede (2026-12-08).
 *
 * Spør /api/ao-status (serveren mellomlagrer i 60 s, så dette koster AO høyst
 * ett kall i minuttet totalt). Lukkes banneret, holder det seg borte til AO har
 * vært oppe igjen og går ned på nytt. I Offline-modus spørres det aldri.
 */

const LUKKET_KEY = 'aoNedeLukket_v1';
const INTERVALL_MS = 2 * 60 * 1000;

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
    <span class="ao-nede-tekst">⚠️ <strong>Artsobservasjoner er nede akkurat nå.</strong>
    Du kan fortsette å registrere her, men må vente med å sende til AO til den er oppe igjen.</span>
    <button type="button" class="ao-nede-lukk" aria-label="Lukk meldingen">✕</button>`;
  el.querySelector('.ao-nede-lukk').addEventListener('click', () => {
    el.hidden = true;
    try { sessionStorage.setItem(LUKKET_KEY, '1'); } catch { /* valgfritt */ }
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

export function initAoStatus() {
  sjekkAoStatus();
  setInterval(() => {
    if (document.visibilityState === 'visible') sjekkAoStatus();
  }, INTERVALL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sjekkAoStatus();
  });
}
