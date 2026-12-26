/**
 * Main entry point for fugleobservasjoner app
 * Koordinerer alle moduler og setter opp event listeners
 */

// Eksisterende moduler
// Versjonert import: hasFreshPrivateSitesCache (v1.53.20) og ensureAoTokens
// (v1.53.38, brukt av hentLokaliteterForRadius) hentes herfra. Uten ?v= kan
// Cloudflare servere en cachet, gammel api.js i opptil 4 timer etter deploy —
// og en manglende navngitt eksport gir SyntaxError som stopper HELE main.js,
// ikke bare den ene funksjonen. Bump ved hver nye eksport vi blir avhengige
// av. Samme fallgruve som storage.js-importen under og map.js sin api.js-import.
import { erValgtAo3 } from './ao-modus.js?v=v1.83.2';
import { FORNAVN_NOKKEL, hentFornavn, lagretFornavn, merketekst } from './fornavn.js?v=v1.83.2';
import { logPageView, loadActivities, fetchAoSites, ensureAoPrivateSites, getCachedPrivateSites } from './api.js?v=v1.83.2';
// Versjonert import: denne linjen har en HARD avhengighet til to navngitte
// eksporter (loadAoDirectAutoClear/saveAoDirectAutoClear) som ikke fantes i
// tiderligere versjoner av storage.js. Uten ?v= her kan Cloudflare servere en
// cachet, gammel storage.js (aldri hentet med noen versjonert URL noe annet
// sted) og gi en SyntaxError ved modul-lasting som stopper HELE main.js —
// altså hele appen, se samme fallgruve for map.js/location.js (v1.53.15) og
// sjekklisten i CLAUDE.md. Bump SAMTIDIG som index.html sin egen ?v=-tag for
// main.js, hver gang storage.js får en ny eksport main.js begynner å bruke.
import { loadObservations, saveObservations, loadAoSearchRadius, saveAoSearchRadius, loadLocationSortMode, saveLocationSortMode, loadAoDirectAutoClear, saveAoDirectAutoClear, saveLastKnownPosition, loadLastKnownPosition, saveCurrentPlace, loadCurrentPlace, clearCurrentPlace, activityDisplayName, lesArbeidslisteForOverforing, loadAllowUnknownCount, loadAllowEstimatedCount, leggTilMedobservatorer } from './storage.js?v=v1.83.2';
import { setStatus, setLocationStatus, showToast, showOfflineNotAvailableDialog, haversine, MODE_SPLASH_DURATION_MS } from './ui.js?v=v1.83.2';
import { t, getLanguage, applyTranslations } from './i18n.js?v=v1.83.2';
import { DEFAULT_MAP_CENTER, setAoSiteSuggestions, initLocation, openMap, openMapPage, updateCreateSiteBtnVisibility, initCreateSite } from './location.js?v=v1.83.2';
// Versjonert import: observations.js sitt eget innhold (ikke bare hvilke
// eksporter den har) endret seg vesentlig i dag (speciesDisplayName-bruk i
// ③-lista og slett-toasten). En stale cachet kopi av selve FILEN - ikke bare
// manglende eksport - er like reell en fallgruve: main.js sin import her har
// ALDRI vært versjonert, så en nettleser som besøkte siden tidligere i dag
// (før nynorsk-arbeidet) kan sitte igjen med gammel oppførsel i opptil 4
// timer, uten noen SyntaxError som varsler om det (funksjonene fantes jo
// allerede - bare med gammel logikk). Se species-search.js/
// observation-commit.js under for samme fiks, og docs/CLAUDE.md.
import { renderObservations } from './observations.js?v=v1.83.2';
import { samleFunnPerLokalitet } from './funn-kart.js?v=v1.83.2';
import { getVisitTimeSpan, isVisitLocked, visitExists, findOpenVisitId } from './visits.js';
import { apneGruppeRedigering, lagreVentendeKartvalg, hentOgFjernVentendeKartvalg } from './gruppe-redigering.js?v=v1.83.2';
import { initFlyttFunn } from './flytt-funn.js?v=v1.83.2';
import { openEditModal, hentOgFjernVentendeEditKartvalg } from './edit-modal.js?v=v1.83.2';

// Nye moduler
import { updateSectionStates, pulseSearchFieldAndFocus } from './form-state.js';
// Versjonert import: samme begrunnelse som observations.js over - selve
// innholdet i species-search.js (online-søk beriker nå med nynorsk via
// getNynorskByLatin) endret vesentlig i dag, uten at denne importen noen
// gang har vært versjonert. Dette var den faktiske årsaken til at Kjetil
// testet v1.53.25 og fortsatt bare så gammel oppførsel i vanlig søk -
// nettleseren hans hadde en cachet species-search.js fra v1.53.24.
import { fetchResults, renderResults, chooseItem, updateSubtaxaCheckboxState } from './species-search.js?v=v1.83.2';
import { commitObservation, renderActivityPills } from './observation-commit.js?v=v1.83.2';
import { handleExport, handleCopy, handleCopyAndOpen, handleClear, handleDirectSend, oppdaterAoKoHint, aoSendingPagar }
  from './export-operations.js?v=v1.83.2';
import { openShareDialog } from './share.js?v=v1.83.2';
import { initAutocomplete } from './autocomplete.js?v=v1.83.2';
import { initNewsSplash } from './news-splash.js?v=v1.83.2';
import { initFirstRunHint, shouldShowHint } from './first-run-hint.js?v=v1.83.2';
import { hentAktivFellestur, forlatFellestur } from './fellestur-client.js';
import { oppdaterSpeilFraServer, hentSpeilVersjon, lastSpeil } from './fellestur-sync.js';
import { aktivInnhentetListe, lukkInnhentetListe } from './arbeidsliste-lokal.js';
import { initArbeidslisteOverforing } from './arbeidsliste-overforing.js?v=v1.83.2';
import {
  getNetworkMode,
  setNetworkMode,
  isOfflineMode,
  isHybridMode,
  getAllOfflineLocations,
  fetchLocationsWithNetworkMode,
  saveOpportunisticOfflineLocations,
  syncNetworkModeToServiceWorker,
} from './offline-db.js?v=v1.83.2';
import { hentAoMeldinger, totalAoMeldinger } from './ao-messages.js?v=v1.83.2';
import { initModalTastatur } from './modal-tastatur.js?v=v1.83.2';
import { initTale, finnNaermeste, privatAdvarsel } from './tale.js?v=v1.83.2';
import { initAoStatus } from './ao-status.js?v=v1.83.2';
import { aktiveEmner } from './push-varsel.js?v=v1.83.2';

// ============================================================
// Applikasjonstilstand
// ============================================================
const appState = {
  currentResults: [],
  activeIndex: -1,
  debounceTimer: null,
  selectedSpecies: null,
  searchPulseTimeout: null,
  observations: [],
  currentPosition: null,
  currentPlaceName: '',
  currentPlaceId: null,
  // Satt når man hopper tilbake til et besøk med blyanten i ③. Da er nye
  // observasjoner etterregistreringer *inni* det besøket, og arver besøkets
  // klokkeslett i stedet for å få «nå». Nullstilles så snart plassen endres
  // på en hvilken som helst annen måte.
  etterregVisitKey: null,
  currentAoSites: [],
  // Siste ikke-tomme bbox-resultat FØR privat-cache-merge (rå input til
  // setAoSiteSuggestions/mergeAoSitesWithPrivateCache), pluss posisjon,
  // søkeradius og tidspunkt det ble hentet MED — brukt som fallback i
  // handlePositionUpdate() når en fersk henting kommer tom tilbake, slik at
  // offentlige lokaliteter som kun finnes via bbox ikke forsvinner ved en
  // forbigående AO-feil. Posisjon/radius/tidspunkt lagres for å unngå å vise
  // disse når de ikke lenger er relevante (brukeren har flyttet seg for
  // langt, endret søkeradius, eller det er gått for lang tid) — se
  // handlePositionUpdate for full begrunnelse.
  lastBboxSites: [],
  lastBboxPosition: null,
  lastBboxSizeMeters: null,
  lastBboxTs: 0,
  currentAoSizeMeters: 1000,
  locationSortMode: loadLocationSortMode(),
  _callbacks: null, // settes i init()
};

// Autocomplete cleanup-funksjon
let autocompleteCleanup = null;

// ============================================================
// DOM-elementreferanser
// ============================================================
const dom = {
  input: document.getElementById('search'),
  resultsEl: document.getElementById('results'),
  emptyMsgEl: document.getElementById('empty-msg'),
  rarityWarning: document.getElementById('rarity-warning'),
  rarityWarningHeader: document.getElementById('rarity-warning-header'),
  rarityWarningBody: document.getElementById('rarity-warning-body'),
  statusDot: document.getElementById('status-dot'),
  statusText: document.getElementById('status-text'),
  resultCount: document.getElementById('result-count'),
  countInput: document.getElementById('count'),
  activitySelect: document.getElementById('activity'),
  activitySubmitBtn: document.getElementById('activity-submit'),
  activityPillsEl: document.getElementById('activity-pills'),
  obsListEl: document.getElementById('obs-list'),
  obsListToolbar: document.getElementById('obs-list-toolbar'),
  showAllOnMapBtn: document.getElementById('show-all-on-map-btn'),
  exportBtn: document.getElementById('export-btn'),
  copyBtn: document.getElementById('copy-btn'),
  copyOpenBtn: document.getElementById('copy-open-btn'),
  shareBtn: document.getElementById('share-btn'),
  clearBtn: document.getElementById('clear-btn'),
  aoDirectBtn: document.getElementById('ao-direct-btn'),
  aoDirectRow: document.getElementById('ao-direct-row'),
  aoDirectStatus: document.getElementById('ao-direct-status'),
  aoDirectAutoClear: document.getElementById('ao-direct-auto-clear'),
  aoKoHint: document.getElementById('ao-queue-hint'),
  fellesturSperreHint: document.getElementById('fellestur-sperre-hint'),
  locDot: document.getElementById('loc-dot'),
  locText: document.getElementById('loc-text'),
  locMapBtn: document.getElementById('loc-map-btn'),
  locBtn: document.getElementById('loc-btn'),
  placeInput: document.getElementById('place'),
  aoSitesEl: document.getElementById('ao-sites'),
  aoSitesDropdown: document.getElementById('ao-sites-dropdown'),
  aoSizeInput: document.getElementById('ao-size'),
  locSortStandardBtn: document.getElementById('loc-sort-standard'),
  locSortAvstandBtn: document.getElementById('loc-sort-avstand'),
  sectionLokasjon: document.querySelector('.section-main:nth-of-type(1)'),
  sectionObservasjon: document.querySelector('.section-main:nth-of-type(2)'),
  sectionAktivitet: document.querySelector('.row .activity-input-row'),
  ageSelect: document.getElementById('age'),
  genderSelect: document.getElementById('gender'),
  countEstimatedCheckbox: document.getElementById('count-estimated'),
  countEstimatedRow: document.getElementById('count-estimated-row'),
  countUnknownCheckbox: document.getElementById('count-unknown'),
  countUnknownRow: document.getElementById('count-unknown-row'),
  extraUncertain: document.getElementById('extra-uncertain'),
  extraNotSpontaneous: document.getElementById('extra-not-spontaneous'),
  extraInteresting: document.getElementById('extra-interesting'),
  extraNotRefound: document.getElementById('extra-not-refound'),
  extraNotFound: document.getElementById('extra-not-found'),
  extraSecondhand: document.getElementById('extra-secondhand'),
  extraPrivateComment: document.getElementById('extra-private-comment'),
  extraComment: document.getElementById('extra-comment'),
  extraHideUntil: document.getElementById('extra-hide-until'),
  extraPhotoValue: document.getElementById('extra-photo-value'),
};

// ============================================================
// Callbacks-objekt (unngår sirkulære imports)
// ============================================================
const callbacks = {
  updateSectionStates: () => updateSectionStates(appState, dom),
  updateStatus: (mode, text, html) => setStatus(dom.statusDot, dom.statusText, mode, text, html),
  updateLocationStatus: (mode, text) => setLocationStatus(dom.locDot, dom.locText, mode, text),
  doRenderObservations,
  saveState,
  hentListeKontekst: () => {
    const innhentet = aktivInnhentetListe();
    return innhentet ? `innhentet:${innhentet.kopiId}`
      : hentAktivFellestur() ? `fellestur:${hentAktivFellestur().kode}` : 'privat';
  },
  sendingPagar: aoSendingPagar,
  lesLagretListe: lesArbeidslisteForOverforing,
  renderResults: () => renderResults(appState, dom),
};
appState._callbacks = callbacks;

