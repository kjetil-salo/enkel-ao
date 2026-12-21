import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// Mock localStorage før import av storage-modulen
const store = {};
const localStorageMock = {
  getItem: vi.fn((key) => store[key] ?? null),
  setItem: vi.fn((key, value) => { store[key] = String(value); }),
  removeItem: vi.fn((key) => { delete store[key]; }),
};
vi.stubGlobal('localStorage', localStorageMock);

const { loadMedobs, saveMedobs, defaultCoObservers, leggTilMedobservatorer, refreshMedobsFromServer, saveObservations, loadObservations, saveAoDirectAutoClear, loadAoDirectAutoClear, saveNynorskArtsnavn, loadNynorskArtsnavn, speciesDisplayName, saveLastKnownPosition, loadLastKnownPosition, saveCurrentPlace, loadCurrentPlace, clearCurrentPlace, CURRENT_PLACE_TTL } = await import('../../public/js/storage.js');

// Speiler todayStr() i storage.js — medobs lagres med dagens dato.
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

beforeEach(() => {
  Object.keys(store).forEach(k => delete store[k]);
  vi.clearAllMocks();
});

describe('loadMedobs', () => {
  it('should return empty array when nothing stored', () => {
    expect(loadMedobs()).toEqual([]);
  });

  it('should return empty array for null value', () => {
    store['medobs_list_v1'] = 'null';
    expect(loadMedobs()).toEqual([]);
  });

  it('should load object format correctly and keep active state same day', () => {
    const list = [
      { name: 'Ola', active: true },
      { name: 'Kari', active: false }
    ];
    store['medobs_list_v1'] = JSON.stringify({ date: todayStr(), list });
    expect(loadMedobs()).toEqual(list);
  });

  it('should deactivate all co-observers on a new day', () => {
    const list = [
      { name: 'Ola', active: true },
      { name: 'Kari', active: true }
    ];
    store['medobs_list_v1'] = JSON.stringify({ date: '2000-01-01', list });
    expect(loadMedobs()).toEqual([
      { name: 'Ola', active: false },
      { name: 'Kari', active: false }
    ]);
  });

  it('should migrate old string format to inactive object format', () => {
    store['medobs_list_v1'] = JSON.stringify(['Ola', 'Kari']);
    expect(loadMedobs()).toEqual([
      { name: 'Ola', active: false },
      { name: 'Kari', active: false }
    ]);
  });

  it('should limit migrated list to 10 entries', () => {
    const old = Array.from({ length: 15 }, (_, i) => `Person${i}`);
    store['medobs_list_v1'] = JSON.stringify(old);
    expect(loadMedobs()).toHaveLength(10);
  });

  it('should return empty array for invalid JSON', () => {
    store['medobs_list_v1'] = '{ugyldig json';
    expect(loadMedobs()).toEqual([]);
  });

  it('should return empty array for non-array value', () => {
    store['medobs_list_v1'] = JSON.stringify('bare en streng');
    expect(loadMedobs()).toEqual([]);
  });
});

describe('saveMedobs', () => {
  it('should save list wrapped with today\'s date', () => {
    const list = [{ name: 'Ola', active: true }];
    saveMedobs(list);
    expect(localStorageMock.setItem).toHaveBeenCalledWith(
      'medobs_list_v1',
      JSON.stringify({ date: todayStr(), list })
    );
  });

  it('should overwrite existing data', () => {
    saveMedobs([{ name: 'Ola', active: true }]);
    saveMedobs([{ name: 'Kari', active: false }]);
    expect(JSON.parse(store['medobs_list_v1']).list).toEqual([
      { name: 'Kari', active: false }
    ]);
  });
});

describe('defaultCoObservers', () => {
  it('should return array of 10 empty strings when no medobs', () => {
    const result = defaultCoObservers();
    expect(result).toHaveLength(10);
    expect(result.every(s => s === '')).toBe(true);
  });

  it('should include only active co-observers', () => {
    store['medobs_list_v1'] = JSON.stringify({ date: todayStr(), list: [
      { name: 'Ola', active: true },
      { name: 'Kari', active: false },
      { name: 'Per', active: true }
    ] });

    const result = defaultCoObservers();
    expect(result[0]).toBe('Ola');
    expect(result[1]).toBe('Per');
    expect(result[2]).toBe('');
    expect(result).toHaveLength(10);
  });

  it('should skip entries without name', () => {
    store['medobs_list_v1'] = JSON.stringify({ date: todayStr(), list: [
      { name: '', active: true },
      { name: 'Ola', active: true },
      { active: true },
      null
    ] });

    const result = defaultCoObservers();
    expect(result[0]).toBe('Ola');
    expect(result[1]).toBe('');
  });

  it('should cap at 10 co-observers', () => {
    const list = Array.from({ length: 12 }, (_, i) => ({ name: `P${i}`, active: true }));
    store['medobs_list_v1'] = JSON.stringify({ date: todayStr(), list });

    const result = defaultCoObservers();
    expect(result).toHaveLength(10);
    expect(result[0]).toBe('P0');
    expect(result[9]).toBe('P9');
  });
});

