/**
 * Talekommandoer (POC, 2026-12-08).
 *
 * En fast mikrofonknapp oppe til høyre. Trykk for å snakke, trykk igjen for å
 * stoppe (eller vent: opptaket stopper selv etter MAKS_SEK). Lyden sendes til
 * /api/tale-kommando, som tolker den med Gemini og svarer med kommandoer:
 *
 *   «ny lokasjon solheimsviken»   → { type: 'lokasjon', navn: 'Solheimsviken' }
 *   «to gråmåke næringssøkende»   → { type: 'art', art: 'gråmåke', antall: 2, aktivitet: 'Næringssøkende' }
 *   «legg til 2 gråmåker»         → { type: 'leggtil', art: 'gråmåke', antall: 2 } (øker siste usendte på stedet)
 *
 * Kommandoene utføres i rekkefølge. En art legges ALLTID på gjeldende lokasjon;
 * er det ingen, er det en feil — vi gjetter aldri en lokasjon.
 * Registreringen går gjennom vanlig commitObservation() (besøk og lagring som ved et
 * trykk), men stille: talen viser én samlet bekreftelse med Angre for hele opptaket.
 */

import { searchOfflineSpecies } from './species_offline.js';
import {
  fetchAoSites, ensureAoPrivateSites, hasActiveAoLogin, hasFreshPrivateSitesCache, getCachedPrivateSites,
} from './api.js';
import { mergeAoSitesWithPrivateCache, isPrivateSite, shouldShowOthersPrivateSites } from './location.js';
import { haversine } from './utils.js';

const MAKS_SEK = 12;
// Lokasjon på navn bruker samme radius som «Hent lokasjoner» (slideren, 500 m–3 km),
// så stemmen aldri finner noe lenger unna enn appen ellers ville foreslått.
const STANDARD_RADIUS_M = 1000;
const MAKS_STEDSNAVN_TIL_GEMINI = 150;

