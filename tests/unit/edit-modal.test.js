import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const store = {};
vi.stubGlobal('localStorage', {
  getItem: vi.fn((key) => store[key] ?? null),
  setItem: vi.fn((key, value) => { store[key] = String(value); }),
  removeItem: vi.fn((key) => { delete store[key]; }),
});

vi.stubGlobal('alert', vi.fn());
vi.stubGlobal('confirm', vi.fn(() => false));

vi.mock('../../public/js/photo-picker.js?v=v1.76.11', () => ({
  initPhotoPicker: () => ({
    resetToUntouched: vi.fn(),
    loadExisting: vi.fn(),
    getValue: () => undefined,
  }),
}));

vi.mock('../../public/js/coobserver-picker.js', () => ({
  initCoObserverPicker: () => ({
    setSelected: vi.fn(),
    getSelected: () => [],
  }),
}));

vi.mock('../../public/js/project-picker.js?v=v1.76.11', () => ({
  initProjectPicker: () => ({
    setValue: vi.fn(),
    getValue: () => null,
  }),
  lagreProsjekt: vi.fn(),
}));

const testSpecies = [
  {
    id: 5968,
    taxonId: 5968,
    norwegian: 'blåmeis',
    nameNob: 'blåmeis',
    nynorsk: 'blåmeis',
    nameNno: 'blåmeis',
    latin: 'Cyanistes caeruleus',
    latinName: 'Cyanistes caeruleus',
    antallFunn: 420000,
    subspecies: [],
  },
  {
    id: 5969,
    taxonId: 5969,
    norwegian: 'kjøttmeis',
    nameNob: 'kjøttmeis',
    nynorsk: 'kjøtmeis',
    nameNno: 'kjøtmeis',
    latin: 'Parus major',
    latinName: 'Parus major',
    antallFunn: 500000,
    subspecies: [],
  },
  {
    id: 4547,
    taxonId: 4547,
    norwegian: 'rødvingetrost',
    nameNob: 'rødvingetrost',
    nynorsk: 'raudvengtrast',
    nameNno: 'raudvengtrast',
    latin: 'Turdus iliacus',
    latinName: 'Turdus iliacus',
    antallFunn: 310000,
    subspecies: [
      {
        id: 4548,
        taxonId: 4548,
        parentId: 4547,
        isSub: true,
        norwegian: 'rødvingetrost, underarten coburni',
        nameNob: 'rødvingetrost, underarten coburni',
        nynorsk: 'raudvengtrast, underarten coburni',
        nameNno: 'raudvengtrast, underarten coburni',
        latin: 'coburni',
        latinName: 'Turdus iliacus coburni',
        antallFunn: 1200,
      },
    ],
  },
];

let aoSpeciesHandler;
const fetchMock = vi.fn(async (url) => {
  const s = String(url);
  if (s.includes('activities.json')) {
    return { ok: true, json: async () => [{ value: '23', label: 'Stasjonær' }] };
  }
  if (s.includes('norske_arter.json')) {
    return { ok: true, json: async () => testSpecies };
  }
  if (s.includes('/api/species')) {
    const data = await aoSpeciesHandler(s);
    return { ok: true, json: async () => data };
  }
  return { ok: true, json: async () => [] };
});
vi.stubGlobal('fetch', fetchMock);