describe('saveObservations', () => {
  it('should save observations wrapped in versioned payload', () => {
    const obs = [{ species: { taxonName: 'Toppand' }, count: 3 }];
    saveObservations(obs);

    const stored = JSON.parse(store['fugleobservasjoner_v1']);
    expect(stored.version).toBe(1);
    expect(stored.observations).toEqual(obs);
  });

  it('should save empty array', () => {
    saveObservations([]);

    const stored = JSON.parse(store['fugleobservasjoner_v1']);
    expect(stored.version).toBe(1);
    expect(stored.observations).toEqual([]);
  });

  it('should overwrite previous observations', () => {
    saveObservations([{ species: { taxonName: 'Toppand' } }]);
    saveObservations([{ species: { taxonName: 'Stokkand' } }]);

    const stored = JSON.parse(store['fugleobservasjoner_v1']);
    expect(stored.observations).toHaveLength(1);
    expect(stored.observations[0].species.taxonName).toBe('Stokkand');
  });
});

describe('loadAoDirectAutoClear / saveAoDirectAutoClear', () => {
  it('should default to false when nothing stored', () => {
    expect(loadAoDirectAutoClear()).toBe(false);
  });

  it('should round-trip true', () => {
    saveAoDirectAutoClear(true);
    expect(loadAoDirectAutoClear()).toBe(true);
  });

  it('should round-trip false after being true', () => {
    saveAoDirectAutoClear(true);
    saveAoDirectAutoClear(false);
    expect(loadAoDirectAutoClear()).toBe(false);
  });
});

describe('loadNynorskArtsnavn / saveNynorskArtsnavn', () => {
  it('should default to false when nothing stored', () => {
    expect(loadNynorskArtsnavn()).toBe(false);
  });

  it('should round-trip true', () => {
    saveNynorskArtsnavn(true);
    expect(loadNynorskArtsnavn()).toBe(true);
  });

  it('should round-trip false after being true', () => {
    saveNynorskArtsnavn(true);
    saveNynorskArtsnavn(false);
    expect(loadNynorskArtsnavn()).toBe(false);
  });
});

describe('speciesDisplayName', () => {
  it('should return empty string for null/undefined species', () => {
    expect(speciesDisplayName(null)).toBe('');
    expect(speciesDisplayName(undefined)).toBe('');
  });

  it('should return bokmål (taxonName) when nynorsk setting is off, even if nynorsk field exists', () => {
    saveNynorskArtsnavn(false);
    expect(speciesDisplayName({ taxonName: 'fiskemåke', nynorsk: 'fiskemåse' })).toBe('fiskemåke');
  });

  it('should return nynorsk when setting is on and species has a nynorsk name', () => {
    saveNynorskArtsnavn(true);
    expect(speciesDisplayName({ taxonName: 'fiskemåke', nynorsk: 'fiskemåse' })).toBe('fiskemåse');
  });

  it('should fall back to bokmål when setting is on but species has no nynorsk name', () => {
    // Typisk et online AO-søkeresultat, som aldri har et nynorsk-felt
    saveNynorskArtsnavn(true);
    expect(speciesDisplayName({ taxonName: 'kjøttmeis' })).toBe('kjøttmeis');
  });

  it('should never leak nynorsk into the underlying taxonName field itself', () => {
    saveNynorskArtsnavn(true);
    const species = { taxonName: 'fiskemåke', nynorsk: 'fiskemåse' };
    speciesDisplayName(species);
    // Kallet må aldri mutere objektet - taxonName er det som til slutt
    // sendes til AO og skal forbli urørt uansett innstilling.
    expect(species.taxonName).toBe('fiskemåke');
  });
});

