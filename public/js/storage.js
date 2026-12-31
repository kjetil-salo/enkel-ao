/**
 * Storage-modul for localStorage-håndtering
 */
import { hentAktivFellestur } from './fellestur-client.js';
import { lastSpeil, lagreSpeilOgSynk, hentTurMedobservatorer } from './fellestur-sync.js';
import { translateDedicatedSubspeciesToNynorsk } from './species-matcher.js';
import { engelskArtsnavn, lastEngelskeArtsnavn } from './engelske-artsnavn.js';
import { aktivInnhentetListe, lagreEndringerIInnhentetListe, lesInnhentetListe } from './arbeidsliste-lokal.js';
import { getLanguage, setLanguage, isNynorsk, t } from './i18n.js';
import { isOfflineMode } from './offline-db.js';

export { isNynorsk };

// Start hentingen tidlig, så engelske artsnavn er klare når listene tegnes.
if (getLanguage() === 'en') lastEngelskeArtsnavn();

const STORAGE_KEY = 'fugleobservasjoner_v1';
const MEDOBS_KEY = 'medobs_list_v1';
const AO_SIZE_KEY = 'ao_search_radius_v1';
const ACTIVITY_PILLS_KEY = 'activityPills_v1';
const SENT_KEY = 'sent_observations_v1';
const LOCATION_SORT_KEY = 'location_sort_mode_v1';
const AO_DIRECT_AUTO_CLEAR_KEY = 'ao_direct_auto_clear_v1';
export const LAST_KNOWN_POSITION_KEY = 'ao_last_known_position_v1';
const CURRENT_PLACE_KEY = 'current_place_v1';

/**
 * Teknisk beskrivelse av siste feilede saveObservations()-kall (f.eks.
 * "QuotaExceededError: ..."). Rent diagnostisk — vises i feilmeldingen i
 * edit.html slik at en feilmelding ikke feilaktig peker på full lagrings-
 * plass når den egentlige årsaken er noe annet (f.eks. et felt som ikke lar
 * seg JSON-serialisere).
 */
export let lastSaveError = null;

// Sendt-loggen husker hva som faktisk ble sendt, slik at arbeidslista trygt kan
// tømmes etterpå. Holdes bevisst kort — den er en kvittering, ikke et arkiv.
export const SENT_MAX_DAYS = 7;
export const SENT_MAX_OBS = 200;

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Last medobservatører fra localStorage.
 * Aktive medobservatører nullstilles automatisk neste dag.
 * @returns {Array} - Liste med medobservatører
 */
export function loadMedobs() {
  try {
    const raw = JSON.parse(window.localStorage.getItem(MEDOBS_KEY) || 'null');
    if (!raw) return [];

    // Gammelt format: array av strings
    if (Array.isArray(raw) && raw.length && typeof raw[0] === 'string') {
      return raw.slice(0, 10).map((n) => ({ name: n, active: false }));
    }

    // Nytt format: { date: 'YYYY-MM-DD', list: [...] }
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.list) {
      const list = Array.isArray(raw.list) ? raw.list : [];
      if (raw.date !== todayStr()) {
        // Ny dag — deaktiver alle
        return list.map((it) => ({ ...it, active: false }));
      }
      return list;
    }

    // Gammelt format: direkte array av objekter
    if (Array.isArray(raw)) {
      return raw.map((it) => ({ ...it, active: false }));
    }

    return [];
  } catch (e) {
    console.warn('Kunne ikke laste medobservatører', e);
    return [];
  }
}

function _writeMedobsLocal(list) {
  window.localStorage.setItem(MEDOBS_KEY, JSON.stringify({ date: todayStr(), list }));
}

/**
 * Lagre medobservatører til localStorage med dagens dato.
 * @param {Array} list - Liste med medobservatører
 */
export function saveMedobs(list) {
  try {
    _writeMedobsLocal(list);
    syncMedobsToServer(list);
  } catch (e) {
    console.warn('Kunne ikke lagre medobservatører', e);
  }
}

// Serverbackup av medobs-lista, nøklet på AO-brukernavn — se src/medobs_store.py
// og public/medobs.html sin egen (identiske) syncToServer(). De fleste bygger
// lista nettopp HER, via coobserver-picker.js i felt, ikke ved å besøke
// /medobs.html — uten denne synken ville backupen aldri truffet den brukeren
// som faktisk trenger den. Debounced og fire-and-forget: en mislykket backup
// skal aldri kunne forstyrre selve registreringen. I streng Offline-modus
// gjøres det bevisst ALDRI noe nettverkskall herfra (appens eget løfte, se
// offline-db.js) — lista lagres fortsatt lokalt, den blir bare liggende usynket
// til brukeren går ut av Offline-modus igjen.
//
// Lista merkes «usynket» (MEDOBS_USYNKET_KEY = brukernavnet) til serveren har
// bekreftet lagringen. Da vet refreshMedobsFromServer() at den lokale lista er
// nyere — en endring gjort offline/uten nett ble ellers overskrevet av serverens
// eldre liste neste gang medobs-vinduet ble åpnet (funnet 25.11.2026).
const MEDOBS_USYNKET_KEY = 'medobs_usynket_v1';
let _medobsSyncDebounce = null;
function syncMedobsToServer(list) {
  const username = (window.localStorage.getItem('ao_username') || '').trim();
  if (!username) return;
  try { window.localStorage.setItem(MEDOBS_USYNKET_KEY, username); } catch { /* ingen lagring */ }
  if (isOfflineMode()) return;
  clearTimeout(_medobsSyncDebounce);
  _medobsSyncDebounce = setTimeout(() => {
    _medobsSyncDebounce = null;
    fetch('/api/medobs-save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, list }),
    })
      .then((resp) => {
        // Bare når ingen nyere endring venter på tur — ellers er lista fortsatt usynket.
        if (resp.ok && _medobsSyncDebounce === null) {
          try { window.localStorage.removeItem(MEDOBS_USYNKET_KEY); } catch { /* ingen lagring */ }
        }
      })
      .catch(() => {});
  }, 800);
}

