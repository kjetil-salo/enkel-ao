/**
 * Taksonomisk rekkefølge for artene i observasjonslista (③).
 *
 * Kilden er `norske_arter.json`, som allerede ligger i AOs systematiske
 * rekkefølge (andefugler først, spurvefugler sist). Vi trenger derfor ingen
 * egen taksonomitabell: plassen i fila ER rekkefølgen. Underarter får plass
 * rett etter arten sin. Gruppe-takson («ub. …», familier) og arter som ikke
 * finnes i lista, får ingen plass og havner sist, alfabetisk.
 *
 * Av som standard — de fleste vil ha alfabetisk. Valget står i Innstillinger.
 */

const NOKKEL = 'taksonomisk_sortering_v1';

let indeksPaaId = null;
let indeksPaaLatin = null;
let lasting = null;

export function loadTaksonomiskSortering() {
  try {
    return window.localStorage.getItem(NOKKEL) === '1';
  } catch {
    return false;
  }
}

export function saveTaksonomiskSortering(verdi) {
  try {
    window.localStorage.setItem(NOKKEL, verdi ? '1' : '0');
  } catch (e) {
    console.warn('Kunne ikke lagre sorteringsvalg', e);
  }
}

/** Bygg oppslagene fra artslista. Ren funksjon, eksportert for test. */
export function byggIndeks(arter) {
  const paaId = new Map();
  const paaLatin = new Map();
  let plass = 0;
  const legg = (takson, verdi) => {
    const id = takson.taxonId ?? takson.id;
    if (id != null && !paaId.has(String(id))) paaId.set(String(id), verdi);
    const latin = (takson.latinName || '').trim().toLowerCase();
    if (latin && !paaLatin.has(latin)) paaLatin.set(latin, verdi);
  };
  for (const art of arter || []) {
    if (art.erGruppe) continue;
    plass += 1;
    legg(art, plass);
    (art.subspecies || []).forEach((sub, i) => legg(sub, plass + (i + 1) / 1000));
  }
  return { paaId, paaLatin };
}

export function erIndeksLastet() {
  return indeksPaaId !== null;
}

/** Last artslista én gang. Feil gir bare at sorteringen faller tilbake til alfabetisk. */
export function lastTaksonomiskIndeks() {
  if (lasting) return lasting;
  lasting = fetch('/data/norske_arter.json')
    .then((r) => r.json())
    .then((arter) => {
      ({ paaId: indeksPaaId, paaLatin: indeksPaaLatin } = byggIndeks(arter));
    })
    .catch((e) => {
      console.warn('Kunne ikke laste taksonomisk rekkefølge', e);
      lasting = null;
    });
  return lasting;
}

/** Plassen til en art (obs.species), eller Infinity hvis ukjent. */
export function taksonomiskPlass(species, indeks = { paaId: indeksPaaId, paaLatin: indeksPaaLatin }) {
  if (!species || !indeks.paaId) return Infinity;
  const id = species.taxonId ?? species.id;
  if (id != null && indeks.paaId.has(String(id))) return indeks.paaId.get(String(id));
  const latin = (species.scientificName || '').trim().toLowerCase();
  if (latin && indeks.paaLatin.has(latin)) return indeks.paaLatin.get(latin);
  return Infinity;
}
