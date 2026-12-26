/**
 * Observasjons-modul for validering, lagring og aktivitets-pills
 */

import { defaultCoObservers, loadActivityPills, speciesDisplayName, artsnavnFraAo, activityDisplayName, activityOptionName, loadRoundTime5 } from './storage.js?v=v1.83.2';
import { showToast } from './ui.js';
import { t } from './i18n.js?v=v1.83.2';
import { toLocalISOString } from './utils.js';
import { resolveVisitIdForNewObservation, getVisitTimeSpan, isVisitLocked, visitExists } from './visits.js';
import { celebrateRareFind } from './celebrate.js';
import { lagretProsjekt } from './project-picker.js?v=v1.83.2';
import { initRullehint, oppdaterRullehint } from './pill-rullehint.js?v=v1.83.2';
import { initPillSortering } from './pill-sortering.js';

/**
 * Rund et tidspunkt til nærmeste 5 minutter (sekunder nulles). Ville det
 * gitt et tidspunkt etter `naa`, rundes det ned i stedet: AO avviser funn
 * med tid frem i tid, og en sending rett etter registreringen ville feilet.
 * @param {Date} dato
 * @param {Date} [naa]
 * @returns {Date}
 */
export function rundTilFemMinutter(dato, naa = new Date()) {
  const femMin = 5 * 60 * 1000;
  const nearmeste = new Date(Math.round(dato.getTime() / femMin) * femMin);
  if (nearmeste <= naa) return nearmeste;
  return new Date(Math.floor(dato.getTime() / femMin) * femMin);
}

function getObservationTimestamp() {
  const isAfterMode = localStorage.getItem('afterRegistrationMode') === '1';

  if (!isAfterMode) {
    // Feltmodus: bruk nå (lokal tid), eventuelt rundet til nærmeste 5 minutter.
    // Etterregistrering bruker tida brukeren selv skrev, og rundes aldri.
    const naa = new Date();
    return toLocalISOString(loadRoundTime5() ? rundTilFemMinutter(naa, naa) : naa);
  }

  // Etterregistreringsmodus: bruk valgt dato/tid
  const dateInput = document.getElementById('obs-date');
  const timeInput = document.getElementById('obs-time');

  if (!dateInput || !dateInput.value) {
    // Fallback til nå hvis dato mangler
    return toLocalISOString(new Date());
  }

  const dateStr = dateInput.value; // "2026-01-28"
  const timeStr = timeInput && timeInput.value ? timeInput.value : '00:00'; // Midnatt hvis ikke oppgitt

  const combined = `${dateStr}T${timeStr}:00`; // "2026-01-28T14:30:00" eller "2026-01-28T00:00:00"
  const d = new Date(combined);

  if (isNaN(d.getTime())) {
    // Ugyldig dato - fallback til nå (lokal tid)
    return toLocalISOString(new Date());
  }

  return toLocalISOString(d);
}

function getObservationTimestampTo() {
  const isAfterMode = localStorage.getItem('afterRegistrationMode') === '1';

  if (!isAfterMode) {
    // Feltmodus: returner null (ingen "til"-tid)
    return null;
  }

  const dateInput = document.getElementById('obs-date');
  const timeInputTo = document.getElementById('obs-time-to');

  // Hvis "til"-tid ikke er fylt ut, returner null
  if (!timeInputTo || !timeInputTo.value || !dateInput || !dateInput.value) {
    return null;
  }

  const dateStr = dateInput.value;
  const timeStr = timeInputTo.value;

  const combined = `${dateStr}T${timeStr}:00`;
  const d = new Date(combined);

  if (isNaN(d.getTime())) {
    return null;
  }

  return toLocalISOString(d);
}

// Et dobbelttrykk på aktiviteten skal gi ett funn. Arten blir stående i skjemaet med vilje,
// så samme art kan legges inn på nytt etter dette.
const DOBBELTTRYKK_MS = 1000;

