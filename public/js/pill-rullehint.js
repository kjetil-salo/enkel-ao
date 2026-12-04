/**
 * Vis at aktivitetspillene kan dras sidelengs (TODO 51).
 *
 * Raden ruller horisontalt, men eneste hint var en tynn rullestripe som iOS
 * skjuler til man faktisk ruller. Nå tones kanten ut der det finnes mer å se,
 * og uttoningen forsvinner når man har dratt raden til enden. Ingen tekst,
 * ingen bevegelse, ingen ekstra trykk.
 *
 * Tilstanden settes som `data-mer-venstre`/`data-mer-hoyre` på raden; selve
 * uttoningen er CSS (`.activity-pills[data-mer-…]`). Bare når raden faktisk
 * flyter over — med få pills eller bred skjerm vises ingenting.
 */

// Under denne avstanden (px) regnes raden som rullet helt til enden. Subpiksel-
// avrunding gir ellers en evig uttoning på Android og ved nettleserzoom.
const TOLERANSE_PX = 2;

/**
 * Hvilke kanter har mer innhold utenfor? Ren funksjon, dekket av vitest.
 */
export function kantstatus(scrollLeft, scrollWidth, clientWidth) {
  const ekstra = scrollWidth - clientWidth;
  if (!(ekstra > TOLERANSE_PX)) return { venstre: false, hoyre: false };
  return {
    venstre: scrollLeft > TOLERANSE_PX,
    hoyre: scrollLeft < ekstra - TOLERANSE_PX,
  };
}

export function oppdaterRullehint(el) {
  if (!el) return;
  const { venstre, hoyre } = kantstatus(el.scrollLeft, el.scrollWidth, el.clientWidth);
  el.toggleAttribute('data-mer-venstre', venstre);
  el.toggleAttribute('data-mer-hoyre', hoyre);
}

/**
 * Koble på én gang per element. Lytter på rulling og størrelsesendring — den
 * siste fanger også at raden går fra skjult til synlig, og breddelogikken som
 * flytter skjemaet mellom én og to kolonner.
 */
export function initRullehint(el) {
  if (!el || el.dataset.rullehintInit === 'true') return;
  el.dataset.rullehintInit = 'true';
  const oppdater = () => oppdaterRullehint(el);
  el.addEventListener('scroll', oppdater, { passive: true });
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(oppdater).observe(el);
  } else {
    window.addEventListener('resize', oppdater);
  }
  oppdater();
}
