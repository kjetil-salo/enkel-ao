/**
 * «✎ Rediger observasjon»-modalen i observasjonslisten (③). Erstatter tidligere
 * navigering til edit.html — samme felt, men vises som modal over index.html i
 * stedet for en egen side. Gjenbruker photo-picker.js og coobserver-picker.js,
 * som også brukes av registrerings-modalen (✎ Flere felt i ②).
 */
import {
  saveObservations,
  lastSaveError,
  activityDisplayName,
  activityBokmalName,
  loadAllowUnknownCount,
  speciesDisplayName,
  loadLastKnownPosition,
} from './storage.js';
import { initPhotoPicker } from './photo-picker.js?v=v1.76.11';
import { initCoObserverPicker } from './coobserver-picker.js';
import { initProjectPicker, lagreProsjekt } from './project-picker.js?v=v1.76.11';
import { isoToDate, isoToTime, updateDateTimeInIso } from './datetime-helpers.js';
import { sokArter, buildSpeciesResultItem } from './species-search.js?v=v1.76.11';
import { t } from './i18n.js';
import { fetchAoSites, ensureAoPrivateSites } from './api.js?v=v1.76.11';
import { DEFAULT_MAP_CENTER, setAoSiteSuggestions, openMapPage } from './location.js?v=v1.76.11';
import { initAutocomplete } from './autocomplete.js?v=v1.76.11';
import { isOfflineMode, getAllOfflineLocations, fetchLocationsWithNetworkMode } from './offline-db.js?v=v1.76.11';
import {
  getPlaceKey,
  getObservationVisitKey,
  resolveVisitIdForNewObservation,
} from './visits.js';

let els = null;
let photoPicker = null;
let coObserverPicker = null;
let projectPicker = null;
let prosjektEndret = false;
let activitiesPromise = null;
let currentObservations = null;
let currentIdx = null;
let currentOnSaved = null;

// Tilstand for artssøk i modalen — eksisterende art vises med «Bytt art»-knapp
// tilsvarende sendt.html, og artssøket krever eksplisitt valg fra artslista.
let originalSpecies = null;
let selectedSpecies = null;
let previousSelectedSpecies = null;
let speciesResults = [];
let speciesActiveIndex = -1;
let speciesDebounceTimer = null;
let speciesSearchSeq = 0;

// Tilstand for lokasjonsendring (GPS-nål, autocomplete og karttur)
const VENTENDE_EDIT_KARTVALG_NOKKEL = 'editModalPendingMap_v1';
let selectedPlaceId = null;
let gpsSearchSeq = 0;
let lastGpsPosition = null;
let lastGpsSites = [];

function lagreVentendeEditKartvalg(utkast) {
  try {
    sessionStorage.setItem(VENTENDE_EDIT_KARTVALG_NOKKEL, JSON.stringify(utkast));
  } catch {
    try {
      const utenBilde = { ...utkast, photo: undefined };
      sessionStorage.setItem(VENTENDE_EDIT_KARTVALG_NOKKEL, JSON.stringify(utenBilde));
    } catch {
      // sessionStorage utilgjengelig — kartvalget blir da et vanlig plassvalg
    }
  }
}

export function hentOgFjernVentendeEditKartvalg() {
  try {
    const raw = sessionStorage.getItem(VENTENDE_EDIT_KARTVALG_NOKKEL);
    sessionStorage.removeItem(VENTENDE_EDIT_KARTVALG_NOKKEL);
    const utkast = raw ? JSON.parse(raw) : null;
    return utkast && typeof utkast.index === 'number' ? utkast : null;
  } catch {
    return null;
  }
}

function isOpen() {
  return !!(els && els.modal.style.display === 'flex');
}

function queryEls() {
  return {
    modal: document.getElementById('observation-edit-modal'),
    form: document.getElementById('em-form'),
    speciesSelectedRow: document.getElementById('em-species-selected-row'),
    speciesDisplay: document.getElementById('em-species-display'),
    speciesChangeBtn: document.getElementById('em-species-change-btn'),
    speciesSearchWrap: document.getElementById('em-species-search-wrap'),
    species: document.getElementById('em-species'),
    includeSubtaxa: document.getElementById('em-include-subtaxa'),
    speciesResults: document.getElementById('em-species-results'),
    speciesEmpty: document.getElementById('em-species-empty'),
    speciesStatus: document.getElementById('em-species-status'),
    speciesError: document.getElementById('em-species-error'),
    count: document.getElementById('em-count'),
    activity: document.getElementById('em-activity'),
    age: document.getElementById('em-age'),
    gender: document.getElementById('em-gender'),
    place: document.getElementById('em-place'),
    placeGpsBtn: document.getElementById('em-place-gps-btn'),
    placeMapBtn: document.getElementById('em-place-map-btn'),
    placeStatus: document.getElementById('em-place-status'),
    placeGpsDropdown: document.getElementById('em-place-gps-dropdown'),
    date: document.getElementById('em-date'),
    timeFrom: document.getElementById('em-time-from'),
    timeTo: document.getElementById('em-time-to'),
    comment: document.getElementById('em-comment'),
    hideUntil: document.getElementById('em-hide-until'),
    uncertain: document.getElementById('em-uncertain'),
    notSpontaneous: document.getElementById('em-not-spontaneous'),
    interesting: document.getElementById('em-interesting'),
    notRefound: document.getElementById('em-not-refound'),
    notFound: document.getElementById('em-not-found'),
    secondhand: document.getElementById('em-secondhand'),
    privateComment: document.getElementById('em-private-comment'),
    cancelBtn: document.getElementById('em-cancel-btn'),
    medobsPicker: document.getElementById('em-medobs-picker'),
    medobsNewName: document.getElementById('em-medobs-new-name'),
    medobsAddBtn: document.getElementById('em-medobs-new-add-btn'),
  };
}

