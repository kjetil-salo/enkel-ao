/**
 * UI-modul for generelle UI-funksjoner
 */
import { t, getLocale } from './i18n.js';

/**
 * Flash en knapp med suksessmelding
 * @param {HTMLElement} button - Knappen som skal flashe
 * @param {string} successLabel - Teksten som skal vises
 */
export function flashButton(button, successLabel) {
  if (!button) return;
  
  const labelSpan = button.querySelector('span:last-child');
  if (!labelSpan) return;
  
  const originalText = labelSpan.textContent;
  button.classList.add('btn-success');
  labelSpan.textContent = successLabel;
  
  setTimeout(() => {
    labelSpan.textContent = originalText;
    button.classList.remove('btn-success');
  }, 1200);
}

export const DEFAULT_TOAST_DURATION_MS = 1500;
export const MODE_SPLASH_DURATION_MS = DEFAULT_TOAST_DURATION_MS * 2; // 3000 ms — dobbelt så lenge ved endring av modus

/**
 * Vis toast-melding
 * @param {string} msg - Meldingen som skal vises
 * @param {Object} options - Valgfrie alternativer
 * @param {Function} options.onUndo - Callback for undo-knapp
 * @param {number} options.duration - Varighet i ms (default: 1500)
 *   (`msg` kan også være en DOM-node med ferdig oppbygd innhold)
 * @param {boolean} options.raw - Vis meldingen uten automatisk "registrert"-suffix
 * @param {string} options.borderColor - Overstyr rammefargen (f.eks. advarsel)
 * @param {boolean} options.okKnapp - Vis en OK-knapp som lukker toasten med én gang
 * @param {boolean} options.nedtelling - Vis en vannrett stolpe langs bunnen som krymper til toasten forsvinner
 */
