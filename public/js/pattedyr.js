/**
 * Pattedyr (MVP) — egen, frakoblet side for å rapportere pattedyr til AO.
 *
 * Bevisst holdt utenfor hovedappen: egen liste i localStorage, egne API-ruter
 * (/api/pattedyr/...), ingen offline, ingen service worker. Det eneste som deles
 * med fugleappen er innloggingen (ao_tokens) og cachen med egne private
 * lokaliteter, som leses via api.js uten at noe der er endret.
 * Se docs/pattedyr-mvp.md.
 */

import {
  hasActiveAoLogin, ensureAoTokens, getCachedPrivateSites, createAoSite,
  oppdaterAoTokensFraRespons, loggInnMedLagretLegitimasjon,
  hasFreshPrivateSitesCache, fetchAndCachePrivateSites,
} from './api.js?v=v1.83.0';
import { erAo3Modus } from './ao-modus.js?v=v1.83.0';
import { haversine } from './utils.js';
import { toLocalIso } from './datetime-helpers.js';
import { lagKartvisning } from './pattedyr-kart.js?v=p11'; // egen cache-teller, se docs/pattedyr-mvp.md

export const LISTE_KEY = 'pattedyr_obs_v1';
const SISTE_LOKALITET_KEY = 'pattedyr_sist_lokalitet_v1';
// Lokaliteter valgt i kartet som ikke er brukerens egne private (andres offentlige),
// så de kan velges igjen i lista uten å åpne kartet. Maks 20, nyeste først.
const BRUKTE_KEY = 'pattedyr_brukte_lokaliteter_v1';

/** Husk en brukt lokalitet øverst, uten dubletter, maks 20. */
export function huskBrukt(brukte, site) {
  const ren = { id: site.id, name: site.name, lat: site.lat, lon: site.lon };
  return [ren, ...brukte.filter(b => String(b.id) !== String(site.id))].slice(0, 20);
}

// ---------- Rene funksjoner (testet i tests/unit/pattedyr.test.js) ----------

export function lastListe(storage = localStorage) {
  try {
    const liste = JSON.parse(storage.getItem(LISTE_KEY) || '[]');
    return Array.isArray(liste) ? liste : [];
  } catch {
    return [];
  }
}

export function lagreListe(liste, storage = localStorage) {
  try {
    storage.setItem(LISTE_KEY, JSON.stringify(liste));
    return true;
  } catch {
    return false;
  }
}

/** Egne private lokaliteter, nærmeste først når posisjon er kjent, ellers alfabetisk. */
export function sorterLokaliteter(sites, posisjon) {
  const medAvstand = sites.map(s => ({
    ...s,
    avstand: posisjon ? haversine(posisjon.lat, posisjon.lon, s.lat, s.lon) : null,
  }));
  return medAvstand.sort((a, b) => {
    if (a.avstand != null && b.avstand != null) return a.avstand - b.avstand;
    if (a.avstand != null) return -1;
    if (b.avstand != null) return 1;
    return String(a.name).localeCompare(String(b.name), 'nb');
  });
}