// ============================================================
// Korte wrappere
// ============================================================
let oppdaterOverforingsknapper;

function saveState() {
  const innhentet = aktivInnhentetListe();
  const lagret = saveObservations(appState.observations);
  if (innhentet && !lagret) showToast(t('main.save_failed'));
  if (innhentet && lagret && !aktivInnhentetListe()) {
    loadState();
    doRenderObservations();
  }
  oppdaterOverforingsknapper?.();
  return lagret;
}

// Brukt både av kartknappene i ① og av 🗺️ i «Rediger gruppe».
function handleOpenMapImmediately({ fokus = null } = {}) {
  const hasCurrentPos = (
    appState.currentPosition &&
    typeof appState.currentPosition.lat === 'number' &&
    typeof appState.currentPosition.lon === 'number' &&
    !appState.currentPosition.isFallback
  );

  let userPos;
  if (hasCurrentPos) {
    userPos = appState.currentPosition;
  } else {
    const lastKnown = loadLastKnownPosition();
    if (lastKnown && typeof lastKnown.lat === 'number' && typeof lastKnown.lon === 'number') {
      userPos = { ...lastKnown, isFallback: true, isLastKnown: true };
    } else {
      userPos = { ...DEFAULT_MAP_CENTER, isFallback: true };
    }
  }

  openMapPage(userPos, appState.currentAoSites || [], appState.currentAoSizeMeters || 1000, { fokus });
}

/**
 * Lokaliteten som er valgt i ①, hvis posisjonen er kjent (valgt fra søkelista).
 * Kartet åpner seg da på den i stedet for på GPS. Lagret plass må være den
 * samme som står i ① nå — ellers er posisjonen fra et tidligere valg.
 */
function valgtLokalitetMedPosisjon() {
  const lagret = loadCurrentPlace();
  if (!lagret?.posisjon || !appState.currentPlaceName) return null;
  if (lagret.placeName !== appState.currentPlaceName.trim()) return null;
  return lagret.posisjon;
}

/**
 * Åpner kartet i oversiktsmodus med en tallsirkel per lokalitet som har funn.
 */
async function handleShowAllOnMap() {
  if (!appState.observations.length) return;

  const offlineSites = await getAllOfflineLocations().catch(() => []);
  const kjenteLokaliteter = [
    ...(appState.currentAoSites || []),
    ...(getCachedPrivateSites() || []),
    ...(Array.isArray(offlineSites) ? offlineSites : []),
  ];

  const { punkter, manglerKoordinater, totalObservasjoner } = samleFunnPerLokalitet(
    appState.observations,
    kjenteLokaliteter,
  );

  if (punkter.length === 0) {
    showToast(t('observations.map_no_coordinates'), { raw: true });
    return;
  }

  const hasCurrentPos = (
    appState.currentPosition &&
    typeof appState.currentPosition.lat === 'number' &&
    typeof appState.currentPosition.lon === 'number' &&
    !appState.currentPosition.isFallback
  );

  const mapData = {
    mode: 'observations',
    observationPoints: punkter,
    missingCoordinateCount: manglerKoordinater.length,
    missingLocationNames: manglerKoordinater.map((m) => m.placeName),
    totalObservations: totalObservasjoner,
    userPosition: hasCurrentPos ? appState.currentPosition : null,
  };

  try {
    localStorage.setItem('mapData', JSON.stringify(mapData));
  } catch (e) {
    console.warn('Kunne ikke lagre mapData for funnoversikt:', e);
  }

  window.location.href = '/map.html?mode=funn';
}

/**
 * Åpne «Rediger gruppe» for et besøk i ③. `utkast` er det brukeren hadde fylt
 * inn før en tur innom kartet (se hentOgFjernVentendeKartvalg i init()).
 */
function apneGruppeRedigeringForBesok(visitKey, utkast = null) {
  // Avgjøres FØR endringen: er dette besøket brukeren står i nå? Enten fordi
  // hen har gått tilbake til det med ↩, eller fordi det er det åpne besøket på
  // gjeldende plass (feltregistrering). Da må aktiv plass følge med når
  // gruppa får ny lokalitet — ellers havner neste art i et nytt besøk på den
  // gamle, feilvalgte lokaliteten.
  const erEtterreg = appState.etterregVisitKey === visitKey;
  const erApentBesokHer = !appState.etterregVisitKey && !!(appState.currentPlaceName || '').trim()
    && findOpenVisitId(appState.observations, appState.currentPlaceName, appState.currentPlaceId) === visitKey;

  apneGruppeRedigering({
    observations: appState.observations,
    visitKey,
    utkast,
    lagre: saveState,
    varsle: showToast,
    sendingPagar: aoSendingPagar,
    hentPosisjon: () => appState.currentPosition,
    velgFraKart: (nyttUtkast) => {
      lagreVentendeKartvalg(nyttUtkast);
      handleOpenMapImmediately();
    },
    etterLagring: ({ nyVisitKey, sted }) => {
      if (sted && (erEtterreg || erApentBesokHer)) {
        appState.currentPlaceName = sted.navn;
        appState.currentPlaceId = sted.id ?? null;
        saveCurrentPlace(sted.navn, appState.currentPlaceId);
        if (dom.placeInput) {
          dom.placeInput.value = sted.navn;
          dom.placeInput.dataset.autofilled = 'true';
        }
        const pinnedName = document.getElementById('loc-pinned-name');
        if (pinnedName) pinnedName.textContent = sted.navn;
      }
      // Et besøk uten visitId (eldre lister) eller som ble delt fordi noen obs
      // var sendt, har fått ny nøkkel. ↩-modusen skal følge gruppa.
      if (erEtterreg) appState.etterregVisitKey = nyVisitKey;
      doRenderObservations();
    },
  });
}

/**
 * Forlat etterregistrerings-modus for et besøk. Kalles fra alle steder som
 * setter aktiv plass på annen måte enn blyanten — GPS-dropdown, autocomplete,
 * kartvalg og manuell skriving. Da er man ikke lenger i det gamle besøket.
 */
function avsluttEtterregistrering() {
  if (!appState.etterregVisitKey) return;
  appState.etterregVisitKey = null;
  oppdaterEtterregMerke();
}

function loadState() {
  const loaded = loadObservations();
  appState.observations.splice(0, appState.observations.length);
  loaded.forEach(o => appState.observations.push(o));

  const last = appState.observations[appState.observations.length - 1];
  if (last && last.placeName) {
    appState.currentPlaceName = last.placeName;
    appState.currentPlaceId = last.placeId || null;
    if (dom.placeInput) {
      dom.placeInput.value = appState.currentPlaceName;
      dom.placeInput.dataset.autofilled = 'false';
    }
  }
}

function doRenderObservations() {
  const buttons = {
    exportBtn: dom.exportBtn,
    copyBtn: dom.copyBtn,
    copyOpenBtn: dom.copyOpenBtn,
    shareBtn: dom.shareBtn,
    clearBtn: dom.clearBtn,
    aoDirectBtn: dom.aoDirectBtn,
    obsListToolbar: dom.obsListToolbar,
    showAllOnMapBtn: dom.showAllOnMapBtn,
    tilbakeTilBesok: () => appState.etterregVisitKey,
  };
  renderObservations(appState.observations, dom.obsListEl, buttons, saveState);
  // renderObservations() aktiverer knappene rent basert på antall — overstyr
  // dem tilbake til sperret om en fellestur er aktiv (se
  // oppdaterInnsendingssperreForFellestur()).
  oppdaterInnsendingssperreForFellestur(!!hentAktivFellestur());
  // Lista kan ha endret besøket vi etterregistrerer i (låst, tømt, nye tider)
  oppdaterEtterregMerke();
  oppdaterListeTeller();
  oppdaterSendTomHint();
  oppdaterOverforingsknapper?.();
}

/**
 * ④ Send inn sto med tre grå knapper og ingen forklaring når lista var tom —
 * ③ har en tomtilstandstekst, ④ hadde ingen. Skjules når en fellestur er
 * aktiv: da eier fellestur-sperren allerede forklaringen i den seksjonen, og
 * to hint over hverandre er verre enn ett.
 */
function oppdaterSendTomHint() {
  const el = document.getElementById('send-empty-hint');
  if (!el) return;
  const tom = appState.observations.length === 0;
  el.style.display = (tom && !hentAktivFellestur()) ? 'block' : 'none';
}

/**
 * Teller i ③-overskrifta. ② heter «Registrer art» og ③ «Lista di» — tidligere
 * het de «Observasjon» og «Observasjoner», som skiller seg med én bokstav og
 * står rett over hverandre så snart ① er kollapset til den festede linja.
 * Telleren gjør i tillegg at man ser hvor mye som ligger usendt uten å scrolle.
 */
function oppdaterListeTeller() {
  const el = document.getElementById('obs-list-count');
  if (!el) return;
  const n = appState.observations.length;
  el.textContent = n ? ` (${n})` : '';
}

/**
 * Tegn innloggingsbadgen i headeren. Skal ALDRI ende som en tom sirkel:
 * innlogget → fornavn (initialer til det er hentet), ellers (også ved ukjent/ugyldig tilstand) → «Logg inn».
 */
function renderAoStatusBadge(statusDot, username, hasCredentials) {
  if (!statusDot) return;
  const merke = hasCredentials ? merketekst(username) : '';
  const loggedIn = Boolean(merke);
  const fornavn = loggedIn ? lagretFornavn(username) : '';
  const navn = fornavn ? `${fornavn} (${username})` : username;
  // AO3-modus skal synes, ikke bare stå i Profil (docs/ao2-ao3-modus.md).
  const ao3 = loggedIn && erValgtAo3();
  statusDot.classList.toggle('online', loggedIn);
  statusDot.classList.toggle('ao3', ao3);
  statusDot.classList.toggle('fornavn', Boolean(fornavn));
  if (loggedIn) {
    statusDot.textContent = ao3 ? `${merke} · AO3` : merke;
    statusDot.title = t('main.ao_badge.logged_in_title', { navn }) + (ao3 ? ' (AO 3)' : '');
    statusDot.setAttribute('aria-label', t('main.ao_badge.logged_in_aria', { navn }));
  } else {
    // Rødt leses som «noe er galt» — men å ikke være innlogget er appens
    // helt normale starttilstand. Tekst i stedet for farge fjerner tvetydigheten.
    statusDot.textContent = t('index.log_in');
    statusDot.title = t('main.ao_badge.logged_out_title');
    statusDot.setAttribute('aria-label', t('main.ao_badge.logged_out_aria'));
  }
}

let aoVisningsBrukernavn = null;

function renderAoDirectVisibility() {
  // Badgen oppdateres FØR noen tidlige returer, slik at den aldri blir stående tom
  // selv om resten av innloggingsraden ikke finnes på siden.
  let username = '';
  let hasCredentials = false;
  try {
    username = (localStorage.getItem('ao_username') || '').trim();
    hasCredentials = Boolean(username && localStorage.getItem('ao_password'));
  } catch {
    // localStorage utilgjengelig → behandles som ikke innlogget
  }
  renderAoStatusBadge(document.getElementById('ao-status-dot'), username, hasCredentials);
  if (dom.aoDirectRow) dom.aoDirectRow.style.display = hasCredentials ? 'block' : 'none';
  if (!hasCredentials || username !== aoVisningsBrukernavn) {
    // Tellere fra forrige konto skal ikke bli stående ved utlogging/kontobytte.
    if (dom.aoKoHint) dom.aoKoHint.style.display = 'none';
    const mailLink = document.getElementById('ao-mail-link');
    if (mailLink) mailLink.style.display = 'none';
  }
  aoVisningsBrukernavn = username;
  // Uten innlogging: vis CTA så nye brukere ser at direkte publisering finnes
  const loginCta = document.getElementById('ao-login-cta');
  if (loginCta) loginCta.style.display = hasCredentials ? 'none' : 'flex';
  return hasCredentials;
}

function updateAoDirectVisibility() {
  const hasCredentials = renderAoDirectVisibility();
  // Disse oppslagene kan bruke nettverket. Lokal visning ved kontobytte eller
  // gjenopptakelse av en fane skal ikke utløse dem.
  oppdaterAoMeldingBadge();
  if (hasCredentials && !isOfflineMode()) {
    hentFornavn().then((nytt) => { if (nytt) renderAoDirectVisibility(); });
  }
  if (dom.aoDirectRow && hasCredentials) oppdaterAoKoHint(dom);
}

