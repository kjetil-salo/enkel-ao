/**
 * Skjematilstand-modul for progressiv aktivering av felter
 */

import { checkRarity } from './rarity.js';

// Placeholder i art-feltet forklarer hvorfor det er låst før lokasjon er valgt.
const SEARCH_PLACEHOLDER_LOCKED = 'Velg lokasjon først ↑';
const SEARCH_PLACEHOLDER_READY = 'Skriv artsnavn her …';

export function updateSectionStates(state, dom) {
  const hasLocation = !!(dom.placeInput && dom.placeInput.value.trim());
  // «Ukjent antall» (sticky avkrysning, se observation-commit.js) gjør antall-feltet
  // irrelevant — det skal da IKKE blokkere aktivitet/✓ selv om det står tomt.
  const unknownCount = !!(dom.countUnknownCheckbox && dom.countUnknownCheckbox.checked);
  const countOk = unknownCount || (parseInt(dom.countInput?.value, 10) > 0);

  if (dom.sectionObservasjon) {
    dom.sectionObservasjon.classList.toggle('dimmed', !hasLocation);
    dom.sectionObservasjon.dataset.registrationState = !hasLocation ? 'location'
      : state.selectedSpecies ? 'ready' : 'species';
    const lockedHint = dom.sectionObservasjon.querySelector('#registration-locked-hint');
    if (lockedHint) lockedHint.hidden = !hasLocation || !!state.selectedSpecies;
    const shortcutHint = dom.sectionObservasjon.querySelector('#registration-shortcut-hint');
    if (shortcutHint) {
      let used = state.observations.length > 0;
      try {
        used ||= localStorage.getItem('activityShortcutUsed_v1') === '1';
        if (used) localStorage.setItem('activityShortcutUsed_v1', '1');
      } catch { /* Veiledningen virker også når nettleserlagring er sperret. */ }
      shortcutHint.hidden = used;
    }
    dom.input.disabled = !hasLocation;
    // Selvforklarende låst tilstand: feltet forteller hva som mangler.
    dom.input.placeholder = hasLocation ? SEARCH_PLACEHOLDER_READY : SEARCH_PLACEHOLDER_LOCKED;
    dom.countInput.disabled = !hasLocation || !state.selectedSpecies || unknownCount;
    dom.activitySelect.disabled = !hasLocation || !state.selectedSpecies || !countOk;
    dom.activitySubmitBtn.disabled = dom.activitySelect.disabled;
    if (!hasLocation) {
      dom.input.value = '';
      dom.input.classList.remove('species-selected');
      dom.countInput.value = '';
      state.selectedSpecies = null;
      dom.ageSelect.disabled = true;
      dom.genderSelect.disabled = true;
    }
  }
  const hasCount = hasLocation && !!state.selectedSpecies && countOk;
  dom.activityPillsEl?.querySelectorAll('button.activity-pill').forEach((pill) => {
    pill.disabled = !hasCount;
  });
  if (dom.sectionAktivitet) {
    dom.sectionAktivitet.classList.toggle('dimmed', !hasCount);
    const wasDisabled = dom.activitySelect.disabled;
    dom.activitySelect.disabled = !hasCount;
    dom.activitySubmitBtn.disabled = !hasCount;

    // Pre-select sist valgt aktivitet når feltet aktiveres
    if (wasDisabled && !dom.activitySelect.disabled) {
      const lastActivity = localStorage.getItem('lastActivity');
      if (lastActivity && dom.activitySelect) {
        for (let i = 0; i < dom.activitySelect.options.length; i++) {
          if (dom.activitySelect.options[i].text === lastActivity) {
            dom.activitySelect.selectedIndex = i;
            break;
          }
        }
      }
    }
  }
  dom.ageSelect.disabled = !hasLocation || !state.selectedSpecies;
  dom.genderSelect.disabled = !hasLocation || !state.selectedSpecies;

  updateFieldHighlights(dom, state.selectedSpecies, hasCount);
  checkRarity(state, dom);
}

export function updateFieldHighlights(dom, selectedSpecies, hasCount) {
  dom.countInput.classList.remove('field-highlight');
  dom.activitySelect.classList.remove('field-highlight');
  dom.activitySubmitBtn.classList.remove('field-highlight');

  if (selectedSpecies && !hasCount) {
    dom.countInput.classList.add('field-highlight');
  } else if (hasCount) {
    dom.activitySelect.classList.add('field-highlight');
    // Fjernet highlight fra V-knappen - den skal være konsekvent grønn
  }
}

export function pulseSearchFieldAndFocus(state, dom) {
  if (state.searchPulseTimeout) {
    clearTimeout(state.searchPulseTimeout);
    state.searchPulseTimeout = null;
  }

  dom.input.classList.remove('field-highlight');
  dom.input.style.removeProperty('animation');

  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      dom.input.classList.add('field-highlight');
    });
  });

  dom.input.focus({ preventScroll: true });

  state.searchPulseTimeout = setTimeout(() => {
    dom.input.classList.remove('field-highlight');
    state.searchPulseTimeout = null;
  }, 2500);
}