// Gjenoppretting fra server — den andre halvdelen av synken. Kjøres automatisk
// én gang når storage.js først lastes på en side (modulen er en singleton per
// sidelast, så dette treffer uansett hvilken av de tre medobs-brukerne — index.html
// sin modal, coobserver-picker.js, eller /medobs.html — som laster inn modulen først).
// KUN når localStorage er tom (fersk installasjon/ny enhet) OG et AO-brukernavn
// finnes — ellers ville dette vært en ekte multi-enhet-synk med konfliktrisiko,
// noe denne featuren bevisst IKKE er (se CLAUDE.md). Varsler ferdige lyttere via
// CustomEvent('medobs:restored') siden gjenopprettingen er asynkron og kan bli
// ferdig etter at en liste allerede er tegnet tom på skjermen.
let _medobsRestoreAttempted = false;
export function ensureMedobsRestored() {
  if (_medobsRestoreAttempted) return;
  _medobsRestoreAttempted = true;
  try {
    if (isOfflineMode()) return;
    if (window.localStorage.getItem(MEDOBS_KEY)) return;
    const username = (window.localStorage.getItem('ao_username') || '').trim();
    if (!username) return;
    fetch('/api/medobs-load', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username }),
    })
      .then((resp) => (resp.ok ? resp.json() : null))
      .then((data) => {
        const list = Array.isArray(data && data.list) ? data.list : [];
        if (list.length === 0) return;
        // Noen kan ha rukket å lagre noe lokalt mens kallet pågikk — ikke overskriv det.
        if (window.localStorage.getItem(MEDOBS_KEY)) return;
        // «Aktiv» gjenopprettes bevisst IKKE: det er dagens valg på DENNE enheten,
        // og serverens flagg kan være fra en tidligere dag (se refreshMedobsFromServer).
        _writeMedobsLocal(list.map((it) => ({ name: it.name || '', alias: it.alias || '', active: false })));
        document.dispatchEvent(new CustomEvent('medobs:restored'));
      })
      .catch(() => {});
  } catch (e) {
    console.warn('Kunne ikke gjenopprette medobservatører fra server', e);
  }
}

ensureMedobsRestored();

function _normalizeMedobsForCompare(list) {
  return JSON.stringify((list || []).map((it) => ({
    name: it.name || '', alias: it.alias || '',
  })));
}

/**
 * Hent nyeste medobs-liste fra server og bruk den LOKALT hvis den faktisk er
 * annerledes enn det som allerede ligger i localStorage. I motsetning til
 * ensureMedobsRestored() (kun fersk/tom installasjon) kjøres denne hver gang
 * noen eksplisitt ÅPNER medobs-modalen — svaret på «sjekker den serveren ved
 * åpning?» skal være ja, ikke bare ved reinstallering.
 *
 * Bevisst siste-skriver-vinner, ingen ekte konfliktløsning (se CLAUDE.md): et
 * annet nettbrett kan ha en nyere liste, og den vinner da over det som står
 * lokalt her. Lite praktisk risiko — det er navn på folk, lett å legge til på
 * nytt — og et bevisst enklere valg enn en full synk-protokoll.
 *
 * @returns {Promise<boolean>} true hvis lista faktisk ble oppdatert (kall-stedet
 *   bør da tegne den på nytt), false ved uendret/offline/feil/ikke innlogget.
 */
export async function refreshMedobsFromServer() {
  if (isOfflineMode()) return false;
  const username = (window.localStorage.getItem('ao_username') || '').trim();
  if (!username) return false;
  // Lokale endringer serveren ikke har bekreftet, er nyere: send dem i stedet for å hente.
  if (window.localStorage.getItem(MEDOBS_USYNKET_KEY) === username) {
    syncMedobsToServer(loadMedobs());
    return false;
  }
  try {
    const resp = await fetch('/api/medobs-load', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username }),
    });
    if (!resp.ok) return false;
    const data = await resp.json();
    const serverList = Array.isArray(data && data.list) ? data.list : [];
    if (serverList.length === 0) return false;

    // Serveren eier navn, alias og rekkefølge — ALDRI «aktiv». Flagget er dagens
    // valg på denne enheten: serveren beholder gårsdagens `active: true`, mens
    // loadMedobs() nullstiller det ved ny dag. Ble serverens flagg tatt inn her,
    // ble gårsdagens medobservatører aktive igjen hver gang modalen ble åpnet, og
    // et ferskt kryss kunne overskrives av en server-lagring som ennå ikke var
    // sendt (800 ms debounce). Lokalt flagg beholdes derfor per navn.
    const lokal = loadMedobs();
    const lokaltAktiv = new Set(lokal.filter((it) => it && it.active).map((it) => it.name));
    const normalizedServer = serverList.map((it) => ({
      name: it.name || '', alias: it.alias || '', active: lokaltAktiv.has(it.name || ''),
    }));
    if (_normalizeMedobsForCompare(normalizedServer) === _normalizeMedobsForCompare(lokal)) return false;

    _writeMedobsLocal(normalizedServer);
    return true;
  } catch (e) {
    console.warn('Kunne ikke hente medobservatører fra server', e);
    return false;
  }
}

/**
 * Legg medobservatører til på én observasjon uten å fjerne dem som står der.
 * Brukt av «Legg til på alle obs» i medobs-modalen. Tidligere overskrev knappen
 * hele lista, og mistet dermed både andre medobservatører og aliaset.
 * @param {Array} eksisterende - obs.coObservers (strenger eller {name, alias}, gjerne med '')
 * @param {Array} nye - strenger eller {name, alias}
 * @returns {Array} 10 plasser, tomme som ''
 */
export function leggTilMedobservatorer(eksisterende, nye) {
  const navnPaa = (it) => (it && typeof it === 'object' ? it.name : it) || '';
  const res = (Array.isArray(eksisterende) ? eksisterende : []).filter((it) => navnPaa(it));
  const har = new Set(res.map(navnPaa));
  (nye || []).forEach((it) => {
    const navn = navnPaa(it);
    if (navn && !har.has(navn) && res.length < 10) { res.push(it); har.add(navn); }
  });
  while (res.length < 10) res.push('');
  return res.slice(0, 10);
}

/**
 * Hent standard medobservatører for nye observasjoner
 * @returns {Array<string>} - Array med 10 medobservatør-navn (tomme strenger hvis ingen)
 */