/**
 * Viser et hint i toppmenyen («✉️» + telleboble) når AO har uleste
 * innboks-meldinger eller driftsvarsler — se docs/ao-meldinger.md. Rent
 * opplysende og best-effort: ingen tokens eller et feilende AO-kall skjuler
 * bare ikonet igjen, viser aldri en feilmelding.
 */
async function oppdaterAoMeldingBadge() {
  const link = document.getElementById('ao-mail-link');
  const badge = document.getElementById('ao-mail-badge-count');
  if (!link || !badge) return;
  // Som kø-hintet (oppdaterAoKoHint): ingen bakgrunnskall mot nettverket i
  // streng Offline-modus. Ikonet blir stående i tilstanden det allerede hadde.
  if (isOfflineMode()) return;
  const data = await hentAoMeldinger();
  const total = totalAoMeldinger(data);
  if (total <= 0) {
    link.style.display = 'none';
    return;
  }
  badge.textContent = total > 99 ? '99+' : String(total);
  const label = t('main.ao_mail.aria_label', { n: total });
  link.setAttribute('aria-label', label);
  link.title = label;
  link.style.display = 'flex';
}

function commitFromActivity() {
  commitObservation(appState, dom, callbacks);
}

// ============================================================
// Fellestur-banner (vises når en fellestur er aktiv på denne enheten)
// ============================================================
// Ferskeste avsluttet-varsel fra serveren (satt av fellestur.js sin
// sendTilArbeidsliste() når noen henter loggen inn og forlater) — kun i
// minnet, oppdateres av hver vellykkede poll. Rent informasjonsvarsel: vi
// stopper aldri registrering pga. dette, vi bare advarer mot dobbeltsending.
let fellesturAvsluttetAv = null;
let fellesturAvsluttetTs = null;

function updateFellesturBanner() {
  const banner = document.getElementById('fellestur-banner');
  const varselEl = document.getElementById('fellestur-avsluttet-varsel');
  const fellestur = hentAktivFellestur();
  const avsluttet = !!(fellestur && fellesturAvsluttetAv);
  if (banner) {
    banner.style.display = fellestur ? 'flex' : 'none';
    if (fellestur) {
      const navnEl = document.getElementById('fellestur-banner-navn');
      if (navnEl) navnEl.textContent = fellestur.navn || fellestur.kode;
    }
    // Bytt banneret til rød varselfarge når turen er avsluttet — skal ikke
    // kunne blandes med den vanlige, rolige «du er på fellestur»-fargen.
    banner.style.background = avsluttet ? 'rgba(239,68,68,0.15)' : 'var(--accent-soft)';
    banner.style.borderColor = avsluttet ? '#ef4444' : 'var(--accent)';
  }
  if (varselEl) {
    if (avsluttet) {
      varselEl.innerHTML = `🛑 <strong>${t('fellestur.avsluttet')}:</strong> ${t('fellestur.avsluttet_tekst', { navn: tekst(fellesturAvsluttetAv) })}`;
      varselEl.style.display = 'block';
      varselEl.style.fontSize = '1em';
    } else {
      varselEl.style.display = 'none';
    }
  }
  oppdaterInnsendingssperreForFellestur(!!fellestur);
}

function tekst(v) {
  const el = document.createElement('span');
  el.textContent = v == null ? '' : String(v);
  return el.innerHTML;
}

/**
 * Publiser/kopier-til-AO/del/tøm på hovedsiden virker på nøyaktig samme
 * liste som fellestur-loggen mens en fellestur er aktiv (samme
 * loadObservations()/saveObservations()-bryter, se storage.js). Uten denne
 * sperren kan HVEM SOM HELST i gruppa trykke «Publiser til AO» og siden
 * bekrefte «tøm lista» — og dermed sende og slette DEN DELTE loggen for
 * alle, ikke bare sin egen kopi. Innsending skal alltid gå via den dedikerte
 * «Send inn listen og avslutt fellestur»-flyten på fellestur.html, som
 * gjør riktig opprydding (kronologi, visitId, medobservatør-kreditering) og
 * varsler resten av gruppa (se oppdaterAvsluttetVarsel() i fellestur.js).
 */
function oppdaterInnsendingssperreForFellestur(aktiv) {
  [dom.aoDirectBtn, dom.copyOpenBtn, dom.shareBtn, dom.clearBtn].forEach((btn) => {
    if (!btn) return;
    btn.disabled = aktiv || !appState.observations.length;
    btn.title = aktiv ? t('fellestur.sperret') : '';
  });
  if (dom.fellesturSperreHint) dom.fellesturSperreHint.style.display = aktiv ? 'block' : 'none';
  // Fellestur-sperren og tom-hinten deler plass i ④ og utelukker hverandre.
  oppdaterSendTomHint();
}

/**
 * Kopier fellestur-speilet inn i den private arbeidslista og forlat turen på
 * denne enheten. Trygg exit også om turen skulle være utløpt eller slettet
 * på serveren, siden vi bare leser det lokale speilet.
 */
function kopierFellesturSpeilTilPrivatListeOgForlat() {
  const turObs = lastSpeil();
  forlatFellestur(); // fra nå av ruter loadObservations/saveObservations til den private lista
  lukkInnhentetListe();
  const privatListe = loadObservations();
  turObs.forEach((obs) => {
    const { obsId, ...uten } = obs;
    privatListe.push(uten);
  });
  saveObservations(privatListe);
}

/**
 * Forlat fellesturen på denne enheten. Spør først om den delte lista skal
 * kopieres inn i den private arbeidslista.
 */
function forlatFellesturMedValg() {
  const kopier = confirm(t('fellestur.kopier_sporsmal'));

  if (kopier) {
    kopierFellesturSpeilTilPrivatListeOgForlat();
  } else {
    forlatFellestur();
  }

  fellesturAvsluttetAv = null;
  fellesturAvsluttetTs = null;
  stopFellesturPolling();
  loadState();
  doRenderObservations();
  updateFellesturBanner();
}

function setupFellesturBanner() {
  const forlatBtn = document.getElementById('fellestur-forlat-btn');
  if (forlatBtn) {
    forlatBtn.addEventListener('click', forlatFellesturMedValg);
  }
  updateFellesturBanner();
  startFellesturPollingHvisAktiv();
}

// ============================================================
// Fellestur-polling: så lenge en fellestur er aktiv, hent den delte lista
// jevnlig og speil den inn i appState.observations — andre deltakeres
// registreringer dukker da opp i den vanlige ③-lista, uten noe eget panel.
// ============================================================
const FELLESTUR_POLL_MS = 12000;
let fellesturPollHandle = null;

async function pollFellestur() {
  const fellestur = hentAktivFellestur();
  if (!fellestur || aktivInnhentetListe()) return;

  // Tas før GET-en sendes: brukes til å oppdage at speilet ble skrevet til
  // (f.eks. en synk som fullførte) mens denne pollen var underveis — svaret
  // kan da være eldre enn det vi allerede har fått inn lokalt. Uten dette
  // kunne en treg poll som startet før en nyregistrert observasjon ble lagt
  // til, men svarte etterpå, overskrive og fjerne den igjen.
  const versjonVedStart = hentSpeilVersjon();

  let r;
  try {
    r = await fetch(`/api/fellestur?kode=${encodeURIComponent(fellestur.kode)}`);
  } catch (_) {
    return; // nettverksfeil — prøv igjen neste runde
  }

  if (aktivInnhentetListe() || hentAktivFellestur()?.kode !== fellestur.kode) return;

  if (r.status === 404) {
    // Turen er borte server-side (utløpt/slettet), men enheten sto fortsatt i
    // fellestur-modus — uten opprydding ville loadObservations()/
    // saveObservations() blitt værende låst til det døde speilet på ubestemt
    // tid (se storage.js), og nye registreringer ville stille sluttet å synke
    // uten at brukeren fikk noen tydelig vei ut. Reddes automatisk inn i den
    // private lista i stedet, samme trygge vei som «Forlat» bruker.
    kopierFellesturSpeilTilPrivatListeOgForlat();
    fellesturAvsluttetAv = null;
    fellesturAvsluttetTs = null;
    stopFellesturPolling();
    loadState();
    doRenderObservations();
    updateFellesturBanner();
    showToast(t('fellestur.utlopt'), { raw: true, borderColor: '#f59e0b', duration: 4500 });
    return;
  }
  if (!r.ok) return;

  const data = await r.json().catch(() => null);
  if (!data?.ok || aktivInnhentetListe() || hentAktivFellestur()?.kode !== fellestur.kode) return;

  if (data.avsluttetAv !== fellesturAvsluttetAv) {
    const erNyttAvsluttetVarsel = !fellesturAvsluttetAv && !!data.avsluttetAv;
    fellesturAvsluttetAv = data.avsluttetAv || null;
    fellesturAvsluttetTs = data.avsluttetTs || null;
    updateFellesturBanner();
    // Banneret alene er lett å overse midt i registrering — et engangsvarsel
    // midt på skjermen første gang dette oppdages, i tillegg til at banneret
    // forblir rødt resten av økta (se updateFellesturBanner()).
    if (erNyttAvsluttetVarsel) {
      showToast(`🛑 ${t('fellestur.avsluttet_toast', { navn: fellesturAvsluttetAv })}`,
        { raw: true, borderColor: '#ef4444', duration: 6000 });
    }
  }

  const flettet = oppdaterSpeilFraServer(data, versjonVedStart);
  if (JSON.stringify(flettet) !== JSON.stringify(appState.observations)) {
    appState.observations.splice(0, appState.observations.length, ...flettet);
    doRenderObservations();
  }
}

function startFellesturPollingHvisAktiv() {
  if (!hentAktivFellestur()) return;
  stopFellesturPolling();
  pollFellestur(); // umiddelbar første runde — lista skal være fersk med en gang
  fellesturPollHandle = setInterval(() => {
    if (document.hidden) return;
    pollFellestur();
  }, FELLESTUR_POLL_MS);
}

function stopFellesturPolling() {
  if (fellesturPollHandle) {
    clearInterval(fellesturPollHandle);
    fellesturPollHandle = null;
  }
}

// ============================================================
// Radius-formattering (500 m – 3 km)
// ============================================================
function formatRadius(meters) {
  if (meters < 1000) return `${Math.round(meters)} m`;
  const km = meters / 1000;
  const str = Number.isInteger(km) ? String(km) : km.toFixed(1).replace('.', ',');
  return `${str} km`;
}

// ============================================================
// Kollaps/utvid ① Lokasjon (kompakt linje når plass er valgt, ikke sticky)
// ============================================================
function collapseLocation() {
  const name = (dom.placeInput && dom.placeInput.value.trim()) || (appState.currentPlaceName || '').trim();
  if (!name) return; // Kollaps aldri uten en valgt plass
  const locPinned = document.getElementById('loc-pinned');
  const locPinnedName = document.getElementById('loc-pinned-name');
  const sectionLokasjon = document.querySelector('.section-lokasjon');
  if (locPinnedName) locPinnedName.textContent = name;
  if (locPinned) {
    locPinned.style.display = 'flex';
    // Alltid 'is-released' slik at lokasjonslinja aldri henger sticky over toppen
    locPinned.classList.add('is-released');
  }
  if (sectionLokasjon) sectionLokasjon.style.display = 'none';
}

/** Besøkets tidsspenn som «17:09–17:18», eller «17:09» hvis det er ett punkt. */
function visittid(span) {
  if (!span) return '';
  const fra = klokke(span.fra);
  const til = span.til ? klokke(span.til) : '';
  return til && til !== fra ? `${fra}–${til}` : fra;
}

function klokke(iso) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Merket i den festede lokasjonslinja som viser at nye observasjoner går inn
 * i et tidligere besøk, og hvilket klokkeslett de får. Uten dette ville tida
 * bli satt stille i bakgrunnen — brukeren skal se hva som skjer.
 */