function normaliser(s) {
  return String(s || '').toLowerCase().normalize('NFC').replace(/[^a-zæøå0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
}

function velgMime() {
  const kandidater = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
  if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
  return kandidater.find(m => MediaRecorder.isTypeSupported(m)) || '';
}

function tilBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

function aoHeaders() {
  const headers = {};
  try {
    const tokens = JSON.parse(localStorage.getItem('ao_tokens') || '{}');
    if (tokens.loginToken) headers['X-AO-Login-Token'] = tokens.loginToken;
    if (tokens.authCookie) headers['X-AO-Auth-Cookie'] = tokens.authCookie;
    if (tokens.userId) headers['X-AO-User-Id'] = tokens.userId;
    const brukernavn = localStorage.getItem('ao_username');
    if (brukernavn) headers['X-AO-Username'] = brukernavn;
  } catch { /* uinnlogget: lokal DB svarer likevel */ }
  return headers;
}

/** Ren funksjon: beste lokalitet for et talt navn. Eksakt → starter med → første (nærmest). */
export function velgLokalitet(navn, resultater) {
  const n = normaliser(navn);
  if (!n || !resultater || !resultater.length) return null;
  return resultater.find(r => normaliser(r.value) === n)
    || resultater.find(r => normaliser(r.value).startsWith(n))
    || resultater[0];
}

/** Ren funksjon: aktivitets-option som passer til det talte ordet. */
export function velgAktivitet(talt, options) {
  const n = normaliser(talt);
  if (!n) return null;
  const liste = Array.from(options).filter(o => o.value !== '');
  return liste.find(o => normaliser(o.textContent) === n)
    || liste.find(o => normaliser(o.textContent).startsWith(n))
    || liste.find(o => n.startsWith(normaliser(o.textContent)))
    || null;
}

/** Levenshtein-avstand, for stedsnavn som er hørt litt feil («Solheimsvika»/«Solheimsviken»). */
function redigeringsavstand(a, b) {
  const rad = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let forrige = rad[0];
    rad[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = rad[j];
      rad[j] = Math.min(rad[j] + 1, rad[j - 1] + 1, forrige + (a[i - 1] === b[j - 1] ? 0 : 1));
      forrige = tmp;
    }
  }
  return rad[b.length];
}

/** 0–1: hvor godt et talt navn passer et lokalitetsnavn. */
function navnelikhet(talt, navn) {
  const t = normaliser(talt), n = normaliser(navn);
  if (!t || !n) return 0;
  if (t === n) return 1;
  if (n.startsWith(t)) return 0.95;
  if (n.split(' ').some(o => o.startsWith(t))) return 0.9;
  if (n.includes(t)) return 0.85;
  // Feilhørt: sammenlign mot hele navnet og mot navnets første like mange ord
  const ord = n.split(' ').slice(0, t.split(' ').length).join(' ');
  const best = Math.max(
    ...[n, ord].map(x => 1 - redigeringsavstand(t, x) / Math.max(t.length, x.length)));
  return best >= 0.75 ? best * 0.8 : 0;
}

/**
 * Ren funksjon: lokaliteten i nærheten som passer best til et talt navn.
 * Best navnelikhet vinner; ved lik likhet den nærmeste. null hvis ingen ligner.
 */
export function matchNaerLokalitet(navn, sites, posisjon = null) {
  let beste = null;
  for (const s of sites || []) {
    const likhet = navnelikhet(navn, s.name);
    if (!likhet) continue;
    const lat = parseFloat(s.lat), lon = parseFloat(s.lon);
    const avstand = posisjon && !isNaN(lat) && !isNaN(lon)
      ? haversine(posisjon.lat, posisjon.lon, lat, lon) : Infinity;
    if (!beste || likhet > beste.likhet || (likhet === beste.likhet && avstand < beste.avstand)) {
      beste = { site: s, likhet, avstand };
    }
  }
  return beste;
}

/** Ren funksjon: «800 m» / «1,5 km». */
export function radiusTekst(m) {
  return m >= 1000 ? `${String(Math.round(m / 100) / 10).replace('.', ',')} km` : `${Math.round(m)} m`;
}

/** Lokalitetene innen `radius` rundt et ferskt GPS-punkt. Kastes aldri. */
async function hentNaerLokaliteter(fallbackPosisjon, radius) {
  try {
    const [pos] = await Promise.all([hentGps(fallbackPosisjon), egnePrivate()]);
    if (!pos) return { posisjon: null, sites: [], radius };
    const sites = mergeAoSitesWithPrivateCache(
      await fetchAoSites(pos.lat, pos.lon, radius), pos, radius);
    return { posisjon: pos, sites, radius };
  } catch (e) {
    console.warn('[TALE] Fant ikke lokaliteter i nærheten', e);
    return { posisjon: null, sites: [], radius };
  }
}

/**
 * Lokasjon på navn. I felt er man DER: let blant lokalitetene innenfor radiusen,
 * så i navnesøket, men godta aldri noe utenfor radiusen. Bare uten posisjon (PC)
 * brukes navnesøket fritt, som før.
 */
async function finnLokalitet(navn, naer) {
  const { posisjon, sites, radius } = naer;
  const treff = matchNaerLokalitet(navn, sites, posisjon);
  if (treff) return { navn: treff.site.name, id: treff.site.id ?? null, avstand: treff.avstand };

  let url = `/api/ao-autocomplete?term=${encodeURIComponent(navn)}`;
  if (posisjon) url += `&lat=${posisjon.lat}&lon=${posisjon.lon}`;
  const svar = await fetch(url, { headers: aoHeaders() });
  const data = await svar.json();
  let resultater = data.results || [];
  if (posisjon) {
    resultater = resultater.filter(r => typeof r._distance === 'number' && r._distance <= radius);
  }
  const lok = velgLokalitet(navn, resultater);
  return lok ? { navn: lok.value, id: lok.id ?? null, avstand: lok._distance ?? null } : null;
}

function hentGps(fallback) {
  return new Promise((resolve) => {
    if (!navigator.geolocation) { resolve(fallback || null); return; }
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy }),
      () => resolve(fallback ? { ...fallback, fraFallback: true } : null),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 },
    );
  });
}

