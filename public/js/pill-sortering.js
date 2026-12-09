/**
 * Omsortering av aktivitets-hurtigknapper med langt trykk (iPad-stil).
 *
 * Langt trykk (450 ms) på en hurtigknapp gir et kort vibrasjonssignal (når
 * enheten støtter det), setter knappene i ristende redigeringsmodus og lar
 * brukeren dra dem i ønsket rekkefølge. Knappen som dras løftes opp i en
 * flytende kopi som følger fingeren/pekeren, mens naboknappene glir mykt
 * til side (FLIP-animasjon) til ny plass. Trykk utenfor feltet (eller Escape)
 * låser knappene igjen. Rekkefølgen lagres fortløpende i localStorage
 * (`activityPills_v1`).
 */

import { saveActivityPills } from './storage.js?v=v1.76.11';

export const LANG_TRYKK_MS = 450;
export const BEVEGELSE_TERSKEL_PX = 8;
export const VIBRASJON_MS = 25;
const KANT_RULL_PX = 36;
const KANT_RULL_STEG_PX = 6;
const KLIKK_ETTER_DRA_MS = 250;
const GLIDE_VARIGHET_MS = 180;
const MAKS_VERTIKAL_FORSKYVNING_PX = 24;

/**
 * Les gjeldende pill-konfigurasjon fra DOM-rekkefølgen i beholderen.
 * @param {HTMLElement} container
 * @returns {Array<{label: string, value: string, short?: string}>}
 */
export function lesPillerFraDom(container) {
  if (!container) return [];
  return Array.from(container.querySelectorAll('button.activity-pill')).map((btn) => {
    const pill = {
      label: btn.dataset.pillLabel ?? btn.textContent.trim(),
      value: btn.dataset.pillValue ?? '',
    };
    const short = (btn.dataset.pillShort || '').trim().slice(0, 5);
    if (short) pill.short = short;
    return pill;
  });
}

/**
 * Finn hvilken hurtigknapp som ligger under (clientX, clientY), også når
 * knappen er `disabled` (har `pointer-events: none` i CSS).
 */
function finnPilleVedPunkt(container, target, clientX, clientY) {
  const direkte = target && typeof target.closest === 'function'
    ? target.closest('button.activity-pill')
    : null;
  if (direkte && container.contains(direkte)) return direkte;

  if (typeof clientX !== 'number' || typeof clientY !== 'number') return null;
  const pills = container.querySelectorAll('button.activity-pill');
  for (const pill of pills) {
    const r = pill.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
      return pill;
    }
  }
  return null;
}

const aktiveAnimasjoner = new WeakMap();

function redusertBevegelse() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Flytt `draggedPill` forbi naboknapper basert på horisontal pekerposisjon,
 * med myk FLIP-glidning på naboknappene som flytter seg.
 * Returnerer `true` dersom DOM-rekkefølgen ble endret.
 */
export function flyttPilleMotPunkt(container, draggedPill, clientX) {
  if (!container || !draggedPill || typeof clientX !== 'number') return false;
  const siblings = Array.from(container.querySelectorAll('button.activity-pill'));
  const draggedIndex = siblings.indexOf(draggedPill);
  if (draggedIndex === -1) return false;

  let maalNode = null;
  let foran = false;
  for (let i = 0; i < siblings.length; i++) {
    const other = siblings[i];
    if (other === draggedPill) continue;
    const rect = other.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) continue;
    const midX = rect.left + rect.width / 2;
    if (i < draggedIndex && clientX < midX) {
      maalNode = other;
      foran = true;
      break;
    }
    if (i > draggedIndex && clientX > midX) {
      maalNode = other;
      foran = false;
      break;
    }
  }

  if (!maalNode) return false;

  // Mål visuell startposisjon for alle naboer før DOM-endring (FLIP)
  const animer = !redusertBevegelse();
  const forLeft = new Map();
  if (animer) {
    for (const el of siblings) {
      if (el !== draggedPill) {
        forLeft.set(el, el.getBoundingClientRect().left);
      }
    }
  }

  if (foran) {
    container.insertBefore(draggedPill, maalNode);
  } else {
    container.insertBefore(draggedPill, maalNode.nextSibling);
  }

  if (animer) {
    for (const [el, gammelLeft] of forLeft.entries()) {
      const forrige = aktiveAnimasjoner.get(el);
      if (forrige) {
        forrige.cancel();
        aktiveAnimasjoner.delete(el);
      }
      const nyLeft = el.getBoundingClientRect().left;
      const dx = gammelLeft - nyLeft;
      if (Math.abs(dx) > 0.5 && typeof el.animate === 'function') {
        const anim = el.animate(
          [{ translate: `${dx}px 0px` }, { translate: '0px 0px' }],
          { duration: GLIDE_VARIGHET_MS, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
        );
        aktiveAnimasjoner.set(el, anim);
        anim.onfinish = () => {
          if (aktiveAnimasjoner.get(el) === anim) aktiveAnimasjoner.delete(el);
        };
      }
    }
  }

  return true;
}

