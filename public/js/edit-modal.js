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
} from './storage.js';
import { initPhotoPicker } from './photo-picker.js?v=v1.71.1';
import { initCoObserverPicker } from './coobserver-picker.js';
import { initProjectPicker, lagreProsjekt } from './project-picker.js?v=v1.71.1';
import { isoToDate, isoToTime, updateDateTimeInIso } from './datetime-helpers.js';
import { sokArter, buildSpeciesResultItem } from './species-search.js';
import { t } from './i18n.js';

let els = null;
let photoPicker = null;
let coObserverPicker = null;
let projectPicker = null;
let prosjektEndret = false;
let activitiesPromise = null;
let currentObservations = null;
let currentIdx = null;
let currentOnSaved = null;

// Tilstand for artssøk i modalen — krever eksplisitt valg fra artslista
// (eller uendret eksisterende art) slik at brukeren ikke kan lagre fri tekst.
let selectedSpecies = null;
let speciesResults = [];
let speciesActiveIndex = -1;
let speciesDebounceTimer = null;
let speciesSearchSeq = 0;

function isOpen() {
  return !!(els && els.modal.style.display === 'flex');
}

function queryEls() {
  return {
    modal: document.getElementById('observation-edit-modal'),
    form: document.getElementById('em-form'),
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

function chooseSpeciesItem(index) {
  const item = speciesResults[index];
  if (!item || !els) return;

  clearTimeout(speciesDebounceTimer);
  speciesDebounceTimer = null;
  speciesSearchSeq++;

  selectedSpecies = { ...item };
  els.species.value = speciesDisplayName(selectedSpecies) || selectedSpecies.taxonName || '';
  els.species.classList.add('species-selected');
  clearSpeciesError();

  if (els.speciesStatus) els.speciesStatus.textContent = '';
  if (els.speciesEmpty) els.speciesEmpty.style.display = 'none';
  hideSpeciesResults();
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

function closeModal() {
  clearTimeout(speciesDebounceTimer);
  speciesDebounceTimer = null;
  speciesSearchSeq++;
  selectedSpecies = null;
  hideSpeciesResults();
  clearSpeciesError();
  if (els) {
    if (els.speciesStatus) els.speciesStatus.textContent = '';
    if (els.speciesEmpty) els.speciesEmpty.style.display = 'none';
    els.species?.classList.remove('species-selected');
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

  els.species.addEventListener('input', () => {
    selectedSpecies = null;
    els.species.classList.remove('species-selected');
    clearSpeciesError();
    clearTimeout(speciesDebounceTimer);
    speciesDebounceTimer = setTimeout(() => {
      runSpeciesSearch(els.species.value);
    }, 250);
  });

  els.species.addEventListener('focus', () => {
    if (selectedSpecies && typeof els.species.select === 'function') {
      els.species.select();
    }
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

  els.cancelBtn.addEventListener('click', closeModal);
  els.modal.addEventListener('click', (e) => {
    if (e.target === els.modal) {
      closeModal();
    } else if (!e.target.closest('.em-species-field')) {
      hideSpeciesResults();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen()) {
      if (els.speciesResults && !els.speciesResults.hidden) {
        hideSpeciesResults();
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
export function openEditModal(observations, index, onSaved) {
  ensureInit();
  const obs = observations[index];
  if (!obs) return;

  currentObservations = observations;
  currentIdx = index;
  currentOnSaved = onSaved;

  clearTimeout(speciesDebounceTimer);
  speciesDebounceTimer = null;
  speciesSearchSeq++;
  hideSpeciesResults();
  clearSpeciesError();
  if (els.speciesStatus) els.speciesStatus.textContent = '';
  if (els.speciesEmpty) els.speciesEmpty.style.display = 'none';

  selectedSpecies = (obs.species && obs.species.taxonName) ? { ...obs.species } : null;
  els.species.value = selectedSpecies
    ? (speciesDisplayName(selectedSpecies) || selectedSpecies.taxonName || '')
    : '';
  els.species.classList.toggle('species-selected', Boolean(selectedSpecies));
  if (els.includeSubtaxa) {
    els.includeSubtaxa.checked = Boolean(selectedSpecies && selectedSpecies.isSub);
  }

  els.count.value = obs.count != null ? obs.count : '';
  els.age.value = obs.age || '';
  els.gender.value = obs.gender || '';
  els.place.value = obs.placeName || '';
  els.date.value = isoToDate(obs.timestamp);
  els.timeFrom.value = isoToTime(obs.timestamp);
  els.timeTo.value = isoToTime(obs.tilKlokkeslett);
  els.comment.value = obs.comment || '';
  els.hideUntil.value = obs.hideUntil || '';
  els.uncertain.checked = !!obs.uncertain;
  els.notSpontaneous.checked = !!obs.notSpontaneous;
  els.interesting.checked = !!obs.interesting;
  els.notRefound.checked = !!obs.notRefound;
  els.notFound.checked = !!obs.notFound;
  els.secondhand.checked = !!obs.secondhand;
  els.privateComment.value = obs.privateComment || '';

  photoPicker.resetToUntouched();
  if (obs.photo) photoPicker.loadExisting(obs.photo);

  coObserverPicker.setSelected(obs.coObservers);

  projectPicker.setValue(obs.project);
  prosjektEndret = false;

  populateActivitySelect(obs.activity);

  els.modal.style.display = 'flex';
}

function handleSubmit(e) {
  e.preventDefault();
  const obs = currentObservations && currentObservations[currentIdx];
  if (!obs) return;

  if (!selectedSpecies || !selectedSpecies.taxonName) {
    const msg = t('index.em.species_required');
    showSpeciesError(msg === 'index.em.species_required' ? 'Du må velge art fra artslisten.' : msg);
    els.species.focus();
    if (els.species.value.trim().length >= 2 && (!els.speciesResults || els.speciesResults.hidden)) {
      clearTimeout(speciesDebounceTimer);
      runSpeciesSearch(els.species.value);
    }
    return;
  }

  // Fanget ved registrering (observation-commit.js) — gjelder kun den opprinnelige
  // art+lokalitet+dato-kombinasjonen. Endres noen av dem her, kan ikke det gamle
  // AO-svaret lenger stoles på, og merket ville ellers misvisende bli hengende igjen.
  const gammelArt = obs.species && obs.species.taxonName;
  const gammelTaxonId = obs.species && (obs.species.taxonId ?? obs.species.id);
  const gammeltSted = obs.placeName;
  const gammelDato = (obs.timestamp || '').slice(0, 10);

  obs.species = { ...selectedSpecies };
  const nyTaxonId = obs.species.taxonId ?? obs.species.id;

  const rawCount = els.count.value.trim();
  if (!rawCount) {
    if (!loadAllowUnknownCount()) {
      alert('Du må fylle inn antall, eller skru på «Tillat ukjent antall» i innstillinger.');
      return;
    }
    obs.count = null;
  } else {
    const parsedCount = parseInt(rawCount, 10);
    if (isNaN(parsedCount) || parsedCount <= 0) {
      alert('Antall må være et positivt tall.');
      return;
    }
    obs.count = parsedCount;
  }

  const actOpt = els.activity.options[els.activity.selectedIndex];
  obs.activity = (actOpt && actOpt.value !== '') ? activityBokmalName((actOpt.text || '').trim()) : '';
  obs.age = els.age.value || '';
  obs.gender = els.gender.value || '';
  obs.placeName = els.place.value.trim();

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