function oppdaterEtterregMerke() {
  const merke = document.getElementById('loc-pinned-visit');
  if (!merke) return;

  // Besøket kan ha blitt tømt (slettede obser, «tøm lista») siden ↩ ble
  // trykket. Da finnes det ikke lenger å gå tilbake til. Et *låst* besøk
  // beholdes derimot — ↩ er nettopp et eksplisitt valg om å gå inn i det.
  if (appState.etterregVisitKey
      && !visitExists(appState.observations, appState.etterregVisitKey)) {
    appState.etterregVisitKey = null;
  }

  const span = appState.etterregVisitKey
    ? getVisitTimeSpan(appState.observations, appState.etterregVisitKey)
    : null;

  if (!span) {
    merke.style.display = 'none';
    merke.textContent = '';
    return;
  }

  // Nye arter arver besøkets tidsspenn. Merket viser akkurat de klokkeslettene,
  // så tida aldri settes i det skjulte.
  const laast = isVisitLocked(appState.observations, appState.etterregVisitKey);
  merke.textContent = `${laast ? '🔒 ' : ''}↩ ${visittid(span)}`;
  merke.title = t(laast ? 'main.visit.merke_laast' : 'main.visit.merke');
  merke.style.display = '';
}

function expandLocation() {
  // Åpner man ① for å bytte plass, er man ute av etterregistreringen — det er
  // den enkle veien tilbake til vanlig «nå»-registrering på samme lokalitet.
  avsluttEtterregistrering();
  const locPinned = document.getElementById('loc-pinned');
  const sectionLokasjon = document.querySelector('.section-lokasjon');
  if (locPinned) locPinned.style.display = 'none';
  if (sectionLokasjon) sectionLokasjon.style.display = '';
  // Scroll den gjenåpnede seksjonen til topp — ellers ser det ut som ingenting
  // skjer når man trykker «Bytt plass» mens man er scrollet ned i obs-lista.
  window.scrollTo({ top: 0, behavior: 'smooth' });

  // Vis forrige lokalitetsliste med en gang — uten dette sto dropdownen tom
  // (kun skjult via display:none siden forrige valg, ikke tømt) helt til
  // brukeren rørte feltet selv. Hent samtidig en fersk GPS-posisjon og nye
  // AO-lokaliteter i BAKGRUNNEN, som oppdaterer lista når den er klar — ingen
  // ventetid før noe vises, men fortsatt fersk data uten et eget GPS-trykk.
  // Gjenbruker «Hent lokasjoner»-knappen (samme knapp/flyt brukeren selv trykker) i
  // stedet for å duplisere GPS-/fetch-logikken fra location.js.
  // Samme regel som i handlePositionUpdate: GPS-dropdownen hører ikke hjemme i
  // etterregistrering. GPS-hentingen under beholdes likevel — den mater
  // kartknappen og autocomplete-sorteringen — den skal bare ikke tegne noe.
  const visDropdown = !erEtterregistreringsmodus();
  const hadCachedSites = !!(appState.currentAoSites && appState.currentAoSites.length && dom.placeInput);
  if (hadCachedSites) {
    appState.currentAoSites = setAoSiteSuggestions(
      appState.currentAoSites,
      appState.currentPosition,
      visDropdown ? dom.aoSitesDropdown : null,
      dom.aoSitesEl,
      dom.placeInput,
      makeSetCurrentPlaceAndUpdate(),
      appState.currentAoSizeMeters,
      appState.locationSortMode
    );
    updateLocationTuningVisibility();
  }
  // location.js sin initLocation() fester ALDRI noen click-listener på locBtn
  // hvis nettleseren mangler geolokasjon-støtte (navigator.geolocation) i det
  // hele tatt — da blir .click() en total no-op, og locBtn.disabled forblir
  // false for alltid (ingenting setter den). Uten denne sjekken kunne
  // "henter oppdaterte lokaliteter"-meldingen under bli hengende PERMANENT i
  // et slikt tilfelle, siden ingenting noensinne ville kalt
  // setAoSiteSuggestions() på nytt for å rydde den bort (se den funksjonens
  // egen selvopprydding, location.js linje ~153). Alle andre feilveier
  // (avslått tillatelse, timeout) fungerer fint — de går via samme
  // onPositionUpdate()-kall som en vellykket henting.
  const gpsStøttet = typeof navigator !== 'undefined' && !!navigator.geolocation;
  if (dom.locBtn && !dom.locBtn.disabled && gpsStøttet) {
    dom.locBtn.click();
  }
  // Tydelig TEKSTMELDING om at GPS jobber i bakgrunnen — den pulserende
  // loc-dot-prikken (setLocationStatus) alene viste seg for diskret til å
  // legges merke til når blikket er på selve lista, ikke på GPS-knappen.
  // Overskriver bevisst det setAoSiteSuggestions() over nettopp satte på
  // aoSitesEl — ryddes automatisk bort av NESTE setAoSiteSuggestions-kall
  // (den nullstiller alltid aoSitesEl aller først), altså når den ferske
  // bakgrunnsdataen faktisk er klar og lista tegnes på nytt.
  if (hadCachedSites && visDropdown && dom.locBtn && dom.aoSitesEl && gpsStøttet) {
    dom.aoSitesEl.textContent = t('main.henter_lokaliteter');
    dom.aoSitesEl.style.display = 'block';
  }
}

// ============================================================
// Posisjonshåndtering
// ============================================================
/**
 * Etter at brukeren har valgt en lokalitet: scroll ned til raden med «Art» og «Antall»
 * slik at den står øverst på skjermen. Utløses av 'lokalitet:valgt'-eventet.
 */
function scrollToArtAntallRow() {
  const row = document.getElementById('art-antall-row');
  if (!row) return;
  // Vent til ① er kollapset og layouten har satt seg, ellers scroller vi til gammel posisjon.
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      row.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
}

function varsleLokalitetValgt() {
  const locPinned = document.getElementById('loc-pinned');
  if (locPinned) {
    locPinned.classList.add('is-released');
  }
  document.dispatchEvent(new CustomEvent('lokalitet:valgt'));
}

document.addEventListener('lokalitet:valgt', scrollToArtAntallRow);

function makeSetCurrentPlaceAndUpdate() {
  return (name, siteId = null) => {
    avsluttEtterregistrering();
    appState.currentPlaceName = name;
    appState.currentPlaceId = siteId;
    saveCurrentPlace(name, siteId);
    if (dom.placeInput) {
      dom.placeInput.value = name;
      dom.placeInput.dataset.autofilled = 'true';
    }
    updateSectionStates(appState, dom);
    collapseLocation();
    pulseSearchFieldAndFocus(appState, dom);
    varsleLokalitetValgt();
  };
}

// Satt av kartknappen når den trigger GPS-henting selv (ingen posisjon fra
// før) — så kartet kan åpnes automatisk så snart posisjonen er klar, i
// stedet for at brukeren må trykke «Hent lokasjoner» og så kartknappen på nytt.
let apneKartEtterGps = false;

// Er appen i etterregistreringsmodus? (samme nøkkel som updateModeUI leser)
function erEtterregistreringsmodus() {
  return localStorage.getItem('afterRegistrationMode') === '1';
}

// Hvor lenge et tidligere bbox-resultat regnes som en gyldig fallback ved en
// tom fersk henting (se handlePositionUpdate) — kort nok til at det kun bygger
// bro over en forbigående AO-feil, ikke lenge nok til å vise reelt utdaterte
// lokaliteter (f.eks. en offentlig lokalitet som siden er fjernet/gjort privat).
const LAST_BBOX_FALLBACK_TTL_MS = 2 * 60 * 1000;

function handlePositionUpdate(position, sites, radiusUsed = appState.currentAoSizeMeters) {
  // En gyldig, fersk GPS-fiks skal ALLTID oppdatere posisjonen — uansett om
  // AO-lokalitetene i det hele tatt kom med. Posisjonen må aldri fryse på et
  // gammelt sted bare fordi et samtidig AO-kall feilet/degraderte til tom liste.
  if (position) {
    appState.currentPosition = position;
    if (!position.isFallback) {
      saveLastKnownPosition(position);
    }
  }

  // Merge-steget (setAoSiteSuggestions → mergeAoSitesWithPrivateCache) kjøres
  // ALLTID, uansett om bbox-resultatet er tomt — det er dette steget som også
  // henter inn cache-baserte endringer (f.eks. en nyopprettet privat lokasjon,
  // se initCreateSite-kallet lenger ned og v1.53.0 i CLAUDE.md). Å hoppe over
  // det helt ved et tomt bbox-svar var en tidligere feil her: da forsvant
  // nyopprettede lokasjoner stille fordi de aldri ble slått sammen inn i lista,
  // selv om de allerede lå i privat-cachen.
  //
  // Det som derimot beskyttes er selve BBOX-INPUTEN til merget: en fersk,
  // TOM bbox-liste (feilet/degradert AO-kall — backend-konvensjonen er å
  // svare 200 med {sites:[]} på eksterne feil, se CLAUDE.md — umulig å skille
  // fra et ekte "ingen offentlige lokaliteter her" fra frontend) faller
  // tilbake til forrige kjente, ikke-tomme bbox-resultat i stedet for å late
  // som om det ikke finnes offentlige lokaliteter i det hele tatt. Spesielt
  // viktig nå som «Bytt lokasjon» (expandLocation()) trigger GPS i
  // BAKGRUNNEN uten at brukeren eksplisitt ba om en ny henting akkurat da.
  //
  // Fallback brukes KUN hvis ALLE stemmer: (1) brukeren er fortsatt innenfor
  // valgt søkeradius fra der forrige bbox-resultat faktisk ble hentet — uten
  // dette kunne en som beveget seg til et sted UTEN offentlige lokaliteter
  // (et ekte tomt resultat, ikke en feil) i stedet se gamle, fjerne
  // lokaliteter og risikere å velge feil AO-lokalitet for en observasjon;
  // (2) søkeradius er UENDRET siden — en smalere radius kan gyldig gi et tomt
  // resultat der en bredere ikke gjorde det, så et radiusbytte skal aldri
  // maskeres av den gamle, bredere lista; (3) ikke eldre enn
  // LAST_BBOX_FALLBACK_TTL_MS — kun ment å bygge bro over en forbigående
  // AO-feil, ikke vise reelt utdaterte lokaliteter på ubestemt tid. Gjelder
  // heller ikke et helt FØRSTE forsøk (ingen fallback å falle tilbake på) —
  // der vises et ekte tomt bbox-resultat normalt.
  const forrigeBboxFortsattRelevant = appState.lastBboxPosition
    && appState.currentPosition
    && appState.lastBboxSizeMeters === appState.currentAoSizeMeters
    && (Date.now() - appState.lastBboxTs) <= LAST_BBOX_FALLBACK_TTL_MS
    && haversine(
      appState.lastBboxPosition.lat, appState.lastBboxPosition.lon,
      appState.currentPosition.lat, appState.currentPosition.lon
    ) <= appState.currentAoSizeMeters;

  if (sites && sites.length) {
    appState.lastBboxSites = sites;
    appState.lastBboxPosition = position ? { lat: position.lat, lon: position.lon } : appState.currentPosition;
    // radiusUsed (radiusen FAKTISK sendt til fetchAoSites for DETTE resultatet)
    // — ikke appState.currentAoSizeMeters, som kan ha rukket å bli endret av
    // brukeren (radius-slideren) mens denne hentingen fortsatt pågikk. Uten
    // dette kunne betingelse (2) over bli lurt av en race: et resultat hentet
    // med gammel radius ble feilmerket med en NY, senere valgt radius.
    appState.lastBboxSizeMeters = radiusUsed;
    appState.lastBboxTs = Date.now();
  }
  const bboxSites = (sites && sites.length)
    ? sites
    : (forrigeBboxFortsattRelevant ? appState.lastBboxSites : []);
  // Radiusen sendt til privat-cache-avstandsfilteret i mergeAoSitesWithPrivateCache
  // skal matche radiusen bboxSites over FAKTISK ble hentet med — samme
  // forgrening som bboxSites: radiusUsed for et ferskt resultat,
  // lastBboxSizeMeters KUN når fallback-lista faktisk brukes, ellers
  // live currentAoSizeMeters (et EKTE tomt resultat, f.eks. etter at
  // brukeren nettopp har snevret inn radiusen, skal filtreres med DEN nye
  // radiusen — ikke en gammel, irrelevant en).
  const radiusForMerge = (sites && sites.length)
    ? radiusUsed
    : (forrigeBboxFortsattRelevant ? appState.lastBboxSizeMeters : appState.currentAoSizeMeters);

  // I etterregistrering skal GPS-dropdownen ALDRI vises — der velger man
  // lokalitet med autocomplete eller kart, og en posisjonsbasert liste over
  // «lokaliteter nær deg nå» er direkte misvisende for et besøk som fant sted
  // et annet sted. GPS hentes likevel (kartknappen trigger den), og resultatet
  // er fortsatt verdt å ta vare på i appState: autocomplete sorterer etter
  // avstand fra appState.currentPosition. Null-dropdown gjør at
  // setAoSiteSuggestions kun merger og returnerer, uten å tegne noe.
  appState.currentAoSites = setAoSiteSuggestions(
    bboxSites,
    appState.currentPosition,
    erEtterregistreringsmodus() ? null : dom.aoSitesDropdown,
    dom.aoSitesEl,
    dom.placeInput,
    makeSetCurrentPlaceAndUpdate(),
    radiusForMerge,
    appState.locationSortMode
  );
  if (!isOfflineMode() && appState.currentAoSites && appState.currentAoSites.length > 0) {
    saveOpportunisticOfflineLocations(appState.currentAoSites).catch(() => {});
  }
  updateSectionStates(appState, dom);
  updateMapBtnVisibility();
  updateCreateSiteBtnVisibility(appState.currentPosition);
  // Første gang et søk faktisk ga lokaliteter, er det noe å avgrense og
  // sortere — da først hører Radius/Sortering hjemme på skjermen.
  updateLocationTuningVisibility();

  if (apneKartEtterGps) {
    apneKartEtterGps = false;
    const hasCurrentPos = (position && typeof position.lat === 'number' && typeof position.lon === 'number' && !position.isFallback);
    let mapCenter;
    if (hasCurrentPos) {
      mapCenter = appState.currentPosition;
    } else {
      const lastKnown = loadLastKnownPosition();
      mapCenter = (lastKnown && typeof lastKnown.lat === 'number' && typeof lastKnown.lon === 'number')
        ? { ...lastKnown, isFallback: true, isLastKnown: true }
        : DEFAULT_MAP_CENTER;
    }
    openMapPage(mapCenter, appState.currentAoSites, appState.currentAoSizeMeters);
  }
}

