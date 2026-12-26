/**
 * Dra et funn fra ett besøk til et annet i ③.
 *
 * Bakgrunn: man går fra plass A til plass B, registrerer videre og oppdager
 * etterpå at plassen aldri ble byttet. Funnene dras da over til riktig gruppe.
 *
 * - Mus: dra raden. Berøring: hold inne på arten til den «løsner», så dra.
 *   Holdetiden er det som skiller et drag fra vanlig rulling av siden.
 * - En kopi av raden løftes ut av lista og følger pekeren, som hurtigknappene i
 *   pill-sortering.js. Ved berøring ligger den over fingeren, så arten synes.
 * - Mål er en annen gruppe i lista, eller — når valgt plass i ① ennå ikke har
 *   noen gruppe — et felt øverst på skjermen som bare vises mens man drar.
 * - Klokkeslettet røres ikke: arten ble sett da den ble sett, bare stedet var feil.
 * - Sendte funn (`sentTs`) flyttes ikke, samme regel som i gruppe-redigering.js.
 *
 * Radene merkes med data-obs-index og data-visit-key i observations.js.
 * Lytterne sitter på listecontaineren, som overlever at lista tegnes på nytt.
 */

import { speciesDisplayName } from './storage.js?v=v1.83.0';
import { t } from './i18n.js?v=v1.83.0';
import { createVisitId, getObservationPlaceKey, getObservationVisitKey, getPlaceKey, isVisitLocked } from './visits.js';

const HOLDETID_MS = 350;
const SLINGRING_PX = 8;
const MUS_START_PX = 6;
const KANT_PX = 60;
const MAKS_RULL_PX = 10;
const OVER_FINGEREN_PX = 14;
const NY_GRUPPE = '__aktiv_plass__';

/**
 * Valgt plass i ①, når den kan være et mål som ikke finnes i lista: den har
 * et navn, og ingen gruppe står på den fra før.
 */
export function aktivPlassSomMaal(observations, plass) {
  const navn = ((plass && plass.navn) || '').trim();
  if (!navn) return null;
  const nokkel = getPlaceKey(navn, plass.id);
  if (observations.some((o) => getObservationPlaceKey(o) === nokkel)) return null;
  return { navn, id: plass.id ?? null };
}

/**
 * Flytt `obs` til besøket `maalKey`, eller til et nytt besøk på `nyPlass`.
 * @returns {{sted: string, angre: Function}|null} null = ingenting å flytte
 */
export function flyttFunn(observations, obs, { maalKey = null, nyPlass = null }, naa = new Date()) {
  if (!observations.includes(obs) || obs.sentTs) return null;

  let felt;
  if (nyPlass) {
    felt = {
      placeName: nyPlass.navn,
      placeId: nyPlass.id ?? null,
      visitId: createVisitId(nyPlass.navn, nyPlass.id, naa),
      visitLocked: false,
    };
  } else {
    if (maalKey === getObservationVisitKey(obs)) return null;
    const iMaalet = observations.find((o) => getObservationVisitKey(o) === maalKey);
    if (!iMaalet) return null;
    felt = {
      placeName: iMaalet.placeName,
      placeId: iMaalet.placeId ?? null,
      // Eldre grupper uten visitId har nøkkelen «legacy:…». Den settes på funnet,
      // så det blir med i gruppa (samme grep som setVisitLocked og ↩).
      visitId: maalKey,
      // Uten arvet lås ville et avsluttet besøk stille åpnet seg igjen.
      visitLocked: isVisitLocked(observations, maalKey),
    };
  }

  const kopi = { ...obs };
  Object.assign(obs, felt);
  // AOs sjeldenhetsvurdering gjaldt den gamle lokaliteten
  delete obs.rarityWarning;

  return {
    sted: (felt.placeName || '').trim() || t('observations.uten_sted'),
    angre: () => {
      ['placeName', 'placeId', 'visitId', 'visitLocked', 'rarityWarning'].forEach((k) => {
        if (k in kopi) obs[k] = kopi[k];
        else delete obs[k];
      });
    },
  };
}

/**
 * Flytende kopi av raden, i samme bredde som i lista. Plasseringen settes inline
 * så den ikke avhenger av at stilarket er ferskt.
 */