export function defaultCoObservers() {
  const l = loadMedobs();
  // Alias (unikt hos AO) sendes med når det finnes, ellers bare navnet — se
  // ao-observer-autocomplete.js for hvor aliaset kommer fra.
  const active = (l || [])
    .filter((it) => it && it.name && it.active)
    .map((it) => (it.alias ? { name: it.name, alias: it.alias } : it.name));

  // Aktiv fellestur: gruppa krediteres automatisk på hver nye observasjon,
  // uten at man må huke dem av som medobs hver gang. Lokale aktive medobs
  // (huket av manuelt) går foran, innenfor samme 10-plasser-tak.
  if (hentAktivFellestur()) {
    const turMedobs = hentTurMedobservatorer();
    const activeNames = active.map((it) => (it && typeof it === 'object' ? it.name : it));
    (turMedobs || []).forEach((navn) => {
      if (navn && !activeNames.includes(navn)) { active.push(navn); activeNames.push(navn); }
    });
  }

  const res = Array(10).fill('');
  for (let i = 0; i < Math.min(10, active.length); i++) {
    res[i] = active[i];
  }
  return res;
}

/**
 * Lagre observasjoner til localStorage
 * @param {Array} observations - Liste med observasjoner
 * @returns {boolean} true hvis lagringen faktisk lyktes. En full localStorage
 *   (f.eks. store bilder på iOS Safari, som har lavere kvote) kaster ved
 *   setItem — det skjedde tidligere helt stille, og et nettopp lagt til
 *   bilde kunne forsvinne uten at brukeren fikk vite det.
 */
export function saveObservations(observations) {
  const innhentet = aktivInnhentetListe();
  if (!innhentet && hentAktivFellestur()) return lagreSpeilOgSynk(observations);

  if (!window.localStorage) return false;

  try {
    if (innhentet) {
      lagreEndringerIInnhentetListe(observations);
    } else {
      const payload = { version: 1, observations };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    }
    lastSaveError = null;
    return true;
  } catch (e) {
    lastSaveError = `${e.name || 'Feil'}: ${e.message || e}`;
    console.warn('Kunne ikke lagre til localStorage', e);
    return false;
  }
}

export function lesPrivatArbeidsliste() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw === null) return [];
  try {
    const payload = JSON.parse(raw);
    if (Array.isArray(payload?.observations)) return payload.observations;
  } catch {
    // Behold uleselig innhold i lagringen.
  }
  throw new Error('Den lokale lista kan ikke leses. Lokale data er beholdt.');
}

export function lesArbeidslisteForOverforing() {
  if (aktivInnhentetListe()) {
    const liste = lesInnhentetListe();
    if (!liste) throw new Error('Finner ikke den lokalt lagrede kopien.');
    return liste.observations;
  }
  return lesPrivatArbeidsliste();
}

/**
 * Last observasjoner fra localStorage
 * @returns {Array} - Liste med observasjoner
 */
export function loadObservations() {
  if (!aktivInnhentetListe() && hentAktivFellestur()) return lastSpeil();

  if (!window.localStorage) return [];

  try {
    return lesArbeidslisteForOverforing();
  } catch (e) {
    console.warn('Kunne ikke lese fra localStorage', e);
    return [];
  }
}

/**
 * Fjern for gamle og for mange poster fra sendt-loggen.
 * Nyeste sending først i lista.
 * @param {Array} batches - Sendinger, nyeste først
 * @returns {Array} - Beskåret liste
 */
function pruneSentBatches(batches) {
  const grense = Date.now() - SENT_MAX_DAYS * 86400000;
  const ferske = batches.filter((b) => {
    const t = Date.parse(b && b.ts);
    return !isNaN(t) && t >= grense;
  });

  // Behold nyeste sendinger til vi når obs-taket
  const beholdt = [];
  let antall = 0;
  for (const b of ferske) {
    const n = Array.isArray(b.obs) ? b.obs.length : 0;
    if (beholdt.length && antall + n > SENT_MAX_OBS) break;
    beholdt.push(b);
    antall += n;
  }
  return beholdt;
}

/**
 * Legg en fullført sending til i sendt-loggen.
 * Kalles ved vellykket publisering — før arbeidslista eventuelt tømmes.
 * @param {Array} observations - Observasjonene som ble sendt
 */
export function appendSentBatch(observations) {
  if (!window.localStorage || !Array.isArray(observations) || !observations.length) return;

  try {
    const batches = loadSentBatches();
    batches.unshift({
      ts: new Date().toISOString(),
      obs: JSON.parse(JSON.stringify(observations)),
    });
    window.localStorage.setItem(SENT_KEY, JSON.stringify({
      version: 1,
      batches: pruneSentBatches(batches),
    }));
  } catch (e) {
    // Full localStorage skal aldri velte appen — sendingen er allerede fullført
    console.warn('Kunne ikke lagre sendt-logg', e);
  }
}

/**
 * Hent sendt-loggen, nyeste sending først. Gamle poster filtreres bort.
 * @returns {Array<{ts: string, obs: Array}>}
 */
export function loadSentBatches() {
  if (!window.localStorage) return [];

  try {
    const raw = window.localStorage.getItem(SENT_KEY);
    if (!raw) return [];

    const payload = JSON.parse(raw);
    if (!payload || !Array.isArray(payload.batches)) return [];

    return pruneSentBatches(payload.batches.filter((b) => b && Array.isArray(b.obs)));
  } catch (e) {
    console.warn('Kunne ikke lese sendt-logg', e);
    return [];
  }
}

/**
 * Lagre søkeradius til localStorage
 * @param {number} radius - Radius i meter
 */
export function saveAoSearchRadius(radius) {
  if (!window.localStorage) return;

  try {
    window.localStorage.setItem(AO_SIZE_KEY, String(radius));
  } catch (e) {
    console.warn('Kunne ikke lagre søkeradius', e);
  }
}

/**
 * Last søkeradius fra localStorage
 * @returns {number} - Radius i meter (default 1000)
 */
export function loadAoSearchRadius() {
  if (!window.localStorage) return 1000;

  try {
    const raw = window.localStorage.getItem(AO_SIZE_KEY);
    if (!raw) return 1000;

    const radius = parseFloat(raw);
    if (isNaN(radius) || radius < 500 || radius > 3000) return 1000;

    return radius;
  } catch (e) {
    console.warn('Kunne ikke lese søkeradius', e);
    return 1000;
  }
}