function loadActivitiesOnce() {
  if (!activitiesPromise) {
    activitiesPromise = fetch('/data/activities.json')
      .then((r) => r.json())
      .catch((e) => { console.error('Kunne ikke laste aktiviteter:', e); return []; });
  }
  return activitiesPromise;
}

function hideSpeciesResults() {
  speciesResults = [];
  speciesActiveIndex = -1;
  if (els && els.speciesResults) {
    els.speciesResults.innerHTML = '';
    els.speciesResults.hidden = true;
  }
}

function clearSpeciesError() {
  if (!els) return;
  if (els.speciesError) {
    els.speciesError.textContent = '';
    els.speciesError.hidden = true;
  }
  els.species?.classList.remove('em-species-invalid');
}

function showSpeciesError(message) {
  if (!els) return;
  if (els.speciesError) {
    els.speciesError.textContent = message;
    els.speciesError.hidden = false;
  }
  els.species?.classList.add('em-species-invalid');
}

function speciesLabel(sp) {
  return sp ? (speciesDisplayName(sp) || sp.taxonName || '') : '';
}

function sameSpecies(a, b) {
  if (!a || !b) return false;
  const aId = a.taxonId ?? a.id ?? '';
  const bId = b.taxonId ?? b.id ?? '';
  return a.taxonName === b.taxonName && String(aId) === String(bId);
}

function showSelectedSpeciesView() {
  if (!els) return;
  clearTimeout(speciesDebounceTimer);
  speciesDebounceTimer = null;
  speciesSearchSeq++;
  hideSpeciesResults();
  clearSpeciesError();
  if (els.speciesStatus) els.speciesStatus.textContent = '';
  if (els.speciesEmpty) els.speciesEmpty.style.display = 'none';
  els.species.value = '';
  els.species.classList.remove('species-selected');

  if (els.speciesDisplay) {
    els.speciesDisplay.textContent = '';
    const currentText = speciesLabel(selectedSpecies);
    if (selectedSpecies && originalSpecies && !sameSpecies(selectedSpecies, originalSpecies)) {
      const newSpan = document.createElement('span');
      newSpan.className = 'em-species-new';
      newSpan.textContent = currentText;
      const prevSpan = document.createElement('span');
      prevSpan.className = 'em-species-prev';
      prevSpan.textContent = ` (var ${speciesLabel(originalSpecies)})`;
      els.speciesDisplay.appendChild(newSpan);
      els.speciesDisplay.appendChild(prevSpan);
    } else {
      els.speciesDisplay.textContent = currentText;
    }
  }
  if (els.speciesSelectedRow) els.speciesSelectedRow.hidden = false;
  if (els.speciesSearchWrap) els.speciesSearchWrap.hidden = true;
}

function startSpeciesChange() {
  if (!els) return;
  clearTimeout(speciesDebounceTimer);
  speciesDebounceTimer = null;
  speciesSearchSeq++;
  previousSelectedSpecies = selectedSpecies ? { ...selectedSpecies } : null;
  selectedSpecies = null;
  hideSpeciesResults();
  clearSpeciesError();
  if (els.speciesStatus) els.speciesStatus.textContent = '';
  if (els.speciesEmpty) els.speciesEmpty.style.display = 'none';
  if (els.speciesSelectedRow) els.speciesSelectedRow.hidden = true;
  if (els.speciesSearchWrap) els.speciesSearchWrap.hidden = false;
  els.species.value = '';
  els.species.classList.remove('species-selected');
  if (isOpen()) els.species.focus();
}

function chooseSpeciesItem(index) {
  const item = speciesResults[index];
  if (!item || !els) return;

  selectedSpecies = { ...item };
  previousSelectedSpecies = { ...item };
  showSelectedSpeciesView();
  if (els.speciesChangeBtn && typeof els.speciesChangeBtn.focus === 'function') {
    els.speciesChangeBtn.focus();
  }
}

