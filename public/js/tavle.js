// Stillingen i en konkurranse (tavle.html): tallene fra låseskjermen, pluss artslistene.
import { t, getLanguage, getLocale } from './i18n.js';
import { artsnavnFraAo } from './storage.js';

function el(tag, klasse, tekst) {
  const e = document.createElement(tag);
  if (klasse) e.className = klasse;
  if (tekst !== undefined) e.textContent = tekst;
  return e;
}

function tallMedNavn(side) {
  const boks = el('div');
  const navn = el('span', 'navn', [side.ikon, side.navn].filter(Boolean).join(' '));
  if (side.farge) navn.style.color = side.farge;
  boks.append(el('span', 'tall', side.tall), navn);
  return boks;
}

function artsgruppe(gruppe, apen) {
  const boks = el('details');
  boks.open = apen;
  const tittel = el('summary');
  if (gruppe.farge) {
    const prikk = el('span', 'prikk');
    prikk.style.background = gruppe.farge;
    tittel.append(prikk);
  }
  const navn = (getLanguage() === 'en' && gruppe.navnEn) || gruppe.navn;
  tittel.append(`${navn} (${gruppe.arter.length})`);
  const liste = el('ul');
  const arter = gruppe.arter.map(artsnavnFraAo).sort((a, b) => a.localeCompare(b, getLocale()));
  liste.append(...(arter.length ? arter : [t('tavle.ingen_arter')]).map((a) => el('li', '', a)));
  boks.append(tittel, liste);
  return boks;
}

/** Bygger innholdet. `apne` er hvilke grupper som skal stå åpne, slik brukeren forlot dem. */
export function tegnTavle(side, apne = []) {
  const { venstre, hoyre, rader = [], undertekst } = side.innhold;
  const stilling = el('div', 'stilling');
  const lag = el('div', 'lag');
  lag.append(tallMedNavn(venstre), tallMedNavn(hoyre));
  stilling.append(lag);
  if (rader.length) {
    const deler = el('div', 'deler');
    deler.append(...rader.map(tallMedNavn));
    stilling.append(deler);
  } else if (undertekst) {
    stilling.append(el('div', 'deler', undertekst));
  }
  const tid = new Date(side.oppdatertTs * 1000)
    .toLocaleString(getLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const ferdig = side.slutterTs && side.slutterTs * 1000 < Date.now();
  const meta = el('p', 'meta', (ferdig ? `${t('tavle.avsluttet')} · ` : '') + t('tavle.oppdatert', { tid }));
  return [stilling, meta, ...side.grupper.map((g, i) => artsgruppe(g, apne[i] ?? i < 2))];
}

export async function visTavle(doc, id) {
  const innhold = doc.getElementById('innhold');
  const melding = doc.getElementById('melding');
  let side;
  try {
    const svar = await fetch(`/api/lomme-side?id=${encodeURIComponent(id)}`);
    if (!svar.ok) throw new Error(String(svar.status));
    ({ side } = await svar.json());
  } catch {
    // Uten nett blir forrige stilling stående. Klokkeslettet viser hvor gammel den er.
    if (!innhold.children.length) melding.textContent = t('tavle.feil');
    return;
  }
  melding.hidden = Boolean(side);
  if (!side) {
    innhold.replaceChildren();
    melding.textContent = t('tavle.ingen');
    return;
  }
  doc.getElementById('tittel').textContent = side.navn;
  doc.title = side.navn;
  const apne = [...innhold.querySelectorAll('details')].map((d) => d.open);
  innhold.replaceChildren(...tegnTavle(side, apne));
}