function lagBrikke(rad) {
  const { width } = rad.getBoundingClientRect();
  const kopi = rad.cloneNode(true);
  kopi.removeAttribute('data-obs-index');
  kopi.removeAttribute('data-visit-key');
  [...rad.cells].forEach((celle, i) => {
    kopi.cells[i].style.width = `${celle.getBoundingClientRect().width}px`;
    kopi.cells[i].style.boxSizing = 'border-box';
  });
  const tabell = document.createElement('table');
  tabell.className = 'obs-table';
  tabell.style.cssText = 'width: 100%; margin: 0; table-layout: fixed;';
  tabell.createTBody().appendChild(kopi);

  const brikke = document.createElement('div');
  brikke.className = 'flytt-brikke';
  brikke.setAttribute('aria-hidden', 'true');
  brikke.style.cssText = `position: fixed; z-index: 10002; pointer-events: none; width: ${width}px;`;
  brikke.appendChild(tabell);
  return brikke;
}

/**
 * @param {object} opts
 * @param {HTMLElement} opts.listeEl - containeren lista tegnes i
 * @param {Array} opts.observations - hele lista (muteres)
 * @param {() => {navn: string, id: any}} opts.hentAktivPlass
 * @param {() => boolean} opts.lagre
 * @param {() => void} opts.tegn
 * @param {(msg: string, opts?: object) => void} opts.varsle
 * @param {() => boolean} opts.sendingPagar
 */