/** Bygg et funn fra skjemaverdiene, eller returner { feil } med en lesbar melding. */
export function lagFunn(v) {
  if (!v.art || !v.art.taxonName) return { feil: 'Søk opp og velg en art fra treffene.', felt: 'art' };
  if (!v.lokalitet || v.lokalitet.id == null) return { feil: 'Velg en av dine private lokaliteter, eller lag en ny.', felt: 'lokalitet' };
  if (!v.tidspunkt) return { feil: 'Fyll inn dato og klokkeslett.', felt: 'tid' };
  const tid = new Date(v.tidspunkt);
  if (isNaN(tid.getTime())) return { feil: 'Ugyldig dato eller klokkeslett.', felt: 'tid' };
  if (tid.getTime() > Date.now() + 5 * 60_000) return { feil: 'Tidspunktet kan ikke være frem i tid.', felt: 'tid' };
  let count = null;
  if (String(v.antall ?? '').trim() !== '') {
    count = Number(v.antall);
    if (!Number.isInteger(count) || count < 1) return { feil: 'Antall må være et helt tall fra 1 og oppover, eller tomt hvis ukjent.', felt: 'antall' };
  }
  const funn = {
    id: `p-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    species: { taxonId: v.art.taxonId, taxonName: v.art.taxonName },
    placeId: v.lokalitet.id,
    placeName: v.lokalitet.name,
    timestamp: toLocalIso(tid),
    count,
  };
  for (const [felt, verdi] of [['unit', v.enhet], ['activity', v.aktivitet],
    ['discoveryMethod', v.metode], ['comment', v.kommentar]]) {
    if (verdi && String(verdi).trim()) funn[felt] = String(verdi).trim();
  }
  return { funn };
}

/** Melding når AO2-innloggingen mangler. E-postkontoer (AO3) får en egen forklaring. */
export function ao2Mangler(brukernavn, handling) {
  if (String(brukernavn || '').includes('@')) {
    return `Du er logget inn med e-post (AO3), og derfra kan du ikke ${handling} i appen ennå. `
      + 'Gjør det på Artsobservasjoner, eller prøv igjen senere hvis Artsobservasjoner er nede.';
  }
  return 'Fikk ikke logget inn på Artsobservasjoner. Logg inn på nytt på profilsiden.';
}

/** Kan lista sendes via AO3? AO3 krever e-postinnlogging og et antall på hvert funn. */
export function kanSendeViaAo3(brukernavn, passord, liste) {
  if (!String(brukernavn || '').includes('@') || !passord) {
    return { ok: false, feil: ao2Mangler(brukernavn, 'sende pattedyr') };
  }
  if (liste.some(f => f.count == null)) {
    return { ok: false, feil: 'Med e-postinnlogging (AO3) må alle funn ha et antall. Slett funnene uten antall og registrer dem på nytt.' };
  }
  return { ok: true };
}

export function formaterTid(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const AO = 'https://www.artsobservasjoner.no';

/** Oppsummer artene i en sending: «rådyr × 2, elg». */
export function artsoppsummering(liste) {
  return liste.map(f => {
    const navn = f.species?.taxonName || '';
    const stor = navn.charAt(0).toUpperCase() + navn.slice(1);
    return f.count != null && f.count !== 1 ? `${stor} × ${f.count}` : stor;
  }).join(', ');
}

/** Gjør serverens svar om til en kvittering brukeren forstår: {type, tittel, tekst, lenke}. */
export function sendeKvittering(svar, liste) {
  const arter = artsoppsummering(liste);
  if (svar.nettverksfeil) {
    return { type: 'feil', tittel: 'Fikk ikke kontakt med serveren.',
      tekst: 'Ingenting er sendt, og lista er beholdt. Prøv igjen når du har nett.' };
  }
  if (svar.needsLogin) {
    return { type: 'feil', tittel: 'Du er ikke innlogget på Artsobservasjoner.',
      tekst: 'Ingenting er sendt. Logg inn på profilsiden og prøv igjen.',
      lenke: { href: '/profil.html', tekst: 'Til profilsiden' } };
  }
  if (svar.code === 'ao3_manual') {
    return { type: 'feil', tittel: 'Artsobservasjoner (AO3) tok ikke imot funnene.',
      tekst: 'Ingenting er publisert, og lista er beholdt. Sjekk at arten er riktig og prøv igjen, '
        + 'eller send fra artsobservasjoner.no.' };
  }
  if (svar.code === 'ao2_import_unconfirmed' || svar.code === 'ao3_unconfirmed' || svar.uavklart) {
    return { type: 'feil', tittel: 'Vi fikk ikke bekreftet om funnene kom fram.',
      tekst: `${arter} kan ligge hos Artsobservasjoner likevel. Funnene er beholdt i lista og merket ⚠️. Sjekk Artsobservasjoner før du sender på nytt: har de kommet fram, sletter du dem her.`,
      lenke: { href: `${AO}/ReviewSighting`, tekst: 'Sjekk «Kontroller funn» på Artsobservasjoner' } };
  }
  if (!svar.success) {
    return { type: 'feil', tittel: 'Sendingen feilet.',
      tekst: `${svar.error || 'Ukjent feil.'} Ingenting er publisert, og lista er beholdt.` };
  }
  const holdtIgjen = (svar.heldBack || 0) + (svar.notPublished || []).length;
  if (holdtIgjen) {
    return { type: 'feil', tittel: `${svar.count} funn sendt, men ${holdtIgjen} er ikke publisert.`,
      tekst: `De ligger til gjennomgang hos Artsobservasjoner. ${svar.heldBackDetails || ''}`.trim(),
      lenke: { href: `${AO}/ReviewSighting`, tekst: 'Åpne «Kontroller funn» på Artsobservasjoner' } };
  }
  return { type: 'ok', tittel: `✅ ${svar.count} funn publisert på Artsobservasjoner`,
    tekst: `${arter}. Lista er tømt.`,
    lenke: { href: `${AO}/User/MyPages`, tekst: 'Se funnene dine på Artsobservasjoner' } };
}

/** Lista etter en sending: sendte funn fjernes, funn lagt til underveis blir stående. */
export function etterSending(liste, sendteIder, { uavklart = false } = {}) {
  const sendt = new Set(sendteIder);
  if (uavklart) return liste.map(f => (sendt.has(f.id) ? { ...f, uavklart: true } : f));
  return liste.filter(f => !sendt.has(f.id));
}

// ---------- Siden ----------

const $ = id => document.getElementById(id);
const state = {
  art: null, posisjon: null, gpsFeil: false, lister: null,
  tidEndret: false, sender: false, sistSlettet: null,
};
let kart = null;
let slettTimer = null;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function storForbokstav(t) {
  const s = String(t || '');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Melding i en boks (kvitteringer) — vises der brukeren står, ikke øverst på siden. */
function visBoks(id, k) {
  const boks = $(id);
  if (!k) { boks.hidden = true; return; }
  boks.className = `pd-melding pd-melding-${k.type}`;
  boks.innerHTML = `
    <strong>${k.venter ? '<span class="pd-spinner" aria-hidden="true"></span>' : ''}${esc(k.tittel)}</strong>
    ${k.tekst ? `<div style="margin-top:4px;">${esc(k.tekst)}</div>` : ''}
    ${k.lenke ? `<div style="margin-top:6px;"><a href="${esc(k.lenke.href)}"${k.lenke.href.startsWith('http') ? ' target="_blank" rel="noopener"' : ''}>${esc(k.lenke.tekst)}${k.lenke.href.startsWith('http') ? ' ↗' : ''}</a></div>` : ''}
    ${k.knapp ? `<button type="button" class="pd-sekundær" style="margin-top:8px;" data-handling="${esc(k.knapp.handling)}">${esc(k.knapp.tekst)}</button>` : ''}`;
  boks.hidden = false;
  if (k.rull !== false) boks.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/** Kort tekst rett under et felt. `feil` gir varselfarge. */
function feltmelding(id, tekst, feil = false) {
  const el = $(id);
  el.textContent = tekst || '';
  el.classList.toggle('pd-feil', Boolean(feil));
}

const FELT_ID = { art: 'pd-art', lokalitet: 'pd-lokalitet', tid: 'pd-tid', antall: 'pd-antall' };
const FELT_STATUS = { art: 'pd-art-status', lokalitet: 'pd-lok-status', tid: 'pd-tid-info', antall: null };

function nullstillFeltfeil() {
  Object.values(FELT_ID).forEach(id => $(id).removeAttribute('aria-invalid'));
}

function fyllSelect(select, rader, tomTekst) {
  select.innerHTML = `<option value="">${esc(tomTekst)}</option>`
    + rader.map(r => `<option value="${esc(r.label)}">${esc(r.label)}</option>`).join('');
}

async function lastVerdilister() {
  try {
    const resp = await fetch('/data/pattedyr_lister.json');
    state.lister = await resp.json();
  } catch {
    state.lister = { activities: [], units: [], discoveryMethods: [] };
  }
  fyllSelect($('pd-aktivitet'), state.lister.activities || [], 'Ikke oppgitt');
  fyllSelect($('pd-enhet'), state.lister.units || [], 'Ikke oppgitt (individer)');
  fyllSelect($('pd-metode'), state.lister.discoveryMethods || [], 'Ikke oppgitt');
}

// ---------- Tid ----------

function nå() {
  return toLocalIso(new Date()).slice(0, 16);
}

/** Urørt tidspunkt følger klokka: telefonen kan ha ligget i lomma i to timer. */
function oppdaterTidHvisUrørt() {
  if (!state.tidEndret) $('pd-tid').value = nå();
}

// ---------- Lokaliteter ----------

let kartvisning = null;

function lastBrukte() {
  try { const b = JSON.parse(localStorage.getItem(BRUKTE_KEY) || '[]'); return Array.isArray(b) ? b : []; } catch { return []; }
}

/** Egne private (cachen fra hovedappen) + lokaliteter brukt fra kartet. */
function alleLokaliteter() {
  const egne = getCachedPrivateSites().map(s => ({ ...s, egen: true }));
  const ider = new Set(egne.map(s => String(s.id)));
  return [...egne, ...lastBrukte().filter(b => !ider.has(String(b.id)))];
}

/** tilstand: 'laster' | 'klar' | 'feil' */
function visLokaliteter(tilstand = 'klar') {
  const select = $('pd-lokalitet');
  const forrige = select.value || localStorage.getItem(SISTE_LOKALITET_KEY) || '';
  const sites = sorterLokaliteter(alleLokaliteter(), state.posisjon);
  $('pd-lok-prov-igjen').hidden = !(tilstand === 'feil' && !sites.length);
  if (!sites.length) {
    const tekst = {
      laster: 'Henter lokalitetene dine …',
      feil: 'Kunne ikke hente lokalitetene dine',
      klar: 'Ingen lokaliteter ennå',
    }[tilstand];
    select.innerHTML = `<option value="">${esc(tekst)}</option>`;
    feltmelding('pd-lok-status', {
      laster: '',
      feil: 'Sjekk nettet og prøv igjen, eller velg i kartet.',
      klar: 'Trykk «Kart» for å velge en lokalitet eller lage en ny.',
    }[tilstand], tilstand === 'feil');
    return;
  }
  select.innerHTML = '<option value="">Velg lokalitet …</option>' + sites.map(s => {
    const avstand = s.avstand != null
      ? ` (${s.avstand < 1000 ? `${Math.round(s.avstand)} m` : `${(s.avstand / 1000).toFixed(1)} km`})`
      : '';
    return `<option value="${esc(s.id)}">${s.egen ? '★ ' : ''}${esc(s.name)}${avstand}</option>`;
  }).join('');
  if (sites.some(s => String(s.id) === String(forrige))) select.value = forrige;
  const valgt = valgtLokalitet();
  feltmelding('pd-lok-status', valgt ? '' : 'Velg i lista, eller trykk «Kart» for å se alle lokaliteter rundt deg.');
}

async function hentLokaliteter() {
  visLokaliteter(alleLokaliteter().length ? 'klar' : 'laster');
  await ensureAoTokens();
  // Hent egne private på nytt hver gang siden åpnes, selv om cachen ser fersk ut (den kunne
  // før v1.67.1 inneholde bare én lokalitet, se createAoSite() i api.js).
  // IKKE betinget av ensureAoTokens(): den krever AO2-innlogging, mens hentingen selv går
  // via AO3 for e-postkontoer der AO2-innloggingen avvises (Espen, 01.12.2026).
  const fersk = await fetchAndCachePrivateSites();
  visLokaliteter(fersk || hasFreshPrivateSitesCache() || alleLokaliteter().length ? 'klar' : 'feil');
}

function vedLokalitetValgt() {
  const s = valgtLokalitet();
  $('pd-lokalitet').removeAttribute('aria-invalid');
  feltmelding('pd-lok-status', s ? `✅ ${s.name}` : '');
}

/** Valgt i kartet (eller nettopp opprettet): legg den i lista og velg den. */
function velgLokalitet(site) {
  if (!getCachedPrivateSites().some(s => String(s.id) === String(site.id))) {
    localStorage.setItem(BRUKTE_KEY, JSON.stringify(huskBrukt(lastBrukte(), site)));
  }
  visLokaliteter();
  $('pd-lokalitet').value = String(site.id);
  vedLokalitetValgt();
  $('pd-lokalitet').focus({ preventScroll: true });
  $('pd-lokalitet').scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function valgtLokalitet() {
  const id = $('pd-lokalitet').value;
  if (!id) return null;
  return alleLokaliteter().find(s => String(s.id) === id) || null;
}

function hentPosisjon() {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(pos => {
    state.posisjon = { lat: pos.coords.latitude, lon: pos.coords.longitude, acc: pos.coords.accuracy };
    visLokaliteter();
    kartvisning?.visMeg(state.posisjon);
  }, () => { state.gpsFeil = true; }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
}

/** Polygon og radius for egne lokaliteter i utsnittet. null ved feil. */
async function hentFormer(bbox, ider) {
  try {
    const resp = await fetch(`/api/pattedyr/former?${new URLSearchParams({ ...bbox, ids: ider.join(',') })}`);
    if (!resp.ok) return null;
    return (await resp.json()).former || {};
  } catch {
    return null;
  }
}

async function opprettLokalitet(navn, lat, lon, noyaktighet) {
  // Som kartet i hovedappen: sørg for en AO-sesjon først. Hovedappen klarer seg med
  // lagret brukernavn og passord, så `ao_tokens` kan mangle helt på enheten.
  try {
    if (!erAo3Modus() && !(await ensureAoTokens())) return { feil: ao2Mangler(localStorage.getItem('ao_username'), 'opprette lokaliteter') };
    let svar = await createAoSite(navn, lat, lon, noyaktighet);
    if (!svar.success && /utløpt|innlogget|login/i.test(svar.message || svar.error || '')
        && await loggInnMedLagretLegitimasjon('pattedyr-lokalitet')) {
      svar = await createAoSite(navn, lat, lon, noyaktighet);
    }
    if (!svar.success) return { feil: svar.message || svar.error || 'Kunne ikke opprette lokaliteten.' };
    return { site: { id: svar.siteId, name: svar.siteName || navn, lat, lon, isPrivate: true } };
  } catch {
    return { feil: 'Kunne ikke opprette lokaliteten. Sjekk nettet og prøv igjen.' };
  }
}

function åpneKart() {
  kartvisning.åpne(valgtLokalitet());
}

// ---------- Artssøk ----------

let sokTimer = null;
let sokNr = 0;
function vedArtsSok() {
  state.art = null;
  $('pd-art').removeAttribute('aria-invalid');
  const term = $('pd-art').value.trim();
  clearTimeout(sokTimer);
  const nr = ++sokNr;  // alle svar på eldre søk forkastes, også et som kommer etter at feltet er tømt
  $('pd-art-treff').innerHTML = '';
  if (!term) { feltmelding('pd-art-status', ''); return; }
  if (term.length < 2) { feltmelding('pd-art-status', 'Skriv minst to bokstaver.'); return; }
  feltmelding('pd-art-status', 'Søker …');
  sokTimer = setTimeout(async () => {
    let treff;
    try {
      const resp = await fetch(`/api/pattedyr/arter?search=${encodeURIComponent(term)}`);
      if (!resp.ok) throw new Error(String(resp.status));
      treff = await resp.json();
    } catch {
      if (nr === sokNr) feltmelding('pd-art-status', 'Kunne ikke hente arter. Sjekk nettet og skriv på nytt.', true);
      return;
    }
    if (nr !== sokNr) return;
    const liste = $('pd-art-treff');
    if (!Array.isArray(treff) || !treff.length) {
      feltmelding('pd-art-status', `Ingen pattedyr funnet på «${term}».`);
      return;
    }
    const vist = treff.slice(0, 12);
    feltmelding('pd-art-status', `${vist.length} treff. Velg en art.`);
    liste.innerHTML = vist.map((t, i) =>
      `<li><button type="button" data-i="${i}">${esc(storForbokstav(t.taxonName))}</button></li>`).join('');
    liste.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      const t = vist[Number(b.dataset.i)];
      state.art = { taxonId: t.taxonId, taxonName: t.taxonName };
      $('pd-art').value = storForbokstav(t.taxonName);
      liste.innerHTML = '';
      feltmelding('pd-art-status', `✅ Valgt: ${storForbokstav(t.taxonName)}`);
      // Fokus til et stabilt sted: knappen som hadde fokus finnes ikke lenger
      (valgtLokalitet() ? $('pd-antall') : $('pd-lokalitet')).focus({ preventScroll: true });
    }));
  }, 300);
}

// ---------- Lista ----------

function visListe() {
  const liste = lastListe();
  $('pd-antall-funn').textContent = liste.length ? `(${liste.length})` : '';
  $('pd-send').disabled = !liste.length || state.sender;
  $('pd-liste').innerHTML = liste.length
    ? liste.map(f => {
      const navn = storForbokstav(f.species.taxonName);
      return `
      <li>
        <div>
          <strong>${esc(navn)}</strong>${f.count != null ? ` × ${esc(f.count)}${f.unit ? ` ${esc(f.unit.toLowerCase())}` : ''}` : ' (antall ukjent)'}
          <div class="pd-detalj">${esc(formaterTid(f.timestamp))} · ${esc(f.placeName)}${f.activity ? ` · ${esc(f.activity)}` : ''}${f.discoveryMethod ? ` · ${esc(f.discoveryMethod)}` : ''}</div>
          ${f.comment ? `<div class="pd-detalj">${esc(f.comment)}</div>` : ''}
          ${f.uavklart ? '<div class="pd-uavklart">⚠️ Uavklart: kan allerede ligge på Artsobservasjoner</div>' : ''}
        </div>
        <button type="button" class="pd-slett" data-id="${esc(f.id)}" ${state.sender ? 'disabled' : ''}
          aria-label="Slett ${esc(navn)}, ${esc(f.placeName)}, ${esc(formaterTid(f.timestamp))}">✕</button>
      </li>`;
    }).join('')
    : '<li class="pd-tomt">Ingen funn i lista ennå.</li>';
  $('pd-liste').querySelectorAll('.pd-slett').forEach(b => b.addEventListener('click', () => slett(b.dataset.id)));
}

function slett(id) {
  if (state.sender) return;
  const liste = lastListe();
  const indeks = liste.findIndex(f => f.id === id);
  if (indeks < 0) return;
  state.sistSlettet = { funn: liste[indeks], indeks };
  lagreListe(liste.filter(f => f.id !== id));
  visListe();
  visBoks('pd-liste-melding', {
    type: 'info', tittel: `${storForbokstav(liste[indeks].species.taxonName)} er slettet.`,
    knapp: { tekst: 'Angre', handling: 'angre-slett' }, rull: false,
  });
  clearTimeout(slettTimer);
  slettTimer = setTimeout(() => { state.sistSlettet = null; visBoks('pd-liste-melding', null); }, 10_000);
}

function angreSlett() {
  const s = state.sistSlettet;
  if (!s) return;
  const liste = lastListe();
  liste.splice(Math.min(s.indeks, liste.length), 0, s.funn);
  lagreListe(liste);
  state.sistSlettet = null;
  clearTimeout(slettTimer);
  visBoks('pd-liste-melding', null);
  visListe();
}

function leggTil(e) {
  e.preventDefault();
  if (state.sender) return;
  nullstillFeltfeil();
  oppdaterTidHvisUrørt();
  const { funn, feil, felt } = lagFunn({
    art: state.art,
    lokalitet: valgtLokalitet(),
    tidspunkt: $('pd-tid').value,
    antall: $('pd-antall').value,
    enhet: $('pd-enhet').value,
    aktivitet: $('pd-aktivitet').value,
    metode: $('pd-metode').value,
    kommentar: $('pd-kommentar').value,
  });
  if (feil) {
    const el = $(FELT_ID[felt]);
    el.setAttribute('aria-invalid', 'true');
    if (FELT_STATUS[felt]) feltmelding(FELT_STATUS[felt], feil, true);
    visBoks('pd-skjema-melding', { type: 'feil', tittel: feil, rull: false });
    el.focus();
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  if (!lagreListe([...lastListe(), funn])) {
    visBoks('pd-skjema-melding', { type: 'feil', tittel: 'Klarte ikke å lagre på enheten.', tekst: 'Lagringen på telefonen kan være full.' });
    return;
  }
  localStorage.setItem(SISTE_LOKALITET_KEY, String(funn.placeId));
  // Nullstill alt som hører til ett dyr. Aktivitet og metode («Trafikkdrept») skal ikke
  // følge med til neste funn uten at brukeren ser det. Lokaliteten blir stående.
  state.art = null;
  $('pd-art').value = '';
  feltmelding('pd-art-status', '');
  $('pd-antall').value = '1';
  $('pd-enhet').value = '';
  $('pd-aktivitet').value = '';
  $('pd-metode').value = '';
  $('pd-kommentar').value = '';
  state.tidEndret = false;
  $('pd-tid').value = nå();
  feltmelding('pd-tid-info', 'Følger klokka til du endrer den.');
  visListe();
  const antall = lastListe().length;
  visBoks('pd-skjema-melding', {
    type: 'ok', tittel: `✅ ${storForbokstav(funn.species.taxonName)} lagt til i lista.`,
    tekst: `${antall} funn venter på sending.`,
    lenke: { href: '#pd-liste-kort', tekst: 'Gå til lista ↓' },
  });
}

// ---------- Sending ----------

async function send() {
  const liste = lastListe();
  if (!liste.length || state.sender) return;
  const bekreft = $('pd-send-bekreft');
  if (bekreft.hidden) {
    bekreft.hidden = false;
    visBoks('pd-send-status', null);
    const uavklarte = liste.filter(f => f.uavklart).length;
    $('pd-send-bekreft-tekst').textContent = uavklarte
      ? `⚠️ ${uavklarte} av funnene er uavklart og kan allerede ligge på Artsobservasjoner. Sjekk der først, ellers kan de bli dobbelt.`
      : 'Funnene blir publisert på Artsobservasjoner, og fjernes fra lista når de er sendt.';
    $('pd-send').textContent = `Ja, publiser ${liste.length} funn på Artsobservasjoner`;
    return;
  }
  bekreft.hidden = true;
  const sendteIder = liste.map(f => f.id);
  state.sender = true;
  $('pd-legg-til').disabled = true;
  $('pd-send').textContent = 'Sender …';
  visListe();
  visBoks('pd-send-status', {
    type: 'info', tittel: `Sender ${liste.length} funn til Artsobservasjoner …`,
    tekst: 'Det tar vanligvis 10–30 sekunder. Ikke lukk siden.', venter: true,
  });
  let forespørselSendt = false;
  try {
    let svar;
    if (await ensureAoTokens()) {
      forespørselSendt = true;
      svar = await postSending(liste);
      if (svar.needsLogin && await loggInnMedLagretLegitimasjon('pattedyr-send')) svar = await postSending(liste);
      oppdaterAoTokensFraRespons(svar);
    } else {
      // E-postkontoer der AO2-innloggingen avvises: send via AO3, som hovedappen gjør
      const ao3 = kanSendeViaAo3(localStorage.getItem('ao_username'), localStorage.getItem('ao_password'), liste);
      if (!ao3.ok) {
        visBoks('pd-send-status', { type: 'feil', tittel: 'Kan ikke sende.',
          tekst: `${ao3.feil} Ingenting er sendt, og lista er beholdt.`,
          lenke: { href: '/profil.html', tekst: 'Til profilsiden' } });
        return;
      }
      forespørselSendt = true;
      svar = await postSending(liste, { username: localStorage.getItem('ao_username'), password: localStorage.getItem('ao_password') });
    }
    if (svar.success) {
      lagreListe(etterSending(lastListe(), sendteIder));
    } else if (svar.code === 'ao2_import_unconfirmed' || svar.code === 'ao3_unconfirmed') {
      lagreListe(etterSending(lastListe(), sendteIder, { uavklart: true }));
    }
    visBoks('pd-send-status', sendeKvittering(svar, liste));
  } catch {
    // Brudd FØR forespørselen gikk ut: ingenting er sendt. ETTER: serveren kan ha
    // rukket å sende til AO, og et «prøv igjen» ville gitt dubletter.
    if (forespørselSendt) lagreListe(etterSending(lastListe(), sendteIder, { uavklart: true }));
    visBoks('pd-send-status', sendeKvittering(forespørselSendt ? { uavklart: true } : { nettverksfeil: true }, liste));
  } finally {
    state.sender = false;
    $('pd-legg-til').disabled = false;
    $('pd-send').textContent = 'Send til Artsobservasjoner';
    visListe();
  }
}

async function postSending(liste, ao3 = null) {
  const tokens = JSON.parse(localStorage.getItem('ao_tokens') || '{}');
  const innlogging = ao3 || { loginToken: tokens.loginToken, authCookie: tokens.authCookie };
  const resp = await fetch('/api/pattedyr/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...innlogging, observations: liste }),
  });
  return resp.json();
}

// ---------- Oppstart ----------

async function init() {
  if (!hasActiveAoLogin()) {
    $('pd-ikke-innlogget').hidden = false;
    $('pd-innhold').hidden = true;
    return;
  }
  const brukernavn = (localStorage.getItem('ao_username') || '').trim();
  if (brukernavn) $('pd-konto-navn').textContent = brukernavn;
  $('pd-konto').hidden = !brukernavn;

  $('pd-tid').value = nå();
  $('pd-tid').addEventListener('input', () => {
    state.tidEndret = true;
    $('pd-tid').removeAttribute('aria-invalid');
    feltmelding('pd-tid-info', 'Du har satt tidspunktet selv.');
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') oppdaterTidHvisUrørt();
  });
  $('pd-antall').addEventListener('input', () => $('pd-antall').removeAttribute('aria-invalid'));

  $('pd-art').addEventListener('input', vedArtsSok);
  $('pd-skjema').addEventListener('submit', leggTil);
  $('pd-lokalitet').addEventListener('change', vedLokalitetValgt);
  $('pd-lok-prov-igjen').addEventListener('click', async () => {
    visLokaliteter('laster');
    const ok = await fetchAndCachePrivateSites();
    visLokaliteter(ok ? 'klar' : 'feil');
  });

  kartvisning = lagKartvisning({
    egne: () => getCachedPrivateSites(),
    hentFormer,
    posisjon: () => state.posisjon,
    oppdaterPosisjon: hentPosisjon,
    opprett: opprettLokalitet,
    vedValgt: velgLokalitet,
  });
  $('pd-apne-kart').addEventListener('click', åpneKart);

  $('pd-send').addEventListener('click', send);
  $('pd-send-avbryt').addEventListener('click', () => {
    $('pd-send-bekreft').hidden = true;
    visBoks('pd-send-status', null);
    $('pd-send').textContent = 'Send til Artsobservasjoner';
  });
  $('pd-liste-melding').addEventListener('click', e => {
    if (e.target.dataset.handling === 'angre-slett') angreSlett();
  });

  visListe();
  visLokaliteter(alleLokaliteter().length ? 'klar' : 'laster');
  hentPosisjon();
  await lastVerdilister();
  await hentLokaliteter();
}

if (typeof document !== 'undefined' && document.getElementById('pattedyr-app')) init();