/** Ren funksjon: lokaliteten med kortest avstand til posisjonen. */
export function naermesteLokalitet(posisjon, sites) {
  let beste = null;
  for (const s of sites || []) {
    const lat = parseFloat(s.lat), lon = parseFloat(s.lon);
    if (!s.name || isNaN(lat) || isNaN(lon)) continue;
    const d = haversine(posisjon.lat, posisjon.lon, lat, lon);
    if (!beste || d < beste.avstand) beste = { site: s, avstand: d };
  }
  return beste;
}

// Egne private lokaliteter kommer med bare via cachen (24 t) eller når serveren
// får merket dem som egne. Er cachen gått ut og AO-sesjonen avvist, filtreres de
// bort som «andres private», og «nærmeste» hopper over huset man står ved
// (Hylkjesvingen 49 → Hylkjebukta, feltfunn 13.12.2026). Fornyes før oppslaget.
async function egnePrivate() {
  try { return await ensureAoPrivateSites(); } catch { return 'feil'; }
}

// Diagnose (bare når serveren har TALE_DIAGNOSE=1): hvorfor ble akkurat den
// lokaliteten valgt? Tall og de nærmeste lokalitetene med navn, id og avstand —
// aldri koordinater. Sendes til /api/tale-diagnose og havner i serverloggen.
function privatCacheInfo() {
  try {
    const item = JSON.parse(localStorage.getItem('ao_private_sites') || 'null');
    if (!item) return { finnes: false };
    return {
      finnes: true,
      alderMin: Math.round((Date.now() - item.ts) / 60000),
      antall: Array.isArray(item.sites) ? item.sites.length : null,
      ufullstendig: !!item.ufullstendig,
      fraAo3: Array.isArray(item.sites) ? item.sites.filter(x => x?.fraAo3).length : null,
      harKonto: !!item.konto,
    };
  } catch (e) {
    return { feil: String(e) };
  }
}

function diagSite(s, pos, egne) {
  const d = haversine(pos.lat, pos.lon, parseFloat(s.lat), parseFloat(s.lon));
  return {
    id: s.id, navn: s.name, m: Math.round(d), privat: isPrivateSite(s),
    mine: !!s.isMine, iCache: egne.has(s.id), fraAo3: !!s.fraAo3,
  };
}

function naermesteDiag(pos, sites, egne, n = 6) {
  return (sites || [])
    .filter(s => s.name && !isNaN(parseFloat(s.lat)) && !isNaN(parseFloat(s.lon)))
    .map(s => diagSite(s, pos, egne))
    .sort((a, b) => a.m - b.m)
    .slice(0, n);
}

function nyDiag(privatSvar, pos) {
  return {
    login: hasActiveAoLogin(),
    brukernavnSatt: !!localStorage.getItem('ao_username'),
    privatSvar,
    fersk: hasFreshPrivateSitesCache(),
    cache: privatCacheInfo(),
    egneICache: getCachedPrivateSites().length,
    visAndresPrivate: shouldShowOthersPrivateSites(),
    gps: pos ? { noyaktighet: Math.round(pos.accuracy ?? -1), fraFallback: !!pos.fraFallback } : null,
    runder: [],
  };
}

function sendDiag(diag) {
  try {
    fetch('/api/tale-diagnose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(diag),
      keepalive: true,
    }).catch(() => {});
  } catch { /* diagnose skal aldri felle talen */ }
}