function getActivePills() {
  return loadActivityPills(); // Fulle objekter {label, value, short?}
}

// Rå skjemaverdier: den lagrede kommentaren kan inneholde tillegg som ikke
// skal komme tilbake i kommentarfeltet (f.eks. «Estimert antal»).
function lesUtkast(dom) {
  const felter = [
    dom.input, dom.placeInput, dom.countInput, dom.activitySelect, dom.ageSelect,
    dom.genderSelect, dom.countEstimatedCheckbox, dom.countUnknownCheckbox,
    dom.extraUncertain, dom.extraNotSpontaneous, dom.extraInteresting,
    dom.extraNotRefound, dom.extraNotFound, dom.extraSecondhand,
    dom.extraPrivateComment, dom.extraComment, dom.extraHideUntil, dom.extraPhotoValue,
    ...['obs-date', 'obs-time', 'obs-time-to'].map(id => document.getElementById(id)),
  ].filter(Boolean);
  return felter.map(el => ({ el, value: el.value, checked: el.checked }));
}

function utkastSignatur(state, dom) {
  return JSON.stringify([
    lesUtkast(dom).map(({ value, checked }) => [value, checked]),
    dom.input.dataset.pendingClear, state.selectedSpecies, state.currentPlaceId,
    state.currentPlaceName, state.etterregVisitKey,
    localStorage.getItem('afterRegistrationMode'), lagretProsjekt(),
  ]);
}

/**
 * `valg.stille`: ingen egen bekreftelse med Angre. Brukt av talekommandoer, som viser
 * én samlet bekreftelse for alt som ble sagt i stedet for ett vindu per art.
 */