function giVibrasjon() {
  if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
    try {
      navigator.vibrate(VIBRASJON_MS);
    } catch {
      // Ignorer nettlesere som blokkerer vibrasjon uten brukerinteraksjon
    }
  }
}

function lagFlytendeKlon(pill) {
  const rect = pill.getBoundingClientRect();
  const stil = typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
    ? window.getComputedStyle(pill)
    : null;
  const klon = pill.cloneNode(true);
  klon.classList.remove('is-reordering-drag');
  klon.classList.add('activity-pill-floating');
  klon.removeAttribute('id');
  klon.disabled = false;
  klon.setAttribute('aria-hidden', 'true');
  klon.tabIndex = -1;
  klon.style.position = 'fixed';
  klon.style.left = `${rect.left}px`;
  klon.style.top = `${rect.top}px`;
  klon.style.width = `${rect.width}px`;
  klon.style.height = `${rect.height}px`;
  klon.style.margin = '0';
  klon.style.zIndex = '9999';
  klon.style.pointerEvents = 'none';
  klon.style.boxSizing = 'border-box';
  if (stil) {
    if (stil.backgroundColor) klon.style.backgroundColor = stil.backgroundColor;
    if (stil.borderColor) klon.style.borderColor = stil.borderColor;
    if (stil.color) klon.style.color = stil.color;
    if (stil.fontSize) klon.style.fontSize = stil.fontSize;
    if (stil.fontWeight) klon.style.fontWeight = stil.fontWeight;
    if (stil.fontFamily) klon.style.fontFamily = stil.fontFamily;
    if (stil.padding) klon.style.padding = stil.padding;
    if (stil.borderRadius) klon.style.borderRadius = stil.borderRadius;
    if (stil.lineHeight) klon.style.lineHeight = stil.lineHeight;
  }
  document.body.appendChild(klon);
  return { klon, startLeft: rect.left, startTop: rect.top };
}

const tilstandPerContainer = new WeakMap();

/**
 * Koble langt trykk + omsortering på `#activity-pills`.
 * Trygg å kalle flere ganger ved re-rendring av pills.
 *
 * @param {HTMLElement} container
 * @param {object} [opts]
 * @param {(pills: Array) => void} [opts.onSave]
 * @param {() => void} [opts.onOrderChanged]
 */