/**
 * Lagre valgt sorteringsmodus for lokasjonsforslag
 * @param {string} mode - 'standard' eller 'avstand'
 */
export function saveLocationSortMode(mode) {
  if (!window.localStorage) return;

  try {
    window.localStorage.setItem(LOCATION_SORT_KEY, mode);
  } catch (e) {
    console.warn('Kunne ikke lagre sorteringsmodus', e);
  }
}

/**
 * Last valgt sorteringsmodus for lokasjonsforslag
 * @returns {string} - 'standard' eller 'avstand' (default 'standard')
 */
export function loadLocationSortMode() {
  if (!window.localStorage) return 'standard';

  try {
    const raw = window.localStorage.getItem(LOCATION_SORT_KEY);
    return raw === 'avstand' ? 'avstand' : 'standard';
  } catch (e) {
    return 'standard';
  }
}

/**
 * Lagre om lista skal tømmes automatisk (uten spørsmål) ved vellykket
 * direktepublisering til AO.
 * @param {boolean} value
 */
export function saveAoDirectAutoClear(value) {
  if (!window.localStorage) return;

  try {
    window.localStorage.setItem(AO_DIRECT_AUTO_CLEAR_KEY, value ? '1' : '0');
  } catch (e) {
    console.warn('Kunne ikke lagre auto-tøm-valg', e);
  }
}

/**
 * Last om lista skal tømmes automatisk ved vellykket direktepublisering.
 * Default av — brukeren må aktivt slå det på.
 * @returns {boolean}
 */
export function loadAoDirectAutoClear() {
  if (!window.localStorage) return false;

  try {
    return window.localStorage.getItem(AO_DIRECT_AUTO_CLEAR_KEY) === '1';
  } catch (e) {
    return false;
  }
}

/**
 * Lagre om «ca»-avkrysningsboksen (legger «Estimert antal» i kommentarfeltet)
 * skal vises i hovedskjemaet. Av som standard, bak samme type innstillingsbryter
 * som «ukjent antall» — holder skjemaet enkelt for de fleste brukerne.
 * @param {boolean} value
 */
export function saveAllowEstimatedCount(value) {
  if (!window.localStorage) return;

  try {
    window.localStorage.setItem('allow_estimated_count_v1', value ? '1' : '0');
  } catch (e) {
    console.warn('Kunne ikke lagre estimert-antall-valg', e);
  }
}

/**
 * Last om «ca»-avkrysningsboksen skal vises i hovedskjemaet.
 * @returns {boolean}
 */
export function loadAllowEstimatedCount() {
  if (!window.localStorage) return false;

  try {
    return window.localStorage.getItem('allow_estimated_count_v1') === '1';
  } catch (e) {
    return false;
  }
}

/**
 * Lagre om antall-feltet kan stå tomt ved registrering (sticky «ukjent
 * antall»-avkrysning i hovedskjemaet). Av som standard — moderatorer har
 * historisk klaget på antallsløse funn, se docs/ukjent-antall-og-uoppgitt-aktivitet.md.
 * @param {boolean} value
 */
export function saveAllowUnknownCount(value) {
  if (!window.localStorage) return;

  try {
    window.localStorage.setItem('allow_unknown_count_v1', value ? '1' : '0');
  } catch (e) {
    console.warn('Kunne ikke lagre ukjent-antall-valg', e);
  }
}

/**
 * Lagre om klokkeslettet ved feltregistrering skal rundes til nærmeste
 * 5 minutter. Av som standard.
 * @param {boolean} value
 */
export function saveRoundTime5(value) {
  try {
    window.localStorage.setItem('round_time_5min_v1', value ? '1' : '0');
  } catch (e) {
    console.warn('Kunne ikke lagre avrundingsvalg', e);
  }
}

/**
 * Last om klokkeslettet ved feltregistrering skal rundes til nærmeste 5 minutter.
 * @returns {boolean}
 */
export function loadRoundTime5() {
  try {
    return window.localStorage.getItem('round_time_5min_v1') === '1';
  } catch (e) {
    return false;
  }
}

/**
 * Lagre om appen skal spørre «Bekreft / Avbryt» før funn sendes til AO.
 * Av som standard. Vern mot å trykke Send ved et uhell.
 * @param {boolean} value
 */
export function saveBekreftSending(value) {
  try {
    window.localStorage.setItem('bekreft_sending_v1', value ? '1' : '0');
  } catch (e) {
    console.warn('Kunne ikke lagre valget om bekreftelse før sending', e);
  }
}

/** @returns {boolean} true hvis appen skal spørre før funn sendes til AO */
export function loadBekreftSending() {
  try {
    return window.localStorage.getItem('bekreft_sending_v1') === '1';
  } catch (e) {
    return false;
  }
}

/**
 * Last om antall-feltet kan stå tomt ved registrering.
 * @returns {boolean}
 */
export function loadAllowUnknownCount() {
  if (!window.localStorage) return false;

  try {
    return window.localStorage.getItem('allow_unknown_count_v1') === '1';
  } catch (e) {
    return false;
  }
}

/**
 * Lagre valgt appspråk ('nb'/'nn'). Tynn re-eksport av i18n.js sin
 * setLanguage() - all språklagring skjer der nå, se
 * docs/i18n-arkitektur-analyse.md. Beholdt her under samme navn som
 * speciesDisplayName()/activityDisplayName() allerede importeres fra, og
 * fordi eksisterende kallsteder (species-search.js) fortsatt bruker den
 * boolske varianten for det smale art-spesifikke valget.
 * @param {'nb'|'nn'|boolean} lang
 */
export function saveLanguage(lang) {
  setLanguage(lang === true || lang === '1' ? 'nn' : lang === false || lang === '0' ? 'nb' : lang);
}

/**
 * Last valgt appspråk ('nb'/'nn'). Tynn re-eksport av i18n.js sin
 * getLanguage().
 * @returns {'nb'|'nn'}
 */
export function loadLanguage() {
  return getLanguage();
}