export function showToast(msg, options = {}) {
  const {
    onUndo, duration = DEFAULT_TOAST_DURATION_MS, raw = false, borderColor = null,
    okKnapp = false, nedtelling = false,
  } = options;

  // Lyst tema snur fargene i både toast og Angre-knapp. Leses ved hvert kall,
  // siden toast-elementet gjenbrukes på tvers av temabytte.
  const lysttema = document.body.classList.contains('theme-light');

  let toast = document.getElementById('registered-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'registered-toast';
    toast.style.cssText = `
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%) scale(0.7);
      background: rgba(34,34,34,0.97);
      color: #fff;
      font-size: 1.2em;
      padding: 12px 28px;
      border-radius: 12px;
      border: 2px solid #3b82f6;
      z-index: 9999;
      opacity: 0;
      transition: all 0.4s cubic-bezier(0.34, 1.56, 0.64, 1);
      display: flex;
      align-items: center;
      gap: 16px;
      pointer-events: none;
    `;
    document.body.appendChild(toast);
  }

  // Timerne følger DOM-elementet, så en ny toast alltid stopper den forriges.
  const timers = toast._toastTimers ||= { generation: 0 };
  clearTimeout(timers.hide);
  clearTimeout(timers.border);
  const generation = ++timers.generation;

  toast.style.background = lysttema ? 'rgba(255,255,255,0.97)' : 'rgba(34,34,34,0.97)';
  toast.style.color = lysttema ? '#1a1a1a' : '#fff';
  toast.style.boxSizing = 'border-box';
  toast.style.width = (onUndo || okKnapp) ? 'max-content' : '';
  // Med OK-knapp (talen) står knappene i en rad UNDER teksten, så teksten får hele
  // bredden. Toasten gjenbrukes, så retningen settes tilbake for alle andre kall.
  toast.style.flexDirection = okKnapp ? 'column' : '';
  toast.style.alignItems = okKnapp ? 'stretch' : 'center';
  toast.style.gap = okKnapp ? '12px' : '16px';
  toast.style.maxWidth = 'calc(100vw - 24px)';
  toast.setAttribute('role', 'status');
  toast.style.visibility = 'visible';
  toast.style.zIndex = (onUndo || okKnapp) ? '10001' : '9999';

  // Clear existing content
  toast.innerHTML = '';

  // Sett tekst og border
  const textSpan = document.createElement('span');
  if (typeof Node !== 'undefined' && msg instanceof Node) {
    // Ferdig oppbygd innhold, f.eks. flere linjer fra en talekommando
    textSpan.appendChild(msg);
    toast.style.borderColor = '#3b82f6';
  } else if (raw) {
    textSpan.textContent = msg;
    toast.style.borderColor = '#3b82f6';
  } else if (typeof msg === 'string' && msg.startsWith('Du må')) {
    textSpan.textContent = msg;
    toast.style.borderColor = '#ef4444';
  } else if (typeof msg === 'string' && (msg.startsWith('Slettet') || msg.startsWith('Sletta'))) {
    textSpan.textContent = msg;
    toast.style.borderColor = '#f59e0b';
  } else {
    textSpan.textContent = `${msg} registrert`;
    toast.style.borderColor = '#22c55e';
  }
  // Lar kalleren markere en advarsel (gul) uten å måtte gjette på tekstprefiks
  if (borderColor) toast.style.borderColor = borderColor;
  toast.appendChild(textSpan);

  // Lukker toasten med én gang (Angre og OK)
  const lukkNa = () => {
    clearTimeout(timers.hide);
    clearTimeout(timers.border);
    ++timers.generation;
    toast.querySelectorAll('button').forEach(b => {
      b.disabled = true;
      b.style.pointerEvents = 'none';
    });
    toast.style.opacity = '0';
    toast.style.visibility = 'hidden';
    toast.style.transform = 'translate(-50%, -50%) scale(0.95)';
  };

  const knappBg = lysttema ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.2)';
  const knappStil = `
      background: ${knappBg};
      border: 1px solid ${lysttema ? 'rgba(0,0,0,0.3)' : 'rgba(255,255,255,0.3)'};
      color: ${lysttema ? '#1a1a1a' : '#fff'};
      padding: 8px 12px;
      min-height: 44px;
      flex-shrink: 0;
      border-radius: 6px;
      cursor: pointer;
      font-size: 0.9em;
      font-weight: 600;
      transition: all 0.15s;
      pointer-events: auto;
    `;
  // Med OK-knapp: én vannrett rad under teksten, knappene deler bredden likt
  const knapper = okKnapp ? document.createElement('div') : toast;
  if (knapper !== toast) {
    knapper.style.cssText = 'display:flex;flex-direction:row;gap:10px;';
    toast.appendChild(knapper);
  }

  // Legg til undo-knapp hvis onUndo er gitt
  let undoBtn = null;
  if (onUndo) {
    undoBtn = document.createElement('button');
    undoBtn.textContent = t('ui.toast.undo');
    undoBtn.type = 'button';
    const undoBg = knappBg;
    const undoBgAktiv = lysttema ? 'rgba(0,0,0,0.18)' : 'rgba(255,255,255,0.3)';
    undoBtn.style.cssText = `
      background: ${undoBg};
      border: 1px solid ${lysttema ? 'rgba(0,0,0,0.3)' : 'rgba(255,255,255,0.3)'};
      color: ${lysttema ? '#1a1a1a' : '#fff'};
      padding: 8px 12px;
      min-height: 44px;
      flex-shrink: 0;
      border-radius: 6px;
      cursor: pointer;
      font-size: 0.9em;
      font-weight: 600;
      transition: all 0.15s;
      pointer-events: auto;
    `;
    undoBtn.addEventListener('mousedown', () => {
      undoBtn.style.background = undoBgAktiv;
    });
    undoBtn.addEventListener('mouseup', () => {
      undoBtn.style.background = undoBg;
    });
    undoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (generation !== timers.generation || undoBtn.disabled) return;
      lukkNa();
      // Callbacken kan selv vise en ny toast, f.eks. ved lagringsfeil.
      onUndo();
    });
    if (okKnapp) undoBtn.style.flex = '1';
    knapper.appendChild(undoBtn);
  }

  if (okKnapp) {
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.textContent = 'OK';
    okBtn.style.cssText = knappStil;
    okBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (generation !== timers.generation || okBtn.disabled) return;
      lukkNa();
    });
    okBtn.style.flex = '1';
    knapper.appendChild(okBtn);
  }

  // Vannrett stolpe langs bunnen som krymper i takt med tida som er igjen.
  // Ligger absolutt i toastens nedre padding, så den ikke tar plass fra innholdet.
  if (nedtelling) {
    const spor = document.createElement('div');
    spor.setAttribute('aria-hidden', 'true');
    spor.style.cssText = `position: absolute; left: 12px; right: 12px; bottom: 5px; height: 5px;
      border-radius: 3px; overflow: hidden;
      background: ${lysttema ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.18)'};`;
    const stolpe = document.createElement('div');
    stolpe.style.cssText = `width: 100%; height: 100%; border-radius: 3px;
      background: ${borderColor || '#3b82f6'}; transition: width ${duration}ms linear;`;
    spor.appendChild(stolpe);
    toast.appendChild(spor);
    toast.style.paddingBottom = '18px';
    // To rammer: først må 100 % tegnes, ellers starter ikke overgangen
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (generation === timers.generation) stolpe.style.width = '0%';
    }));
  } else {
    toast.style.paddingBottom = '';
  }

  // Plasser toasten midt i synlig viewport (over skjermtastatur)
  if (window.visualViewport) {
    const vv = window.visualViewport;
    const topPx = vv.offsetTop + vv.height / 2;
    toast.style.top = topPx + 'px';
  } else {
    toast.style.top = '30%';
  }

  // Reset
  toast.style.transform = 'translate(-50%, -50%) scale(0.7)';
  toast.style.opacity = '0';
  toast.style.boxShadow = '0 0 0 0px rgba(34, 197, 94, 0)';

  // Trigger animasjon på neste frame
  requestAnimationFrame(() => {
    if (generation !== timers.generation) return;
    toast.style.transform = 'translate(-50%, -50%) scale(1)';
    toast.style.opacity = '1';
    toast.style.boxShadow = '0 0 0 20px rgba(34, 197, 94, 0), 0 8px 32px rgba(0,0,0,0.3)';
  });

  // Fade ut
  timers.hide = setTimeout(() => {
    if (generation !== timers.generation) return;
    if (undoBtn) {
      undoBtn.disabled = true;
      undoBtn.style.pointerEvents = 'none';
    }
    toast.style.opacity = '0';
    toast.style.transform = 'translate(-50%, -50%) scale(0.95)';
    timers.border = setTimeout(() => {
      if (generation !== timers.generation) return;
      toast.style.visibility = 'hidden';
      toast.style.borderColor = '#3b82f6';
    }, 400);
  }, duration);
}