function renderSpeciesResults() {
  if (!els || !els.speciesResults) return;
  els.speciesResults.innerHTML = '';

  if (!speciesResults.length) {
    els.speciesResults.hidden = true;
    return;
  }

  speciesResults.forEach((item, index) => {
    const div = buildSpeciesResultItem(item, index === speciesActiveIndex, () => {
      chooseSpeciesItem(index);
    });
    els.speciesResults.appendChild(div);
  });

  els.speciesResults.hidden = false;
  const activeEl = els.speciesResults.querySelector('[aria-selected="true"]');
  if (activeEl && typeof activeEl.scrollIntoView === 'function') {
    activeEl.scrollIntoView({ block: 'nearest' });
  }
}

async function runSpeciesSearch(term) {
  if (!els) return;
  const seq = ++speciesSearchSeq;
  const q = (term || '').trim();

  if (q.length < 2) {
    hideSpeciesResults();
    if (els.speciesStatus) els.speciesStatus.textContent = '';
    if (els.speciesEmpty) {
      els.speciesEmpty.style.display = q.length ? 'block' : 'none';
      if (q.length) els.speciesEmpty.textContent = 'Skriv litt mer for å få treff.';
    }
    return;
  }

  if (els.speciesEmpty) els.speciesEmpty.style.display = 'none';
  const includeSubtaxa = Boolean(els.includeSubtaxa && els.includeSubtaxa.checked);

  const res = await sokArter(q, {
    includeSubtaxa,
    onAoStart: () => {
      if (seq === speciesSearchSeq && els.speciesStatus) {
        els.speciesStatus.textContent = 'Søker i Artsobservasjoner …';
      }
    },
  });

  if (seq !== speciesSearchSeq || !isOpen()) return;
  if (els.speciesStatus) els.speciesStatus.textContent = '';

  speciesResults = res.results;
  speciesActiveIndex = speciesResults.length ? 0 : -1;
  renderSpeciesResults();

  if (els.speciesEmpty) {
    if (!speciesResults.length) {
      els.speciesEmpty.style.display = 'block';
      if (res.source === 'offline_empty') {
        els.speciesEmpty.textContent = 'Ingen treff i offline-listen.';
      } else if (res.source === 'ao') {
        els.speciesEmpty.textContent = 'Ingen treff fra Artsobservasjoner.';
      } else {
        els.speciesEmpty.textContent = 'Ingen treff i lokal artsliste.';
      }
    } else {
      els.speciesEmpty.style.display = 'none';
    }
  }
}

function hidePlaceGpsDropdown() {
  if (els && els.placeGpsDropdown) {
    els.placeGpsDropdown.innerHTML = '';
    els.placeGpsDropdown.style.display = 'none';
  }
}

function setPlaceStatus(message) {
  if (!els || !els.placeStatus) return;
  if (!message) {
    els.placeStatus.textContent = '';
    els.placeStatus.style.display = 'none';
  } else {
    els.placeStatus.textContent = message;
    els.placeStatus.style.display = 'block';
  }
}

async function applyGpsSitesForPosition(pos, seq) {
  let sites = [];
  try {
    if (isOfflineMode()) {
      sites = await getAllOfflineLocations().catch(() => []);
    } else {
      const res = await fetchLocationsWithNetworkMode(pos.lat, pos.lon, 1000, {
        ensureTokens: ensureAoPrivateSites,
        fetchOnline: fetchAoSites,
        persistOpportunistic: true,
      });
      sites = res.sites || [];
    }
  } catch (err) {
    console.warn('Feil ved henting av AO-lokaliteter i redigeringsmodal', err);
    sites = [];
  }

  if (seq !== gpsSearchSeq || !isOpen()) return;
  lastGpsSites = sites;

  const filtered = setAoSiteSuggestions(
    sites,
    pos,
    els.placeGpsDropdown,
    els.placeStatus,
    els.place,
    (name, siteId) => {
      selectedPlaceId = siteId ?? null;
      setPlaceStatus('');
    },
    1000,
    'standard',
    { includeOthersPrivate: false },
  );

  if (filtered && filtered.length) {
    const accStr = pos && typeof pos.accuracy === 'number' ? ` (±${Math.round(pos.accuracy)} m)` : '';
    setPlaceStatus(`${t('location.fetched_prefix')}${accStr}`);
  }
}