export function commitObservation(state, dom, callbacks, valg = {}) {
  const place = (dom.placeInput && dom.placeInput.value.trim()) || state.currentPlaceName.trim();
  if (!place) {
    showToast(t('observations.validation.place'));
    if (dom.placeInput) dom.placeInput.focus();
    return;
  }
  if (!state.selectedSpecies) {
    showToast(t('observations.validation.species'));
    dom.input.focus();
    return;
  }
  // «Ukjent antall» (sticky avkrysning i hovedskjemaet, se form-state.js og
  // reset-blokken nedenfor) gjør feltet irrelevant — count lagres da som null,
  // aldri 0 eller en gjettet verdi. Se docs/ukjent-antall-og-uoppgitt-aktivitet.md.
  const unknownCount = !!(dom.countUnknownCheckbox && dom.countUnknownCheckbox.checked);
  let count;
  if (unknownCount) {
    count = null;
  } else {
    const raw = dom.countInput.value.trim();
    const num = parseInt(raw, 10);
    if (!raw || isNaN(num) || num <= 0) {
      showToast(t('observations.validation.count'));
      dom.countInput.focus();
      return;
    }
    count = num;
  }

  // «Ikke oppgitt» (value="") er et vanlig, alltid tilgjengelig valg i lista —
  // aldri kjørt gjennom activityBokmalName(), som ellers ville returnert den
  // oversatte UI-teksten som om det var et ekte AO-aktivitetsnavn.
  let activity = 'Stasjonær';
  if (dom.activitySelect && !dom.activitySelect.disabled) {
    const opt = dom.activitySelect.options[dom.activitySelect.selectedIndex];
    if (opt) {
      activity = activityOptionName(opt);
    }
  }

  // Antallet er ikke med i nøkkelen: det er alt satt tilbake til 1 når trykk nummer to kommer.
  const trykk = JSON.stringify([state.selectedSpecies, activity, place, state.currentPlaceId, state.etterregVisitKey]);
  if (!valg.stille && state.sisteTrykk?.trykk === trykk
      && Date.now() - state.sisteTrykk.ms < DOBBELTTRYKK_MS) return;

  let age = dom.ageSelect.value || '';
  let gender = dom.genderSelect.value || '';

  const isAfterMode = localStorage.getItem('afterRegistrationMode') === '1';
  const now = new Date();

  let timestamp = getObservationTimestamp();
  let tilKlokkeslett = getObservationTimestampTo();

  // «Gå tilbake til dette besøket» (↩ i gruppeoverskrifta i ③): observasjonen
  // hører hjemme i akkurat det besøket, ikke i et nytt. Den arver besøkets
  // tidsspenn (fra–til), fordi man vet at arten ble sett i løpet av besøket,
  // ikke nøyaktig når. Er besøket ett enkelt tidspunkt, blir det ingen til-tid.
  //
  // Dette overstyrer bevisst låsen: 🔒 hindrer at nye observasjoner *automatisk*
  // havner i et avsluttet besøk, men ↩ er et eksplisitt valg om nettopp det.
  // Da må obsen også arve låsen, ellers ville gruppa stille låse seg opp igjen
  // (gruppa regnes som låst bare når alle obsene i den er det).
  const etterreg = state.etterregVisitKey
    && visitExists(state.observations, state.etterregVisitKey);

  let visitId;
  let visitLocked = false;

  if (etterreg) {
    visitId = state.etterregVisitKey;
    visitLocked = isVisitLocked(state.observations, visitId);
    const span = getVisitTimeSpan(state.observations, visitId);
    if (span) {
      timestamp = span.fra;
      tilKlokkeslett = span.til;
    }
  } else {
    visitId = resolveVisitIdForNewObservation(
      state.observations, place, state.currentPlaceId || null, new Date(timestamp));
  }

  // Valider tidene som faktisk blir lagret — ikke skjemaets. Sto klokka i
  // skjemaet frem i tid mens man etterregistrerte inn i et besøk, ble
  // registreringen ellers avvist for en tid som aldri kom til å bli brukt.
  if (isAfterMode && new Date(timestamp) > now) {
    showToast(t('registration.future_start'));
    return;
  }
  if (tilKlokkeslett && new Date(tilKlokkeslett) > now) {
    showToast(t('registration.future_end'));
    return;
  }

  const obs = {
    species: state.selectedSpecies,
    count,
    position: state.currentPosition,
    activity,
    placeName: place,
    placeId: state.currentPlaceId || null,
    visitId,
    visitLocked,
    timestamp,
    age,
    gender,
    coObservers: defaultCoObservers(),
  };

  // Kommentar: fritekst fra flere felt-modalen, med «Estimert antal» lagt til på slutten
  // hvis ca-boksen er hukket av (kan begge være satt samtidig).
  let comment = (dom.extraComment && dom.extraComment.value.trim()) || '';
  if (dom.countEstimatedCheckbox && dom.countEstimatedCheckbox.checked) {
    comment = comment ? `${comment}. Estimert antal` : 'Estimert antal';
  }
  if (comment) obs.comment = comment;

  // Flere felt-modalen (✎-knappen i ② Observasjon) — sjeldent brukte AO-felt.
  // Kun satt når faktisk huket av/utfylt, samme sparsomme mønster som obs.comment over.
  if (dom.extraUncertain && dom.extraUncertain.checked) obs.uncertain = true;
  if (dom.extraNotSpontaneous && dom.extraNotSpontaneous.checked) obs.notSpontaneous = true;
  if (dom.extraInteresting && dom.extraInteresting.checked) obs.interesting = true;
  if (dom.extraNotRefound && dom.extraNotRefound.checked) obs.notRefound = true;
  if (dom.extraNotFound && dom.extraNotFound.checked) obs.notFound = true;
  if (dom.extraSecondhand && dom.extraSecondhand.checked) obs.secondhand = true;
  if (dom.extraHideUntil && dom.extraHideUntil.value) {
    obs.hideUntil = dom.extraHideUntil.value;
  }
  if (dom.extraPrivateComment && dom.extraPrivateComment.value.trim()) {
    obs.privateComment = dom.extraPrivateComment.value.trim();
  }
  if (dom.extraPhotoValue && dom.extraPhotoValue.value) {
    obs.photo = dom.extraPhotoValue.value;
  }
  // AO-prosjekt huskes til neste funn, i motsetning til feltene over (project-picker.js)
  const prosjekt = lagretProsjekt();
  if (prosjekt) obs.project = prosjekt;

  // Sjeldenhetsvarsel: fanger boksens innhold på registreringstidspunktet —
  // ellers er AOs advarsel usynlig igjen så snart neste art skrives inn.
  // AO garanterer ikke at Warning har en Header (kan i teorien være tom med
  // kun Body) — krev derfor bare at boksen faktisk vises, ikke at header har tekst.
  const rarityHeaderText = dom.rarityWarningHeader ? dom.rarityWarningHeader.dataset?.ao || dom.rarityWarningHeader.textContent : '';
  const rarityBodyText = dom.rarityWarningBody ? dom.rarityWarningBody.dataset?.ao || dom.rarityWarningBody.textContent : '';
  if (dom.rarityWarning && dom.rarityWarning.style.display !== 'none'
      && (rarityHeaderText || rarityBodyText)) {
    obs.rarityWarning = {
      header: rarityHeaderText,
      body: rarityBodyText,
    };
  }

  // Legg til tilKlokkeslett hvis det finnes
  if (tilKlokkeslett) {
    obs.tilKlokkeslett = tilKlokkeslett;
  }

  const utkast = lesUtkast(dom);
  const listeKontekst = callbacks.hentListeKontekst?.();
  state.observations.unshift(obs);
  if (callbacks.saveState() === false) {
    state.observations.splice(state.observations.indexOf(obs), 1);
    callbacks.doRenderObservations();
    showToast(t('registration.save_failed'), { raw: true });
    return;
  }
  if (!valg.stille) state.sisteTrykk = { trykk, ms: Date.now() };
  callbacks.doRenderObservations();
  try { localStorage.setItem('activityShortcutUsed_v1', '1'); } catch { /* Valgfri veiledningsmarkør. */ }

  const artNavnToast = speciesDisplayName(state.selectedSpecies);

  // Behold selectedSpecies for å tillate umiddelbar ny registrering med nytt antall
  // Nullstilles først når bruker begynner å skrive nytt søk.
  // «Ukjent antall» nullstilles BEVISST IKKE her — det er selve sticky-mekanismen
  // (checkboxen står fortsatt avkrysset til brukeren selv fjerner den eller laster siden på nytt).
  if (unknownCount) {
    dom.countInput.value = '';
    dom.countInput.disabled = true;
  } else {
    dom.countInput.value = '1';
    dom.countInput.disabled = false; // Hold aktivert så bruker kan endre antall
  }

  // Lagre sist valgt aktivitet for gjenbruk
  if (dom.activitySelect && activity) {
    localStorage.setItem('lastActivity', activity);
  }

  if (dom.activitySelect) {
    dom.activitySelect.disabled = true;
  }

  dom.ageSelect.disabled = false; // Hold aktivert
  dom.genderSelect.disabled = false; // Hold aktivert
  dom.ageSelect.value = '';
  dom.genderSelect.value = '';
  if (dom.countEstimatedCheckbox) dom.countEstimatedCheckbox.checked = false;

  // Nullstill flere felt-modalen — feltene gjelder kun én registrering
  if (dom.extraUncertain) dom.extraUncertain.checked = false;
  if (dom.extraNotSpontaneous) dom.extraNotSpontaneous.checked = false;
  if (dom.extraInteresting) dom.extraInteresting.checked = false;
  if (dom.extraNotRefound) dom.extraNotRefound.checked = false;
  if (dom.extraNotFound) dom.extraNotFound.checked = false;
  if (dom.extraSecondhand) dom.extraSecondhand.checked = false;
  if (dom.extraHideUntil) dom.extraHideUntil.value = '';
  if (dom.extraPrivateComment) dom.extraPrivateComment.value = '';
  if (dom.extraComment) dom.extraComment.value = '';
  // Modalens egen inline-script (index.html) oppdaterer knappens badge ved dette eventet.
  document.dispatchEvent(new CustomEvent('obs:extra-felt-nullstilt'));

  if (dom.activitySubmitBtn) {
    dom.activitySubmitBtn.disabled = true;
  }

  // Behold både artnavnet OG selectedSpecies - tømmes ved første tastetrykk
  dom.input.dataset.pendingClear = 'true';
  state.currentResults = [];
  state.activeIndex = -1;
  callbacks.renderResults();

  if (valg.stille) {
    // Talekommandoer: tomt artsfelt og ingen fokus. Et fokusert felt åpner
    // skjermtastaturet, som dekker halve skjermen når talen er ferdig (feltmelding 15.12.2026).
    state.selectedSpecies = null;
    dom.input.value = '';
    dom.input.classList.remove('species-selected');
    delete dom.input.dataset.pendingClear;
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
  } else {
    dom.input.focus();
    dom.input.select();
    dom.input.classList.remove('focus-flash');
    void dom.input.offsetWidth;
    dom.input.classList.add('focus-flash');
  }

  callbacks.updateSectionStates();

  const etterLagring = utkastSignatur(state, dom);
  if (obs.rarityWarning) {
    try { celebrateRareFind(artsnavnFraAo(obs.species.taxonName)); } catch { /* Feiring er kosmetisk. */ }
  }
  if (valg.stille) return;
  showToast(t('registration.added', {
    count: count == null ? '' : `${count} `,
    art: artNavnToast,
    activity: activity ? activityDisplayName(activity) : t('index.common.not_specified'),
  }), {
    raw: true,
    borderColor: 'var(--color-success)',
    duration: 2500,
    onUndo: function angreRegistrering() {
      if (callbacks.hentListeKontekst?.() !== listeKontekst || callbacks.sendingPagar?.()) return;
      const index = state.observations.findIndex(o => o === obs || (obs.obsId && o.obsId === obs.obsId));
      if (index < 0 || state.observations[index].sentTs) return;
      const gjenopprett = utkastSignatur(state, dom) === etterLagring;
      state.sisteTrykk = null;
      const [fjernet] = state.observations.splice(index, 1);
      if (callbacks.saveState() === false) {
        state.observations.splice(index, 0, fjernet);
        callbacks.doRenderObservations();
        showToast(t('registration.undo_failed'), { raw: true, duration: 2500, onUndo: angreRegistrering });
        return;
      }
      callbacks.doRenderObservations();
      // Sletting av siste innhentede funn kan ha åpnet privatlista i saveState.
      if (gjenopprett && callbacks.hentListeKontekst?.() === listeKontekst) {
        utkast.forEach(({ el, value, checked }) => {
          el.value = value;
          if (checked !== undefined) el.checked = checked;
        });
        state.selectedSpecies = obs.species;
        dom.input.dataset.pendingClear = 'false';
        dom.input.classList.add('species-selected');
        document.dispatchEvent(new CustomEvent('obs:utkast-gjenopprettet'));
        callbacks.updateSectionStates();
      }
      showToast(t('registration.undone', { art: artNavnToast }), { raw: true });
    },
  });
}