function buildEditModalDom() {
  document.body.innerHTML = `
    <div id="observation-edit-modal" style="display:none">
      <form id="em-form">
        <div class="em-species-field">
          <div class="em-species-selected-row" id="em-species-selected-row">
            <span id="em-species-display" class="em-species-display"></span>
            <button type="button" id="em-species-change-btn" class="btn-ghost em-species-change-btn">Bytt art</button>
          </div>
          <div id="em-species-search-wrap" hidden>
            <input id="em-species" type="text" class="em-species-input" />
            <input id="em-include-subtaxa" type="checkbox" />
            <span id="em-species-status"></span>
            <div class="results em-species-results" id="em-species-results" role="listbox" hidden></div>
            <div id="em-species-empty" style="display:none"></div>
          </div>
          <div id="em-species-error" class="em-species-error" role="alert" hidden></div>
        </div>
        <input id="em-count" type="number" />
        <select id="em-activity"></select>
        <select id="em-age"><option value="">Ikke oppgitt</option></select>
        <select id="em-gender"><option value="">Ikke oppgitt</option></select>
        <div class="em-place-field">
          <div class="em-place-row">
            <div class="em-place-input-wrap">
              <input id="em-place" type="text" />
            </div>
            <button type="button" id="em-place-gps-btn">📍</button>
            <button type="button" id="em-place-map-btn">🗺️</button>
          </div>
          <div id="em-place-status" style="display:none"></div>
          <div id="em-place-gps-dropdown" style="display:none"></div>
        </div>
        <input id="em-date" type="date" />
        <input id="em-time-from" type="time" />
        <input id="em-time-to" type="time" />
        <textarea id="em-comment"></textarea>
        <input id="em-hide-until" type="date" />
        <input id="em-uncertain" type="checkbox" />
        <input id="em-not-spontaneous" type="checkbox" />
        <input id="em-interesting" type="checkbox" />
        <input id="em-not-refound" type="checkbox" />
        <input id="em-not-found" type="checkbox" />
        <input id="em-secondhand" type="checkbox" />
        <textarea id="em-private-comment"></textarea>
        <div id="em-medobs-picker"></div>
        <input id="em-medobs-new-name" type="text" />
        <button id="em-medobs-new-add-btn" type="button"></button>
        <button id="em-cancel-btn" type="button"></button>
        <button type="submit">Lagre</button>
      </form>
    </div>
  `;
}

function makeObs(extra = {}) {
  return {
    species: {
      id: 5968,
      taxonId: 5968,
      taxonName: 'blåmeis',
      nynorsk: 'blåmeis',
      nameNno: 'blåmeis',
      nameNob: 'blåmeis',
      scientificName: 'Cyanistes caeruleus',
    },
    count: 2,
    placeName: 'Teststed',
    activity: 'Stasjonær',
    timestamp: '2026-07-26T15:00:00',
    age: '',
    gender: '',
    coObservers: [],
    ...extra,
  };
}