/**
 * Lagre om nynorske artsnavn skal brukes som visningsnavn i artssøket (kun
 * offline-lista, se docs/ for kildeanalyse). Rent visuelt - endrer ALDRI
 * hvilket navn som faktisk lagres/sendes til AO ved publisering (det er
 * alltid bokmål, jf. observations.js sin CSV-eksport og speciesDisplayName()
 * under, som holder disse to bevisst atskilt).
 *
 * Delegerer til samme språkvalg som resten av appen (setLanguage()) - et
 * eget, atskilt flagg for "nynorske artsnavn" ga tidligere en app som kunne
 * stå i bokmål med nynorske artsnavn, en kombinasjon ingen UI-tekst noensinne
 * tilbød å velge og som derfor bare var en kilde til forvirring.
 * @param {boolean} value
 */
export function saveNynorskArtsnavn(value) {
  setLanguage(value ? 'nn' : 'nb');
}

/**
 * Last om nynorske artsnavn skal brukes som visningsnavn i artssøket. Default av.
 * @returns {boolean}
 */
export function loadNynorskArtsnavn() {
  return isNynorsk();
}

/**
 * Navnet som skal VISES til brukeren for en art - nynorsk hvis innstillingen
 * er på og arten har et (fra offline-lista), ellers bokmål. Brukes overalt
 * arten vises i grensesnittet (søkeresultater, ③-lista, registrerings-toast).
 *
 * Helt bevisst ALDRI brukt for selve lagringen/publiseringen: `species.taxonName`
 * er og skal forbli det eneste feltet som sendes til AO (se observations.js
 * sin CSV-eksport, som leser taxonName direkte - ikke denne funksjonen).
 * Uten dette skillet ville registrering av f.eks. "fiskemåse" (nynorsk) blitt
 * sendt til AO som teksten "fiskemåse", som AO mest sannsynlig ikke kjenner
 * igjen (AO matcher navn på tekst, se kråke/svartkråke-unntaket i
 * observations.js).
 * @param {{taxonName?: string, nynorsk?: string}} species
 * @returns {string}
 */
export function speciesDisplayName(species, userLanguage = undefined) {
  if (!species) return '';
  if ((userLanguage || getLanguage()) === 'en') {
    const engelsk = species.nameEng
      || engelskArtsnavn(species.taxonName || species.nameNob || species.norwegian);
    if (engelsk) return engelsk;
  }
  let useNynorsk;
  if (userLanguage !== undefined && userLanguage !== null && userLanguage !== '') {
    if (typeof userLanguage === 'boolean') {
      useNynorsk = userLanguage;
    } else {
      const norm = String(userLanguage).trim().toLowerCase();
      useNynorsk = norm === 'nn' || norm === 'nno' || norm === 'nynorsk';
    }
  } else {
    useNynorsk = loadNynorskArtsnavn();
  }

  if (useNynorsk) {
    const nno = species.nameNno || species.nynorsk;
    if (nno) return nno;
    const nob = species.taxonName || species.nameNob || species.norwegian || '';
    if (nob) {
      const trans = translateDedicatedSubspeciesToNynorsk(nob);
      if (trans && trans.toLowerCase() !== nob.toLowerCase()) {
        return trans;
      }
    }
  }
  return species.taxonName || species.nameNob || species.norwegian || '';
}

/**
 * Visningsnavn når vi bare har navnestrengen fra AO. Bokmål og nynorsk vises
 * uendret, som før; på engelsk slås navnet opp.
 * @param {string} taxonName
 * @returns {string}
 */
export function artsnavnFraAo(taxonName) {
  return getLanguage() === 'en' ? speciesDisplayName({ taxonName }) : (taxonName || '');
}

/**
 * Vent på engelske artsnavn før en liste tegnes. Gjør ingenting på norsk, og
 * venter høyst tre sekunder så dårlig dekning aldri holder igjen siden.
 */
export function ventPaaArtsnavn() {
  if (getLanguage() !== 'en') return Promise.resolve();
  return Promise.race([lastEngelskeArtsnavn(), new Promise((r) => setTimeout(r, 3000))]);
}

/**
 * Nynorsk-oversettelse av AO-aktivitetskodene fra public/data/activities.json.
 * Nøkkel er det kanoniske bokmål-navnet AO selv bruker, verdi er
 * nynorsk-visningsnavnet - samme retning som speciesDisplayName() over.
 */