describe('loadObservations', () => {
  it('should return empty array when nothing stored', () => {
    expect(loadObservations()).toEqual([]);
  });

  it('should load saved observations', () => {
    const obs = [
      { species: { taxonName: 'Toppand' }, count: 3, placeName: 'Østensjøvannet' }
    ];
    saveObservations(obs);
    expect(loadObservations()).toEqual(obs);
  });

  it('should return empty array for invalid JSON', () => {
    store['fugleobservasjoner_v1'] = '{ødelagt';
    expect(loadObservations()).toEqual([]);
  });

  it('should return empty array if payload has no observations array', () => {
    store['fugleobservasjoner_v1'] = JSON.stringify({ version: 1 });
    expect(loadObservations()).toEqual([]);
  });

  it('should return empty array for non-object payload', () => {
    store['fugleobservasjoner_v1'] = JSON.stringify('bare tekst');
    expect(loadObservations()).toEqual([]);
  });

  it('should roundtrip complex observations', () => {
    const obs = [
      {
        species: { taxonName: 'Grågås' },
        count: 12,
        placeName: 'Østensjøvannet',
        timestamp: '2026-01-22T14:00:00Z',
        coObservers: [{ name: 'Ola' }, { name: 'Kari' }],
        comment: 'Kommentar med spesialtegn: æøå'
      },
      {
        species: { taxonName: 'Stokkand' },
        count: 5,
        placeName: 'Sognsvann',
        timestamp: '2026-01-22T15:00:00Z',
        activity: 'Svømmende',
        coObservers: []
      }
    ];
    saveObservations(obs);
    expect(loadObservations()).toEqual(obs);
  });
});

describe('lastKnownPosition', () => {
  it('returnerer null når ingen posisjon er lagret', () => {
    expect(loadLastKnownPosition()).toBeNull();
  });

  it('lagrer og laster gyldig posisjon', () => {
    const ok = saveLastKnownPosition({ lat: 60.3913, lon: 5.3221, accuracy: 8 });
    expect(ok).toBe(true);
    const loaded = loadLastKnownPosition();
    expect(loaded).not.toBeNull();
    expect(loaded.lat).toBe(60.3913);
    expect(loaded.lon).toBe(5.3221);
    expect(loaded.accuracy).toBe(8);
  });

  it('lagrer ikke posisjon som er merket som isFallback', () => {
    const ok = saveLastKnownPosition({ lat: 59.7928, lon: 5.1723, isFallback: true });
    expect(ok).toBe(false);
    expect(loadLastKnownPosition()).toBeNull();
  });

  it('avviser ugyldige koordinater som NaN eller null', () => {
    expect(saveLastKnownPosition(null)).toBe(false);
    expect(saveLastKnownPosition({ lat: NaN, lon: 5.0 })).toBe(false);
    expect(saveLastKnownPosition({ lat: 60.0, lon: 'ugyldig' })).toBe(false);
  });
});

describe('currentPlace', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-21T10:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returnerer null når ingen lokasjon er lagret', () => {
    expect(loadCurrentPlace()).toBeNull();
  });

  it('lagrer og gjenoppretter en gyldig lokasjon, uavhengig av observasjonslista', () => {
    const ok = saveCurrentPlace('Nygårdsparken', 12345);
    expect(ok).toBe(true);
    expect(loadCurrentPlace()).toEqual({ placeName: 'Nygårdsparken', placeId: 12345 });
  });

  it('lagrer uten siteId (manuelt skrevet lokasjon)', () => {
    saveCurrentPlace('Et sted jeg skrev selv', null);
    expect(loadCurrentPlace()).toEqual({ placeName: 'Et sted jeg skrev selv', placeId: null });
  });

  it('lagrer posisjonen når den er kjent, så kartet kan åpne på lokaliteten', () => {
    saveCurrentPlace('Nygårdsparken', 12345, { lat: 60.39, lon: 5.33 });
    expect(loadCurrentPlace()).toEqual({ placeName: 'Nygårdsparken', placeId: 12345, posisjon: { lat: 60.39, lon: 5.33 } });
    saveCurrentPlace('Nygårdsparken', 12345, { lat: NaN, lon: 5 });
    expect(loadCurrentPlace()).toEqual({ placeName: 'Nygårdsparken', placeId: 12345 });
  });

  it('avviser tomt eller manglende navn', () => {
    expect(saveCurrentPlace('', 1)).toBe(false);
    expect(saveCurrentPlace('   ', 1)).toBe(false);
    expect(saveCurrentPlace(null, 1)).toBe(false);
    expect(loadCurrentPlace()).toBeNull();
  });

  it('gjenoppretter ikke en lokasjon eldre enn CURRENT_PLACE_TTL', () => {
    saveCurrentPlace('Nygårdsparken', 12345);
    vi.setSystemTime(new Date(Date.now() + CURRENT_PLACE_TTL + 1));
    expect(loadCurrentPlace()).toBeNull();
  });

  it('gjenoppretter fortsatt rett innenfor TTL-vinduet', () => {
    saveCurrentPlace('Nygårdsparken', 12345);
    vi.setSystemTime(new Date(Date.now() + CURRENT_PLACE_TTL - 1000));
    expect(loadCurrentPlace()).toEqual({ placeName: 'Nygårdsparken', placeId: 12345 });
  });

  it('clearCurrentPlace fjerner lagret lokasjon', () => {
    saveCurrentPlace('Nygårdsparken', 12345);
    clearCurrentPlace();
    expect(loadCurrentPlace()).toBeNull();
  });

  it('ignorerer korrupt JSON i stedet for å kaste', () => {
    localStorage.setItem('current_place_v1', '{ugyldig json');
    expect(loadCurrentPlace()).toBeNull();
  });
});