/**
 * Sett status på søkefelt
 * @param {HTMLElement} statusDot - Status-prikk element
 * @param {HTMLElement} statusText - Status-tekst element
 * @param {string} mode - Modus: 'idle', 'loading', 'error'
 * @param {string} text - Teksten som skal vises
 */
export function setStatus(statusDot, statusText, mode, text, html) {
  if (html) {
    statusText.innerHTML = html;
  } else {
    statusText.textContent = text;
  }
  
  if (mode === 'idle') {
    statusDot.style.background = '#22c55e';
    statusDot.style.boxShadow = '0 0 0 6px rgba(34, 197, 94, 0.16)';
  } else if (mode === 'loading') {
    statusDot.style.background = '#fbbf24';
    statusDot.style.boxShadow = '0 0 0 6px rgba(251, 191, 36, 0.24)';
  } else {
    statusDot.style.background = '#ef4444';
    statusDot.style.boxShadow = '0 0 0 6px rgba(239, 68, 68, 0.27)';
  }
}

/**
 * Sett lokasjonsstatus
 * @param {HTMLElement} locDot - Lokasjon-prikk element
 * @param {HTMLElement} locText - Lokasjon-tekst element
 * @param {string} mode - Modus: 'ok', 'error', 'idle', 'pending'
 * @param {string} text - Teksten som skal vises
 */
export function setLocationStatus(locDot, locText, mode, text) {
  let displayText = text;

  if (locText) {
    // Legg til klokkeslett kun når ferdig (ok) eller feilet (error), ikke under lasting (pending)
    if (mode === 'ok' || mode === 'error') {
      const now = new Date();
      const timeStr = now.toLocaleTimeString(getLocale(), { hour: '2-digit', minute: '2-digit' });
      displayText = `${text} (${t('ui.location.time_prefix')} ${timeStr})`;
    }
    locText.textContent = displayText;
    if (mode !== 'ok') {
      locText.removeAttribute('title');
    }
  }

  // Lagre status til localStorage for å bevare ved navigasjon
  try {
    localStorage.setItem('locationStatus', JSON.stringify({ mode, text: displayText }));
  } catch (e) {
    // Ignorer localStorage-feil
  }

  if (!locDot) return;

  if (mode === 'ok') {
    locDot.style.background = '#22c55e';
  } else if (mode === 'error') {
    locDot.style.background = '#ef4444';
  } else {
    locDot.style.background = '#6b7280';
  }

  // "Pending" er nå det eneste tilfellet der en aktiv henting pågår — pulserer
  // prikken som en enkel spinner, viktig når en liste allerede vises (se
  // expandLocation() i main.js) og brukeren ellers ikke har noe visuelt tegn
  // på at noe skjer i bakgrunnen.
  locDot.classList.toggle('pending', mode === 'pending');
}

/**
 * Haversine-formel for å beregne avstand mellom to koordinater
 * @param {number} lat1 - Breddegrad 1
 * @param {number} lon1 - Lengdegrad 1
 * @param {number} lat2 - Breddegrad 2
 * @param {number} lon2 - Lengdegrad 2
 * @returns {number} - Avstand i meter
 */