export const ACTIVITY_NYNORSK_MAP = {
  // «Ikke oppgitt» finnes ikke i activities.json (egen i18n-nøkkel der det
  // vises som <option>), men trengs her for at hurtigpillen skal oversettes
  // riktig til nynorsk - se docs/ukjent-antall-og-uoppgitt-aktivitet.md.
  'Ikke oppgitt': 'Ikkje oppgjeve',
  'Stasjonær': 'Stasjonær',
  'Rastende': 'Rastande',
  'Overflygende': 'Overflygande',
  'Næringssøkende': 'Næringssøkjande',
  'Ved fôring': 'Ved fôring',
  'Trekkende': 'Trekkjande',
  'Sang/spill, ikke hekking': 'Song/spel, ikkje hekking',
  'Lokkelyd, øvrige lyder': 'Lokkelyd, andre lydar',
  'Revir, ikke hekking': 'Revir, ikkje hekking',
  'Trekkende mot N': 'Trekkjande mot N',
  'Trekkende mot NØ': 'Trekkjande mot NA',
  'Trekkende mot Ø': 'Trekkjande mot A',
  'Trekkende mot SØ': 'Trekkjande mot SA',
  'Trekkende mot S': 'Trekkjande mot S',
  'Trekkende mot SV': 'Trekkjande mot SV',
  'Trekkende mot V': 'Trekkjande mot V',
  'Trekkende mot NV': 'Trekkjande mot NV',
  'Permanent revir': 'Permanent revir',
  'Sang/spill i hekketid og passende hekkebiotop': 'Song/spel i hekketid og passande hekkebiotop',
  'Observasjon i hekketid, passende biotop': 'Observasjon i hekketid, passande biotop',
  'Par i passende hekkebiotop': 'Par i passande hekkebiotop',
  'Paring/kurtise på mulig hekkeplass': 'Paring/kurtise på mogleg hekkeplass',
  'Reirbygging': 'Reirbygging',
  'Reirbesøk?': 'Reirbesøk?',
  'Besøker bebodd reir': 'Besøkjer bebodd reir',
  'Reir i bruk': 'Reir i bruk',
  'Rugende': 'Rugande',
  'Rugeflekker': 'Rugeflekkar',
  'Reir med egg eller unger': 'Reir med egg eller ungar',
  'Reir, unger hørt': 'Reir, ungar høyrt',
  'Mat til unger': 'Mat til ungar',
  'Bar ekskrementpose': 'Bar ekskrementpose',
  'Unger utenfor reir, ikke utvokste': 'Ungar utanfor reir, ikkje utvaksne',
  'Eggeskall': 'Eggeskall',
  'Brukt reir': 'Brukt reir',
  'Engstelig adferd, indikasjon på hekking': 'Engsteleg åtferd, indikasjon på hekking',
  'Avledningsmanøver': 'Avleiingsmanøver',
  'Mislykket hekking': 'Mislykka hekking',
  'Ringmerket': 'Ringmerkt',
  'Individmerket (kontroll)': 'Individmerkt (kontroll)',
  'Trekkforsøk': 'Trekkforsøk',
  'Syk': 'Sjuk',
  'Død - kollisjon med kraftledning': 'Daud - kollisjon med kraftleidning',
  'Død - kollisjon med vindturbin': 'Daud - kollisjon med vindturbin',
  'Død - kollisjon med vindu': 'Daud - kollisjon med vindauge',
  'Død - kollisjon med fyr': 'Daud - kollisjon med fyr',
  'Død - kollisjon med fly': 'Daud - kollisjon med fly',
  'Død - kollisjon med gjerde': 'Daud - kollisjon med gjerde',
  'Drept av elektrokusjon (strømslag)': 'Drepen av elektrokusjon (straumslag)',
  'Drept av olje': 'Drepen av olje',
  'Trafikkdrept': 'Trafikkdrepen',
  'Garndød': 'Garndaud',
  'Skadet av fiskeredskap': 'Skadd av fiskereiskap',
  'Drept av predator': 'Drepen av predator',
  'Død av sykdom/sult': 'Daud av sjukdom/sult',
  'Skutt/avlivet': 'Skoten/avliva',
  'Død - ukjent dødsårsak': 'Daud - ukjend dødsårsak',
  'Ferske spor': 'Ferske spor',
  'Eldre spor': 'Eldre spor',
  'Fersk møkk': 'Fersk møkk',
  'Eldre møkk': 'Eldre møkk',
  // Eldre aliaser og hurtigknapper som ikke følger activities.json 1:1.
  'Stationær': 'Stasjonær',
  'Overflyvende': 'Overflygande',
  'Syngende': 'Syngjande',
  'Spill/sang': 'Spel/song',
  'Sang/spill': 'Song/spel',
  'Reir med unger eller hørt unger': 'Reir med ungar eller høyrt ungar',
};

const ACTIVITY_BOKMAL_MAP = (() => {
  const rev = {};
  for (const [nb, nn] of Object.entries(ACTIVITY_NYNORSK_MAP)) {
    if (!rev[nn]) rev[nn] = nb;
  }
  // Noen nynorsk-verdier er identiske med flere bokmål-nøkler (f.eks.
  // 'Stasjonær' for både 'Stasjonær' og 'Stationær') - sikre at identitet
  // slår alias, og at Ø/NØ/SØ-retningene mapper til hovedformen.
  rev['Stasjonær'] = 'Stasjonær';
  rev['Overflygande'] = 'Overflygende';
  rev['Trekkjande mot Ø'] = 'Trekkende mot Ø';
  rev['Trekkjande mot NØ'] = 'Trekkende mot NØ';
  rev['Trekkjande mot SØ'] = 'Trekkende mot SØ';
  return rev;
})();

// Visningsetiketter for aktivitetene i activities.json og eldre hurtigvalg.
const ACTIVITY_ENGLISH_MAP = {
  'Stasjonær': 'Stationary',
  'Rastende': 'Resting',
  'Overflygende': 'Flying over',
  'Næringssøkende': 'Foraging',
  'Ved fôring': 'At a feeding site',
  'Trekkende': 'Migrating',
  'Sang/spill, ikke hekking': 'Singing or displaying outside breeding',
  'Lokkelyd, øvrige lyder': 'Contact or other calls',
  'Revir, ikke hekking': 'Territorial outside breeding',
  'Trekkende mot N': 'Migrating N',
  'Trekkende mot NØ': 'Migrating NE',
  'Trekkende mot Ø': 'Migrating E',
  'Trekkende mot SØ': 'Migrating SE',
  'Trekkende mot S': 'Migrating S',
  'Trekkende mot SV': 'Migrating SW',
  'Trekkende mot V': 'Migrating W',
  'Trekkende mot NV': 'Migrating NW',
  'Permanent revir': 'Permanent territory',
  'Sang/spill i hekketid og passende hekkebiotop': 'Singing or displaying in suitable breeding habitat',
  'Observasjon i hekketid, passende biotop': 'Seen in suitable habitat in the breeding season',
  'Par i passende hekkebiotop': 'Pair in suitable breeding habitat',
  'Paring/kurtise på mulig hekkeplass': 'Mating or courtship at a possible breeding site',
  'Reirbygging': 'Nest building',
  'Reirbesøk?': 'Possible nest visit',
  'Besøker bebodd reir': 'Visiting an occupied nest',
  'Reir i bruk': 'Nest in use',
  'Rugende': 'Incubating',
  'Rugeflekker': 'Brood patch',
  'Reir med egg eller unger': 'Nest with eggs or young',
  'Reir, unger hørt': 'Young heard in nest',
  'Mat til unger': 'Carrying food for young',
  'Bar ekskrementpose': 'Carrying a faecal sac',
  'Unger utenfor reir, ikke utvokste': 'Dependent young outside the nest',
  'Eggeskall': 'Eggshells',
  'Brukt reir': 'Used nest',
  'Engstelig adferd, indikasjon på hekking': 'Alarm behaviour indicating breeding',
  'Avledningsmanøver': 'Distraction display',
  'Mislykket hekking': 'Failed breeding',
  'Ringmerket': 'Ringed',
  'Individmerket (kontroll)': 'Marked individual (resighting)',
  'Trekkforsøk': 'Attempted migration',
  'Syk': 'Sick',
  'Død - kollisjon med kraftledning': 'Dead – power line collision',
  'Død - kollisjon med vindturbin': 'Dead – wind turbine collision',
  'Død - kollisjon med vindu': 'Dead – window collision',
  'Død - kollisjon med fyr': 'Dead – lighthouse collision',
  'Død - kollisjon med fly': 'Dead – aircraft collision',
  'Død - kollisjon med gjerde': 'Dead – fence collision',
  'Drept av elektrokusjon (strømslag)': 'Electrocuted',
  'Drept av olje': 'Killed by oil',
  'Trafikkdrept': 'Roadkill',
  'Garndød': 'Died in a fishing net',
  'Skadet av fiskeredskap': 'Injured by fishing gear',
  'Drept av predator': 'Killed by a predator',
  'Død av sykdom/sult': 'Died of disease or starvation',
  'Skutt/avlivet': 'Shot or euthanised',
  'Død - ukjent dødsårsak': 'Dead – cause unknown',
  'Ferske spor': 'Fresh tracks',
  'Eldre spor': 'Older tracks',
  'Fersk møkk': 'Fresh droppings',
  'Eldre møkk': 'Older droppings',
  'Sang/spill': 'Singing or displaying',
};