let openEditModal;

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  for (const k of Object.keys(store)) delete store[k];
  aoSpeciesHandler = async () => [];
  buildEditModalDom();
  window.matchMedia = window.matchMedia || (() => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  ({ openEditModal } = await import('../../public/js/edit-modal.js'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('edit-modal artssøk og validering', () => {
  it('viser valgt art med Bytt art-knapp og bevarer eksisterende art urørt når andre felt lagres', () => {
    const obs = makeObs({ comment: 'Gammel' });
    const list = [obs];
    const onSaved = vi.fn();

    openEditModal(list, 0, onSaved);

    expect(document.getElementById('em-species-selected-row').hidden).toBe(false);
    expect(document.getElementById('em-species-display').textContent).toBe('blåmeis');
    expect(document.getElementById('em-species-search-wrap').hidden).toBe(true);

    document.getElementById('em-comment').value = 'Oppdatert kommentar';
    document.getElementById('em-form').dispatchEvent(new Event('submit', { cancelable: true }));

    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(list[0].species.taxonId).toBe(5968);
    expect(list[0].species.taxonName).toBe('blåmeis');
    expect(list[0].comment).toBe('Oppdatert kommentar');
  });

  it('nekter å lagre fri tekst i artsfeltet uten valg fra artslisten etter trykk på Bytt art', async () => {
    vi.useFakeTimers();
    const obs = makeObs();
    const list = [obs];
    const onSaved = vi.fn();

    openEditModal(list, 0, onSaved);
    document.getElementById('em-species-change-btn').click();

    expect(document.getElementById('em-species-selected-row').hidden).toBe(true);
    expect(document.getElementById('em-species-search-wrap').hidden).toBe(false);

    const speciesInput = document.getElementById('em-species');
    speciesInput.value = 'Fritekstfugl';
    speciesInput.dispatchEvent(new Event('input', { bubbles: true }));

    document.getElementById('em-form').dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.runAllTimersAsync();

    expect(onSaved).not.toHaveBeenCalled();
    expect(document.getElementById('observation-edit-modal').style.display).toBe('flex');
    const errorEl = document.getElementById('em-species-error');
    expect(errorEl.hidden).toBe(false);
    expect(errorEl.textContent).toContain('trefflisten');
    expect(speciesInput.classList.contains('em-species-invalid')).toBe(true);
    expect(list[0].species.taxonName).toBe('blåmeis');
    expect(store.fugleobservasjoner_v1).toBeUndefined();
  });

  it('viser artsliste etter Bytt art, støtter tastaturvalg, viser (var ...) og nullstiller rarityWarning', async () => {
    vi.useFakeTimers();
    const obs = makeObs({ rarityWarning: { header: 'Sjeldent funn', body: 'Varsel' } });
    const list = [obs];
    const onSaved = vi.fn();

    openEditModal(list, 0, onSaved);
    document.getElementById('em-species-change-btn').click();

    const speciesInput = document.getElementById('em-species');
    speciesInput.value = 'kjøtt';
    speciesInput.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(260);

    const resultsEl = document.getElementById('em-species-results');
    expect(resultsEl.hidden).toBe(false);
    const items = resultsEl.querySelectorAll('.result-item');
    expect(items.length).toBeGreaterThanOrEqual(1);
    expect(items[0].textContent).toContain('kjøttmeis');
    expect(items[0].textContent).toContain('Parus major');

    // Velg med Enter fra søkefeltet
    speciesInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

    expect(document.getElementById('em-species-selected-row').hidden).toBe(false);
    expect(document.getElementById('em-species-search-wrap').hidden).toBe(true);
    expect(document.getElementById('em-species-display').textContent).toContain('kjøttmeis');
    expect(document.getElementById('em-species-display').textContent).toContain('(var blåmeis)');
    expect(resultsEl.hidden).toBe(true);

    document.getElementById('em-form').dispatchEvent(new Event('submit', { cancelable: true }));

    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(list[0].species.taxonName).toBe('kjøttmeis');
    expect(list[0].species.taxonId).toBe(5969);
    expect(list[0].species.scientificName).toBe('Parus major');
    expect(list[0].rarityWarning).toBeUndefined();
    const saved = JSON.parse(store.fugleobservasjoner_v1);
    expect(saved.observations[0].species.taxonId).toBe(5969);
  });

  it('viser nynorsk visningsnavn når nynorske artsnavn er skrudd på, men lagrer kanonisk bokmål i taxonName', async () => {
    vi.useFakeTimers();
    store.nynorsk_artsnavn_v1 = '1';
    const obs = makeObs();
    const list = [obs];

    openEditModal(list, 0, vi.fn());
    expect(document.getElementById('em-species-display').textContent).toBe('blåmeis');

    document.getElementById('em-species-change-btn').click();
    const speciesInput = document.getElementById('em-species');
    speciesInput.value = 'raudveng';
    speciesInput.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(260);

    const firstItem = document.querySelector('#em-species-results .result-item');
    expect(firstItem.textContent).toContain('raudvengtrast');
    firstItem.click();

    expect(document.getElementById('em-species-display').textContent).toContain('raudvengtrast');
    document.getElementById('em-form').dispatchEvent(new Event('submit', { cancelable: true }));

    expect(list[0].species.taxonName).toBe('rødvingetrost');
    expect(list[0].species.nynorsk).toBe('raudvengtrast');
  });

  it('inkluderer underarter når «Vis underarter» er huket av', async () => {
    vi.useFakeTimers();
    const obs = makeObs();
    const list = [obs];

    openEditModal(list, 0, vi.fn());
    document.getElementById('em-species-change-btn').click();
    const subtaxaCb = document.getElementById('em-include-subtaxa');
    const speciesInput = document.getElementById('em-species');

    speciesInput.value = 'coburni';
    speciesInput.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(260);
    expect(document.querySelectorAll('#em-species-results .result-item')).toHaveLength(0);

    subtaxaCb.checked = true;
    subtaxaCb.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.runAllTimersAsync();

    const items = document.querySelectorAll('#em-species-results .result-item');
    expect(items.length).toBeGreaterThanOrEqual(1);
    expect(items[0].textContent).toContain('coburni');
  });

  it('faller tilbake til AO-søk (/api/species) når lokal liste ikke har treff', async () => {
    vi.useFakeTimers();
    aoSpeciesHandler = async () => [
      { taxonId: 9999, taxonName: 'Sibirspurv', scientificName: 'Emberiza spodocephala', speciesGroupId: 8 },
    ];
    const obs = makeObs();
    const list = [obs];
    const onSaved = vi.fn();

    openEditModal(list, 0, onSaved);
    document.getElementById('em-species-change-btn').click();
    const speciesInput = document.getElementById('em-species');
    speciesInput.value = 'Sibir';
    speciesInput.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(260);

    const items = document.querySelectorAll('#em-species-results .result-item');
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain('Sibirspurv');

    items[0].click();
    document.getElementById('em-form').dispatchEvent(new Event('submit', { cancelable: true }));

    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(list[0].species.taxonId).toBe(9999);
    expect(list[0].species.taxonName).toBe('Sibirspurv');
  });

  it('lukker treffliste, avbryter artsbytte og lukker modalen trinnvis med Escape', async () => {
    vi.useFakeTimers();
    const obs = makeObs();
    openEditModal([obs], 0, vi.fn());
    document.getElementById('em-species-change-btn').click();

    const speciesInput = document.getElementById('em-species');
    speciesInput.value = 'kjøtt';
    speciesInput.dispatchEvent(new Event('input', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(260);

    const modalEl = document.getElementById('observation-edit-modal');
    const resultsEl = document.getElementById('em-species-results');
    const searchWrap = document.getElementById('em-species-search-wrap');
    const selectedRow = document.getElementById('em-species-selected-row');
    expect(resultsEl.hidden).toBe(false);
    expect(searchWrap.hidden).toBe(false);
    expect(modalEl.style.display).toBe('flex');

    // Første Escape lukker bare trefflisten
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(resultsEl.hidden).toBe(true);
    expect(searchWrap.hidden).toBe(false);
    expect(modalEl.style.display).toBe('flex');

    // Andre Escape avbryter artsbyttet og gjenoppretter valgt art
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(searchWrap.hidden).toBe(true);
    expect(selectedRow.hidden).toBe(false);
    expect(document.getElementById('em-species-display').textContent).toBe('blåmeis');
    expect(modalEl.style.display).toBe('flex');

    // Tredje Escape lukker selve modalen
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(modalEl.style.display).toBe('none');
  });

  it('GPS-nål viser kun offisielle og egne private lokaliteter (aldri andres private) og lagrer placeId', async () => {
    store.showPrivateSitesOnMap = '1';
    fetchMock.mockImplementation(async (url) => {
      const s = String(url);
      if (s.includes('activities.json')) {
        return { ok: true, json: async () => [{ value: '23', label: 'Stasjonær' }] };
      }
      if (s.includes('norske_arter.json')) {
        return { ok: true, json: async () => testSpecies };
      }
      if (s.includes('/api/ao-sites')) {
        return {
          ok: true,
          json: async () => ({
            sites: [
              { id: 101, name: 'Offentlig vik', lat: 59.8, lon: 5.1, isPrivate: false, isMine: false },
              { id: 102, name: 'Min private hage', lat: 59.801, lon: 5.101, isPrivate: true, isMine: true },
              { id: 103, name: 'Naboens private hage', lat: 59.802, lon: 5.102, isPrivate: true, isMine: false },
            ],
          }),
        };
      }
      return { ok: true, json: async () => [] };
    });

    vi.stubGlobal('navigator', {
      geolocation: {
        getCurrentPosition: vi.fn((success) => {
          success({ coords: { latitude: 59.8, longitude: 5.1, accuracy: 10 } });
        }),
      },
    });

    const obs = makeObs({ placeName: 'Gammelt sted', placeId: 55 });
    const list = [obs];
    const onSaved = vi.fn();
    openEditModal(list, 0, onSaved);

    document.getElementById('em-place-gps-btn').click();
    await vi.waitFor(() => {
      const items = document.querySelectorAll('#em-place-gps-dropdown .ao-site-suggestion');
      expect(items.length).toBeGreaterThan(1);
    });

    const dropdownText = document.getElementById('em-place-gps-dropdown').textContent;
    expect(dropdownText).toContain('Offentlig vik');
    expect(dropdownText).toContain('Min private hage');
    expect(dropdownText).not.toContain('Naboens private hage');

    const mineItem = Array.from(document.querySelectorAll('#em-place-gps-dropdown .ao-site-text'))
      .find((el) => el.textContent.includes('Min private hage'));
    expect(mineItem).toBeTruthy();
    mineItem.click();

    expect(document.getElementById('em-place').value).toBe('Min private hage');
    document.getElementById('em-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(list[0].placeName).toBe('Min private hage');
    expect(list[0].placeId).toBe(102);
  });

  it('kartknapp lagrer utkast i sessionStorage, skjuler andres private i mapData og gjenoppretter utkast', () => {
    const obs = makeObs({ placeName: 'Gammelt sted', placeId: 55, comment: 'Opprinnelig' });
    openEditModal([obs], 0, vi.fn());

    document.getElementById('em-comment').value = 'Ulagret endring';
    document.getElementById('em-place-map-btn').click();

    const rawDraft = sessionStorage.getItem('editModalPendingMap_v1');
    expect(rawDraft).toBeTruthy();
    const parsedDraft = JSON.parse(rawDraft);
    expect(parsedDraft.index).toBe(0);
    expect(parsedDraft.comment).toBe('Ulagret endring');

    const mapData = JSON.parse(store.mapData);
    expect(mapData.hideOthersPrivate).toBe(true);

    // Simuler retur fra kart med ny valgt lokasjon
    openEditModal([obs], 0, vi.fn(), {
      ...parsedDraft,
      placeName: 'Nytt kartsted',
      placeId: 999,
    });
    expect(document.getElementById('em-place').value).toBe('Nytt kartsted');
    expect(document.getElementById('em-comment').value).toBe('Ulagret endring');
  });

  it('flytter observasjonen ut av gammelt besøk og inn under ny lokalitet i lista når lokalitet endres', async () => {
    const { renderObservations } = await import('../../public/js/observations.js');

    const gammelVisit = 'visit:id:55:1700000000000:abc123';
    const obs1 = makeObs({
      species: { ...makeObs().species, id: 5968, taxonId: 5968, taxonName: 'blåmeis' },
      placeName: 'Herdla',
      placeId: 55,
      visitId: gammelVisit,
    });
    const obs2 = makeObs({
      species: { ...makeObs().species, id: 5969, taxonId: 5969, taxonName: 'kjøttmeis' },
      placeName: 'Herdla',
      placeId: 55,
      visitId: gammelVisit,
    });
    const list = [obs1, obs2];
    const onSaved = vi.fn();

    openEditModal(list, 1, onSaved);
    const placeInput = document.getElementById('em-place');
    placeInput.value = 'Bøneset';
    placeInput.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('em-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(list[0].visitId).toBe(gammelVisit);
    expect(list[1].placeName).toBe('Bøneset');
    expect(list[1].placeId).toBeUndefined();
    expect(list[1].visitId).not.toBe(gammelVisit);
    expect(list[1].visitId).toMatch(/^visit:name:bøneset:/);
    expect(list[1].visitLocked).toBe(false);

    // Bekreft at observasjonslista faktisk viser to separate lokalitetsgrupper
    const container = document.createElement('div');
    renderObservations(list, container, {}, vi.fn());
    const headers = Array.from(container.querySelectorAll('.obs-group-row .obs-group-name'))
      .map((el) => el.textContent.trim());
    expect(headers).toEqual(['Herdla', 'Bøneset']);
  });

  it('slår observasjonen sammen med eksisterende åpent besøk på ny lokalitet', async () => {
    const { renderObservations } = await import('../../public/js/observations.js');

    const herdlaVisit = 'visit:id:55:1700000000000:herdla';
    const bonesetVisit = 'visit:id:99:1700000010000:boneset';
    const obsHerdla1 = makeObs({
      species: { ...makeObs().species, id: 5968, taxonId: 5968, taxonName: 'blåmeis' },
      placeName: 'Herdla',
      placeId: 55,
      visitId: herdlaVisit,
    });
    const obsBoneset = makeObs({
      species: { ...makeObs().species, id: 4547, taxonId: 4547, taxonName: 'rødvingetrost' },
      placeName: 'Bøneset',
      placeId: 99,
      visitId: bonesetVisit,
    });
    const obsHerdla2 = makeObs({
      species: { ...makeObs().species, id: 5969, taxonId: 5969, taxonName: 'kjøttmeis' },
      placeName: 'Herdla',
      placeId: 55,
      visitId: herdlaVisit,
    });
    const list = [obsHerdla1, obsBoneset, obsHerdla2];
    const onSaved = vi.fn();

    // Bruk utkast fra kartvalg slik at ny placeId=99 følger med
    openEditModal(list, 2, onSaved, {
      selectedSpecies: obsHerdla2.species,
      originalSpecies: obsHerdla2.species,
      placeName: 'Bøneset',
      placeId: 99,
      count: '2',
      date: '2026-07-26',
      timeFrom: '15:00',
    });
    document.getElementById('em-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(list[2].visitId).toBe(bonesetVisit);
    expect(list[2].visitLocked).toBe(false);

    // Bekreft at Bøneset-gruppen nå inneholder både kjøttmeis og rødvingetrost, og Herdla bare blåmeis
    const container = document.createElement('div');
    renderObservations(list, container, {}, vi.fn());
    const rows = Array.from(container.querySelectorAll('tbody tr'));
    const grupper = [];
    let aktiv = null;
    for (const tr of rows) {
      if (tr.classList.contains('obs-group-row')) {
        aktiv = { sted: tr.querySelector('.obs-group-name').textContent.trim(), arter: [] };
        grupper.push(aktiv);
      } else if (aktiv) {
        const art = tr.querySelector('.obs-species');
        if (art) aktiv.arter.push(art.textContent.trim().toLowerCase());
      }
    }
    expect(grupper).toEqual([
      { sted: 'Herdla', arter: ['blåmeis'] },
      { sted: 'Bøneset', arter: ['kjøttmeis', 'rødvingetrost'] },
    ]);
  });

  it('bevarer eksisterende visitId og visitLocked når lokaliteten ikke endres', () => {
    const laastVisit = 'visit:id:55:1700000000000:laast';
    const obs = makeObs({
      placeName: 'Herdla',
      placeId: 55,
      visitId: laastVisit,
      visitLocked: true,
      comment: 'Før',
    });
    const list = [obs];
    const onSaved = vi.fn();

    openEditModal(list, 0, onSaved);
    document.getElementById('em-comment').value = 'Etter';
    document.getElementById('em-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(list[0].comment).toBe('Etter');
    expect(list[0].visitId).toBe(laastVisit);
    expect(list[0].visitLocked).toBe(true);
  });

  it('oppretter nytt åpent besøk når mål-lokaliteten bare har låste besøk', () => {
    const gammelVisit = 'visit:id:55:1700000000000:gammel';
    const laastMaalVisit = 'visit:id:99:1700000010000:laast';
    const obsLaast = makeObs({
      placeName: 'Bøneset',
      placeId: 99,
      visitId: laastMaalVisit,
      visitLocked: true,
    });
    const obsFlytt = makeObs({
      placeName: 'Herdla',
      placeId: 55,
      visitId: gammelVisit,
      visitLocked: true,
    });
    const list = [obsLaast, obsFlytt];
    const onSaved = vi.fn();

    openEditModal(list, 1, onSaved, {
      selectedSpecies: obsFlytt.species,
      originalSpecies: obsFlytt.species,
      placeName: 'Bøneset',
      placeId: 99,
      count: '2',
      date: '2026-07-26',
      timeFrom: '15:00',
    });
    document.getElementById('em-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(list[1].visitId).not.toBe(gammelVisit);
    expect(list[1].visitId).not.toBe(laastMaalVisit);
    expect(list[1].visitId).toMatch(/^visit:id:99:/);
    expect(list[1].visitLocked).toBe(false);
  });

  it('reparerer en observasjon som allerede har feil visitId for lokaliteten sin ved lagring', () => {
    const herdlaVisit = 'visit:id:55:1700000000000:herdla';
    const obsHerdla = makeObs({
      placeName: 'Herdla',
      placeId: 55,
      visitId: herdlaVisit,
    });
    const obsStrand = makeObs({
      placeName: 'Bøneset',
      placeId: 99,
      visitId: herdlaVisit,
    });
    const list = [obsHerdla, obsStrand];
    const onSaved = vi.fn();

    openEditModal(list, 1, onSaved);
    document.getElementById('em-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(list[0].visitId).toBe(herdlaVisit);
    expect(list[1].visitId).not.toBe(herdlaVisit);
    expect(list[1].visitId).toMatch(/^visit:id:99:/);
    expect(list[1].visitLocked).toBe(false);
  });

  it('deler ikke samme sted i to besøk dersom én observasjon mangler placeId', () => {
    const herdlaVisit = 'visit:id:55:1700000000000:herdla';
    const obsMedId = makeObs({
      placeName: 'Herdla',
      placeId: 55,
      visitId: herdlaVisit,
    });
    const obsUtenId = makeObs({
      placeName: 'Herdla',
      placeId: null,
      visitId: herdlaVisit,
    });
    const list = [obsUtenId, obsMedId];
    const onSaved = vi.fn();

    openEditModal(list, 1, onSaved);
    document.getElementById('em-comment').value = 'Oppdatert';
    document.getElementById('em-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(list[1].visitId).toBe(herdlaVisit);
  });

  it('beholder besøket når en obs med bare stedsnavn får placeId for samme sted', () => {
    const herdlaVisit = 'visit:name:herdla:1700000000000:herdla';
    const obsA = makeObs({ placeName: 'Herdla', placeId: null, visitId: herdlaVisit });
    const obsB = makeObs({ placeName: 'Herdla', placeId: null, visitId: herdlaVisit });
    const list = [obsA, obsB];
    const onSaved = vi.fn();

    // Som ved retur fra kartet: samme sted, nå med placeId
    openEditModal(list, 1, vi.fn());
    document.getElementById('em-place-map-btn').click();
    const utkast = JSON.parse(sessionStorage.getItem('editModalPendingMap_v1'));
    openEditModal(list, 1, onSaved, { ...utkast, placeName: 'Herdla', placeId: 55 });
    document.getElementById('em-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(list[1].placeId).toBe(55);
    expect(list[1].visitId).toBe(herdlaVisit);
  });
});