/**
 * Gjør aktivitetslinja scrollbar med mus og touchpad (både klikk-og-dra og rullehjul/tofinger-swipe).
 */
export function setupPillsDragToScroll(el) {
  if (!el || el.dataset.dragScrollInit === 'true') return;
  el.dataset.dragScrollInit = 'true';

  let isDown = false;
  let startX = 0;
  let scrollLeft = 0;
  let hasDragged = false;

  // Klikk og dra med musa (drag-to-scroll)
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || el.dataset.reordering === 'true') return;
    isDown = true;
    hasDragged = false;
    el.dataset.isDragging = 'false';
    startX = e.pageX - el.offsetLeft;
    scrollLeft = el.scrollLeft;
    el.classList.add('is-dragging-scroll');
  });

  window.addEventListener('mousemove', (e) => {
    if (!isDown) return;
    if (el.dataset.reordering === 'true') {
      isDown = false;
      el.classList.remove('is-dragging-scroll');
      return;
    }
    const x = e.pageX - el.offsetLeft;
    const walk = x - startX;
    if (Math.abs(walk) > 5) {
      hasDragged = true;
      el.dataset.isDragging = 'true';
    }
    el.scrollLeft = scrollLeft - walk;
  });

  const stopDrag = () => {
    if (isDown) {
      isDown = false;
      el.classList.remove('is-dragging-scroll');
      if (hasDragged) {
        setTimeout(() => {
          el.dataset.isDragging = 'false';
        }, 60);
      } else {
        el.dataset.isDragging = 'false';
      }
    }
  };

  window.addEventListener('mouseup', stopDrag);

  // Feltet tar kun imot sidescrolling (via native overflow-x scroll) og draing med mus.
  // Nedoverscrolling/vertikal scrolling skal ikke fanges opp av feltet, men passere uhindret til siden.
}