/**
 * Visningsnavn for en AO-aktivitetskode, etter aktivt språk (eller
 * `userLanguage` hvis gitt - samme mønster som speciesDisplayName()).
 * Aktiviteter uten oversettelse vises med det kanoniske AO-navnet.
 * @param {string} label
 * @param {string} [userLanguage]
 * @returns {string}
 */
export function activityDisplayName(label, userLanguage) {
  if (!label) return '';
  const lang = userLanguage !== undefined ? userLanguage : getLanguage();
  if (lang === 'nn') {
    const trimmed = label.trim();
    return ACTIVITY_NYNORSK_MAP[label] || ACTIVITY_NYNORSK_MAP[trimmed] || label;
  }
  const canonical = activityBokmalName(label);
  return lang === 'en' ? (ACTIVITY_ENGLISH_MAP[canonical] || canonical) : canonical;
}

/**
 * Konverterer et eventuelt nynorsk aktivitetsnavn tilbake til det kanoniske
 * bokmål-navnet AO forventer. Brukes når en <option> sin viste tekst er
 * oversatt, men verdien som lagres/sendes må være AO-formen - se
 * activityDisplayName() over for motsatt retning.
 * @param {string} label
 * @returns {string}
 */
export function activityBokmalName(label) {
  if (!label) return '';
  const trimmed = label.trim();
  return ACTIVITY_BOKMAL_MAP[label] || ACTIVITY_BOKMAL_MAP[trimmed] || label;
}

const ALDER_KJONN_NOKLER = {
  Pulli: 'index.common.age_chick', Hann: 'index.common.gender_hann', Hunn: 'index.common.gender_hunn',
  Hunnfarget: 'index.common.gender_hunnfarget', 'I par': 'index.common.gender_pair',
};

// Bare visningen oversettes. Verdien som lagres og sendes til AO, er alltid bokmål.
export function alderKjonnDisplayName(verdi) {
  return ALDER_KJONN_NOKLER[verdi] ? t(ALDER_KJONN_NOKLER[verdi]) : (verdi || '');
}

// Bruk AO-navnet fra skjemaet. Eldre skjemaer kan ha bare norsk option-tekst.
export function activityOptionName(option) {
  if (!option || option.value === '') return '';
  return option.dataset?.aoLabel ?? activityBokmalName(option.textContent?.trim());
}

/**
 * Kuraterte forkortelses-forslag for standard-aktivitetene, nøklet på value.
 * Brukes av «Foreslå forkortelser»-knappen i innstillinger. Maks 5 tegn.
 */
export const ACTIVITY_SHORT_SUGGESTIONS = {
  '': 'Ingen',   // Ikke oppgitt
  '23': 'Stasj', // Stasjonær
  '22': 'Rast',  // Rastende
  '24': 'Overf', // Overflygende
  '25': 'Nær',   // Næringssøkende
  '32': 'Trekk', // Trekkende
  '52': 'Sang'   // Sang/spill
};

/**
 * Lagre konfigurasjon av aktivitetspills
 * @param {Array<{label: string, value: string, short?: string}>} pills - Array av pill-objekter.
 *   `short` er valgfritt kortnavn (maks 5 tegn) som vises på hurtigknappen i stedet for fullt navn.
 */
export function saveActivityPills(pills) {
  try {
    const config = {
      version: 1,
      pills: pills.slice(0, 8).map(p => {
        const pill = { label: p.label, value: p.value };
        const short = (p.short || '').trim().slice(0, 5);
        if (short) pill.short = short; // tomt kortnavn utelates → vis fullt navn
        return pill;
      })
    };
    localStorage.setItem(ACTIVITY_PILLS_KEY, JSON.stringify(config));
  } catch (e) {
    console.warn('Kunne ikke lagre aktivitetspills', e);
  }
}

/**
 * Last konfigurasjon av aktivitetspills
 * @returns {Array<{label: string, value: string, short?: string}>}
 */
export function loadActivityPills() {
  try {
    const raw = localStorage.getItem(ACTIVITY_PILLS_KEY);
    if (raw) {
      const config = JSON.parse(raw);
      if (config.version === 1 && Array.isArray(config.pills)) {
        return config.pills.slice(0, 8);
      }
    }
  } catch (e) {
    console.warn('Kunne ikke laste aktivitetspills', e);
  }

  // Migrer fra gammelt system
  return migrateFromOldPillCount();
}

/**
 * Migrer fra gammelt activityPillCount til nytt system
 * @returns {Array<{label: string, value: string}>}
 */
function migrateFromOldPillCount() {
  const oldCount = localStorage.getItem('activityPillCount');

  // Standard pills (matching observation-commit.js hardkoded array)
  const defaultPills = [
    { label: 'Stasjonær', value: '23' },
    { label: 'Rastende', value: '22' },
    { label: 'Overflygende', value: '24' },
    { label: 'Næringssøkende', value: '25' },
    { label: 'Trekkende', value: '32' },
    { label: 'Sang/spill', value: '52' }
  ];

  if (oldCount) {
    const count = parseInt(oldCount, 10);
    if (count >= 1 && count <= 6) {
      return defaultPills.slice(0, count);
    }
  }

  // Default for helt nye brukere: 4 første
  return defaultPills.slice(0, 4);
}