async function runEditModalGpsSearch() {
  if (!els || !els.placeGpsBtn) return;
  const seq = ++gpsSearchSeq;
  hidePlaceGpsDropdown();

  if (isOfflineMode()) {
    const fallbackPos = lastGpsPosition || loadLastKnownPosition() || { ...DEFAULT_MAP_CENTER, isFallback: true };
    els.placeGpsBtn.disabled = true;
    setPlaceStatus(t('location.fetching'));
    try {
      await applyGpsSitesForPosition(fallbackPos, seq);
    } finally {
      if (seq === gpsSearchSeq && els && els.placeGpsBtn) els.placeGpsBtn.disabled = false;
    }
    return;
  }

  if (typeof navigator === 'undefined' || !navigator.geolocation || typeof navigator.geolocation.getCurrentPosition !== 'function') {
    setPlaceStatus(t('location.not_supported'));
    return;
  }

  els.placeGpsBtn.disabled = true;
  setPlaceStatus(t('location.fetching'));

  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      if (seq !== gpsSearchSeq || !isOpen()) return;
      const coords = {
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
      };
      lastGpsPosition = coords;
      await applyGpsSitesForPosition(coords, seq);
      if (seq === gpsSearchSeq && els && els.placeGpsBtn) els.placeGpsBtn.disabled = false;
    },
    async (err) => {
      console.warn('Geolokasjon feilet i redigeringsmodal', err);
      if (seq !== gpsSearchSeq) return;
      setPlaceStatus(t('location.fetch_failed'));
      if (els && els.placeGpsBtn) els.placeGpsBtn.disabled = false;
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 },
  );
}

function handleEditModalMapClick() {
  if (!els || !currentObservations || currentIdx == null) return;
  const obs = currentObservations[currentIdx];
  if (!obs) return;

  const actOpt = els.activity && els.activity.options[els.activity.selectedIndex];
  const activityLabel = (actOpt && actOpt.value !== '')
    ? activityBokmalName((actOpt.text || '').trim())
    : '';

  lagreVentendeEditKartvalg({
    index: currentIdx,
    originalTimestamp: obs.timestamp || '',
    originalSpecies,
    selectedSpecies,
    previousSelectedSpecies,
    includeSubtaxa: Boolean(els.includeSubtaxa && els.includeSubtaxa.checked),
    count: els.count.value,
    activity: activityLabel,
    age: els.age.value,
    gender: els.gender.value,
    placeName: els.place.value,
    placeId: selectedPlaceId,
    date: els.date.value,
    timeFrom: els.timeFrom.value,
    timeTo: els.timeTo.value,
    comment: els.comment.value,
    hideUntil: els.hideUntil.value,
    uncertain: els.uncertain.checked,
    notSpontaneous: els.notSpontaneous.checked,
    interesting: els.interesting.checked,
    notRefound: els.notRefound.checked,
    notFound: els.notFound.checked,
    secondhand: els.secondhand.checked,
    privateComment: els.privateComment.value,
    coObservers: coObserverPicker ? coObserverPicker.getSelected() : [],
    project: projectPicker ? projectPicker.getValue() : null,
    prosjektEndret,
    photo: photoPicker ? photoPicker.getValue() : undefined,
  });

  let userPos = null;
  if (obs.position && typeof obs.position.lat === 'number' && typeof obs.position.lon === 'number') {
    userPos = obs.position;
  } else if (lastGpsPosition && typeof lastGpsPosition.lat === 'number' && typeof lastGpsPosition.lon === 'number') {
    userPos = lastGpsPosition;
  } else {
    userPos = loadLastKnownPosition() || { ...DEFAULT_MAP_CENTER, isFallback: true };
  }

  openMapPage(userPos, lastGpsSites, 1000, { hideOthersPrivate: true });
}

function closeModal() {
  clearTimeout(speciesDebounceTimer);
  speciesDebounceTimer = null;
  speciesSearchSeq++;
  gpsSearchSeq++;
  selectedPlaceId = null;
  originalSpecies = null;
  selectedSpecies = null;
  previousSelectedSpecies = null;
  hideSpeciesResults();
  hidePlaceGpsDropdown();
  setPlaceStatus('');
  clearSpeciesError();
  if (els) {
    if (els.speciesStatus) els.speciesStatus.textContent = '';
    if (els.speciesEmpty) els.speciesEmpty.style.display = 'none';
    els.species.value = '';
    els.species?.classList.remove('species-selected');
    if (els.speciesSelectedRow) els.speciesSelectedRow.hidden = false;
    if (els.speciesSearchWrap) els.speciesSearchWrap.hidden = true;
  }
  els.modal.style.display = 'none';
  currentObservations = null;
  currentIdx = null;
  currentOnSaved = null;
}