// Bytt sorteringsmodus for lokasjonsforslaget. Gjenbruker allerede hentede
// sites (appState.currentAoSites) — trenger ikke ny GPS-runde for å sortere om.
function setLocationSortMode(mode) {
  if (mode !== 'standard' && mode !== 'avstand') return;
  appState.locationSortMode = mode;
  saveLocationSortMode(mode);

  if (dom.locSortStandardBtn) dom.locSortStandardBtn.setAttribute('aria-checked', String(mode === 'standard'));
  if (dom.locSortAvstandBtn) dom.locSortAvstandBtn.setAttribute('aria-checked', String(mode === 'avstand'));

  if (appState.currentAoSites && appState.currentAoSites.length) {
    appState.currentAoSites = setAoSiteSuggestions(
      appState.currentAoSites,
      appState.currentPosition,
      dom.aoSitesDropdown,
      dom.aoSitesEl,
      dom.placeInput,
      makeSetCurrentPlaceAndUpdate(),
      appState.currentAoSizeMeters,
      appState.locationSortMode
    );
  }
}

// ============================================================
// Event listeners
// ============================================================
function setupEventListeners() {
  // Utvid ① Lokasjon fra festet kompakt linje (ingen auto-GPS)
  const locChangeBtn = document.getElementById('loc-change-btn');
  const locPinnedLabel = document.getElementById('loc-pinned-label');
  if (locChangeBtn) locChangeBtn.addEventListener('click', expandLocation);
  if (locPinnedLabel) locPinnedLabel.addEventListener('click', expandLocation);

  // Sorteringsvalg for lokasjonsforslaget: standard (type + avstand) eller
  // kun avstand
  if (dom.locSortStandardBtn) {
    dom.locSortStandardBtn.setAttribute('aria-checked', String(appState.locationSortMode === 'standard'));
    dom.locSortStandardBtn.addEventListener('click', () => setLocationSortMode('standard'));
  }
  if (dom.locSortAvstandBtn) {
    dom.locSortAvstandBtn.setAttribute('aria-checked', String(appState.locationSortMode === 'avstand'));
    dom.locSortAvstandBtn.addEventListener('click', () => setLocationSortMode('avstand'));
  }

  // Blyant i gruppeoverskrifta i ③: bytt aktiv lokalitet tilbake til den
  // gruppens sted, uten å måtte søke det opp på nytt. Observasjons-modulen
  // eier ikke appState, så den varsler hit via CustomEvent.
  // «Legg til på alle obs» i medobs-modalen (index.html). Må gå via appState —
  // en direkte skriving til localStorage ble overskrevet av neste saveState().
  // Synkron: modalen leser `detail.antall` rett etter dispatch.
  document.addEventListener('obs:medobs-alle', (e) => {
    const nye = (e.detail && e.detail.coObservers) || [];
    const obs = appState.observations;
    if (nye.length === 0) return;
    if (obs.length === 0) { alert(t('main.medobs_ingen_obs')); return; }
    const navn = nye.map((it) => (it && typeof it === 'object' ? it.name : it)).join(', ');
    if (!confirm(t('main.medobs_sporsmal', { navn, n: obs.length }))) return;
    obs.forEach((o) => { o.coObservers = leggTilMedobservatorer(o.coObservers, nye); });
    saveState();
    doRenderObservations();
    e.detail.antall = obs.length;
  });

  initFlyttFunn({
    listeEl: dom.obsListEl,
    observations: appState.observations,
    hentAktivPlass: () => ({ navn: appState.currentPlaceName, id: appState.currentPlaceId }),
    lagre: saveState,
    tegn: doRenderObservations,
    varsle: showToast,
    sendingPagar: aoSendingPagar,
  });

  document.addEventListener('obs:rediger-gruppe', (e) => {
    const visitKey = e.detail && e.detail.visitKey;
    if (!visitKey) return;
    if (aoSendingPagar()) {
      showToast(t('observations.group_edit.sending_in_progress'), { raw: true, borderColor: '#f59e0b', duration: 3500 });
      return;
    }
    apneGruppeRedigeringForBesok(visitKey);
  });

  // Tilbake fra kartet med nettleserens tilbake (sveip, Android-tilbake) kan
  // gjenopprette siden fra bfcache uten at init() kjører. Da må et utkast fra
  // 🗺️ i «Rediger gruppe» ryddes her, ellers kaprer det neste kartvalg.
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) {
      hentOgFjernVentendeKartvalg();
      hentOgFjernVentendeEditKartvalg();
    }
  });

  document.addEventListener('obs:bruk-lokalitet', (e) => {
    const placeName = (e.detail && e.detail.placeName || '').trim();
    if (!placeName) return;
    appState.currentPlaceName = placeName;
    appState.currentPlaceId = (e.detail && e.detail.placeId) || null;
    saveCurrentPlace(placeName, appState.currentPlaceId);
    if (dom.placeInput) {
      dom.placeInput.value = placeName;
      dom.placeInput.dataset.autofilled = 'true';
    }
    // Å gå tilbake hit er en etterregistrering inn i besøket, ikke noe man ser
    // nå: nye arter får besøkets starttidspunkt (se observation-commit.js).
    // Vil man registrere et *nytt* besøk på samme sted, velger man lokaliteten
    // på vanlig måte i ① i stedet — da blir tida «nå».
    appState.etterregVisitKey = (e.detail && e.detail.visitKey) || null;
    updateSectionStates(appState, dom);
    collapseLocation();
    oppdaterEtterregMerke();
    // Brukeren står nede i obs-lista når hen trykker — ta hen tilbake til
    // toppen der art-feltet står, ellers ser det ut som ingenting skjedde.
    window.scrollTo({ top: 0, behavior: 'smooth' });
    const span = appState.etterregVisitKey
      ? getVisitTimeSpan(appState.observations, appState.etterregVisitKey)
      : null;
    const tid = visittid(span);
    // Lett advarsel ved låst besøk: brukeren har selv sagt at besøket er
    // avsluttet, så det skal ikke være stille at nye arter havner der — og
    // enda mindre at klokka settes tilbake i tid. Ikke-blokkerende med vilje.
    if (e.detail && e.detail.visitLocked) {
      showToast(
        t('main.visit.back_locked', { place: placeName, tid }),
        { raw: true, borderColor: '#f59e0b', duration: 3500 }
      );
    } else {
      showToast(t('main.visit.back', { place: placeName }) + (tid ? t('main.visit.back_time_suffix', { tid }) : ''), { raw: true });
    }
    pulseSearchFieldAndFocus(appState, dom);
  });

  const includeSubtaxaCheckbox = document.getElementById('include-subtaxa');
  if (includeSubtaxaCheckbox) {
    includeSubtaxaCheckbox.addEventListener('change', () => {
      fetchResults(dom.input.value, appState, dom, callbacks);
    });
  }

  if (dom.placeInput) {
    // Debounces lagringen til localStorage (samme mønster som radiusHentTimer
    // under) — uten den skriver hvert enkelt tastetrykk i et manuelt innslått
    // stedsnavn synkront til disk.
    let placeInputSaveTimer = null;
    dom.placeInput.addEventListener('input', () => {
      // Manuell redigering fjerner alltid ID — ID kjem berre frå dropdown-val
      avsluttEtterregistrering();
      appState.currentPlaceId = null;
      dom.placeInput.dataset.autofilled = 'false';
      appState.currentPlaceName = dom.placeInput.value;
      clearTimeout(placeInputSaveTimer);
      const name = appState.currentPlaceName;
      placeInputSaveTimer = setTimeout(() => {
        if (name.trim()) saveCurrentPlace(name, null);
        else clearCurrentPlace();
      }, 400);
      updateSectionStates(appState, dom);
    });
  }
  if (dom.countInput) {
    dom.countInput.addEventListener('input', () => updateSectionStates(appState, dom));
  }
  if (dom.countEstimatedRow && loadAllowEstimatedCount()) {
    dom.countEstimatedRow.style.display = 'flex';
  }
  if (dom.countUnknownRow && loadAllowUnknownCount()) {
    dom.countUnknownRow.style.display = 'flex';
  }
  if (dom.countUnknownCheckbox) {
    dom.countUnknownCheckbox.addEventListener('change', () => {
      if (dom.countUnknownCheckbox.checked) {
        dom.countInput.value = '';
      }
      updateSectionStates(appState, dom);
    });
  }
  if (dom.input) {
    dom.input.addEventListener('input', () => updateSectionStates(appState, dom));
  }

  // Søkefelt
  dom.input.addEventListener('input', () => {
    // Ved første tastetrykk etter registrering - nullstill state
    // IKKE tøm feltet - .select() gjør at første tastetrykk automatisk erstatter teksten
    if (dom.input.dataset.pendingClear === 'true') {
      dom.input.dataset.pendingClear = 'false';
      appState.selectedSpecies = null;
      dom.input.classList.remove('species-selected');
      updateSectionStates(appState, dom);
    }

    if (appState.searchPulseTimeout) {
      clearTimeout(appState.searchPulseTimeout);
      appState.searchPulseTimeout = null;
    }
    dom.input.classList.remove('field-highlight');

    if (appState.selectedSpecies) {
      appState.selectedSpecies = null;
      dom.input.classList.remove('species-selected');
      dom.countInput.disabled = true;
      dom.countInput.value = '';
      dom.activitySelect.disabled = true;
      dom.activitySubmitBtn.disabled = true;
      dom.ageSelect.disabled = true;
      dom.genderSelect.disabled = true;
      // Denne handleren kjører etter listeneren over (samme event) som allerede
      // kalte updateSectionStates() med den GAMLE arten — sjeldenhetsboksen ville
      // ellers blitt hengende synlig for en art brukeren nettopp forlot.
      updateSectionStates(appState, dom);
    }
    if (appState.debounceTimer) {
      clearTimeout(appState.debounceTimer);
    }
    appState.debounceTimer = setTimeout(() => {
      fetchResults(dom.input.value, appState, dom, callbacks);
    }, 300);
  });

  dom.input.addEventListener('focus', () => {
    // Re-select teksten hvis pendingClear (hvis bruker klikker i stedet for å skrive)
    if (dom.input.dataset.pendingClear === 'true') {
      dom.input.select();
    } else if (appState.selectedSpecies) {
      dom.input.select();
    }
  });

  dom.input.addEventListener('keydown', (e) => {
    if (!appState.currentResults.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      appState.activeIndex = (appState.activeIndex + 1) % appState.currentResults.length;
      renderResults(appState, dom);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      appState.activeIndex = (appState.activeIndex - 1 + appState.currentResults.length) % appState.currentResults.length;
      renderResults(appState, dom);
    } else if (e.key === 'Enter') {
      if (appState.activeIndex >= 0) {
        e.preventDefault();
        chooseItem(appState.activeIndex, appState, dom, callbacks);
      }
    }
  });

  dom.countInput.addEventListener('keydown', (e) => {
    // Tillat kun sifre, navigasjon og kontrolltaster
    const allowed = ['Backspace', 'Delete', 'Tab', 'Enter', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!allowed.includes(e.key) && !e.ctrlKey && !e.metaKey && !/^[0-9]$/.test(e.key)) {
      e.preventDefault();
      return;
    }
    if (e.key !== 'Enter') return;
    if (!appState.selectedSpecies) return;
    const raw = dom.countInput.value.trim();
    const num = parseInt(raw, 10);
    if (!raw || isNaN(num) || num <= 0) return;
    if (dom.activitySelect && !dom.activitySelect.disabled) {
      dom.activitySelect.focus();
    }
  });

  if (dom.activitySubmitBtn) {
    dom.activitySubmitBtn.addEventListener('click', commitFromActivity);
  }

  if (dom.activitySelect) {
    dom.activitySelect.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') commitFromActivity();
    });
    // Fjernet auto-commit ved dropdown-endring - bruker må klikke grønn knapp
    // Pills (hurtigvalg) lagrer fortsatt umiddelbart
  }

  // Kartvalg for aktiv plass: et eventuelt gammelt utkast fra «Rediger
  // gruppe» skal ikke få dette valget.
  const apneKartForAktivPlass = () => {
    hentOgFjernVentendeKartvalg();
    hentOgFjernVentendeEditKartvalg();
    // Kartet åpner på lokaliteten valgt i ①, når posisjonen er kjent.
    handleOpenMapImmediately({ fokus: valgtLokalitetMedPosisjon() });
  };

  if (dom.locMapBtn) {
    dom.locMapBtn.style.display = '';
    dom.locMapBtn.addEventListener('click', apneKartForAktivPlass);
  }

  const locPinnedMapBtn = document.getElementById('loc-pinned-map-btn');
  if (locPinnedMapBtn) {
    locPinnedMapBtn.addEventListener('click', apneKartForAktivPlass);
  }