/**
 * Lagre siste kjente brukerposisjon til localStorage.
 * Lagrer kun gyldige posisjoner som ikke er merket som fallback.
 * @param {Object} pos - { lat, lon, accuracy }
 * @returns {boolean}
 */
export function saveLastKnownPosition(pos) {
  if (!pos || typeof pos !== 'object') return false;
  if (pos.isFallback) return false;
  const lat = Number(pos.lat);
  const lon = Number(pos.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;

  try {
    const payload = {
      lat,
      lon,
      accuracy: typeof pos.accuracy === 'number' && Number.isFinite(pos.accuracy) ? pos.accuracy : null,
      timestamp: Date.now(),
    };
    window.localStorage.setItem(LAST_KNOWN_POSITION_KEY, JSON.stringify(payload));
    return true;
  } catch (e) {
    console.warn('Kunne ikke lagre siste kjente posisjon til localStorage', e);
    return false;
  }
}

/**
 * Hent siste kjente brukerposisjon fra localStorage.
 * Returnerer null dersom ingen gyldig posisjon er lagret.
 * @returns {{lat: number, lon: number, accuracy: number|null, timestamp: number|null}|null}
 */
export function loadLastKnownPosition() {
  if (typeof window === 'undefined' || !window.localStorage) return null;

  try {
    const raw = window.localStorage.getItem(LAST_KNOWN_POSITION_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const lat = Number(parsed.lat);
        const lon = Number(parsed.lon);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          return {
            lat,
            lon,
            accuracy: typeof parsed.accuracy === 'number' && Number.isFinite(parsed.accuracy) ? parsed.accuracy : null,
            timestamp: parsed.timestamp || null,
          };
        }
      }
    }
  } catch (e) {
    console.warn('Kunne ikke lese siste kjente posisjon fra localStorage', e);
  }

  // Backup-sjekk fra mapData dersom nøkkelen ikke finnes ennå
  try {
    const rawMapData = window.localStorage.getItem('mapData');
    if (rawMapData) {
      const md = JSON.parse(rawMapData);
      if (md && md.userPosition && !md.userPosition.isFallback) {
        const lat = Number(md.userPosition.lat);
        const lon = Number(md.userPosition.lon);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          return {
            lat,
            lon,
            accuracy: typeof md.userPosition.accuracy === 'number' ? md.userPosition.accuracy : null,
            timestamp: null,
          };
        }
      }
    }
  } catch (_) {}

  return null;
}

// Hvor lenge en lagret "gjeldende lokasjon" regnes som fersk (se
// saveCurrentPlace/loadCurrentPlace). Lang nok til å dekke en vanlig økt i
// felt med et par refresher innimellom, kort nok til at en lokasjon fra en
// tidligere feltdag ikke dukker opp uoppfordret neste gang appen åpnes.
export const CURRENT_PLACE_TTL = 6 * 60 * 60 * 1000; // 6 timer

/**
 * Lagre hvilken lokasjon brukeren har valgt akkurat nå, uavhengig av om det
 * allerede ligger en observasjon på den i arbeidslista.
 *
 * Uten dette finnes `currentPlaceName`/`currentPlaceId` i main.js kun i
 * minnet — en reload (vanlig på Mac, uten GPS, der lokasjon ofte må velges
 * manuelt) mistet da valget helt frem til brukeren hadde lagt til minst én
 * observasjon, siden den gamle gjenopprettingen bare leste placeName/placeId
 * fra SISTE lagrede observasjon.
 * @param {string} placeName
 * @param {string|number|null} placeId
 * @param {{lat: number, lon: number}|null} [posisjon]
 * @returns {boolean}
 */
export function saveCurrentPlace(placeName, placeId = null, posisjon = null) {
  const name = typeof placeName === 'string' ? placeName.trim() : '';
  if (!name) return false;

  try {
    const payload = { placeName: name, placeId: placeId ?? null, timestamp: Date.now() };
    // Posisjonen lar kartet åpne seg på lokaliteten. Uten den (manuelt navn,
    // ukjent posisjon) åpner kartet på GPS som før.
    if (posisjon && Number.isFinite(posisjon.lat) && Number.isFinite(posisjon.lon)) {
      payload.lat = posisjon.lat;
      payload.lon = posisjon.lon;
    }
    window.localStorage.setItem(CURRENT_PLACE_KEY, JSON.stringify(payload));
    return true;
  } catch (e) {
    console.warn('Kunne ikke lagre gjeldende lokasjon til localStorage', e);
    return false;
  }
}

/**
 * Fjern lagret "gjeldende lokasjon" (brukeren har tømt/byttet bort den aktivt).
 */
export function clearCurrentPlace() {
  try {
    window.localStorage.removeItem(CURRENT_PLACE_KEY);
  } catch (_) {}
}

/**
 * Hent sist lagrede "gjeldende lokasjon", eller null hvis ingen finnes eller
 * den er eldre enn CURRENT_PLACE_TTL.
 * @returns {{placeName: string, placeId: string|number|null, posisjon?: {lat: number, lon: number}}|null}
 */
export function loadCurrentPlace() {
  if (typeof window === 'undefined' || !window.localStorage) return null;

  try {
    const raw = window.localStorage.getItem(CURRENT_PLACE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const name = typeof parsed.placeName === 'string' ? parsed.placeName.trim() : '';
    if (!name) return null;
    if (typeof parsed.timestamp !== 'number' || Date.now() - parsed.timestamp > CURRENT_PLACE_TTL) return null;
    const harPosisjon = Number.isFinite(parsed.lat) && Number.isFinite(parsed.lon);
    return {
      placeName: name,
      placeId: parsed.placeId ?? null,
      ...(harPosisjon ? { posisjon: { lat: parsed.lat, lon: parsed.lon } } : {}),
    };
  } catch (e) {
    console.warn('Kunne ikke lese gjeldende lokasjon fra localStorage', e);
    return null;
  }
}