async function finnNaermeste(fallbackPosisjon, diagnose = false) {
  const [pos, privatSvar] = await Promise.all([hentGps(fallbackPosisjon), egnePrivate()]);
  const diag = diagnose ? { type: 'naermeste', ...nyDiag(privatSvar, pos) } : null;
  if (!pos) {
    if (diag) sendDiag({ ...diag, resultat: 'ingen posisjon' });
    return { feil: 'Fant ikke GPS-posisjon' };
  }
  const egne = new Set(getCachedPrivateSites().map(x => x.id));
  // Først tett rundt, så videre ut hvis det er tomt
  for (const radius of [1000, 3000]) {
    const ra = await fetchAoSites(pos.lat, pos.lon, radius);
    const sites = mergeAoSitesWithPrivateCache(ra, pos, radius);
    const beste = naermesteLokalitet(pos, sites);
    if (diag) {
      diag.runder.push({
        radius,
        ra: Array.isArray(ra) ? ra.length : String(ra),
        raPrivate: (ra || []).filter(isPrivateSite).length,
        raMine: (ra || []).filter(x => x.isMine).length,
        flettet: sites.length,
        naermesteRa: naermesteDiag(pos, ra, egne),
        naermesteFlettet: naermesteDiag(pos, sites, egne, 3),
      });
    }
    if (beste) {
      if (diag) sendDiag({ ...diag, valgt: diagSite(beste.site, pos, egne) });
      return { ...beste, posisjon: pos };
    }
  }
  if (diag) sendDiag({ ...diag, resultat: 'ingen innen 3 km' });
  return { feil: 'Ingen lokaliteter innen 3 km' };
}

function sammeAktivitet(lagret, talt) {
  const a = normaliser(lagret), b = normaliser(talt);
  return !!a && !!b && (a === b || a.startsWith(b) || b.startsWith(a));
}

/**
 * Ren funksjon: hvilken rad skal «legg til N art [aktivitet]» øke?
 *
 * Kandidater er usendte rader med arten på gjeldende lokalitet. Appen gjetter aldri:
 * - sagt aktivitet → kun rader med den aktiviteten
 * - nøyaktig én kandidat → { obs }
 * - ingen → { ingen: true } (kalleren registrerer en ny rad)
 * - flere → { tvetydig: [aktiviteter] } (kalleren ber brukeren si aktiviteten)
 */
export function finnObsAaOke(observasjoner, taxonName, sted, aktivitet = null) {
  const art = normaliser(taxonName);
  const s = normaliser(sted);
  let kandidater = (observasjoner || []).filter(o => !o.sentTs
    && normaliser(o.species?.taxonName) === art
    && normaliser(o.placeName) === s);
  if (aktivitet) kandidater = kandidater.filter(o => sammeAktivitet(o.activity, aktivitet));
  if (kandidater.length === 1) return { obs: kandidater[0] };
  if (kandidater.length === 0) return { ingen: true };
  return { tvetydig: kandidater.map(o => o.activity || 'ikke oppgitt') };
}

async function finnArt(navn) {
  const treff = await searchOfflineSpecies(navn);
  const n = normaliser(navn);
  return treff.find(t => normaliser(t.taxonName) === n && !t.erGruppe) || null;
}

/**
 * @param {object} ctx
 * @param {object} ctx.state        appState
 * @param {object} ctx.dom          dom
 * @param {(name:string, id:any)=>void} ctx.settLokalitet
 * @param {()=>void} ctx.registrer  commitObservation for gjeldende skjema
 * @param {()=>void} ctx.oppdaterSkjema  updateSectionStates
 * @param {()=>boolean} ctx.lagre   lagre lista og tegn den på nytt
 */
