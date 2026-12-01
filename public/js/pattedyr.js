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
} from './api.js';
import { haversine } from './utils.js';
import { toLocalIso } from './datetime-helpers.js';
import { lagKart } from './pattedyr-kart.js?v=p4'; // egen cache-teller, se docs/pattedyr-mvp.md

export const LISTE_KEY = 'pattedyr_obs_v1';
const SISTE_LOKALITET_KEY = 'pattedyr_sist_lokalitet_v1';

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
  if (!v.art || !v.art.taxonName) return { feil: 'Velg en art fra lista.' };
  if (!v.lokalitet || v.lokalitet.id == null) return { feil: 'Velg en av dine private lokaliteter.' };
  if (!v.tidspunkt) return { feil: 'Fyll inn dato og klokkeslett.' };
  const tid = new Date(v.tidspunkt);
  if (isNaN(tid.getTime())) return { feil: 'Ugyldig dato eller klokkeslett.' };
  if (tid.getTime() > Date.now() + 5 * 60_000) return { feil: 'Tidspunktet kan ikke være frem i tid.' };
  let count = null;
  if (String(v.antall ?? '').trim() !== '') {
    count = Number(v.antall);
    if (!Number.isInteger(count) || count < 1) return { feil: 'Antall må være et helt tall fra 1 og oppover.' };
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
  if (svar.code === 'ao2_import_unconfirmed') {
    return { type: 'feil', tittel: 'Vi fikk ikke bekreftet sendingen.',
      tekst: `Funnene (${arter}) kan ha kommet fram likevel. Sjekk på Artsobservasjoner før du registrerer dem på nytt, ellers kan de bli dobbelt.`,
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

// ---------- Siden ----------

const $ = id => document.getElementById(id);
const state = { art: null, posisjon: null, nyttPunkt: null, lister: null };
let kart = null;

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function melding(tekst, type = 'info') {
  const el = $('pd-melding');
  el.textContent = tekst;
  el.className = `pd-melding pd-melding-${type}`;
  el.hidden = !tekst;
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

function visLokaliteter() {
  const select = $('pd-lokalitet');
  const forrige = select.value || localStorage.getItem(SISTE_LOKALITET_KEY) || '';
  const sites = sorterLokaliteter(getCachedPrivateSites(), state.posisjon);
  if (!sites.length) {
    select.innerHTML = '<option value="">Ingen egne private lokaliteter funnet</option>';
    return;
  }
  select.innerHTML = '<option value="">Velg lokalitet …</option>' + sites.map(s => {
    const avstand = s.avstand != null
      ? ` (${s.avstand < 1000 ? `${Math.round(s.avstand)} m` : `${(s.avstand / 1000).toFixed(1)} km`})`
      : '';
    return `<option value="${esc(s.id)}">${esc(s.name)}${avstand}</option>`;
  }).join('');
  if (sites.some(s => String(s.id) === String(forrige))) select.value = forrige;
  kart?.visLokaliteter(sites, select.value);
}

function vedLokalitetValgt() {
  const s = valgtLokalitet();
  kart?.visLokaliteter(getCachedPrivateSites(), s?.id);
  if (s && s.lat != null) kart?.sentrer(s.lat, s.lon);
}

function oppdaterNyLokInfo() {
  $('pd-ny-lok-knapp').disabled = !(state.nyttPunkt || state.posisjon);
  $('pd-ny-lok-info').textContent = state.nyttPunkt
    ? 'Bruker punktet du satte i kartet.'
    : state.posisjon
      ? 'Bruker GPS-posisjonen din. Trykk i kartet for å velge et annet punkt.'
      : 'Trykk i kartet for å velge hvor lokaliteten skal ligge.';
}

function valgtLokalitet() {
  const id = $('pd-lokalitet').value;
  if (!id) return null;
  return getCachedPrivateSites().find(s => String(s.id) === id) || null;
}

function hentPosisjon() {
  if (!navigator.geolocation) return;
  navigator.geolocation.getCurrentPosition(pos => {
    state.posisjon = { lat: pos.coords.latitude, lon: pos.coords.longitude, acc: pos.coords.accuracy };
    visLokaliteter();
    kart?.visMeg(state.posisjon);
    oppdaterNyLokInfo();
  }, () => {
    oppdaterNyLokInfo();
  }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
}

async function opprettLokalitet() {
  const navn = $('pd-ny-lok-navn').value.trim();
  if (!navn) { melding('Gi den nye lokaliteten et navn.', 'feil'); return; }
  // Et punkt satt i kartet går foran GPS: da har brukeren sagt hvor dyret var
  const punkt = state.nyttPunkt || state.posisjon;
  if (!punkt) { melding('Trykk i kartet for å velge hvor lokaliteten skal ligge.', 'feil'); return; }
  const knapp = $('pd-ny-lok-knapp');
  knapp.disabled = true;
  try {
    const { lat, lon } = punkt;
    const noyaktighet = state.nyttPunkt ? 25 : Math.round(punkt.acc || 25);
    // Som kartet i hovedappen: sørg for en AO-sesjon først. Hovedappen klarer seg med
    // lagret brukernavn og passord, så `ao_tokens` kan mangle helt på enheten.
    melding('Logger inn på Artsobservasjoner …', 'info');
    if (!(await ensureAoTokens())) {
      melding('Fikk ikke logget inn på Artsobservasjoner. Logg inn på nytt på profilsiden.', 'feil');
      return;
    }
    melding('Oppretter lokaliteten …', 'info');
    let svar = await createAoSite(navn, lat, lon, noyaktighet);
    if (!svar.success && /utløpt|innlogget|login/i.test(svar.message || svar.error || '')
        && await loggInnMedLagretLegitimasjon('pattedyr-lokalitet')) {
      svar = await createAoSite(navn, lat, lon, noyaktighet);
    }
    if (!svar.success) { melding(svar.message || svar.error || 'Kunne ikke opprette lokaliteten.', 'feil'); return; }
    $('pd-ny-lok-navn').value = '';
    state.nyttPunkt = null;
    kart?.fjernNyttPunkt();
    visLokaliteter();
    $('pd-lokalitet').value = String(svar.siteId);
    vedLokalitetValgt();
    melding(`Opprettet privat lokalitet «${svar.siteName || navn}».`, 'ok');
  } catch {
    melding('Kunne ikke opprette lokaliteten.', 'feil');
  } finally {
    oppdaterNyLokInfo();
  }
}

function startKart() {
  const sist = getCachedPrivateSites().find(s => String(s.id) === localStorage.getItem(SISTE_LOKALITET_KEY));
  kart = lagKart($('pd-kart'), {
    start: sist && sist.lat != null ? { lat: sist.lat, lon: sist.lon } : null,
    vedVelgLokalitet: site => {
      $('pd-lokalitet').value = String(site.id);
      vedLokalitetValgt();
    },
    vedNyttPunkt: punkt => {
      state.nyttPunkt = punkt;
      $('pd-ny-lok').open = true;
      oppdaterNyLokInfo();
    },
  });
  kart?.visMeg(state.posisjon);
}

let sokTimer = null;
let sokNr = 0;
function vedArtsSok() {
  state.art = null;
  const term = $('pd-art').value.trim();
  clearTimeout(sokTimer);
  if (term.length < 2) { $('pd-art-treff').innerHTML = ''; return; }
  sokTimer = setTimeout(async () => {
    const nr = ++sokNr;
    let treff = [];
    try {
      const resp = await fetch(`/api/pattedyr/arter?search=${encodeURIComponent(term)}`);
      treff = await resp.json();
    } catch { /* tom liste */ }
    if (nr !== sokNr) return;
    const liste = $('pd-art-treff');
    if (!Array.isArray(treff) || !treff.length) {
      liste.innerHTML = '<li class="pd-tomt">Ingen treff</li>';
      return;
    }
    liste.innerHTML = treff.slice(0, 12).map((t, i) =>
      `<li><button type="button" data-i="${i}">${esc(t.taxonName)}</button></li>`).join('');
    liste.querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
      const t = treff[Number(b.dataset.i)];
      state.art = { taxonId: t.taxonId, taxonName: t.taxonName };
      $('pd-art').value = t.taxonName;
      liste.innerHTML = '';
    }));
  }, 300);
}

function visListe() {
  const liste = lastListe();
  $('pd-antall-funn').textContent = liste.length ? `(${liste.length})` : '';
  $('pd-send').disabled = !liste.length;
  $('pd-liste').innerHTML = liste.length
    ? liste.map(f => `
      <li>
        <div>
          <strong>${esc(f.species.taxonName)}</strong>${f.count != null ? ` × ${esc(f.count)}${f.unit ? ` ${esc(f.unit.toLowerCase())}` : ''}` : ''}
          <div class="pd-detalj">${esc(formaterTid(f.timestamp))} · ${esc(f.placeName)}${f.activity ? ` · ${esc(f.activity)}` : ''}${f.discoveryMethod ? ` · ${esc(f.discoveryMethod)}` : ''}</div>
          ${f.comment ? `<div class="pd-detalj">${esc(f.comment)}</div>` : ''}
        </div>
        <button type="button" class="pd-slett" data-id="${esc(f.id)}" aria-label="Slett funn">✕</button>
      </li>`).join('')
    : '<li class="pd-tomt">Ingen funn i lista ennå.</li>';
  $('pd-liste').querySelectorAll('.pd-slett').forEach(b => b.addEventListener('click', () => {
    lagreListe(lastListe().filter(f => f.id !== b.dataset.id));
    visListe();
  }));
}

function leggTil(e) {
  e.preventDefault();
  const { funn, feil } = lagFunn({
    art: state.art,
    lokalitet: valgtLokalitet(),
    tidspunkt: $('pd-tid').value,
    antall: $('pd-antall').value,
    enhet: $('pd-enhet').value,
    aktivitet: $('pd-aktivitet').value,
    metode: $('pd-metode').value,
    kommentar: $('pd-kommentar').value,
  });
  if (feil) { melding(feil, 'feil'); return; }
  if (!lagreListe([...lastListe(), funn])) { melding('Klarte ikke å lagre på enheten.', 'feil'); return; }
  localStorage.setItem(SISTE_LOKALITET_KEY, String(funn.placeId));
  state.art = null;
  $('pd-art').value = '';
  $('pd-antall').value = '1';
  $('pd-kommentar').value = '';
  $('pd-tid').value = toLocalIso(new Date()).slice(0, 16);
  melding(`${funn.species.taxonName} lagt til i lista.`, 'ok');
  visListe();
}

async function send() {
  const liste = lastListe();
  if (!liste.length) return;
  const bekreft = $('pd-send-bekreft');
  if (bekreft.hidden) {
    bekreft.hidden = false;
    visSendeStatus(null);
    $('pd-send').textContent = `Ja, publiser ${liste.length} funn på Artsobservasjoner`;
    return;
  }
  bekreft.hidden = true;
  const knapp = $('pd-send');
  knapp.disabled = true;
  knapp.textContent = 'Sender …';
  visSendeStatus({
    type: 'info', tittel: `Sender ${liste.length} funn til Artsobservasjoner …`,
    tekst: 'Det tar vanligvis 10–30 sekunder. Ikke lukk siden.', venter: true,
  });
  try {
    if (!(await ensureAoTokens())) {
      visSendeStatus(sendeKvittering({ needsLogin: true }, liste));
      return;
    }
    let svar = await postSending(liste);
    if (svar.needsLogin && await loggInnMedLagretLegitimasjon('pattedyr-send')) svar = await postSending(liste);
    oppdaterAoTokensFraRespons(svar);
    // Lista tømmes også når noe ble holdt tilbake, og når svaret er uavklart: de
    // funnene ligger (trolig) allerede hos AO, og en ny sending ville laget dubletter.
    if (svar.success || svar.code === 'ao2_import_unconfirmed') lagreListe([]);
    visSendeStatus(sendeKvittering(svar, liste));
  } catch {
    visSendeStatus(sendeKvittering({ nettverksfeil: true }, liste));
  } finally {
    knapp.textContent = 'Send til Artsobservasjoner';
    visListe();
  }
}

function visSendeStatus(k) {
  const boks = $('pd-send-status');
  if (!k) { boks.hidden = true; return; }
  boks.className = `pd-melding pd-melding-${k.type}`;
  boks.innerHTML = `
    <strong>${k.venter ? '<span class="pd-spinner" aria-hidden="true"></span>' : ''}${esc(k.tittel)}</strong>
    ${k.tekst ? `<div style="margin-top:4px;">${esc(k.tekst)}</div>` : ''}
    ${k.lenke ? `<div style="margin-top:6px;"><a href="${esc(k.lenke.href)}" target="_blank" rel="noopener">${esc(k.lenke.tekst)} ↗</a></div>` : ''}`;
  boks.hidden = false;
  boks.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function postSending(liste) {
  const tokens = JSON.parse(localStorage.getItem('ao_tokens') || '{}');
  const resp = await fetch('/api/pattedyr/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ loginToken: tokens.loginToken, authCookie: tokens.authCookie, observations: liste }),
  });
  return resp.json();
}

async function init() {
  if (!hasActiveAoLogin()) {
    $('pd-ikke-innlogget').hidden = false;
    $('pd-innhold').hidden = true;
    return;
  }
  const brukernavn = (localStorage.getItem('ao_username') || '').trim();
  if (brukernavn) $('pd-konto-navn').textContent = brukernavn;
  $('pd-konto').hidden = !brukernavn;
  $('pd-tid').value = toLocalIso(new Date()).slice(0, 16);
  $('pd-art').addEventListener('input', vedArtsSok);
  $('pd-skjema').addEventListener('submit', leggTil);
  $('pd-ny-lok-knapp').addEventListener('click', opprettLokalitet);
  $('pd-lokalitet').addEventListener('change', vedLokalitetValgt);
  startKart();
  oppdaterNyLokInfo();
  $('pd-send').addEventListener('click', send);
  $('pd-send-avbryt').addEventListener('click', () => {
    $('pd-send-bekreft').hidden = true;
    visSendeStatus(null);
    $('pd-send').textContent = 'Send til Artsobservasjoner';
  });
  visListe();
  visLokaliteter();
  hentPosisjon();
  await lastVerdilister();
  await ensureAoTokens();
  visLokaliteter();
}

if (typeof document !== 'undefined' && document.getElementById('pattedyr-app')) init();