export function initFlyttFunn({ listeEl, observations, hentAktivPlass, lagre, tegn, varsle, sendingPagar }) {
  if (!listeEl) return;
  let drag = null;

  const advar = (nokkel) => varsle(t(nokkel), { raw: true, borderColor: '#f59e0b', duration: 3500 });

  function finnMaal(x, y) {
    const el = document.elementFromPoint(x, y);
    const maalEl = el && el.closest('.flytt-ny-gruppe, [data-visit-key]');
    if (!maalEl) return null;
    if (maalEl.classList.contains('flytt-ny-gruppe')) return NY_GRUPPE;
    const nokkel = maalEl.dataset.visitKey;
    return nokkel === getObservationVisitKey(drag.obs) ? null : nokkel;
  }

  function merkMaal(maal) {
    drag.maal = maal;
    listeEl.querySelectorAll('[data-visit-key]').forEach((rad) => {
      rad.classList.toggle('flytt-maal', maal !== null && rad.dataset.visitKey === maal);
    });
    if (drag.sone) drag.sone.classList.toggle('flytt-maal', maal === NY_GRUPPE);
  }

  function oppdater() {
    const topp = drag.mus ? drag.y - drag.grepY : drag.y - drag.brikke.offsetHeight - OVER_FINGEREN_PX;
    drag.brikke.style.left = `${drag.x - drag.grepX}px`;
    drag.brikke.style.top = `${Math.max(4, topp)}px`;
    merkMaal(finnMaal(drag.x, drag.y));
  }

  // Lista kan være lengre enn skjermen: rull når fingeren er dratt mot kanten.
  // Løftes en rad som alt ligger nær kanten, skal siden stå stille til fingeren
  // beveger seg dit — ellers glir målet unna.
  function rullVedKant() {
    if (!drag || !drag.aktiv) return;
    const hoyde = window.innerHeight;
    let fart = 0;
    if (drag.y < KANT_PX && drag.y < drag.y0 - SLINGRING_PX) fart = -(KANT_PX - drag.y) / KANT_PX;
    else if (drag.y > hoyde - KANT_PX && drag.y > drag.y0 + SLINGRING_PX) fart = (drag.y - (hoyde - KANT_PX)) / KANT_PX;
    if (fart && drag.maal !== NY_GRUPPE) {
      window.scrollBy(0, Math.max(-1, Math.min(1, fart)) * MAKS_RULL_PX);
      oppdater();
    }
    drag.ramme = requestAnimationFrame(rullVedKant);
  }

  function start() {
    clearTimeout(drag.timer);
    const { obs } = drag;
    const nyPlass = aktivPlassSomMaal(observations, hentAktivPlass());
    const andreGrupper = observations.some((o) => getObservationVisitKey(o) !== getObservationVisitKey(obs));
    let hindring = null;
    if (sendingPagar()) hindring = 'observations.group_edit.sending_in_progress';
    else if (obs.sentTs) hindring = 'observations.move.sent';
    else if (!nyPlass && !andreGrupper) hindring = 'observations.move.no_target';
    if (hindring) {
      avslutt();
      advar(hindring);
      return;
    }

    drag.aktiv = true;
    drag.nyPlass = nyPlass;
    document.body.classList.add('flytter-funn');

    // På <body>: .card har backdrop-filter i mørkt tema, og da ville
    // position: fixed blitt regnet fra kortet og ikke fra skjermen.
    const radBoks = drag.rad.getBoundingClientRect();
    drag.grepX = drag.x0 - radBoks.left;
    drag.grepY = drag.y0 - radBoks.top;
    drag.brikke = lagBrikke(drag.rad);
    drag.rad.classList.add('flytt-kilde'); // etter kopien, som ikke skal være falmet
    document.body.appendChild(drag.brikke);

    if (nyPlass) {
      drag.sone = document.createElement('div');
      drag.sone.className = 'flytt-ny-gruppe';
      drag.sone.textContent = t('observations.move.new_group', { place: nyPlass.navn });
      document.body.appendChild(drag.sone);
    }
    if (navigator.vibrate) navigator.vibrate(15);
    oppdater();
    drag.ramme = requestAnimationFrame(rullVedKant);
  }

  function avslutt() {
    if (!drag) return;
    clearTimeout(drag.timer);
    cancelAnimationFrame(drag.ramme);
    drag.brikke?.remove();
    drag.sone?.remove();
    drag.rad.classList.remove('flytt-kilde');
    listeEl.querySelectorAll('.flytt-maal').forEach((el) => el.classList.remove('flytt-maal'));
    document.body.classList.remove('flytter-funn');
    drag = null;
  }

  function slipp() {
    const { obs, maal, nyPlass } = drag;
    avslutt();
    if (maal === null) return;
    if (sendingPagar()) { advar('observations.group_edit.sending_in_progress'); return; }

    const res = flyttFunn(observations, obs, maal === NY_GRUPPE ? { nyPlass } : { maalKey: maal });
    if (!res) return;
    if (!lagre()) {
      res.angre();
      tegn();
      varsle(t('observations.group_edit.save_failed'), { raw: true, borderColor: '#ef4444', duration: 4000 });
      return;
    }
    tegn();
    const art = obs.species ? speciesDisplayName(obs.species) : t('observations.observasjon');
    varsle(t('observations.move.moved', { art, place: res.sted }), {
      raw: true,
      duration: 5000,
      onUndo: () => {
        if (sendingPagar() || obs.sentTs) { advar('observations.move.sent'); return; }
        res.angre();
        lagre();
        tegn();
      },
    });
  }

  listeEl.addEventListener('pointerdown', (e) => {
    if (drag) { if (e.pointerId !== drag.pointerId) avslutt(); return; }
    if (!e.isPrimary || e.button !== 0) return;
    const rad = e.target.closest('.obs-cell-primary')?.closest('tr[data-obs-index]');
    const obs = rad && observations[Number(rad.dataset.obsIndex)];
    if (!obs) return;
    drag = {
      obs, rad, pointerId: e.pointerId, mus: e.pointerType === 'mouse',
      x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, maal: null, aktiv: false,
    };
    if (!drag.mus) drag.timer = setTimeout(start, HOLDETID_MS);
  });

  document.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    drag.x = e.clientX;
    drag.y = e.clientY;
    if (drag.aktiv) { oppdater(); return; }
    const avstand = Math.hypot(drag.x - drag.x0, drag.y - drag.y0);
    if (drag.mus) {
      if (avstand > MUS_START_PX) start();
    } else if (avstand > SLINGRING_PX) {
      avslutt(); // brukeren ruller siden
    }
  });

  document.addEventListener('pointerup', (e) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (drag.aktiv) slipp();
    else avslutt();
  });
  document.addEventListener('pointercancel', (e) => {
    if (drag && e.pointerId === drag.pointerId) avslutt();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && drag) avslutt();
  });

  // Må være ikke-passiv og registrert før berøringen starter, ellers ruller
  // iOS siden og avbryter draget med pointercancel.
  listeEl.addEventListener('touchmove', (e) => {
    if (drag && drag.aktiv && e.cancelable) e.preventDefault();
  }, { passive: false });
  // Langt trykk på Android åpner ellers kontekstmenyen midt i draget
  listeEl.addEventListener('contextmenu', (e) => {
    if (drag && !drag.mus) e.preventDefault();
  });
}