// Oppdater stil på kart-ikonet basert på posisjon. Knappen er alltid synlig
// og åpner kartet umiddelbart. Her styres den «aktive» glødende stilen som viser om
// vi har en GPS-posisjon klar.
function updateMapBtnVisibility() {
  const mapButtons = [dom.locMapBtn, document.getElementById('loc-pinned-map-btn')].filter(Boolean);
  const hasPos = appState.currentPosition && typeof appState.currentPosition.lat === 'number' && typeof appState.currentPosition.lon === 'number';

  mapButtons.forEach((btn) => {
    btn.style.display = '';
    if (hasPos) {
      btn.style.background = 'var(--accent)';
      btn.style.color = 'white';
      btn.style.borderColor = 'var(--accent)';
      btn.style.boxShadow = '0 0 0 3px #22c55e55, 0 2px 8px rgba(59,130,246,0.18)';
      btn.style.fontWeight = 'bold';
      btn.title = t('main.map_btn.show_title');
      btn.classList.add('map-btn-active');
    } else {
      btn.style.background = '';
      btn.style.color = '';
      btn.style.borderColor = '';
      btn.style.boxShadow = '';
      btn.style.fontWeight = '';
      btn.title = t('main.map_btn.open_title');
      btn.classList.remove('map-btn-active');
    }
  });
}

// Gjør funksjonen globalt tilgjengelig for andre moduler (f.eks. location.js)
window.updateMapBtnVisibility = updateMapBtnVisibility;

  if (dom.aoSizeInput) {
    const aoSizeValueEl = document.getElementById('ao-size-value');
    const renderRadiusValue = (v) => {
      if (aoSizeValueEl) aoSizeValueEl.textContent = formatRadius(v);
    };

    // Last lagret radius fra localStorage
    const savedRadius = loadAoSearchRadius();
    dom.aoSizeInput.value = savedRadius;
    appState.currentAoSizeMeters = savedRadius;
    renderRadiusValue(savedRadius);

    dom.aoSizeInput.addEventListener('input', () => {
      const v = parseFloat(dom.aoSizeInput.value);
      if (isNaN(v) || v <= 0) return;
      appState.currentAoSizeMeters = v;
      saveAoSearchRadius(v);
      renderRadiusValue(v);
    });

    // Hent lokaliteter på nytt når slideren slippes. Uten dette var radiusen
    // en innstilling uten synlig virkning: man dro den til 3 km, ingenting
    // skjedde, og man måtte gjette seg til at «Hent lokasjoner» måtte trykkes
    // på nytt for at den skulle bety noe.
    //
    // 'change' og ikke 'input': 'input' fyrer for hvert piksel man drar, og
    // ville sendt en byge med AO-kall under ett eneste dratak. 'change' fyrer
    // når brukeren slipper — ett kall per bevisst endring. Debouncen under er
    // likevel beholdt, siden tastaturnavigasjon på en range-input (piltaster)
    // sender 'change' per trinn.
    let radiusHentTimer = null;
    dom.aoSizeInput.addEventListener('change', () => {
      const v = parseFloat(dom.aoSizeInput.value);
      if (isNaN(v) || v <= 0) return;
      clearTimeout(radiusHentTimer);
      radiusHentTimer = setTimeout(() => hentLokaliteterForRadius(v), 250);
    });
  }

  if (dom.exportBtn) dom.exportBtn.addEventListener('click', () => handleExport(appState.observations, dom));
  if (dom.copyBtn) dom.copyBtn.addEventListener('click', () => handleCopy(appState.observations, dom));
  if (dom.copyOpenBtn) dom.copyOpenBtn.addEventListener('click', () => handleCopyAndOpen(appState.observations, dom));
  if (dom.shareBtn) dom.shareBtn.addEventListener('click', () => openShareDialog(appState.observations));
  if (dom.clearBtn) dom.clearBtn.addEventListener('click', () => handleClear(appState.observations, dom, callbacks));
  if (dom.aoDirectBtn) dom.aoDirectBtn.addEventListener('click', () => handleDirectSend(appState.observations, dom, callbacks));
  if (dom.showAllOnMapBtn) dom.showAllOnMapBtn.addEventListener('click', handleShowAllOnMap);

  if (dom.aoDirectAutoClear) {
    dom.aoDirectAutoClear.checked = loadAoDirectAutoClear();
    dom.aoDirectAutoClear.addEventListener('change', () => {
      saveAoDirectAutoClear(dom.aoDirectAutoClear.checked);
    });
  }
}

// ============================================================
// Initialisering
// ============================================================
async function init() {
  loadState();
  oppdaterOverforingsknapper = initArbeidslisteOverforing({
    synligeFunn: () => appState.observations,
    listeEndret: () => {
      avsluttEtterregistrering();
      loadState();
      doRenderObservations();
    },
    varsle: showToast,
    sendingPagar: aoSendingPagar,
  });

  if (dom.placeInput && !dom.placeInput.value) {
    dom.placeInput.value = '';
    appState.currentPlaceName = '';
  }

  // Sjekk om bruker har valgt lokalitet fra kartet. Kom kartturen fra
  // «Rediger gruppe», gjelder valget den gruppa og ikke aktiv plass. Utkastet
  // hentes og fjernes ved HVER innlasting, også uten kartvalg (kartet forlatt
  // med «Tilbake»), så det aldri kan kapre et senere, vanlig kartvalg. Finnes
  // ikke gruppa lenger, blir valget et vanlig plassvalg.
  const ventendeGruppe = hentOgFjernVentendeKartvalg();
  const ventendeEdit = hentOgFjernVentendeEditKartvalg();
  const selectedLocation = localStorage.getItem('selectedLocation');
  let gruppeKartvalg = null;
  let editKartvalg = null;
  if (selectedLocation) {
    const selectedLocationId = localStorage.getItem('selectedLocationId');
    const valgtId = selectedLocationId ? parseInt(selectedLocationId, 10) || selectedLocationId : null;
    if (ventendeEdit && appState.observations[ventendeEdit.index]) {
      editKartvalg = { ...ventendeEdit, placeName: selectedLocation, placeId: valgtId };
    } else if (ventendeGruppe && visitExists(appState.observations, ventendeGruppe.visitKey)) {
      gruppeKartvalg = { ...ventendeGruppe, sted: { navn: selectedLocation, id: valgtId } };
    } else {
      avsluttEtterregistrering();
      appState.currentPlaceName = selectedLocation;
      appState.currentPlaceId = valgtId;
      if (dom.placeInput) {
        dom.placeInput.value = selectedLocation;
        dom.placeInput.dataset.autofilled = 'true';
      }
      saveCurrentPlace(selectedLocation, appState.currentPlaceId);
    }
    localStorage.removeItem('selectedLocation');
    localStorage.removeItem('selectedLocationId');
  } else if (ventendeEdit && appState.observations[ventendeEdit.index]) {
    editKartvalg = ventendeEdit;
  }
  if (!selectedLocation || gruppeKartvalg || editKartvalg) {
    // Ingen eksplisitt kartvalg for aktiv plass — gjenopprett lokasjonen brukeren
    // satt FØR en reload (Mac/PC uten GPS mister ellers valget ved hver
    // Cmd+R, siden loadState() over kun kan gjette den fra siste lagrede
    // OBSERVASJON). Kun fersk innenfor CURRENT_PLACE_TTL (storage.js) —
    // en ukes gammel lokasjon skal ikke dukke opp uoppfordret.
    //
    // Bevisst prioritet: dette vinner over loadState() sin gjetning fra siste
    // observasjon, selv om den gjetningen akkurat ble satt over. Det er selve
    // poenget — den vanlige feilen er at gjetningen peker på et ELDRE sted enn
    // det brukeren nettopp valgte, ikke omvendt. Kjent, akseptert bieffekt: er
    // SISTE observasjons sted endret via redigeringsmodalen (ikke via et nytt
    // lokasjonsvalg) siden forrige eksplisitte valg, og brukeren reloader
    // innen TTL-vinduet UTEN å velge sted på nytt, vises det gamle valget i
    // ① i stedet for det nettopp redigerte. Smalt og lavt i konsekvens
    // (feilutfylt forslagsfelt, ikke feil i lagrede data) — ikke verdt
    // kompleksiteten av en ekte "hva skjedde sist"-sammenligning for dette.
    const gjeldende = loadCurrentPlace();
    if (gjeldende) {
      appState.currentPlaceName = gjeldende.placeName;
      appState.currentPlaceId = gjeldende.placeId;
      if (dom.placeInput) {
        dom.placeInput.value = gjeldende.placeName;
        dom.placeInput.dataset.autofilled = 'true';
      }
    }
  }

  setupEventListeners();

  if (dom.placeInput && !autocompleteCleanup) {
    autocompleteCleanup = initAutocomplete(
      dom.placeInput,
      (name, id, posisjon) => {
        avsluttEtterregistrering();
        appState.currentPlaceName = name;
        appState.currentPlaceId = id;
        saveCurrentPlace(name, id, posisjon);
        dom.placeInput.dataset.autofilled = 'true';
        updateSectionStates(appState, dom);
        collapseLocation();
        varsleLokalitetValgt();
      },
      () => appState.currentPosition
    );
  }

  updateSectionStates(appState, dom);

  // Gjenopprettet/sticky plass ved oppstart → vis festet kompakt linje
  if (dom.placeInput && dom.placeInput.value.trim()) {
    collapseLocation();
  }

  // Hvis lokalitet ble valgt fra kart for hovedskjemaet, sett fokus på art-feltet
  if (selectedLocation && !gruppeKartvalg && !editKartvalg) {
    pulseSearchFieldAndFocus(appState, dom);
    varsleLokalitetValgt();
  }

  initLocation(
    { locBtn: dom.locBtn, locMapBtn: dom.locMapBtn, locDot: dom.locDot, locText: dom.locText },
    handlePositionUpdate,
    appState.currentAoSizeMeters
  );

  // Initialiser opprett-lokasjon-funksjonalitet
  initCreateSite(
    () => appState.currentPosition,
    () => appState.currentPlaceName,
    (name, siteId) => {
      // Brukeren opprettet lokasjonen fordi hen er der nå — velg den automatisk
      // som gjeldende lokasjon, i stedet for å la ① stå uendret.
      makeSetCurrentPlaceAndUpdate()(name, siteId);
      // Re-hent AO-sites etter opprettelse. Radius fanges i en lokal variabel
      // FØR kallet, slik at et eventuelt radiusbytte fra brukeren mens dette
      // kallet pågår ikke feilmerker resultatet med feil radius i
      // handlePositionUpdate() sin ferskhets-sjekk (se der for begrunnelse).
      if (appState.currentPosition) {
        const radiusForDetteKallet = appState.currentAoSizeMeters;
        fetchAoSites(appState.currentPosition.lat, appState.currentPosition.lon, radiusForDetteKallet)
          .then(sites => handlePositionUpdate(appState.currentPosition, sites, radiusForDetteKallet))
          .catch(() => {});
      }
    }
  );

  doRenderObservations();

  if (gruppeKartvalg) {
    apneGruppeRedigeringForBesok(gruppeKartvalg.visitKey, gruppeKartvalg);
  } else if (editKartvalg) {
    openEditModal(appState.observations, editKartvalg.index, () => {
      doRenderObservations();
      saveState();
    }, editKartvalg);
  }

  try {
    const activities = await loadActivities();
    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = t('index.common.not_specified');
    dom.activitySelect.appendChild(noneOpt);
    activities.forEach(a => {
      const opt = document.createElement('option');
      opt.value = a.value;
      opt.dataset.aoLabel = a.label;
      opt.textContent = activityDisplayName(a.label);
      if (a.selected) opt.selected = true;
      dom.activitySelect.appendChild(opt);
    });
    renderActivityPills(dom, commitFromActivity);
  } catch (e) {
    console.error('Kunne ikke laste aktiviteter:', e);
  }

  logPageView();
  // Skal «👋 Start her»-hintet vises akkurat nå, skal det møte brukeren
  // først — ikke en teknisk nyhetsmelding om sjeldenhetsvarsel. Nyheten
  // vises normalt igjen så snart hintet er lukket (eller aldri var aktuelt).
  if (!shouldShowHint()) {
    initNewsSplash();
  }
  initFirstRunHint();
  // Hold modalfelt og Lagre over skjermtastaturet (iOS 26), se modal-tastatur.js
  initModalTastatur();
  // Gult banner når Artsobservasjoner er nede, se ao-status.js
  initAoStatus({ medEpostTips: true });
  const settLokalitet = (name, id) => {
    avsluttEtterregistrering();
    appState.currentPlaceName = name;
    appState.currentPlaceId = id;
    saveCurrentPlace(name, id);
    if (dom.placeInput) {
      dom.placeInput.value = name;
      dom.placeInput.dataset.autofilled = 'true';
    }
    updateSectionStates(appState, dom);
    collapseLocation();
    varsleLokalitetValgt();
  };
  // Talekommandoer (POC): lokasjon og art med stemmen, se tale.js
  initTale({
    state: appState,
    dom,
    settLokalitet,
    registrer: (valg) => commitObservation(appState, dom, callbacks, valg),
    visToast: showToast,
    sendingPagar: aoSendingPagar,
    oppdaterSkjema: () => updateSectionStates(appState, dom),
    lagre: () => {
      const ok = saveState();
      doRenderObservations();
      return ok;
    },
  });
  velgNaermesteFraUrl(settLokalitet);
  oppdaterVarselBjelle();
  // Tilbake fra /varsler.html via bfcache: init kjøres ikke på nytt.
  window.addEventListener('pageshow', (e) => { if (e.persisted) oppdaterVarselBjelle(); });
}