/**
 * Vis modal dialog når brukeren trykker på en funksjon som er deaktivert i offline-modus
 * @param {string} [tittel='Ikke tilgjengelig i offline-modus!']
 * @param {string} [melding='Denne funksjonen krever nettverkstilkobling og kan ikke brukes mens du er i offline-modus.']
 */
export function showOfflineNotAvailableDialog(
  tittel = t('main.offline_dialog.title'),
  melding = t('ui.offline_dialog.tekst')
) {
  // Fjern eventuell eksisterende dialog først
  const eksisterende = document.getElementById('offline-not-available-modal');
  if (eksisterende) eksisterende.remove();

  const lysttema = document.body && document.body.classList.contains('theme-light');

  const overlay = document.createElement('div');
  overlay.id = 'offline-not-available-modal';
  overlay.setAttribute('role', 'dialog');
  overlay.setAttribute('aria-modal', 'true');
  overlay.setAttribute('aria-labelledby', 'offline-modal-title');
  Object.assign(overlay.style, {
    position: 'fixed',
    inset: '0',
    zIndex: '10000',
    background: 'rgba(0, 0, 0, 0.55)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '16px',
    animation: 'fade-in 0.15s ease-out',
  });

  const box = document.createElement('div');
  Object.assign(box.style, {
    background: lysttema ? '#ffffff' : 'var(--card-bg, #1e293b)',
    color: lysttema ? '#1a1a1a' : 'var(--text, #e5e7eb)',
    borderRadius: '14px',
    padding: '22px 20px 18px',
    maxWidth: '380px',
    width: '100%',
    boxShadow: '0 12px 36px rgba(0, 0, 0, 0.4)',
    border: `1px solid ${lysttema ? '#e2e8f0' : 'rgba(148, 163, 184, 0.25)'}`,
    textAlign: 'center',
  });

  const iconEl = document.createElement('div');
  iconEl.textContent = '📴';
  iconEl.style.fontSize = '2.2rem';
  iconEl.style.marginBottom = '8px';
  iconEl.setAttribute('aria-hidden', 'true');

  const titleEl = document.createElement('h3');
  titleEl.id = 'offline-modal-title';
  titleEl.textContent = tittel;
  Object.assign(titleEl.style, {
    margin: '0 0 10px 0',
    fontSize: '1.1rem',
    fontWeight: '700',
    lineHeight: '1.3',
  });

  const msgEl = document.createElement('p');
  msgEl.textContent = melding;
  Object.assign(msgEl.style, {
    margin: '0 0 18px 0',
    fontSize: '0.88rem',
    color: lysttema ? '#475569' : 'var(--muted, #9ca3af)',
    lineHeight: '1.45',
  });

  const okBtn = document.createElement('button');
  okBtn.type = 'button';
  okBtn.id = 'offline-modal-ok-btn';
  okBtn.textContent = 'OK';
  Object.assign(okBtn.style, {
    width: '100%',
    padding: '11px 16px',
    borderRadius: '8px',
    border: 'none',
    background: 'var(--accent, #3b82f6)',
    color: '#ffffff',
    fontSize: '0.95rem',
    fontWeight: '600',
    cursor: 'pointer',
    transition: 'opacity 0.15s',
  });

  box.appendChild(iconEl);
  box.appendChild(titleEl);
  box.appendChild(msgEl);
  box.appendChild(okBtn);
  overlay.appendChild(box);
  document.body.appendChild(overlay);

  const lukk = () => overlay.remove();
  okBtn.addEventListener('click', lukk);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) lukk();
  });

  const onKey = (e) => {
    if (e.key === 'Escape' || e.key === 'Enter') {
      window.removeEventListener('keydown', onKey);
      lukk();
    }
  };
  window.addEventListener('keydown', onKey);

  // Gi fokus til OK-knappen
  try {
    okBtn.focus();
  } catch (_) {}

  return overlay;
}

/**
 * Marker hele verdien når feltet får fokus, så et nytt tall erstatter det
 * gamle. Gjentas rett etter trykket: WebKit (iPhone) opphever ellers
 * markeringen, og for felt inne i en <label> skjer det først etter click.
 * Et nytt trykk i et felt som alt har fokus, flytter markøren
 * som vanlig.
 */
export function markerVedFokus(input) {
  let trykketGaFokus = false;
  input.addEventListener('pointerdown', () => {
    trykketGaFokus = document.activeElement !== input;
  });
  input.addEventListener('focus', () => input.select());
  input.addEventListener('click', () => {
    if (trykketGaFokus) setTimeout(() => input.select(), 0);
    trykketGaFokus = false;
  });
}

// Re-eksporter haversine fra utils for bakoverkompatibilitet
export { haversine } from './utils.js';

