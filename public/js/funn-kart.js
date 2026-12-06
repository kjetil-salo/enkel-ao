/**
 * Hjelpefunksjoner for «Vis alle på kart» — samler registrerte observasjoner
 * per lokalitet og bygger sikre popup-elementer for kartoversikten.
 */

import { getObservationPlaceKey } from './visits.js';
import { speciesDisplayName } from './storage.js?v=v1.73.1';

const MANEDER = [
  'januar', 'februar', 'mars', 'april', 'mai', 'juni',
  'juli', 'august', 'september', 'oktober', 'november', 'desember',
];

function normaliserStedsnavn(navn) {
  return String(navn || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function erGyldigeKoordinater(lat, lon) {
  return (
    typeof lat === 'number' && Number.isFinite(lat) &&
    typeof lon === 'number' && Number.isFinite(lon) &&
    lat >= -90 && lat <= 90 &&
    lon >= -180 && lon <= 180
  );
}

/**
 * Henter gyldig posisjon fra en enkelt observasjon (ignorerer fallback-posisjoner).
 * @param {Object} obs
 * @returns {{ lat: number, lon: number } | null}
 */
function hentGyldigObsPosisjon(obs) {
  const pos = obs?.position;
  if (!pos || pos.isFallback) return null;
  if (erGyldigeKoordinater(pos.lat, pos.lon)) {
    return { lat: pos.lat, lon: pos.lon };
  }
  return null;
}

/**
 * Trekker ut dato-nøkkel («YYYY-MM-DD») fra en observasjons tidsstempel.
 * @param {string|Date|null|undefined} verdi
 * @returns {string|null}
 */
function trekkUtDatoNokkel(verdi) {
  if (!verdi) return null;
  if (typeof verdi === 'string') {
    const treff = verdi.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (treff) return `${treff[1]}-${treff[2]}-${treff[3]}`;
  }
  const d = new Date(verdi);
  if (isNaN(d.getTime())) return null;
  const ar = d.getFullYear();
  const mnd = String(d.getMonth() + 1).padStart(2, '0');
  const dag = String(d.getDate()).padStart(2, '0');
  return `${ar}-${mnd}-${dag}`;
}

/**
 * Formaterer én eller flere «YYYY-MM-DD»-datoer på norsk (f.eks. «6. desember 2026»).
 * @param {string[]} datoer
 * @returns {string}
 */
export function formaterFunnDato(datoer) {
  const unike = Array.from(new Set((datoer || []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))).sort();
  if (unike.length === 0) return '';

  const parse = (iso) => {
    const [arStr, mndStr, dagStr] = iso.split('-');
    return { ar: Number(arStr), mnd: Number(mndStr), dag: Number(dagStr) };
  };

  const forste = parse(unike[0]);
  const siste = parse(unike[unike.length - 1]);
  const mndNavn = (m) => MANEDER[m - 1] || '';

  if (unike.length === 1) {
    return `${forste.dag}. ${mndNavn(forste.mnd)} ${forste.ar}`;
  }
  if (forste.ar === siste.ar && forste.mnd === siste.mnd) {
    return `${forste.dag}.–${siste.dag}. ${mndNavn(forste.mnd)} ${forste.ar}`;
  }
  if (forste.ar === siste.ar) {
    return `${forste.dag}. ${mndNavn(forste.mnd)} – ${siste.dag}. ${mndNavn(siste.mnd)} ${siste.ar}`;
  }
  return `${forste.dag}. ${mndNavn(forste.mnd)} ${forste.ar} – ${siste.dag}. ${mndNavn(siste.mnd)} ${siste.ar}`;
}

/**
 * Samler alle observasjoner per lokalitet og slår opp koordinater.
 *
 * Prioritet for koordinater per lokalitet:
 *   1. Eksakt treff på `placeId` i kjente lokaliteter (AO / private / offline)
 *   2. Eksakt treff på normalisert `placeName` i kjente lokaliteter
 *   3. Første gyldige GPS-posisjon lagret på observasjonene i lokaliteten
 *
 * Flere besøk på samme lokalitet slås sammen til én sirkel med samlet antall
 * observasjoner for lokaliteten.
 *
 * @param {Array} observations - Liste med observasjoner fra lista di
 * @param {Array} [knownSites=[]] - Kjente AO-/private-/offline-lokaliteter med { id, name, lat, lon }
 * @returns {{
 *   punkter: Array<{
 *     placeKey: string,
 *     placeName: string,
 *     placeId: string|number|null,
 *     lat: number,
 *     lon: number,
 *     antallObservasjoner: number,
 *     datoer: string[],
 *     arter: Array<{ navn: string, antall: number|null, observasjoner: number }>
 *   }>,
 *   manglerKoordinater: Array<{
 *     placeKey: string,
 *     placeName: string,
 *     placeId: string|number|null,
 *     antallObservasjoner: number
 *   }>,
 *   totalObservasjoner: number
 * }}
 */
export function samleFunnPerLokalitet(observations, knownSites = []) {
  const siteById = new Map();
  const siteByName = new Map();

  for (const site of knownSites || []) {
    if (!site || !erGyldigeKoordinater(site.lat, site.lon)) continue;
    const coords = { lat: site.lat, lon: site.lon };

    if (site.id !== null && site.id !== undefined && String(site.id).trim() !== '') {
      const idKey = String(site.id).trim();
      if (!siteById.has(idKey)) siteById.set(idKey, coords);
    }

    const nameKey = normaliserStedsnavn(site.name);
    if (nameKey && !siteByName.has(nameKey)) {
      siteByName.set(nameKey, coords);
    }
  }

  const grupper = new Map();

  for (const obs of observations || []) {
    if (!obs) continue;
    const placeKey = getObservationPlaceKey(obs);
    let gruppe = grupper.get(placeKey);

    if (!gruppe) {
      gruppe = {
        placeKey,
        placeName: (obs.placeName && String(obs.placeName).trim()) || 'Uten stedsnavn',
        placeId: (obs.placeId !== null && obs.placeId !== undefined && String(obs.placeId).trim() !== '')
          ? obs.placeId
          : null,
        antallObservasjoner: 0,
        obsPosisjon: null,
        datoSet: new Set(),
        arterMap: new Map(),
      };
      grupper.set(placeKey, gruppe);
    }

    gruppe.antallObservasjoner += 1;

    const dato = trekkUtDatoNokkel(obs.timestamp);
    if (dato) gruppe.datoSet.add(dato);

    if (!gruppe.obsPosisjon) {
      const pos = hentGyldigObsPosisjon(obs);
      if (pos) gruppe.obsPosisjon = pos;
    }

    const artNavn = obs.species
      ? (speciesDisplayName(obs.species) || obs.species.taxonName || 'Ukjent art')
      : 'Ukjent art';
    const artKey = artNavn.toLowerCase();
    const eksisterendeArt = gruppe.arterMap.get(artKey);
    const numCount = typeof obs.count === 'number' && Number.isFinite(obs.count)
      ? obs.count
      : (typeof obs.count === 'string' && /^\d+$/.test(obs.count.trim()) ? Number(obs.count.trim()) : null);

    if (!eksisterendeArt) {
      gruppe.arterMap.set(artKey, {
        navn: artNavn,
        sumAntall: numCount,
        harUkjentAntall: numCount === null,
        observasjoner: 1,
      });
    } else {
      eksisterendeArt.observasjoner += 1;
      if (numCount !== null && eksisterendeArt.sumAntall !== null) {
        eksisterendeArt.sumAntall += numCount;
      } else if (numCount !== null && eksisterendeArt.sumAntall === null && !eksisterendeArt.harUkjentAntall) {
        eksisterendeArt.sumAntall = numCount;
      } else {
        eksisterendeArt.harUkjentAntall = true;
      }
    }
  }

  const punkter = [];
  const manglerKoordinater = [];

  for (const gruppe of grupper.values()) {
    let coords = null;

    if (gruppe.placeId !== null) {
      coords = siteById.get(String(gruppe.placeId).trim()) || null;
    }
    if (!coords) {
      const nameKey = normaliserStedsnavn(gruppe.placeName);
      if (nameKey) coords = siteByName.get(nameKey) || null;
    }
    if (!coords && gruppe.obsPosisjon) {
      coords = gruppe.obsPosisjon;
    }

    if (!coords) {
      manglerKoordinater.push({
        placeKey: gruppe.placeKey,
        placeName: gruppe.placeName,
        placeId: gruppe.placeId,
        antallObservasjoner: gruppe.antallObservasjoner,
      });
      continue;
    }

    const arter = Array.from(gruppe.arterMap.values())
      .map((a) => ({
        navn: a.navn,
        antall: a.harUkjentAntall ? null : a.sumAntall,
        observasjoner: a.observasjoner,
      }))
      .sort((a, b) => a.navn.localeCompare(b.navn, 'nb'));

    punkter.push({
      placeKey: gruppe.placeKey,
      placeName: gruppe.placeName,
      placeId: gruppe.placeId,
      lat: coords.lat,
      lon: coords.lon,
      antallObservasjoner: gruppe.antallObservasjoner,
      datoer: Array.from(gruppe.datoSet).sort(),
      arter,
    });
  }

  return {
    punkter,
    manglerKoordinater,
    totalObservasjoner: Array.isArray(observations) ? observations.filter(Boolean).length : 0,
  };
}

/**
 * Returnerer sirkelstørrelse i piksler slik at tallet alltid sitter sentrert
 * i en ren sirkel uansett antall sifre.
 * @param {number} antall
 * @returns {number}
 */
export function lagFunnSirkelStorrelse(antall) {
  const n = Math.max(0, Math.floor(Number(antall) || 0));
  if (n >= 100) return 44;
  if (n >= 10) return 38;
  return 34;
}

/**
 * Bygger trygt DOM-innhold til Leaflet-popup for en lokalitet med funn:
 * lokalitetsnavn, dato(er) og artsliste med «× antall».
 * Bruker kun textContent (ingen rå HTML-interpolering av brukerdata).
 *
 * @param {Object} punkt
 * @returns {HTMLElement}
 */
export function byggFunnPopupDom(punkt) {
  const wrap = document.createElement('div');
  wrap.className = 'obs-map-popup';

  const header = document.createElement('div');
  header.className = 'obs-map-popup-header';

  const tittelRad = document.createElement('div');
  tittelRad.className = 'obs-map-popup-title-row';

  const pinIkon = document.createElement('span');
  pinIkon.className = 'obs-map-popup-pin';
  pinIkon.setAttribute('aria-hidden', 'true');
  pinIkon.textContent = '📍';
  tittelRad.appendChild(pinIkon);

  const tittel = document.createElement('div');
  tittel.className = 'obs-map-popup-title';
  tittel.textContent = punkt?.placeName || 'Uten stedsnavn';
  tittelRad.appendChild(tittel);

  header.appendChild(tittelRad);

  const datoTekst = formaterFunnDato(punkt?.datoer);
  if (datoTekst) {
    const datoEl = document.createElement('div');
    datoEl.className = 'obs-map-popup-date';
    datoEl.textContent = datoTekst;
    header.appendChild(datoEl);
  }

  wrap.appendChild(header);

  const arter = Array.isArray(punkt?.arter) ? punkt.arter : [];
  if (arter.length > 0) {
    const liste = document.createElement('ul');
    liste.className = 'obs-map-popup-list';

    for (const art of arter) {
      const li = document.createElement('li');
      const navnSpan = document.createElement('span');
      navnSpan.className = 'obs-map-popup-species';
      navnSpan.textContent = art.navn || 'Ukjent art';
      li.appendChild(navnSpan);

      if (art.antall !== null && art.antall !== undefined) {
        const antallSpan = document.createElement('span');
        antallSpan.className = 'obs-map-popup-count';
        antallSpan.textContent = ` \u00d7 ${art.antall}`;
        li.appendChild(antallSpan);
      }

      liste.appendChild(li);
    }

    wrap.appendChild(liste);
  }

  return wrap;
}