/**
 * /index.html?lokasjon=naermeste velger lokaliteten nærmest der du står, som
 * talekommandoen «sett lokasjon nærmeste», for snarveier som åpner en adresse.
 * Parameteren fjernes fra adressen, så en omlasting ikke gjentar det.
 */
async function velgNaermesteFraUrl(settLokalitet) {
  const url = new URL(location.href);
  if (url.searchParams.get('lokasjon') !== 'naermeste') return;
  url.searchParams.delete('lokasjon');
  history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  showToast(t('main.naermeste.finner'), { raw: true, duration: 10000 });
  const res = await finnNaermeste(appState.currentPosition);
  if (res.feil) {
    showToast(`❌ ${res.feil}`, { raw: true, duration: 5000 });
    return;
  }
  appState.currentPosition = res.posisjon;
  settLokalitet(res.site.name, res.site.id ?? null);
  const tekst = `📍 ${res.site.name} (${t('tale.unna', { m: Math.round(res.avstand) })})`;
  showToast(res.privatMangler ? `${tekst} — ${privatAdvarsel()}` : tekst, { raw: true, duration: res.privatMangler ? 6000 : 3000 });
}

/**
 * 🔔 når denne enheten har push-varsler på, 🔕 ellers. HTML-en starter i 🔕,
 * så en nettleser uten push (eller en service worker som aldri blir klar)
 * står trygt på «av». Leser bare lokal tilstand — ingen nettverkskall.
 */
async function oppdaterVarselBjelle() {
  const knapp = document.getElementById('varsler-header-btn');
  if (!knapp) return;
  let pa = false;
  try {
    pa = (await aktiveEmner()).length > 0;
  } catch {
    // Ukjent tilstand vises som av; siden selv forteller hva som gjelder.
  }
  const tekst = t(pa ? 'index.varsler_pa' : 'index.varsler_av');
  knapp.textContent = pa ? '🔔' : '🔕';
  const menyIkon = document.getElementById('varsler-meny-ikon');
  if (menyIkon) menyIkon.textContent = pa ? '🔔' : '🔕';
  knapp.title = tekst;
  knapp.setAttribute('aria-label', tekst);
}

/**
 * Hent AO-lokaliteter på nytt for den posisjonen vi allerede har, med en ny
 * søkeradius. Trigges når brukeren slipper radius-slideren.
 *
 * Gjenbruker bevisst den kjente posisjonen i stedet for å trykke
 * «Hent lokasjoner»-knappen på nytt: et nytt GPS-oppslag tar sekunder og ville
 * gjort en ren radiusjustering unødig treg. Radius-raden vises uansett først
 * etter at et søk har gitt treff (se updateLocationTuningVisibility), så en
 * posisjon finnes alltid når slideren er synlig.
 *
 * Radiusen fanges i en lokal variabel FØR kallet, slik at en ny dragning mens
 * dette kallet pågår ikke feilmerker resultatet med feil radius i
 * handlePositionUpdate() sin ferskhets-sjekk — samme mønster som
 * initCreateSite() sin re-henting.
 */
let radiusHentSeq = 0;

async function hentLokaliteterForRadius(radiusMeters) {
  const pos = appState.currentPosition;
  if (!pos || typeof pos.lat !== 'number' || typeof pos.lon !== 'number') return;

  const seq = ++radiusHentSeq;
  setLocationStatus(dom.locDot, dom.locText, 'pending', t('main.fetching_sites_radius', { radius: formatRadius(radiusMeters) }));

  let sites = [];
  try {
    const res = await fetchLocationsWithNetworkMode(pos.lat, pos.lon, radiusMeters, {
      ensureTokens: ensureAoPrivateSites,
      fetchOnline: fetchAoSites,
      persistOpportunistic: true,
    });
    sites = res.sites;
  } catch (e) {
    // Eksterne AO-feil degraderes stille, som ellers i appen.
    // handlePositionUpdate beholder en allerede god liste ved tomt svar.
    console.warn('Feil ved henting av AO-lokaliteter for ny radius', e);
    sites = [];
  }

  // Et eldre, tregere kall som kommer tilbake etter en nyere dragning skal
  // ikke overskrive det ferskere resultatet — og skal heller ikke stoppe
  // pulsen på statusprikken mens det nyere kallet fortsatt pågår.
  if (seq !== radiusHentSeq) return;

  handlePositionUpdate(pos, sites, radiusMeters);

  // handlePositionUpdate rører ikke statuslinja (location.js eier den
  // ellers), så pulsen må stoppes her — uten dette ble «Henter lokaliteter
  // …» stående for alltid etter en radiusjustering.
  setLocationStatus(dom.locDot, dom.locText, 'ok', t('main.sites_within_radius', { radius: formatRadius(radiusMeters) }));
}

/**
 * «Radius» og «Sortering» styrer lista over AO-lokaliteter fra GPS-søket.
 * Før det første søket finnes ingen slik liste — da er de to radene tuning av
 * noe usynlig på det aller første skjermbildet en ny bruker ser («sortering»
 * av hva?). De vises derfor først når det faktisk ligger forslag å styre.
 *
 * Flagget er bevisst enveis: radene blir stående resten av økta etter første
 * treff. Uten det ville de blinke bort hver gang et AO-kall kom tomt tilbake
 * (forbigående feil, eller brukeren snevret inn radiusen for mye) — og da
 * ville nettopp radius-slideren brukeren trenger for å rette opp forsvinne i
 * samme øyeblikk som den ble nødvendig.
 */
let harHattLokalitetsforslag = false;

function updateLocationTuningVisibility() {
  if (appState.currentAoSites && appState.currentAoSites.length) {
    harHattLokalitetsforslag = true;
  }
  const radiusRow = document.getElementById('radius-row');
  const sortRow = document.getElementById('loc-sort-row');
  // I etterregistrering er GPS-søket skrudd av helt (se updateModeUI), så det
  // finnes ingen posisjonsbasert liste å verken avgrense eller sortere.
  const vis = harHattLokalitetsforslag && !erEtterregistreringsmodus();
  if (radiusRow) radiusRow.style.display = vis ? 'flex' : 'none';
  if (sortRow) sortRow.style.display = vis ? 'flex' : 'none';
}

/**
 * Oppdater UI for modus-pill (Felt vs Etterregistrering)
 */
function updateModeUI({ beholdTid = false } = {}) {
  const modePill = document.getElementById('mode-pill');
  // Kun teksten byttes — bytte-ikonet i pillen er statisk markup og skal
  // overleve modusskiftet.
  const modePillText = document.getElementById('mode-pill-text');
  const datetimeFields = document.getElementById('datetime-fields');
  const obsDateInput = document.getElementById('obs-date');
  const obsTimeInput = document.getElementById('obs-time');

  // GPS-relaterte rader
  const locStatusRow = document.getElementById('loc-status-row');
  const gpsControlsRow = document.getElementById('gps-controls-row');
  const aoSitesDropdown = document.getElementById('ao-sites-dropdown');
  const mapBtnLabel = document.getElementById('loc-map-btn-label');
  const locBtnEl = document.getElementById('loc-btn');
  const locMapBtnEl = document.getElementById('loc-map-btn');

  if (!modePill || !datetimeFields) return;

  const isAfterMode = localStorage.getItem('afterRegistrationMode') === '1';
  modePill.title = t('main.mode_pill.title');

  if (isAfterMode) {
    if (modePillText) modePillText.textContent = t('index.mode.after');
    modePill.className = 'pill mode-pill after-mode';
    modePill.setAttribute('aria-label', t('main.mode_pill.aria_after'));
    datetimeFields.style.display = 'block';

    // Skjul GPS-relaterte rader. Knapperaden beholdes derimot SYNLIG for
    // kartknappens skyld: å finne riktig AO-lokalitet på kartet er like
    // nyttig når man etterregistrerer hjemme som ute i felt (etterspurt av
    // betatester). Kun selve «Hent lokasjoner»-knappen og statuslinja skjules —
    // GPS-posisjonen er uinteressant i seg selv her, den hentes kun i
    // bakgrunnen når kartknappen faktisk trykkes (se klikk-handleren).
    if (locStatusRow) locStatusRow.style.display = 'none';
    if (gpsControlsRow) gpsControlsRow.style.display = 'flex';
    if (locBtnEl) locBtnEl.style.display = 'none';
    if (locMapBtnEl) locMapBtnEl.style.display = '';
    // Etterregistrering: «Hent lokasjoner» er skjult, så raden har plass til den
    // lange, mest forklarende varianten.
    if (mapBtnLabel) {
      mapBtnLabel.style.display = 'inline-block';
      mapBtnLabel.textContent = t('main.mode_pill.map_select');
    }
    if (aoSitesDropdown) aoSitesDropdown.style.display = 'none';

    if (!beholdTid) {
      const today = new Date();
      const yyyy = today.getFullYear();
      const mm = String(today.getMonth() + 1).padStart(2, '0');
      const dd = String(today.getDate()).padStart(2, '0');
      if (obsDateInput) obsDateInput.value = `${yyyy}-${mm}-${dd}`;
      if (obsTimeInput) obsTimeInput.value = '';
      const obsTimeToInput = document.getElementById('obs-time-to');
      if (obsTimeToInput) obsTimeToInput.value = '';
    }
  } else {
    if (modePillText) modePillText.textContent = t('index.mode.field');
    modePill.className = 'pill mode-pill field-mode';
    modePill.setAttribute('aria-label', t('main.mode_pill.aria_field'));
    datetimeFields.style.display = 'none';

    // Vis GPS-relaterte rader
    if (locStatusRow) locStatusRow.style.display = 'flex';
    if (gpsControlsRow) gpsControlsRow.style.display = 'flex';
    // Tilbakestill det etterregistreringsmodus skrudde av over. 'flex' er
    // verdien knappen har i HTML-en — tom streng ville fjernet inline-stilen
    // og gitt knappen en annen intern layout enn resten av raden.
    if (locBtnEl) locBtnEl.style.display = 'flex';
    // Feltmodus: knappen var tidligere et bart 🗺️ uten tekst, selv om kart er
    // den ene av to hovedveier til en lokalitet. Kort etikett i stedet for
    // ingen — «Velg fra kart» får ikke plass ved siden av «Hent lokasjoner» og ➕ på
    // en 430 px-skjerm.
    if (mapBtnLabel) {
      mapBtnLabel.style.display = 'inline-block';
      mapBtnLabel.textContent = t('index.map.label');
    }
    // aoSitesDropdown styres av egen logikk
  }

  // Radius/Sortering har sin egen betingelse (finnes det forslag i det hele
  // tatt?) på toppen av modusen — begge deler avgjøres ett sted.
  updateLocationTuningVisibility();
}