function ensureInit() {
  if (els) return;
  els = queryEls();

  photoPicker = initPhotoPicker({
    fileInput: document.getElementById('em-photo'),
    pickBtn: document.getElementById('em-photo-pick-btn'),
    pasteBtn: document.getElementById('em-photo-paste-btn'),
    editBtn: document.getElementById('em-photo-edit-btn'),
    previewWrap: document.getElementById('em-photo-preview-wrap'),
    previewImg: document.getElementById('em-photo-preview'),
    removeBtn: document.getElementById('em-photo-remove-btn'),
  }, isOpen);

  coObserverPicker = initCoObserverPicker({
    container: els.medobsPicker,
    newNameInput: els.medobsNewName,
    addBtn: els.medobsAddBtn,
  });

  projectPicker = initProjectPicker({
    input: document.getElementById('em-project'),
    list: document.getElementById('em-project-list'),
    clearBtn: document.getElementById('em-project-clear'),
    onChange: () => { prosjektEndret = true; },
  });

  if (els.speciesChangeBtn) {
    els.speciesChangeBtn.addEventListener('click', startSpeciesChange);
  }

  els.species.addEventListener('input', () => {
    selectedSpecies = null;
    els.species.classList.remove('species-selected');
    clearSpeciesError();
    clearTimeout(speciesDebounceTimer);
    speciesDebounceTimer = setTimeout(() => {
      runSpeciesSearch(els.species.value);
    }, 250);
  });

  els.species.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && speciesResults.length) {
      e.preventDefault();
      speciesActiveIndex = (speciesActiveIndex + 1) % speciesResults.length;
      renderSpeciesResults();
    } else if (e.key === 'ArrowUp' && speciesResults.length) {
      e.preventDefault();
      speciesActiveIndex = (speciesActiveIndex - 1 + speciesResults.length) % speciesResults.length;
      renderSpeciesResults();
    } else if (e.key === 'Enter') {
      if (els.speciesResults && !els.speciesResults.hidden && speciesResults.length && speciesActiveIndex >= 0) {
        e.preventDefault();
        chooseSpeciesItem(speciesActiveIndex);
      } else if (!selectedSpecies) {
        e.preventDefault();
        clearTimeout(speciesDebounceTimer);
        runSpeciesSearch(els.species.value);
      }
    }
  });

  if (els.includeSubtaxa) {
    els.includeSubtaxa.addEventListener('change', () => {
      if (els.species.value.trim().length >= 2) {
        clearTimeout(speciesDebounceTimer);
        runSpeciesSearch(els.species.value);
      }
    });
  }

  if (els.place) {
    initAutocomplete(
      els.place,
      (name, id) => {
        selectedPlaceId = id ?? null;
        hidePlaceGpsDropdown();
      },
      () => {
        const obs = currentObservations && currentObservations[currentIdx];
        if (obs && obs.position && typeof obs.position.lat === 'number' && typeof obs.position.lon === 'number') {
          return obs.position;
        }
        return lastGpsPosition || loadLastKnownPosition() || null;
      },
      { hideOthersPrivate: true },
    );
    els.place.addEventListener('input', () => {
      selectedPlaceId = null;
    });
  }

  if (els.placeGpsBtn) {
    els.placeGpsBtn.addEventListener('click', runEditModalGpsSearch);
  }

  if (els.placeMapBtn) {
    els.placeMapBtn.addEventListener('click', handleEditModalMapClick);
  }

  els.cancelBtn.addEventListener('click', closeModal);
  els.modal.addEventListener('click', (e) => {
    if (e.target === els.modal) {
      closeModal();
      return;
    }
    if (!e.target.closest('.em-species-field')) {
      hideSpeciesResults();
    }
    if (!e.target.closest('.em-place-field')) {
      hidePlaceGpsDropdown();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) {
      if (els.placeGpsDropdown && els.placeGpsDropdown.style.display !== 'none') {
        hidePlaceGpsDropdown();
        return;
      }
      if (els.speciesResults && !els.speciesResults.hidden) {
        hideSpeciesResults();
        return;
      }
      if (els.speciesSearchWrap && !els.speciesSearchWrap.hidden && previousSelectedSpecies) {
        selectedSpecies = { ...previousSelectedSpecies };
        showSelectedSpeciesView();
        if (els.speciesChangeBtn && typeof els.speciesChangeBtn.focus === 'function') {
          els.speciesChangeBtn.focus();
        }
        return;
      }
      closeModal();
    }
  });

  els.form.addEventListener('submit', handleSubmit);
}

async function populateActivitySelect(currentActivity) {
  const activities = await loadActivitiesOnce();
  els.activity.innerHTML = '';
  const noneOpt = document.createElement('option');
  noneOpt.value = '';
  noneOpt.textContent = t('index.common.not_specified');
  els.activity.appendChild(noneOpt);
  activities.forEach((a) => {
    const opt = document.createElement('option');
    opt.value = a.value;
    opt.textContent = activityDisplayName(a.label);
    els.activity.appendChild(opt);
  });
  if (currentActivity) {
    // Sammenlign på kanonisk bokmål-form uansett hva som faktisk vises i
    // <option>-teksten (bokmål eller nynorsk) - unngår å måtte stashe
    // bokmål-originalen i en egen data-attributt per element.
    const targetNb = activityBokmalName(currentActivity.trim());
    for (let i = 0; i < els.activity.options.length; i++) {
      if (activityBokmalName(els.activity.options[i].text.trim()) === targetNb) {
        els.activity.selectedIndex = i;
        break;
      }
    }
  } else {
    els.activity.selectedIndex = 0; // «Ikke oppgitt» — funnet har genuint ingen aktivitet
  }
}

