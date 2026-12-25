/**
 * Engelske artsnavn for visning: oppslag fra AOs norske navn til `nameEng` i
 * norske_arter.json (kilde: IOC World Bird List, se docs/engelske-artsnavn.md).
 *
 * Funn vi får fra AO, fellestur og eldre lagrede lister har bare det norske
 * navnet, derfor går oppslaget på navn. Bare til visning. Det som lagres og
 * sendes til AO, er alltid det norske navnet.
 */

let indeks = null;
let lasting = null;

/** Ren funksjon, eksportert for test. */
export function byggEngelskIndeks(arter) {
  const kart = new Map();
  const legg = (norsk, engelsk) => {
    const n = String(norsk || '').trim().toLowerCase();
    if (n && n !== 'nan' && engelsk && !kart.has(n)) kart.set(n, engelsk);
  };
  for (const art of arter || []) {
    legg(art.norwegian, art.nameEng);
  }
  for (const art of arter || []) {
    for (const sub of art.subspecies || []) {
      legg(sub.norwegian, sub.nameEng);
      legg(sub.nameNob, sub.nameEng);
    }
  }
  return kart;
}

/** Last navnene én gang. Feil gir bare at artene står på norsk til neste forsøk. */
export function lastEngelskeArtsnavn() {
  if (indeks) return Promise.resolve();
  if (!lasting) {
    lasting = fetch('/data/norske_arter.json')
      .then((r) => r.json())
      .then((arter) => {
        indeks = byggEngelskIndeks(arter);
        document.dispatchEvent(new CustomEvent('artsnavn:lastet'));
      })
      .catch((e) => console.warn('Kunne ikke laste engelske artsnavn', e))
      .finally(() => { lasting = null; });
  }
  return lasting;
}

/** Engelsk navn, eller null når navnet er ukjent eller lista ikke er lastet. */
export function engelskArtsnavn(norskNavn) {
  if (!indeks) return null;
  const n = String(norskNavn || '').trim().toLowerCase();
  const treff = indeks.get(n);
  if (treff) return treff;
  const underart = n.match(/^(.+), underarten (.+)$/);
  const art = underart && indeks.get(underart[1]);
  return art ? `${art}, subspecies ${underart[2]}` : null;
}
