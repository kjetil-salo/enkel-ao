import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../public/js/rarity.js', () => ({ checkRarity: vi.fn() }));
import { updateSectionStates } from '../../public/js/form-state.js';

function skjema() {
  document.body.innerHTML = `<fieldset><input id="search"><input id="count" value="1">
    <select id="age"><option>Adult</option></select><select id="gender"><option>Hann</option></select>
    <p id="registration-locked-hint"></p><p id="registration-shortcut-hint"></p>
    <div id="pills"><button class="activity-pill">Stasjonær</button></div>
    <div id="activity-row"><select id="activity"><option>Stasjonær</option></select><button id="submit"></button></div>
    </fieldset><input id="place" value="Herdla">`;
  const el = id => document.getElementById(id);
  return {
    placeInput: el('place'), input: el('search'), countInput: el('count'),
    ageSelect: el('age'), genderSelect: el('gender'), activitySelect: el('activity'),
    activitySubmitBtn: el('submit'), activityPillsEl: el('pills'),
    sectionObservasjon: document.querySelector('fieldset'), sectionAktivitet: el('activity-row'),
  };
}

beforeEach(() => {
  // Samme nettleserlagring brukes av veiledning og sist brukte aktivitet.
  vi.stubGlobal('localStorage', window.localStorage);
  localStorage.clear();
});

describe('progressiv registrering', () => {
  it('beholder alder og kjønn synlige, men sperrer dem og snarveiene frem til artsvalg', () => {
    const dom = skjema();
    const state = { observations: [], selectedSpecies: null };
    updateSectionStates(state, dom);
    expect(dom.ageSelect.disabled).toBe(true);
    expect(dom.genderSelect.disabled).toBe(true);
    expect(dom.activityPillsEl.firstElementChild.disabled).toBe(true);
    expect(document.getElementById('registration-locked-hint').hidden).toBe(false);

    state.selectedSpecies = { taxonName: 'Tjeld' };
    updateSectionStates(state, dom);
    expect(dom.ageSelect.disabled).toBe(false);
    expect(dom.genderSelect.disabled).toBe(false);
    expect(dom.activityPillsEl.firstElementChild.disabled).toBe(false);
    expect(document.getElementById('registration-locked-hint').hidden).toBe(true);

    dom.countInput.value = '0';
    updateSectionStates(state, dom);
    expect(dom.activityPillsEl.firstElementChild.disabled).toBe(true);
    state.selectedSpecies = null;
    updateSectionStates(state, dom);
    expect(dom.ageSelect.disabled).toBe(true);
  });

  it('viser ikke snarveihjelpen på nytt etter at en brukt liste er tømt', () => {
    const dom = skjema();
    const state = { observations: [{}], selectedSpecies: null };
    updateSectionStates(state, dom);
    state.observations = [];
    updateSectionStates(state, dom);
    expect(document.getElementById('registration-shortcut-hint').hidden).toBe(true);
  });
});