/**
 * Åpne redigeringsmodalen for observations[index].
 * @param {Array} observations - samme array-referanse som resten av appen bruker
 * @param {number} index
 * @param {() => void} onSaved - kalles etter vellykket lagring, slik at kalleren kan
 *   re-rendre listen (modalen lagrer selv til localStorage, men rendrer ikke om lista)
 */
export function openEditModal(observations, index, onSaved, draft = null) {
  ensureInit();
  const obs = observations[index];
  if (!obs) return;

  currentObservations = observations;
  currentIdx = index;
  currentOnSaved = onSaved;

  clearTimeout(speciesDebounceTimer);
  speciesDebounceTimer = null;
  speciesSearchSeq++;
  gpsSearchSeq++;
  hideSpeciesResults();
  hidePlaceGpsDropdown();
  setPlaceStatus('');
  clearSpeciesError();
  if (els.speciesStatus) els.speciesStatus.textContent = '';
  if (els.speciesEmpty) els.speciesEmpty.style.display = 'none';

  if (draft) {
    originalSpecies = draft.originalSpecies ? { ...draft.originalSpecies } : null;
    selectedSpecies = draft.selectedSpecies ? { ...draft.selectedSpecies } : null;
    previousSelectedSpecies = draft.previousSelectedSpecies ? { ...draft.previousSelectedSpecies } : null;
  } else {
    originalSpecies = (obs.species && obs.species.taxonName) ? { ...obs.species } : null;
    selectedSpecies = originalSpecies ? { ...originalSpecies } : null;
    previousSelectedSpecies = selectedSpecies ? { ...selectedSpecies } : null;
  }
  if (els.includeSubtaxa) {
    els.includeSubtaxa.checked = draft
      ? Boolean(draft.includeSubtaxa)
      : Boolean(selectedSpecies && selectedSpecies.isSub);
  }
  if (selectedSpecies) {
    showSelectedSpeciesView();
  } else {
    startSpeciesChange();
  }

  els.count.value = draft && draft.count !== undefined ? draft.count : (obs.count != null ? obs.count : '');
  els.age.value = draft && draft.age !== undefined ? draft.age : (obs.age || '');
  els.gender.value = draft && draft.gender !== undefined ? draft.gender : (obs.gender || '');
  els.place.value = draft && draft.placeName !== undefined ? draft.placeName : (obs.placeName || '');
  selectedPlaceId = draft && draft.placeId !== undefined ? (draft.placeId ?? null) : (obs.placeId ?? null);
  els.date.value = draft && draft.date !== undefined ? draft.date : isoToDate(obs.timestamp);
  els.timeFrom.value = draft && draft.timeFrom !== undefined ? draft.timeFrom : isoToTime(obs.timestamp);
  els.timeTo.value = draft && draft.timeTo !== undefined ? draft.timeTo : isoToTime(obs.tilKlokkeslett);
  els.comment.value = draft && draft.comment !== undefined ? draft.comment : (obs.comment || '');
  els.hideUntil.value = draft && draft.hideUntil !== undefined ? draft.hideUntil : (obs.hideUntil || '');
  els.uncertain.checked = draft ? !!draft.uncertain : !!obs.uncertain;
  els.notSpontaneous.checked = draft ? !!draft.notSpontaneous : !!obs.notSpontaneous;
  els.interesting.checked = draft ? !!draft.interesting : !!obs.interesting;
  els.notRefound.checked = draft ? !!draft.notRefound : !!obs.notRefound;
  els.notFound.checked = draft ? !!draft.notFound : !!obs.notFound;
  els.secondhand.checked = draft ? !!draft.secondhand : !!obs.secondhand;
  els.privateComment.value = draft && draft.privateComment !== undefined ? draft.privateComment : (obs.privateComment || '');

  photoPicker.resetToUntouched();
  if (draft && draft.photo) {
    photoPicker.loadExisting(draft.photo);
  } else if (!draft && obs.photo) {
    photoPicker.loadExisting(obs.photo);
  }

  coObserverPicker.setSelected(draft ? draft.coObservers : obs.coObservers);

  projectPicker.setValue(draft && draft.project !== undefined ? draft.project : obs.project);
  prosjektEndret = draft ? Boolean(draft.prosjektEndret) : false;

  populateActivitySelect(draft && draft.activity !== undefined ? draft.activity : obs.activity);

  els.modal.style.display = 'flex';
  const dialog = els.modal.firstElementChild;
  if (dialog) dialog.scrollTop = 0;
}