export function initPillSortering(container, opts = {}) {
  if (!container) return;

  let tilstand = tilstandPerContainer.get(container);
  if (tilstand) {
    if (opts.onSave) tilstand.onSave = opts.onSave;
    if (opts.onOrderChanged) tilstand.onOrderChanged = opts.onOrderChanged;
    return;
  }

  tilstand = {
    onSave: opts.onSave || saveActivityPills,
    onOrderChanged: opts.onOrderChanged || null,
    longPressTimer: null,
    pressType: null, // 'touch' | 'mouse'
    pressedPill: null,
    pressStartX: 0,
    pressStartY: 0,
    pressCurrentX: 0,
    pressCurrentY: 0,
    draggingPill: null,
    dragType: null, // 'touch' | 'mouse'
    dragChanged: false,
    dragStartX: 0,
    dragStartY: 0,
    floatingClone: null,
    cloneStartLeft: 0,
    cloneStartTop: 0,
    lastClientX: 0,
    autoScrollRaf: null,
    lastTouchEndAt: 0,
    lastDragEndAt: 0,
  };
  tilstandPerContainer.set(container, tilstand);
  container.dataset.pillSorteringInit = 'true';

  function erRedigeringAktiv() {
    return container.dataset.reordering === 'true';
  }

  function lagreRekkefolge() {
    tilstand.onSave(lesPillerFraDom(container));
    if (typeof tilstand.onOrderChanged === 'function') {
      tilstand.onOrderChanged();
    }
  }

  function nullstillLangTrykkTimer() {
    if (tilstand.longPressTimer !== null) {
      clearTimeout(tilstand.longPressTimer);
      tilstand.longPressTimer = null;
    }
    tilstand.pressType = null;
    tilstand.pressedPill = null;
  }

  function stoppKantRulling() {
    if (tilstand.autoScrollRaf !== null) {
      cancelAnimationFrame(tilstand.autoScrollRaf);
      tilstand.autoScrollRaf = null;
    }
  }

  function fjernFlytendeKlon() {
    if (tilstand.floatingClone && tilstand.floatingClone.parentNode) {
      tilstand.floatingClone.parentNode.removeChild(tilstand.floatingClone);
    }
    tilstand.floatingClone = null;
  }

  function oppdaterFlytendeKlonPosisjon(clientX, clientY) {
    if (!tilstand.floatingClone) return;
    const dx = clientX - tilstand.dragStartX;
    const dyRaw = typeof clientY === 'number' ? clientY - tilstand.dragStartY : 0;
    const dy = Math.max(-MAKS_VERTIKAL_FORSKYVNING_PX, Math.min(MAKS_VERTIKAL_FORSKYVNING_PX, dyRaw));
    tilstand.floatingClone.style.left = `${tilstand.cloneStartLeft + dx}px`;
    tilstand.floatingClone.style.top = `${tilstand.cloneStartTop + dy}px`;
  }

  function kjorKantRulling() {
    tilstand.autoScrollRaf = null;
    if (!tilstand.draggingPill) return;
    if (container.scrollWidth > container.clientWidth) {
      const rect = container.getBoundingClientRect();
      let delta = 0;
      if (tilstand.lastClientX < rect.left + KANT_RULL_PX && container.scrollLeft > 0) {
        delta = -KANT_RULL_STEG_PX;
      } else if (
        tilstand.lastClientX > rect.right - KANT_RULL_PX
        && container.scrollLeft + container.clientWidth < container.scrollWidth
      ) {
        delta = KANT_RULL_STEG_PX;
      }
      if (delta !== 0) {
        container.scrollLeft += delta;
        if (flyttPilleMotPunkt(container, tilstand.draggingPill, tilstand.lastClientX)) {
          tilstand.dragChanged = true;
        }
        tilstand.autoScrollRaf = requestAnimationFrame(kjorKantRulling);
      }
    }
  }

  function startDra(pill, clientX, clientY, type) {
    fjernFlytendeKlon();
    const { klon, startLeft, startTop } = lagFlytendeKlon(pill);
    tilstand.floatingClone = klon;
    tilstand.cloneStartLeft = startLeft;
    tilstand.cloneStartTop = startTop;
    tilstand.dragStartX = clientX;
    tilstand.dragStartY = typeof clientY === 'number' ? clientY : startTop;
    tilstand.draggingPill = pill;
    tilstand.dragType = type;
    tilstand.dragChanged = false;
    tilstand.lastClientX = clientX;
    pill.classList.add('is-reordering-drag');
    container.dataset.isDragging = 'true';
  }

  function avsluttDra() {
    stoppKantRulling();
    fjernFlytendeKlon();
    const pill = tilstand.draggingPill;
    if (!pill) return;
    pill.classList.remove('is-reordering-drag');
    const endret = tilstand.dragChanged;
    tilstand.draggingPill = null;
    tilstand.dragType = null;
    tilstand.dragChanged = false;
    tilstand.lastDragEndAt = Date.now();
    setTimeout(() => {
      container.dataset.isDragging = 'false';
    }, 60);
    if (endret) {
      lagreRekkefolge();
    }
  }

  function gaaInnIRedigering(startPill, clientX, clientY, type) {
    if (!erRedigeringAktiv()) {
      container.dataset.reordering = 'true';
      container.classList.add('is-reordering');
      container.classList.remove('is-dragging-scroll');
      giVibrasjon();
    }
    if (startPill && container.contains(startPill)) {
      startDra(startPill, clientX, clientY, type);
    }
  }

  function laasKnapper() {
    nullstillLangTrykkTimer();
    if (tilstand.draggingPill) {
      avsluttDra();
    }
    if (!erRedigeringAktiv()) return;
    container.dataset.reordering = 'false';
    container.classList.remove('is-reordering');
    if (typeof tilstand.onOrderChanged === 'function') {
      tilstand.onOrderChanged();
    }
  }

  function oppdaterDra(clientX, clientY) {
    if (!tilstand.draggingPill) return;
    tilstand.lastClientX = clientX;
    oppdaterFlytendeKlonPosisjon(clientX, clientY);
    if (flyttPilleMotPunkt(container, tilstand.draggingPill, clientX)) {
      tilstand.dragChanged = true;
    }
    if (tilstand.autoScrollRaf === null && typeof requestAnimationFrame === 'function') {
      const rect = container.getBoundingClientRect();
      if (
        container.scrollWidth > container.clientWidth
        && (clientX < rect.left + KANT_RULL_PX || clientX > rect.right - KANT_RULL_PX)
      ) {
        tilstand.autoScrollRaf = requestAnimationFrame(kjorKantRulling);
      }
    }
  }

  function startTrykk(pill, clientX, clientY, type) {
    nullstillLangTrykkTimer();
    tilstand.pressType = type;
    tilstand.pressedPill = pill;
    tilstand.pressStartX = clientX;
    tilstand.pressStartY = clientY;
    tilstand.pressCurrentX = clientX;
    tilstand.pressCurrentY = clientY;
    tilstand.longPressTimer = setTimeout(() => {
      const aktivPill = tilstand.pressedPill;
      const aktivType = tilstand.pressType;
      const curX = tilstand.pressCurrentX;
      const curY = tilstand.pressCurrentY;
      tilstand.longPressTimer = null;
      tilstand.pressType = null;
      tilstand.pressedPill = null;
      if (!aktivPill || !container.contains(aktivPill)) return;
      gaaInnIRedigering(aktivPill, curX, curY, aktivType);
    }, LANG_TRYKK_MS);
  }

  // Undertrykk nettleserens kontekstmeny ved langt trykk / i redigeringsmodus
  container.addEventListener('contextmenu', (e) => {
    if (erRedigeringAktiv() || tilstand.longPressTimer !== null) {
      e.preventDefault();
    }
  });

  // --- Touch-håndtering (mobil / nettbrett) ---
  container.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) {
      nullstillLangTrykkTimer();
      return;
    }
    const touch = e.touches[0];
    const pill = finnPilleVedPunkt(container, e.target, touch.clientX, touch.clientY);
    if (!pill) return;

    if (erRedigeringAktiv()) {
      e.preventDefault();
      startDra(pill, touch.clientX, touch.clientY, 'touch');
      return;
    }

    startTrykk(pill, touch.clientX, touch.clientY, 'touch');
  }, { passive: false });

  // Lytteren sitter på feltet, ikke på window: en ikke-passiv touchmove på
  // window tvinger nettleseren til å vente på JS før HVER siderulling på
  // mobil. Touch-hendelser går uansett til elementet berøringen startet på,
  // og både langt trykk og dra starter alltid inne i feltet.
  container.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 1) return;
    const touch = e.touches[0];

    if (tilstand.draggingPill && tilstand.dragType === 'touch') {
      e.preventDefault();
      oppdaterDra(touch.clientX, touch.clientY);
      return;
    }

    if (tilstand.longPressTimer !== null && tilstand.pressType === 'touch') {
      tilstand.pressCurrentX = touch.clientX;
      tilstand.pressCurrentY = touch.clientY;
      const dx = touch.clientX - tilstand.pressStartX;
      const dy = touch.clientY - tilstand.pressStartY;
      if (Math.hypot(dx, dy) > BEVEGELSE_TERSKEL_PX) {
        nullstillLangTrykkTimer();
      }
    }
  }, { passive: false });

  const avsluttTouch = () => {
    tilstand.lastTouchEndAt = Date.now();
    if (tilstand.pressType === 'touch') {
      nullstillLangTrykkTimer();
    }
    if (tilstand.draggingPill && tilstand.dragType === 'touch') {
      avsluttDra();
    }
  };
  window.addEventListener('touchend', avsluttTouch);
  window.addEventListener('touchcancel', avsluttTouch);

  // --- Mus-håndtering (desktop) ---
  container.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    // Ignorer syntetisk mousedown rett etter touch
    if (Date.now() - tilstand.lastTouchEndAt < 500) return;
    const pill = finnPilleVedPunkt(container, e.target, e.clientX, e.clientY);
    if (!pill) return;

    if (erRedigeringAktiv()) {
      e.preventDefault();
      startDra(pill, e.clientX, e.clientY, 'mouse');
      return;
    }

    startTrykk(pill, e.clientX, e.clientY, 'mouse');
  });

  window.addEventListener('mousemove', (e) => {
    if (tilstand.draggingPill && tilstand.dragType === 'mouse') {
      oppdaterDra(e.clientX, e.clientY);
      return;
    }

    if (tilstand.longPressTimer !== null && tilstand.pressType === 'mouse') {
      tilstand.pressCurrentX = e.clientX;
      tilstand.pressCurrentY = e.clientY;
      const dx = e.clientX - tilstand.pressStartX;
      const dy = e.clientY - tilstand.pressStartY;
      if (Math.hypot(dx, dy) > BEVEGELSE_TERSKEL_PX) {
        nullstillLangTrykkTimer();
      }
    }
  });

  window.addEventListener('mouseup', () => {
    if (tilstand.pressType === 'mouse') {
      nullstillLangTrykkTimer();
    }
    if (tilstand.draggingPill && tilstand.dragType === 'mouse') {
      avsluttDra();
    }
  });

  // --- Tastaturstøtte i redigeringsmodus ---
  container.addEventListener('keydown', (e) => {
    if (!erRedigeringAktiv()) return;
    const pill = e.target && typeof e.target.closest === 'function'
      ? e.target.closest('button.activity-pill')
      : null;
    if (e.key === 'Escape') {
      e.preventDefault();
      laasKnapper();
      return;
    }
    if (!pill || !container.contains(pill)) return;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const prev = pill.previousElementSibling;
      if (prev) {
        container.insertBefore(pill, prev);
        lagreRekkefolge();
        pill.focus();
      }
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = pill.nextElementSibling;
      if (next) {
        container.insertBefore(pill, next.nextSibling);
        lagreRekkefolge();
        pill.focus();
      }
    }
  });

  // --- Trykk utenfor feltet låser hurtigknappene ---
  const handterTrykkUtenfor = (e) => {
    if (!erRedigeringAktiv()) return;
    if (tilstand.draggingPill) return;
    if (e.type === 'mousedown' && Date.now() - tilstand.lastTouchEndAt < 500) return;
    if (e.type === 'click' && Date.now() - tilstand.lastDragEndAt < KLIKK_ETTER_DRA_MS) return;
    if (!container.contains(e.target)) {
      laasKnapper();
    }
  };
  document.addEventListener('touchstart', handterTrykkUtenfor, { capture: true, passive: true });
  document.addEventListener('mousedown', handterTrykkUtenfor, { capture: true });
  document.addEventListener('click', handterTrykkUtenfor, { capture: true });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && erRedigeringAktiv()) {
      laasKnapper();
    }
  });
}
