/**
 * Modaler og skjermtastatur.
 *
 * Modalene i appen er `position:fixed; inset:0` med et kort som ruller
 * (`max-height: 85–88vh`). På iOS krymper ikke layout-viewporten når
 * tastaturet kommer opp, så modalen fortsetter ned under tastaturet. Siden
 * iOS 26 ligger det i tillegg en flytende verktøylinje (˄ ˅ ✓) rett over
 * tastaturet. Feltmålt 05.12.2026: iOS panorerte ikke engang til feltet man
 * skrev i — Sted-feltet i «Rediger observasjon» lå bak verktøylinja, og
 * Lagre var umulig å nå uten å lukke tastaturet først.
 *
 * Mens tastaturet er oppe festes modalen derfor til den SYNLIGE delen av
 * skjermen (`visualViewport`), med plass til verktøylinja nederst, og kortet
 * rulles slik at feltet med markøren synes. Kortet får en makshøyde som
 * passer i det synlige området, så resten av skjemaet — også Lagre — kan
 * nås ved å rulle i kortet. Når tastaturet lukkes, settes de opprinnelige
 * inline-verdiene tilbake nøyaktig (modalene bruker `inset:0` inline, og å
 * nullstille `top` ville revet ut halve den).
 *
 * Gjelder alle modaler av denne typen uten egen kode per modal: modalen
 * finnes som nærmeste `position:fixed`-forelder som dekker hele skjermen.
 */

/** Mindre krymping enn dette er nettleserens verktøylinjer, ikke et tastatur. */
export const TASTATUR_MIN_HOYDE = 120;
/** Plass til verktøylinja i iOS 26 (˄ ˅ ✓) pluss litt luft. */
export const LINJE_PLASS = 64;
/** Luft mellom feltet og kanten av kortet når det rulles fram. */
const FELT_MARG = 12;

export function tastaturErOppe(layoutHoyde, synligHoyde) {
  return layoutHoyde - synligHoyde > TASTATUR_MIN_HOYDE;
}

export function kortMaksHoyde(synligHoyde) {
  return Math.max(160, Math.round(synligHoyde - LINJE_PLASS - 16));
}

/**
 * Hvor mye kortet må rulles (positivt = nedover) for at feltet skal synes
 * inne i kortet. 0 når feltet allerede synes.
 */
export function rullingForFelt(felt, kort, marg = FELT_MARG) {
  if (felt.bottom > kort.bottom - marg) {
    // Høyt felt (textarea): ikke rull toppen av det ut av syne
    return Math.max(0, Math.min(felt.bottom - (kort.bottom - marg), felt.top - (kort.top + marg)));
  }
  if (felt.top < kort.top + marg) return felt.top - (kort.top + marg);
  return 0;
}

const OVERLAY_EGENSKAPER = ['top', 'bottom', 'height', 'paddingBottom', 'boxSizing'];
const lagret = new Map(); // overlay -> { overlay: {...}, kort, kortMaks }

function erHeldekkende(el, win) {
  const r = el.getBoundingClientRect();
  return r.width >= win.innerWidth * 0.9 && r.height >= win.innerHeight * 0.9;
}

/** Finn modalen (overlay) og kortet som inneholder elementet. */
export function finnModal(el, win = window) {
  if (!el || !el.parentElement) return null;
  let barn = el;
  for (let n = el.parentElement; n && n !== win.document.body; barn = n, n = n.parentElement) {
    if (win.getComputedStyle(n).position !== 'fixed') continue;
    if (lagret.has(n) || erHeldekkende(n, win)) return { overlay: n, kort: barn };
    return null;
  }
  return null;
}

export function tilbakestill(overlay) {
  const s = lagret.get(overlay);
  if (!s) return;
  for (const k of OVERLAY_EGENSKAPER) overlay.style[k] = s.overlay[k];
  s.kort.style.maxHeight = s.kortMaks;
  lagret.delete(overlay);
}

export function tilbakestillAlle() {
  for (const overlay of [...lagret.keys()]) tilbakestill(overlay);
}

export function festTilSynligOmrade(overlay, kort, vv) {
  if (!lagret.has(overlay)) {
    const o = {};
    for (const k of OVERLAY_EGENSKAPER) o[k] = overlay.style[k];
    lagret.set(overlay, { overlay: o, kort, kortMaks: kort.style.maxHeight });
  }
  overlay.style.top = vv.offsetTop + 'px';
  overlay.style.bottom = 'auto';
  overlay.style.height = vv.height + 'px';
  overlay.style.paddingBottom = LINJE_PLASS + 'px';
  overlay.style.boxSizing = 'border-box';
  kort.style.maxHeight = kortMaksHoyde(vv.height) + 'px';
}

/** Tilpass modalen rundt det aktive feltet. Returnerer true hvis den ble festet. */
export function oppdater(win = window, rull = true) {
  const vv = win.visualViewport;
  if (!vv) return false;
  const aktiv = win.document.activeElement;
  const modal = tastaturErOppe(win.innerHeight, vv.height) ? finnModal(aktiv, win) : null;
  const synlig = modal && win.getComputedStyle(modal.overlay).display !== 'none';
  for (const overlay of [...lagret.keys()]) {
    if (!synlig || overlay !== modal.overlay) tilbakestill(overlay);
  }
  if (!synlig) return false;
  festTilSynligOmrade(modal.overlay, modal.kort, vv);
  if (rull) {
    const dy = rullingForFelt(aktiv.getBoundingClientRect(), modal.kort.getBoundingClientRect());
    if (dy) modal.kort.scrollTop += dy;
  }
  return true;
}

export function initModalTastatur(win = window) {
  const vv = win.visualViewport;
  if (!vv) return;
  // Tastaturet åpnes/lukkes, eller forslagsraden kommer og går
  vv.addEventListener('resize', () => oppdater(win));
  // iOS panorerer siden: hold modalen over det synlige området
  vv.addEventListener('scroll', () => oppdater(win, false));
  // Flytting mellom felt med tastaturet oppe gir ingen resize. Kjør igjen
  // etter at iOS er ferdig med sin egen scroll-into-view.
  win.document.addEventListener('focusin', () => {
    setTimeout(() => oppdater(win), 50);
    setTimeout(() => oppdater(win), 400);
  });
}