function handleSubmit(e) {
  e.preventDefault();
  const obs = currentObservations && currentObservations[currentIdx];
  if (!obs) return;

  if ((els.speciesSearchWrap && !els.speciesSearchWrap.hidden) || !selectedSpecies || !selectedSpecies.taxonName) {
    const usePickMsg = Boolean(els.speciesSearchWrap && !els.speciesSearchWrap.hidden && previousSelectedSpecies);
    const key = usePickMsg ? 'sendt.pick_species_from_list' : 'index.em.species_required';
    const fallback = usePickMsg
      ? 'Velg en art fra trefflisten før du lagrer, eller trykk Escape for å beholde opprinnelig art.'
      : 'Du må velge art fra artslisten.';
    const msg = t(key);
    showSpeciesError(msg === key ? fallback : msg);
    els.species.focus();
    if (els.species.value.trim().length >= 2 && (!els.speciesResults || els.speciesResults.hidden)) {
      clearTimeout(speciesDebounceTimer);
      runSpeciesSearch(els.species.value);
    }
    return;
  }

  const rawCount = els.count.value.trim();
  let nyCount;
  if (!rawCount) {
    if (!loadAllowUnknownCount()) {
      alert('Du må fylle inn antall, eller skru på «Tillat ukjent antall» i innstillinger.');
      return;
    }
    nyCount = null;
  } else {
    const parsedCount = parseInt(rawCount, 10);
    if (isNaN(parsedCount) || parsedCount <= 0) {
      alert('Antall må være et positivt tall.');
      return;
    }
    nyCount = parsedCount;
  }

  const nyTimestamp = updateDateTimeInIso(obs.timestamp, els.date.value, els.timeFrom.value);
  const nyTilKlokkeslett = els.timeTo.value
    ? updateDateTimeInIso(obs.tilKlokkeslett || obs.timestamp, els.date.value, els.timeTo.value)
    : null;

  // AO underkjenner tidspunkt frem i tid — samme regel som ved registrering
  // (observation-commit.js). Uten denne kunne redigering smugle inn en
  // observasjon AO importerer, men aldri publiserer.
  const naa = new Date();
  if (new Date(nyTimestamp) > naa) {
    alert('Fra-tidspunkt er frem i tid — AO underkjenner observasjonen');
    return;
  }
  if (nyTilKlokkeslett && new Date(nyTilKlokkeslett) > naa) {
    alert('Til-tidspunkt er frem i tid — AO underkjenner observasjonen');
    return;
  }

  // Fanget ved registrering (observation-commit.js) — gjelder kun den opprinnelige
  // art+lokalitet+dato-kombinasjonen. Endres noen av dem her, kan ikke det gamle
  // AO-svaret lenger stoles på, og merket ville ellers misvisende bli hengende igjen.
  const gammelArt = obs.species && obs.species.taxonName;
  const gammelTaxonId = obs.species && (obs.species.taxonId ?? obs.species.id);
  const gammeltSted = obs.placeName;
  const gammelPlaceId = obs.placeId ?? null;
  const gammelDato = (obs.timestamp || '').slice(0, 10);

  obs.species = { ...selectedSpecies };
  const nyTaxonId = obs.species.taxonId ?? obs.species.id;
  obs.count = nyCount;

  const actOpt = els.activity.options[els.activity.selectedIndex];
  obs.activity = (actOpt && actOpt.value !== '') ? activityBokmalName((actOpt.text || '').trim()) : '';
  obs.age = els.age.value || '';
  obs.gender = els.gender.value || '';
  obs.placeName = els.place.value.trim();
  if (selectedPlaceId) {
    obs.placeId = selectedPlaceId;
  } else {
    delete obs.placeId;
  }

  const nyPlaceId = obs.placeId ?? null;
  const gammelVisitKey = getObservationVisitKey(obs);
  const andreObs = currentObservations.filter((_, i) => i !== currentIdx);
  // Samme sted når begge har placeId og den er lik, eller når minst én mangler
  // placeId og navnet er likt. Ellers ville en obs som bare hadde stedsnavn,
  // blitt flyttet ut av besøket sitt idet samme sted ble valgt fra lista.
  const harId = (id) => id !== null && id !== undefined && String(id).trim() !== '';
  const sammeLokalitet = (aNavn, aId, bNavn, bId) => (harId(aId) && harId(bId)
    ? getPlaceKey(aNavn, aId) === getPlaceKey(bNavn, bId)
    : getPlaceKey(aNavn, null) === getPlaceKey(bNavn, null));
  const harAnnenLokalitetISammeBesok = andreObs.some((o) => (
    getObservationVisitKey(o) === gammelVisitKey
    && !sammeLokalitet(o.placeName, o.placeId, obs.placeName, nyPlaceId)
  ));
  if (!sammeLokalitet(gammeltSted, gammelPlaceId, obs.placeName, nyPlaceId) || harAnnenLokalitetISammeBesok) {
    // Observasjonslista grupperer på visitId. Når en enkelt observasjon flyttes
    // til en annen lokalitet (eller allerede står i et besøk for en annen
    // lokalitet) må den knyttes til et åpent besøk på ny lokalitet (eller et
    // nytt besøk der), ellers blir den liggende under gammel lokalitet.
    const tidspunkt = new Date(nyTimestamp);
    obs.visitId = resolveVisitIdForNewObservation(andreObs, obs.placeName, nyPlaceId, tidspunkt);
    obs.visitLocked = false;
  }

  obs.timestamp = nyTimestamp;
  if (nyTilKlokkeslett) {
    obs.tilKlokkeslett = nyTilKlokkeslett;
  } else {
    delete obs.tilKlokkeslett;
  }

  if (obs.rarityWarning
      && (obs.species.taxonName !== gammelArt
          || String(nyTaxonId ?? '') !== String(gammelTaxonId ?? '')
          || obs.placeName !== gammeltSted
          || String(obs.placeId ?? '') !== String(gammelPlaceId ?? '')
          || nyTimestamp.slice(0, 10) !== gammelDato)) {
    delete obs.rarityWarning;
  }

  obs.comment = els.comment.value.trim();
  if (els.hideUntil.value) obs.hideUntil = els.hideUntil.value; else delete obs.hideUntil;
  if (els.uncertain.checked) obs.uncertain = true; else delete obs.uncertain;
  if (els.notSpontaneous.checked) obs.notSpontaneous = true; else delete obs.notSpontaneous;
  if (els.interesting.checked) obs.interesting = true; else delete obs.interesting;
  if (els.notRefound.checked) obs.notRefound = true; else delete obs.notRefound;
  if (els.notFound.checked) obs.notFound = true; else delete obs.notFound;
  if (els.secondhand.checked) obs.secondhand = true; else delete obs.secondhand;
  if (els.privateComment.value.trim()) obs.privateComment = els.privateComment.value.trim(); else delete obs.privateComment;

  const photoValue = photoPicker.getValue();
  if (photoValue) obs.photo = photoValue;
  else if (photoValue === '') delete obs.photo;

  obs.coObservers = coObserverPicker.getSelected();

  const prosjekt = projectPicker.getValue();
  if (prosjekt) obs.project = prosjekt; else delete obs.project;

  currentObservations[currentIdx] = obs;
  let lagret = saveObservations(currentObservations);

  // localStorage kan være full — særlig på iOS Safari, som har en lav kvote og der
  // et 1600px-bilde som base64 kan sprenge den. Uten dette forsvant bildet i
  // stillhet: setItem kastet, modalen lukket seg som om alt var lagret, og bildet
  // var borte neste gang man så etter.
  if (!lagret && obs.photo) {
    const nyttBilde = typeof photoValue === 'string' && photoValue !== '';
    const kastBildet = nyttBilde || confirm(
      'Det er ikke plass til å lagre endringene på denne enheten.\n\n'
      + 'Vil du fjerne bildet fra denne observasjonen for å få plass? Bildet er da borte for godt.\n\n'
      + 'Trykk Avbryt hvis du heller vil frigjøre plass først (f.eks. tømme gamle observasjoner).');
    if (kastBildet) {
      delete obs.photo;
      currentObservations[currentIdx] = obs;
      lagret = saveObservations(currentObservations);
      if (lagret) {
        alert(nyttBilde
          ? 'Bildet var for stort til å lagres på denne enheten (tom lagringsplass). Resten av endringene er lagret, men uten bildet.'
          : 'Endringene er lagret, men bildet måtte fjernes for å få plass.');
      }
    }
  }
  if (!lagret) {
    alert('Kunne ikke lagre endringene — enheten har trolig ikke nok ledig lagringsplass. '
      + 'Prøv å tømme noen gamle observasjoner eller last ned en sikkerhetskopi og forsøk igjen.'
      + (lastSaveError ? `\n\n(${lastSaveError})` : ''));
    return;
  }

  // Et prosjekt valgt her huskes også til neste funn — samme som i «✎ Flere felt».
  // Bare når det faktisk ble endret: å lagre et gammelt funn uten å røre prosjektet
  // skal ikke overstyre det som gjelder for neste registrering.
  if (prosjektEndret) lagreProsjekt(prosjekt);

  const onSaved = currentOnSaved;
  closeModal();
  if (onSaved) onSaved();
}