describe('leggTilMedobservatorer (AO-TK66W)', () => {
  it('legger til i ledige plasser uten å fjerne eksisterende', () => {
    const res = leggTilMedobservatorer(['Kari', '', ''], ['Ola']);
    expect(res).toHaveLength(10);
    expect(res.slice(0, 3)).toEqual(['Kari', 'Ola', '']);
  });

  it('dupliserer ikke et navn som allerede står der, også som objekt', () => {
    const res = leggTilMedobservatorer([{ name: 'Ola', alias: 'ola1' }], ['Ola']);
    expect(res.filter(Boolean)).toEqual([{ name: 'Ola', alias: 'ola1' }]);
  });

  it('tar med alias for nye medobservatører', () => {
    const res = leggTilMedobservatorer(undefined, [{ name: 'Ola', alias: 'ola1' }]);
    expect(res[0]).toEqual({ name: 'Ola', alias: 'ola1' });
  });

  it('holder seg innenfor 10 plasser', () => {
    const fulle = Array.from({ length: 10 }, (_, i) => `P${i}`);
    expect(leggTilMedobservatorer(fulle, ['Ny'])).toEqual(fulle);
  });
});

describe('refreshMedobsFromServer tar ikke inn «aktiv» fra serveren', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.stubGlobal('localStorage', localStorageMock); });

  function mockServer(list) {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ list }) })));
  }

  it('gjenoppliver ikke gårsdagens aktive medobservatør', async () => {
    store['ao_username'] = 'test';
    store['medobs_list_v1'] = JSON.stringify({ date: '2000-01-01', list: [{ name: 'Ola', alias: '', active: true }] });
    mockServer([{ name: 'Ola', alias: '', active: true }]);
    expect(await refreshMedobsFromServer()).toBe(false);
    expect(loadMedobs()[0].active).toBe(false);
  });

  it('beholder et ferskt lokalt kryss når serveren ennå har det gamle', async () => {
    store['ao_username'] = 'test';
    store['medobs_list_v1'] = JSON.stringify({ date: todayStr(), list: [{ name: 'Ola', alias: '', active: true }] });
    mockServer([{ name: 'Ola', alias: '', active: false }, { name: 'Kari', alias: '', active: true }]);
    expect(await refreshMedobsFromServer()).toBe(true);
    expect(loadMedobs()).toEqual([
      { name: 'Ola', alias: '', active: true },
      { name: 'Kari', alias: '', active: false },
    ]);
  });
});

describe('medobs gjort uten nett overskrives ikke av serverens eldre liste', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.stubGlobal('localStorage', localStorageMock); });

  it('sender den lokale lista i stedet for å hente når serveren ikke har bekreftet den', async () => {
    vi.useFakeTimers();
    store['ao_username'] = 'test';
    // Lagring uten nett: serveren svarer aldri ok
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    saveMedobs([{ name: 'Ny offline', alias: 'nyoff', active: false }]);
    await vi.advanceTimersByTimeAsync(900);
    expect(store['medobs_usynket_v1']).toBe('test');

    // Tilbake på nett: serveren har fortsatt den gamle lista
    const fetchMock = vi.fn(async (url) => (url === '/api/medobs-load'
      ? { ok: true, json: async () => ({ list: [{ name: 'Gammel', active: false }] }) }
      : { ok: true, json: async () => ({ ok: true }) }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await refreshMedobsFromServer()).toBe(false);
    expect(loadMedobs().map((it) => it.name)).toEqual(['Ny offline']);
    await vi.advanceTimersByTimeAsync(900);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/medobs-save']);
    expect(store['medobs_usynket_v1']).toBeUndefined(); // bekreftet av serveren
  });
});