export function initTale(ctx) {
  const knapp = document.getElementById('tale-knapp');
  if (!knapp) return;
  // Flytt knappen ut i <body>: .card har backdrop-filter (mørkt tema), og da
  // blir kortet referansen for position: fixed — knappen rullet med siden på iPhone.
  document.body.appendChild(knapp);

  // Knappen er position: fixed. Rett under topplinja når den er synlig (så den
  // ikke dekker ⋯-menyen), ellers helt øverst — den skal alltid være synlig.
  const header = document.querySelector('.app-header');
  const plasser = () => {
    // getBoundingClientRect er alt i viewport-koordinater (safe-area inkludert)
    const underHeader = Math.round(header ? header.getBoundingClientRect().bottom + 6 : 0);
    knapp.style.top = `max(calc(env(safe-area-inset-top, 0px) + 8px), ${underHeader}px)`;
  };
  plasser();
  window.addEventListener('scroll', plasser, { passive: true });
  window.addEventListener('resize', plasser);
  // Gult AO-banner og komprimering av toppraden flytter headeren uten scroll
  if (header && window.ResizeObserver) new ResizeObserver(plasser).observe(document.body);

  const stottet = !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
  // Av som standard; slås på øverst i Innstillinger (taleKommandoer_v1)
  const visKnapp = () => {
    let paa = false;
    try { paa = localStorage.getItem('taleKommandoer_v1') === '1'; } catch { /* */ }
    knapp.hidden = !(stottet && paa);
  };
  visKnapp();
  // Tilbake fra innstillinger via bfcache kjører ikke init på nytt
  window.addEventListener('pageshow', visKnapp);
  if (!stottet) return;

  let opptak = null;
  let stoppTimer = null;
  let opptatt = false;
  // Hentes mens brukeren snakker: stedsnavnene går til Gemini som ordliste
  let naerHenting = null;
  let naerSvar = null;
  const radius = () => {
    const r = Number(ctx.state.currentAoSizeMeters);
    return Number.isFinite(r) && r > 0 ? r : STANDARD_RADIUS_M;
  };

  // All tilbakemelding går i appens vanlige registreringsvindu (showToast), så
  // talen ikke gir et eget vindu i tillegg til registreringsbekreftelsen.
  const FEILFARGE = 'var(--color-error)';
  function visBoble(tekst, feil = false, varighet = null) {
    ctx.visToast(tekst, { raw: true, borderColor: feil ? FEILFARGE : null, duration: varighet ?? (feil ? 5000 : 2500) });
  }

  // Resultatet av et opptak: det som ble hørt øverst, så én linje per kommando.
  // Står lenger jo flere linjer, så man rekker å lese en hel artsliste.
  // Angre fjerner alt opptaket registrerte (ikke et eventuelt lokasjonsbytte).
  function visResultat(hort, linjer, feil, angre) {
    const innhold = document.createElement('div');
    innhold.className = 'tale-resultat';
    if (hort) {
      const h = document.createElement('div');
      h.className = 'tale-resultat-hort';
      h.textContent = `Hørte: «${hort}»`;
      innhold.appendChild(h);
    }
    for (const linje of linjer) {
      const l = document.createElement('div');
      l.className = 'tale-resultat-linje';
      l.textContent = linje;
      innhold.appendChild(l);
    }
    ctx.visToast(innhold, {
      borderColor: feil ? FEILFARGE : 'var(--color-success)',
      duration: Math.min(20000, (feil ? 7000 : 5000) + 1500 * linjer.length),
      onUndo: angre || undefined,
      okKnapp: true,
      nedtelling: true,
    });
  }

  // Når alt som ble sagt er registrert, skal artsfeltet være tomt og klart for
  // neste art. Går via input-hendelsen, så skjemaet nullstilles nøyaktig som når
  // man sletter teksten selv (valgt art, antall, aktivitet, sjeldenhetsboks).
  function tomArtsfelt() {
    const input = ctx.dom.input;
    if (!input || !input.value) return;
    input.dataset.pendingClear = 'false';
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // Stor nedtelling midt på skjermen mens opptaket går: kakediagrammet fylles fra
  // 0 til 360 grader over MAKS_SEK, så man ser hvor mye tid som er igjen. Grønt de
  // første 70 %, gult til 90 %, rødt de siste 10 % (--tale-farge). Trykk på
  // den stopper opptaket — et stort mål er lettere å treffe i felt enn knappen.
  let nedtelling = null;
  let nedtellingRaf = 0;
  function visNedtelling() {
    if (!nedtelling) {
      nedtelling = document.createElement('button');
      nedtelling.type = 'button';
      nedtelling.className = 'tale-nedtelling';
      nedtelling.setAttribute('aria-label', 'Stopp opptak');
      nedtelling.innerHTML = '<span class="tale-nedtelling-kake"><span class="tale-nedtelling-tall"></span></span>'
        + '<span class="tale-nedtelling-tekst">Trykk for å stoppe</span>';
      nedtelling.addEventListener('click', () => {
        if (opptak && opptak.state === 'recording') opptak.stop();
      });
      document.body.appendChild(nedtelling);
    }
    const tall = nedtelling.querySelector('.tale-nedtelling-tall');
    const start = performance.now();
    const tegn = () => {
      const brukt = Math.min(1, (performance.now() - start) / (MAKS_SEK * 1000));
      nedtelling.style.setProperty('--tale-vinkel', `${brukt * 360}deg`);
      const farge = brukt < 0.7 ? 'var(--color-success)' : brukt < 0.9 ? 'var(--color-warning)' : 'var(--color-error)';
      nedtelling.style.setProperty('--tale-farge', farge);
      tall.textContent = String(Math.max(0, Math.ceil(MAKS_SEK * (1 - brukt))));
      if (brukt < 1) nedtellingRaf = requestAnimationFrame(tegn);
    };
    cancelAnimationFrame(nedtellingRaf);
    tegn();
    nedtelling.hidden = false;
  }
  function skjulNedtelling() {
    cancelAnimationFrame(nedtellingRaf);
    if (nedtelling) nedtelling.hidden = true;
  }

  function settTilstand(t) {
    knapp.dataset.tilstand = t;
    knapp.setAttribute('aria-label', t === 'opptak' ? 'Stopp opptak' : 'Talekommando');
  }

  async function startOpptak() {
    let strom;
    try {
      strom = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      visBoble('Fikk ikke tilgang til mikrofonen', true);
      return;
    }
    const mime = velgMime();
    const biter = [];
    opptak = mime ? new MediaRecorder(strom, { mimeType: mime }) : new MediaRecorder(strom);
    opptak.ondataavailable = e => { if (e.data && e.data.size) biter.push(e.data); };
    opptak.onstop = async () => {
      strom.getTracks().forEach(t => t.stop());
      clearTimeout(stoppTimer);
      skjulNedtelling();
      const type = (opptak.mimeType || mime || 'audio/webm');
      opptak = null;
      const blob = new Blob(biter, { type });
      if (blob.size < 1000) {
        settTilstand('klar');
        visBoble('Hørte ingenting', true);
        return;
      }
      await behandle(blob, type);
    };
    naerHenting = hentNaerLokaliteter(ctx.state.currentPosition, radius());
    opptak.start();
    settTilstand('opptak');
    visNedtelling();
    stoppTimer = setTimeout(() => opptak && opptak.state === 'recording' && opptak.stop(), MAKS_SEK * 1000);
  }

  async function behandle(blob, mime) {
    opptatt = true;
    settTilstand('tenker');
    visBoble('Tolker …', false, 30000);
    try {
      const aktiviteter = Array.from(ctx.dom.activitySelect?.options || [])
        .filter(o => o.value !== '').map(o => o.textContent.trim());
      // Vent kort på lokalitetene rundt oss; trege svar skal ikke holde igjen talen
      const tom = { posisjon: null, sites: [], radius: radius() };
      const naer = await Promise.race([
        naerHenting || Promise.resolve(tom),
        new Promise(r => setTimeout(() => r(null), 4000)),
      ]);
      naerSvar = naer || null;
      const lokaliteter = [...new Set((naer?.sites || []).map(s => s.name).filter(Boolean))]
        .slice(0, MAKS_STEDSNAVN_TIL_GEMINI);
      const svar = await fetch('/api/tale-kommando', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lyd: await tilBase64(blob), mime: mime.split(';')[0], aktiviteter, lokaliteter,
          bruker: localStorage.getItem('ao_username') || '',  // til AI-regnskapet på /stats
        }),
      });
      const data = await svar.json();
      if (!data.ok) {
        visBoble(data.error || 'Talegjenkjenningen feilet', true);
        return;
      }
      if (!data.kommandoer || !data.kommandoer.length) {
        visResultat(data.hort || '…', ['❓ Forsto ikke hva du ville'], true);
        return;
      }
      const meldinger = [];
      let feil = false;
      endringer = { nye: [], okt: [] };
      forslag = data.forslag || {};
      diagnose = !!data.diagnose;
      for (const k of data.kommandoer) {
        const res = await utfor(k);
        meldinger.push(res.tekst);
        if (!res.feil) continue;
        feil = true;
        // En ukjent art skal ikke ta med seg resten av setningen. Bare når lokasjonen
        // er feil, stopper vi: da ville alt etterpå havnet på feil sted.
        if (res.stopp) break;
      }
      if (data.kommandoer.some(k => k.type === 'art' || k.type === 'leggtil')) tomArtsfelt();
      const gjort = endringer;
      endringer = null;
      const kanAngres = gjort.nye.length || gjort.okt.length;
      visResultat(data.hort, meldinger, feil, kanAngres ? () => angre(gjort) : null);
    } catch (e) {
      console.error('[TALE]', e);
      visBoble('Talegjenkjenningen svarte ikke', true);
    } finally {
      opptatt = false;
      settTilstand('klar');
    }
  }

  // Det et opptak har registrert, så Angre kan ta alt tilbake
  let endringer = null;
  // Serverens «mente du …» for artsnavn som ikke står i lista
  let forslag = {};
  // Serveren ber om diagnose av lokasjonsvalget (TALE_DIAGNOSE=1, staging)
  let diagnose = false;
  const ukjentArt = (navn) => {
    const mente = forslag[navn];
    const hint = mente && mente.length ? ` — mente du ${mente.join(', ')}?` : '';
    return { feil: true, tekst: `❌ Fant ikke arten «${navn || '?'}»${hint}` };
  };

  function angre({ nye, okt }) {
    if (ctx.sendingPagar?.()) return;
    const obsListe = ctx.state.observations;
    // Bare det som fortsatt ligger usendt i lista
    const fjern = nye.filter(o => obsListe.includes(o) && !o.sentTs);
    const tilbake = okt.filter(({ obs }) => obsListe.includes(obs) && !obs.sentTs);
    const foer = { liste: [...obsListe], antall: tilbake.map(({ obs }) => obs.count) };
    for (const o of fjern) obsListe.splice(obsListe.indexOf(o), 1);
    for (const { obs, fra } of tilbake) obs.count = fra;
    if (ctx.lagre() === false) {
      obsListe.splice(0, obsListe.length, ...foer.liste);
      tilbake.forEach(({ obs }, i) => { obs.count = foer.antall[i]; });
      ctx.lagre();
      visBoble('❌ Klarte ikke å angre', true);
      return;
    }
    const antall = fjern.length + tilbake.length;
    visBoble(`↩︎ Angret ${antall === 1 ? 'én registrering' : `${antall} registreringer`}`);
  }

  async function utfor(k) {
    if (k.type === 'lokasjon' && k.naermeste) {
      const res = await finnNaermeste(ctx.state.currentPosition, diagnose);
      if (res.feil) return { feil: true, stopp: true, tekst: `❌ ${res.feil}` };
      ctx.state.currentPosition = res.posisjon;
      ctx.settLokalitet(res.site.name, res.site.id ?? null);
      return { tekst: `📍 ${res.site.name} (${Math.round(res.avstand)} m unna)` };
    }
    if (k.type === 'lokasjon') {
      const navn = (k.navn || '').trim();
      if (!navn) return { feil: true, stopp: true, tekst: '❌ Hørte ikke navnet på lokasjonen' };
      // Var nærhentingen for treg i stad, vent på den nå — et oppslag uten posisjon kan bomme med mil
      const naer = naerSvar || await (naerHenting || hentNaerLokaliteter(ctx.state.currentPosition, radius()));
      if (naer.posisjon) ctx.state.currentPosition = naer.posisjon;
      const lok = await finnLokalitet(navn, naer);
      if (!lok) {
        const hvor = naer.posisjon ? ` innen ${radiusTekst(naer.radius)}` : '';
        return { feil: true, stopp: true, tekst: `❌ Fant ingen lokasjon «${navn}»${hvor}` };
      }
      ctx.settLokalitet(lok.navn, lok.id);
      const unna = Number.isFinite(lok.avstand) ? ` (${Math.round(lok.avstand)} m unna)` : '';
      return { tekst: `📍 ${lok.navn}${unna}` };
    }
    if (k.type === 'art') {
      const sted = (ctx.state.currentPlaceName || '').trim();
      if (!sted) return { feil: true, stopp: true, tekst: '❌ Ingen lokasjon valgt — si «ny lokasjon …» først' };
      const art = await finnArt(k.art);
      if (!art) return ukjentArt(k.art);
      const antall = Number.isInteger(k.antall) && k.antall > 0 ? k.antall : 1;

      const { state, dom } = ctx;
      // Samme tilstand som et valg i artslista (species-search.js chooseItem)
      state.selectedSpecies = art;
      dom.input.value = art.taxonName;
      dom.input.classList.add('species-selected');
      if (dom.countUnknownCheckbox) dom.countUnknownCheckbox.checked = false;
      dom.countInput.value = String(antall);
      ctx.oppdaterSkjema();

      if (dom.activitySelect) {
        dom.activitySelect.disabled = false;
        if (k.aktivitet) {
          const opt = velgAktivitet(k.aktivitet, dom.activitySelect.options);
          dom.activitySelect.value = opt ? opt.value : '';
        } else {
          dom.activitySelect.value = '';
        }
      }
      const før = state.observations.length;
      ctx.registrer({ stille: true });
      if (state.observations.length === før) {
        return { feil: true, tekst: `❌ Klarte ikke å registrere ${art.taxonName}` };
      }
      endringer?.nye.push(state.observations[0]);
      const akt = dom.activitySelect?.selectedOptions?.[0];
      const aktTekst = akt && akt.value !== '' ? ` ${akt.textContent.trim().toLowerCase()}` : '';
      return { tekst: `✅ ${antall} ${art.taxonName}${aktTekst}` };
    }
    if (k.type === 'leggtil') {
      const sted = (ctx.state.currentPlaceName || '').trim();
      if (!sted) return { feil: true, stopp: true, tekst: '❌ Ingen lokasjon valgt — si «ny lokasjon …» først' };
      const art = await finnArt(k.art);
      if (!art) return ukjentArt(k.art);
      const antall = Number.isInteger(k.antall) && k.antall > 0 ? k.antall : 1;
      const treff = finnObsAaOke(ctx.state.observations, art.taxonName, sted, k.aktivitet);
      if (treff.tvetydig) {
        const liste = treff.tvetydig.map(a => a.toLowerCase()).join(', ');
        return { feil: true, tekst: `❓ Flere rader med ${art.taxonName} (${liste}). Si aktiviteten, f.eks. «legg til ${antall} ${art.taxonName} ${treff.tvetydig[0].toLowerCase()}»` };
      }
      if (treff.ingen) {
        // Ingen rad å øke: registrer som nytt funn, med aktiviteten som ble sagt
        const res = await utfor({ type: 'art', art: k.art, antall, aktivitet: k.aktivitet || null });
        return res.feil ? res : { tekst: `${res.tekst} (ny rad)` };
      }
      const obs = treff.obs;
      const fra = obs.count;
      obs.count = (Number.isInteger(fra) ? fra : 0) + antall;
      if (ctx.lagre() === false) {
        obs.count = fra;
        return { feil: true, tekst: '❌ Klarte ikke å lagre' };
      }
      endringer?.okt.push({ obs, fra });
      return { tekst: `➕ ${art.taxonName}: ${fra ?? '?'} → ${obs.count}` };
    }
    return { feil: true, tekst: `❌ Ukjent kommando` };
  }

  knapp.addEventListener('click', () => {
    if (opptatt) return;
    if (opptak && opptak.state === 'recording') {
      opptak.stop();
      return;
    }
    startOpptak();
  });
  settTilstand('klar');
}