/**
 * Setup modus-toggle event listener
 */
function setupModeToggle() {
  const modePill = document.getElementById('mode-pill');
  if (!modePill) return;

  modePill.addEventListener('click', () => {
    const current = localStorage.getItem('afterRegistrationMode') === '1';
    if (current) {
      localStorage.removeItem('afterRegistrationMode');
    } else {
      localStorage.setItem('afterRegistrationMode', '1');
    }
    updateModeUI();
  });
}

/**
 * Oppdater UI for 3-veis nettverksvelger (Online / Hybrid / Offline) øverst i hovedgrensesnittet
 * samt deaktivering av funksjoner som krever nettverk (Fellestur, Tidligere sendt, Mine delinger).
 */
export function updateOfflineModeUI() {
  const toggleBtn = document.getElementById('offline-mode-toggle');
  const toggleText = document.getElementById('offline-mode-toggle-text');

  const mode = getNetworkMode();
  const offline = mode === 'offline';

  if (toggleBtn) {
    toggleBtn.dataset.networkMode = mode;

    if (offline) {
      if (toggleText) toggleText.textContent = '📴 Offline';
      toggleBtn.className = 'pill offline-toggle-pill is-offline';
      toggleBtn.setAttribute('aria-label', t('main.network.offline_aria'));
      toggleBtn.title = t('main.network.offline_title');
    } else if (mode === 'hybrid') {
      if (toggleText) toggleText.textContent = '🔄 Hybrid';
      toggleBtn.className = 'pill offline-toggle-pill is-hybrid';
      toggleBtn.setAttribute('aria-label', t('main.network.hybrid_aria'));
      toggleBtn.title = t('main.network.hybrid_title');
    } else {
      if (toggleText) toggleText.textContent = '🌐 Online';
      toggleBtn.className = 'pill offline-toggle-pill is-online';
      toggleBtn.setAttribute('aria-label', t('main.network.online_aria'));
      toggleBtn.title = t('main.network.online_title');
    }
  }

  // Radiolista i ⋯-menyen speiler lagret modus, også når den er endret
  // fra kartet eller en annen fane.
  document.querySelectorAll('input[name="nettverksmodus"]').forEach((radio) => {
    radio.checked = radio.value === mode;
  });

  // Deaktiver "Fellestur", "Tidligere sendt", "Mine delinger" og
  // "Artsobservasjoner" i offline-modus — alle fire krever nettverk mot AO
  const fellesturBtn = document.getElementById('fellestur-header-btn');
  const sendtBtn = document.getElementById('tidligere-sendt-link');
  const delingerBtn = document.getElementById('mine-delinger-link');
  const artsobservasjonerBtn = document.getElementById('artsobservasjoner-nav-btn');

  [
    { el: fellesturBtn, navn: t('main.nav.fellestur') },
    { el: sendtBtn, navn: t('main.nav.sendt') },
    { el: delingerBtn, navn: t('main.nav.delinger') },
    { el: artsobservasjonerBtn, navn: t('main.nav.artsobservasjoner') },
  ].forEach(({ el, navn }) => {
    if (!el) return;
    el.classList.toggle('is-offline-disabled', offline);
    el.setAttribute('aria-disabled', offline ? 'true' : 'false');
    if (offline) {
      el.title = t('main.nav.unavailable_offline_title', { navn });
    } else {
      el.removeAttribute('title');
    }
  });
}

/**
 * Avskjær klikk på nettverksavhengige knapper/lenker mens appen er i offline-modus
 * og vis dialogen "Ikke tilgjengelig i offline-modus!".
 */
function setupOfflineDisabledInterceptors() {
  // `onAllowed` kjører i stedet for elementets egen standardoppførsel når
  // IKKE offline — brukt av Artsobservasjoner-knappen under, som er en
  // <button> uten href og derfor ikke har noen standardnavigasjon å falle
  // tilbake på i det hele tatt.
  const intercept = (el, navn, onAllowed) => {
    if (!el) return;
    el.addEventListener('click', (e) => {
      if (isOfflineMode()) {
        e.preventDefault();
        e.stopPropagation();
        showOfflineNotAvailableDialog(
          t('main.offline_dialog.title'),
          t('main.offline_dialog.body', { navn })
        );
      } else if (onAllowed) {
        onAllowed();
      }
    });
  };

  intercept(document.getElementById('fellestur-header-btn'), t('main.nav.fellestur'));
  intercept(document.getElementById('tidligere-sendt-link'), t('main.nav.sendt'));
  intercept(document.getElementById('mine-delinger-link'), t('main.nav.delinger'));
  intercept(document.getElementById('artsobservasjoner-nav-btn'), t('main.nav.artsobservasjoner'), () => {
    location.href = '/artsobservasjoner.html';
  });
}

/**
 * Nettverksvelgeren: radiolista i ⋯-menyen setter modus. Pillen i toppraden
 * vises bare utenom Hybrid, og åpner lista i stedet for å bytte selv.
 */
function setupOfflineModeToggle() {
  const toggleBtn = document.getElementById('offline-mode-toggle');
  const headerMenu = document.getElementById('header-menu');

  toggleBtn?.addEventListener('click', () => {
    if (!headerMenu) return;
    headerMenu.open = true;
    headerMenu.querySelector('input[name="nettverksmodus"]:checked')?.focus();
  });

  document.querySelectorAll('input[name="nettverksmodus"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      if (!radio.checked) return;
      if (headerMenu) headerMenu.open = false;
      vedNyNettverksmodus(setNetworkMode(radio.value));
    });
  });
}

async function vedNyNettverksmodus(nextMode) {
    updateOfflineModeUI();

    if (nextMode === 'offline') {
      try {
        const offlineSites = await getAllOfflineLocations();
        if (offlineSites.length > 0) {
          appState.currentAoSites = setAoSiteSuggestions(
            offlineSites,
            appState.currentPosition,
            erEtterregistreringsmodus() ? null : dom.aoSitesDropdown,
            dom.aoSitesEl,
            dom.placeInput,
            makeSetCurrentPlaceAndUpdate(),
            appState.currentAoSizeMeters,
            appState.locationSortMode,
          );
          updateLocationTuningVisibility();
        }
        showToast(t('main.offline_mode_activated', { count: offlineSites.length }), {
          raw: true,
          duration: MODE_SPLASH_DURATION_MS,
        });
      } catch (e) {
        console.warn('Kunne ikke laste offline-lokaliteter:', e);
        showToast(t('main.offline_aktivert'), {
          raw: true,
          duration: MODE_SPLASH_DURATION_MS,
        });
      }
    } else if (nextMode === 'hybrid') {
      try {
        const offlineSites = await getAllOfflineLocations();
        if ((!appState.currentAoSites || !appState.currentAoSites.length) && offlineSites.length > 0) {
          appState.currentAoSites = setAoSiteSuggestions(
            offlineSites,
            appState.currentPosition,
            erEtterregistreringsmodus() ? null : dom.aoSitesDropdown,
            dom.aoSitesEl,
            dom.placeInput,
            makeSetCurrentPlaceAndUpdate(),
            appState.currentAoSizeMeters,
            appState.locationSortMode,
          );
          updateLocationTuningVisibility();
        }
      } catch (_) {
        // Ignorer
      }
      showToast(t('main.hybrid_mode_activated'), {
        raw: true,
        duration: MODE_SPLASH_DURATION_MS,
      });
    } else {
      showToast(t('main.online_aktivert'), {
        raw: true,
        duration: MODE_SPLASH_DURATION_MS,
      });
    }
}

// Synkroniser knappen umiddelbart ved modul-evaluering (før DOMContentLoaded)
updateOfflineModeUI();
// Statisk data-i18n-markup i index.html (nav-lenker, modaler, placeholders) -
// må kjøres selv ved første lasting, ikke bare ved et senere språkbytte.
applyTranslations();
document.title = t('index.page_title');

// De elementene over som er EGEN-styrt av app-tilstand i tillegg til språk
// (AO-badge, modus-pille, nettverksmodus-knapp, kart-knapp) eies av sine egne
// oppdateringsfunksjoner (allerede t()-baserte) - data-i18n ville kjempet med
// dem om state endret seg mens siden stod i et annet språk. Kjør dem på nytt
// her i stedet, slik at et språkbytte også oppdaterer DEM riktig.
document.addEventListener('i18n:language-changed', () => {
  updateAoDirectVisibility();
  updateModeUI({ beholdTid: true });
  document.title = t('index.page_title');
  dom.input.placeholder = t(dom.input.disabled ? 'search.location_first' : 'index.search_placeholder');
  updateOfflineModeUI();
  updateMapBtnVisibility();
  for (const opt of dom.activitySelect.options) {
    opt.textContent = opt.value === '' ? t('index.common.not_specified') : activityDisplayName(opt.dataset.aoLabel);
  }
  renderActivityPills(dom, commitFromActivity);
  doRenderObservations();
});

document.addEventListener('artsnavn:lastet', () => doRenderObservations());

// Gjenopprettet fra bfcache (tilbake-knappen) eller vanlig navigasjon —
// les innlogging og nettverksmodus på nytt så badge og modusvelger aldri er utdatert.
window.addEventListener('pageshow', () => {
  if (document.documentElement.lang !== getLanguage()) {
    applyTranslations();
    document.dispatchEvent(new CustomEvent('i18n:language-changed', { detail: { language: getLanguage() } }));
  }
  renderAoDirectVisibility();
  updateOfflineModeUI();
  syncNetworkModeToServiceWorker(getNetworkMode()).catch(() => {});
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') renderAoDirectVisibility();
});

window.addEventListener('network_mode_changed', () => {
  updateOfflineModeUI();
});

window.addEventListener('storage', (e) => {
  if (!e || !e.key || ['ao_username', 'ao_password', 'ao_tokens', 'aoModus_v1', FORNAVN_NOKKEL].includes(e.key)) {
    renderAoDirectVisibility();
  }
  if (!e || !e.key || e.key === 'network_mode_v1' || e.key === 'offline_mode_v1') {
    updateOfflineModeUI();
  }
});

window.addEventListener('DOMContentLoaded', () => {
  // Service Worker registreres og synkroniseres av offline-db.js (samme URL på alle sider)
  syncNetworkModeToServiceWorker(getNetworkMode()).catch(() => {});

  updateSubtaxaCheckboxState();
  init();
  updateMapBtnVisibility();
  updateModeUI();
  setupModeToggle();
  updateOfflineModeUI();
  setupOfflineModeToggle();
  setupOfflineDisabledInterceptors();
  updateAoDirectVisibility();
  setupFellesturBanner();

  // Hvis appen starter i Offline- eller Hybrid-modus, forhåndslast lagrede lokaliteter fra IndexedDB
  if (isOfflineMode() || isHybridMode()) {
    getAllOfflineLocations()
      .then((offlineSites) => {
        if (offlineSites && offlineSites.length > 0 && (!appState.currentAoSites || appState.currentAoSites.length === 0)) {
          appState.currentAoSites = offlineSites;
        }
      })
      .catch(() => {});
  }
});