export function renderActivityPills(dom, commitFn) {
  if (!dom.activityPillsEl) return;
  setupPillsDragToScroll(dom.activityPillsEl);
  initRullehint(dom.activityPillsEl);
  initPillSortering(dom.activityPillsEl, {
    onOrderChanged: () => oppdaterRullehint(dom.activityPillsEl),
  });
  dom.activityPillsEl.dataset.reordering = 'false';
  dom.activityPillsEl.classList.remove('is-reordering');
  dom.activityPillsEl.innerHTML = '';

  getActivePills().forEach(p => {
    const label = p.label; // kanonisk bokmål-navn, lagret i innstillingene
    const translatedLabel = p.value === '' ? t('index.common.not_specified') : activityDisplayName(label);
    const short = (p.short || '').trim();
    const display = short || translatedLabel;

    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'activity-pill';
    pill.dataset.pillLabel = label ?? '';
    pill.dataset.pillValue = p.value ?? '';
    if (short) pill.dataset.pillShort = short;
    pill.textContent = display;
    if (display !== translatedLabel) pill.title = translatedLabel; // fullt navn ved forkortelse
    pill.setAttribute('aria-label', t('registration.activity_button', { activity: translatedLabel }));
    pill.disabled = dom.activitySelect?.disabled ?? true;
    pill.addEventListener('click', () => {
      // Ignorer klikk dersom brukeren dro linjen for å scrolle eller er i omsorteringsmodus
      if (dom.activityPillsEl.dataset.isDragging === 'true' || dom.activityPillsEl.dataset.reordering === 'true') {
        return;
      }
      if (dom.activitySelect) {
        // Match på verdi (sikrest), ellers kanonisk bokmål-navn uansett
        // hvilket språk <option>-teksten vises på. `p.value` kan være en
        // tom streng («Ikke oppgitt») - derfor IKKE en sannhets-sjekk på
        // p.value her, det ville hoppet bom på nettopp den pillen.
        for (let i = 0; i < dom.activitySelect.options.length; i++) {
          const opt = dom.activitySelect.options[i];
          if (opt.value === p.value || activityOptionName(opt) === label) {
            dom.activitySelect.selectedIndex = i;
            break;
          }
        }
      }
      commitFn();
    });
    dom.activityPillsEl.appendChild(pill);
  });
  // Antall og lengde på pills endrer seg uten at selve raden endrer størrelse.
  oppdaterRullehint(dom.activityPillsEl);
}
