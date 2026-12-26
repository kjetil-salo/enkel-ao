import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock localStorage
const store = {};
const localStorageMock = {
  getItem: vi.fn((key) => store[key] ?? null),
  setItem: vi.fn((key, value) => { store[key] = String(value); }),
  removeItem: vi.fn((key) => { delete store[key]; }),
};
vi.stubGlobal('localStorage', localStorageMock);

// Mock fetch
const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

const { searchSpecies, fetchAoSites, fetchAoSitesByBounds, logPageView, loadActivities, createAoSite, fetchAndCachePrivateSites, getCachedPrivateSites, hasFreshPrivateSitesCache, loggInnMedLagretLegitimasjon, oppdaterAoTokensFraRespons } = await import('../../public/js/api.js');

beforeEach(() => {
  Object.keys(store).forEach(k => delete store[k]);
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

// ─── searchSpecies ────────────────────────────────────────────

describe('searchSpecies', () => {
  it('should return empty array for short search term', async () => {
    expect(await searchSpecies('a')).toEqual([]);
    expect(await searchSpecies('')).toEqual([]);
    expect(await searchSpecies(' ')).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('should fetch species from API', async () => {
    const species = [{ taxonName: 'Toppand' }, { taxonName: 'Toppmeis' }];
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(species),
    });

    const result = await searchSpecies('topp');
    expect(result).toEqual(species);
    expect(fetchMock).toHaveBeenCalledOnce();

    const url = fetchMock.mock.calls[0][0];
    expect(url).toContain('/api/species?search=topp');
    expect(url).toContain('dontIncludeSubSpecies=true');
  });

  it('should include subspecies when flag is set', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve([]),
    });

    await searchSpecies('meis', true);

    const url = fetchMock.mock.calls[0][0];
    expect(url).toContain('dontIncludeSubSpecies=false');
  });

  it('should throw on HTTP error', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });

    await expect(searchSpecies('meis')).rejects.toThrow('HTTP 500');
  });

  it('should return empty array for non-array response', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ error: 'noe gikk galt' }),
    });

    const result = await searchSpecies('meis');
    expect(result).toEqual([]);
  });

  it('should trim search term', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve([]),
    });

    await searchSpecies('  meis  ');

    const url = fetchMock.mock.calls[0][0];
    expect(url).toContain('search=meis');
  });

  it('should encode special characters', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve([]),
    });

    await searchSpecies('blå');

    const url = fetchMock.mock.calls[0][0];
    expect(url).toContain('search=bl%C3%A5');
  });

  // ─── Caching ────────────────────────────────────────────────

  it('should cache results in localStorage', async () => {
    const species = [{ taxonName: 'Toppand' }];
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(species),
    });

    await searchSpecies('topp');

    expect(localStorageMock.setItem).toHaveBeenCalled();
    const setItemCall = localStorageMock.setItem.mock.calls.find(
      c => c[0].startsWith('species_')
    );
    expect(setItemCall).toBeTruthy();

    const cached = JSON.parse(setItemCall[1]);
    expect(cached.data).toEqual(species);
    expect(cached.ts).toBeGreaterThan(0);
  });

  it('should return cached result without fetching', async () => {
    const species = [{ taxonName: 'Blåmeis' }];
    const cacheKey = 'species_blåmeis::nosub';
    store[cacheKey] = JSON.stringify({ data: species, ts: Date.now() });

    const result = await searchSpecies('Blåmeis');

    expect(result).toEqual(species);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('should use case-insensitive cache key', async () => {
    const species = [{ taxonName: 'Blåmeis' }];
    const cacheKey = 'species_blåmeis::nosub';
    store[cacheKey] = JSON.stringify({ data: species, ts: Date.now() });

    // Søk med store bokstaver skal treffe cache
    const result = await searchSpecies('BLÅMEIS');
    expect(result).toEqual(species);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('should separate cache for sub/nosub', async () => {
    const noSub = [{ taxonName: 'Blåmeis' }];
    store['species_meis::nosub'] = JSON.stringify({ data: noSub, ts: Date.now() });

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve([{ taxonName: 'Blåmeis ssp.' }]),
    });

    // Med subspecies skal IKKE treffe nosub-cache
    const result = await searchSpecies('meis', true);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('should expire cache after TTL', async () => {
    const species = [{ taxonName: 'Gammel' }];
    const expired = Date.now() - (366 * 24 * 60 * 60 * 1000); // Over 1 år
    store['species_meis::nosub'] = JSON.stringify({ data: species, ts: expired });

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve([{ taxonName: 'Ny' }]),
    });

    const result = await searchSpecies('meis');
    expect(result).toEqual([{ taxonName: 'Ny' }]);
    expect(fetchMock).toHaveBeenCalledOnce();
    // Utgått cache skal fjernes
    expect(localStorageMock.removeItem).toHaveBeenCalledWith('species_meis::nosub');
  });

  it('should handle corrupted cache gracefully', async () => {
    store['species_meis::nosub'] = '{korrupt json!!!';

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve([{ taxonName: 'Blåmeis' }]),
    });

    const result = await searchSpecies('meis');
    expect(result).toEqual([{ taxonName: 'Blåmeis' }]);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

// ─── fetchAoSites ─────────────────────────────────────────────

describe('fetchAoSites', () => {
  it('should fetch sites from API', async () => {
    const sites = [{ name: 'Østensjøvannet', lat: 59.9, lon: 10.8 }];
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ sites }),
    });

    const result = await fetchAoSites(59.9, 10.7);
    expect(result).toEqual(sites);

    const url = fetchMock.mock.calls[0][0];
    expect(url).toContain('/api/ao-sites');
    expect(url).toContain('lat=59.9');
    expect(url).toContain('lon=10.7');
    expect(url).toContain('size=1000');
  });

  it('should use custom size parameter', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ sites: [] }),
    });

    await fetchAoSites(59.9, 10.7, 5000);

    const url = fetchMock.mock.calls[0][0];
    expect(url).toContain('size=5000');
  });

  it('should return empty array on HTTP error', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500 });

    const result = await fetchAoSites(59.9, 10.7);
    expect(result).toEqual([]);
  });

  it('should return empty array for invalid response format', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ error: 'noe gikk galt' }),
    });

    const result = await fetchAoSites(59.9, 10.7);
    expect(result).toEqual([]);
  });

  it('should return empty array for null response', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(null),
    });

    const result = await fetchAoSites(59.9, 10.7);
    expect(result).toEqual([]);
  });

  it('should filter out sites without valid name', async () => {
    const sites = [
      { name: 'Gyldig', lat: 59.9, lon: 10.8 },
      { name: '', lat: 59.91, lon: 10.81 },
      { name: '   ', lat: 59.92, lon: 10.82 },
      { lat: 59.93, lon: 10.83 },
      null
    ];
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ sites }),
    });

    const result = await fetchAoSites(59.9, 10.7);
    expect(result).toHaveLength(1);
    expect(result[0].name).toBe('Gyldig');
  });

  it('lagrer et rotert logintoken fra en stille revival (korreksjon 6)', async () => {
    // AO gir et logintoken nøyaktig ÉN vellykket stille revival (se
    // docs/ao-token-autentisering.md korreksjon 6) — uten å lagre det roterte
    // tokenet her ville enheten brukt opp sin ene sjanse for godt.
    store.ao_tokens = JSON.stringify({ authCookie: 'gammel-cookie', loginToken: 'gammelt-token', userId: '1' });
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({
        sites: [],
        refreshedAuthCookie: 'ny-cookie',
        refreshedLoginToken: 'nytt-rotert-logintoken',
      }),
    });

    await fetchAoSites(59.9, 10.7);

    const lagret = JSON.parse(store.ao_tokens);
    expect(lagret.authCookie).toBe('ny-cookie');
    expect(lagret.loginToken).toBe('nytt-rotert-logintoken');
  });
});

describe.each([
  ['radius', () => fetchAoSites(60, 5)],
  ['utsnitt', () => fetchAoSitesByBounds({ north: 60.1, south: 60, east: 5.1, west: 5 })],
])('sesjonsbevaring ved kartoppslag med %s', (_navn, hent) => {
  it.each(['nettbrudd', 401, 429, 502, 503, 504, 'ugyldig JSON'])(
    'bevarer sesjonen når gjeninnlogging feiler med %s', async feil => {
      store.ao_username = 'testalias';
      store.ao_password = 'testpassord';
      const tokens = JSON.stringify({ loginToken: 'gammel-token', authCookie: 'gammel-cookie' });
      store.ao_tokens = tokens;
      fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ sites: [], authRequired: true }) });
      if (feil === 'nettbrudd') {
        fetchMock.mockRejectedValueOnce(new TypeError('Simulert nettbrudd'));
      } else if (feil === 'ugyldig JSON') {
        fetchMock.mockResolvedValueOnce({ ok: true, json: async () => { throw new SyntaxError('Ikke JSON'); } });
      } else {
        fetchMock.mockResolvedValueOnce({ ok: false, status: feil, json: async () => ({ error: 'Kunne ikke logge inn' }) });
      }

      expect(await hent()).toEqual([]);
      expect(store.ao_tokens).toBe(tokens);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it('lar et mislykket gammelt forsøk beholde en nyere manuelt lagret sesjon', async () => {
    store.ao_username = 'testalias';
    store.ao_password = 'testpassord';
    store.ao_tokens = JSON.stringify({ loginToken: 'gammel-token', authCookie: 'gammel-cookie' });
    const nyere = JSON.stringify({ loginToken: 'ny-token', authCookie: 'ny-cookie' });
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ sites: [], authRequired: true }) })
      .mockImplementationOnce(async () => {
        store.ao_tokens = nyere;
        throw new TypeError('Simulert nettbrudd');
      });

    await hent();
    expect(store.ao_tokens).toBe(nyere);
  });
});

// ─── oppdaterAoTokensFraRespons ────────────────────────────────

describe('oppdaterAoTokensFraRespons', () => {
  beforeEach(() => {
    store.ao_tokens = JSON.stringify({ authCookie: 'gammel-cookie', loginToken: 'gammelt-token', userId: '1' });
  });

  it('oppdaterer begge felt når begge er mottatt', () => {
    const resultat = oppdaterAoTokensFraRespons({ refreshedAuthCookie: 'ny-cookie', refreshedLoginToken: 'nytt-token' });
    expect(resultat.authCookie).toBe('ny-cookie');
    expect(resultat.loginToken).toBe('nytt-token');
    expect(JSON.parse(store.ao_tokens)).toEqual(resultat);
  });

  it('oppdaterer kun logintoken når bare det er mottatt', () => {
    const resultat = oppdaterAoTokensFraRespons({ refreshedLoginToken: 'nytt-token' });
    expect(resultat.authCookie).toBe('gammel-cookie');
    expect(resultat.loginToken).toBe('nytt-token');
  });

  it('gjør ingenting og returnerer null uten noe å oppdatere', () => {
    const resultat = oppdaterAoTokensFraRespons({});
    expect(resultat).toBeNull();
    expect(JSON.parse(store.ao_tokens).loginToken).toBe('gammelt-token');
  });

  it('gjør ingenting for en tom/manglende respons', () => {
    expect(oppdaterAoTokensFraRespons(null)).toBeNull();
    expect(oppdaterAoTokensFraRespons(undefined)).toBeNull();
  });
});

// ─── logPageView ──────────────────────────────────────────────

describe('logPageView', () => {
  it('should POST to /api/logview', () => {
    fetchMock.mockResolvedValue({ ok: true });

    logPageView();

    logPageView();

    const [forste, andre] = fetchMock.mock.calls;
    expect(forste[0]).toBe('/api/logview');
    expect(forste[1].method).toBe('POST');
    // Samme ID hver gang, ellers telles hver åpning som en ny enhet
    expect(JSON.parse(forste[1].body).deviceId).toMatch(/^[0-9a-f]{32}$/);
    expect(andre[1].body).toBe(forste[1].body);
  });

  it('should not throw on network error', () => {
    fetchMock.mockRejectedValueOnce(new Error('Nettverksfeil'));

    // Skal ikke kaste feil
    expect(() => logPageView()).not.toThrow();
  });
});

// ─── loadActivities ───────────────────────────────────────────

describe('loadActivities', () => {
  it('should fetch activities from JSON file', async () => {
    const activities = ['Rastende', 'Flygende', 'Svømmende'];
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve(activities),
    });

    const result = await loadActivities();
    expect(result).toEqual(activities);
    expect(fetchMock).toHaveBeenCalledWith('/data/activities.json');
  });
});

// ─── createAoSite ─────────────────────────────────────────────

describe('createAoSite', () => {
  it('should not call the API when not logged in', async () => {
    const result = await createAoSite('Testplass', 60.1, 5.2, 100);

    expect(result).toEqual({ success: false, message: 'Ikke innlogget på AO' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('should append the new site to the private-sites cache after a successful creation', async () => {
    // Regresjonstest: en helt ny privat lokasjon dukket ikke opp i «Velg
    // lokasjon» før cachen (24t TTL) tilfeldigvis ble tom og fylt på nytt —
    // /api/ao-sites ser aldri private lokasjoner selv. Fikset ved å legge
    // den nye siden rett inn i cachen — ikke ved å refetche fra AO (unngår
    // en read-after-write-avhengighet mot AOs eget API).
    store.ao_tokens = JSON.stringify({ loginToken: 'abc', authCookie: 'xyz' });
    store.ao_private_sites = JSON.stringify({ ts: Date.now(), sites: [{ id: 1, name: 'Gammel plass', lat: 60, lon: 5, acc: 50 }] });

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ success: true, siteId: 999, siteName: 'Ny plass', message: 'Opprettet' }),
    });

    const result = await createAoSite('Ny plass', 60.1, 5.2, 100);

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/ao-create-site');

    const cached = JSON.parse(store.ao_private_sites);
    expect(cached.sites).toEqual([
      { id: 999, name: 'Ny plass', lat: 60.1, lon: 5.2, acc: 100 },
      { id: 1, name: 'Gammel plass', lat: 60, lon: 5, acc: 50 },
    ]);
  });

  it('henter hele lista først når den var tom eller utløpt, i stedet for å lagre bare den nye', async () => {
    // Feltmelding 01.12.2026: telefonen viste bare lokaliteten som nettopp ble laget.
    store.ao_tokens = JSON.stringify({ loginToken: 'abc', authCookie: 'xyz' });
    store.ao_username = 'meg';
    store.ao_password = 'hemmelig';
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ success: true, siteId: 999, siteName: 'Ny plass' }) })
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ sites: [{ id: 1, name: 'Gammel plass', lat: 60, lon: 5, acc: 50 }] }) });

    await createAoSite('Ny plass', 60.1, 5.2, 100);

    const cached = JSON.parse(store.ao_private_sites);
    expect(cached.sites.map(s => s.id)).toEqual([999, 1]);
    expect(cached.ufullstendig).toBeUndefined();
    expect(hasFreshPrivateSitesCache()).toBe(true);
  });

  it('lagrer den nye som ufullstendig liste når hele lista ikke kunne hentes', async () => {
    store.ao_tokens = JSON.stringify({ loginToken: 'abc', authCookie: 'xyz' });
    store.ao_username = 'meg';
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ success: true, siteId: 999, siteName: 'Ny plass' }) })
      .mockRejectedValue(new Error('nett nede'));

    await createAoSite('Ny plass', 60.1, 5.2, 100);

    expect(getCachedPrivateSites().map(s => s.id)).toEqual([999]);
    expect(hasFreshPrivateSitesCache()).toBe(false);
  });

  it('should not touch the private-sites cache when creation fails', async () => {
    store.ao_tokens = JSON.stringify({ loginToken: 'abc', authCookie: 'xyz' });

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: () => Promise.resolve({ success: false, message: 'Navn allerede i bruk' }),
    });

    const result = await createAoSite('Duplikat', 60.1, 5.2, 100);

    expect(result.success).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.ao_private_sites).toBeUndefined();
  });
});

// ─── Cache for private lokaliteter: degraderte svar ───────────
//
// En tom liste fra /api/ao-private-sites er tvetydig: «ingen private
// lokaliteter» eller «sesjonen er død» (serveren svarer 200 med tom liste, jf.
// ekstern-API-konvensjonen). Cachen varer 24 timer, og hasFreshPrivateSitesCache()
// hindrer nye forsøk — så et degradert svar låste brukeren ut av sine EGNE
// lokaliteter i et helt døgn, også etter at hun hadde logget inn på nytt.
// Funnet på staging 09.11.2026.

describe('fetchAndCachePrivateSites', () => {
  beforeEach(() => {
    store.ao_tokens = JSON.stringify({ authCookie: 'A', loginToken: '1:t', userId: '1' });
    store.ao_username = 'kjetils';
  });

  it('cacher et ekte tomt svar', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ sites: [] }) });
    await fetchAndCachePrivateSites();
    expect(hasFreshPrivateSitesCache()).toBe(true);
    expect(JSON.parse(store.ao_private_sites).sites).toEqual([]);
  });

  it('cacher IKKE når sesjonen er død', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ sites: [], needsLogin: true }) });
    await fetchAndCachePrivateSites();
    expect(store.ao_private_sites).toBeUndefined();
    expect(hasFreshPrivateSitesCache()).toBe(false);
  });

  it('cacher IKKE et degradert svar etter serverfeil', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ sites: [], degradert: true }) });
    await fetchAndCachePrivateSites();
    expect(store.ao_private_sites).toBeUndefined();
  });

  it('overskriver ikke en god cache med et dødt svar', async () => {
    store.ao_private_sites = JSON.stringify({ ts: Date.now(), sites: [{ id: 7, name: 'Myra' }] });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ sites: [], needsLogin: true }) });
    await fetchAndCachePrivateSites();
    expect(JSON.parse(store.ao_private_sites).sites).toHaveLength(1);
  });

  it('bruker AO3 ved avvist AO2-oppslag og binder lokalitetene til innlogget konto', async () => {
    store.ao_username = 'test@example.org';
    store.ao_password = 'testpass';
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ sites: [], needsLogin: true }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ via: 'ao3', sites: [{ id: 7 }] }) });

    expect(await fetchAndCachePrivateSites()).toBe(true);
    expect(fetchMock.mock.calls.map(([url, valg]) => [url, valg.method])).toEqual([
      ['/api/ao-private-sites', undefined],
      ['/api/ao-private-sites', 'POST'],
    ]);
    expect(getCachedPrivateSites()).toEqual([{ id: 7, fraAo3: true }]);
    store.ao_username = 'annen@example.org';
    expect(hasFreshPrivateSitesCache()).toBe(false);
    expect(getCachedPrivateSites()).toEqual([]);
  });

  it('husker polygonet til egne lokaliteter når kartet svarer fra lokal base', async () => {
    store.ao_username = 'test@example.org';
    store.ao_password = 'testpass';
    store.ao_tokens = JSON.stringify({ userId: '1', loginToken: '1:abc', authCookie: 'c' });
    store.ao_private_sites = JSON.stringify({
      ts: Date.now(), sites: [{ id: 7, name: 'Min', lat: 60, lon: 5 }],
      konto: { brukernavn: 'test@example.org', versjon: null },
    });
    const polygon = { isPolygon: true, polygonCoordinates: [[5, 60], [5.01, 60], [5, 60.01]] };
    fetchMock
      .mockResolvedValueOnce({ ok: true, json: async () => ({ lokal: true, sites: [{ id: 1, name: 'Fugl', _source: 'local_db' }] }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ sites: [{ id: 7, name: 'Min', isMine: true, raw: polygon }] }) });

    await fetchAoSites(60, 5);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(fetchMock.mock.calls[1][0]).toContain('kilde=egne');
    expect(getCachedPrivateSites()[0].raw).toEqual(polygon);
    store.ao_username = 'annen@example.org';
    expect(getCachedPrivateSites()).toEqual([]);
  });

  it('slipper ikke gjennom et AO2-kartsvar fra en tidligere konto', async () => {
    let sendSvar;
    fetchMock.mockImplementationOnce(() => new Promise(resolve => { sendSvar = resolve; }));
    const kartoppslag = fetchAoSites(60, 5);
    store.ao_username = 'annen@example.org';
    delete store.ao_tokens;
    sendSvar({ ok: true, json: async () => ({
      refreshedAuthCookie: 'gammel-cookie',
      sites: [{ id: 1, name: 'Gammel kontos lokalitet' }],
    }) });
    expect(await kartoppslag).toEqual([]);
    expect(store.ao_tokens).toBeUndefined();
  });
});

describe('loggInnMedLagretLegitimasjon', () => {
  it('tømmer cachen med private lokaliteter ved ny innlogging', async () => {
    // Grunnen til at vi logger inn er som regel at forrige sesjon var død, og
    // da er en cache hentet under den sesjonen ikke til å stole på.
    store.ao_username = 'kjetils';
    store.ao_password = 'hemmelig';
    store.ao_private_sites = JSON.stringify({ ts: Date.now(), sites: [] });
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, loginToken: '2:nytt', authCookie: 'B', userId: '2' }),
    });

    expect(await loggInnMedLagretLegitimasjon()).toBe(true);
    expect(store.ao_private_sites).toBeUndefined();
  });

  it('gjør ingenting uten lagret legitimasjon', async () => {
    expect(await loggInnMedLagretLegitimasjon()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('hasFreshPrivateSitesCache', () => {
  it('stoler på en full cache i et døgn', () => {
    const femTimer = Date.now() - 5 * 60 * 60 * 1000;
    store.ao_private_sites = JSON.stringify({ ts: femTimer, sites: [{ id: 1, name: 'Myra' }] });
    expect(hasFreshPrivateSitesCache()).toBe(true);
  });

  it('gir en TOM cache kort levetid, så en poisonet cache heler seg selv', () => {
    // En tom cache kan komme fra et degradert svar lagret av en eldre versjon.
    // Varte den et døgn, satt brukeren uten sine egne lokaliteter hele dagen.
    const enTime = Date.now() - 60 * 60 * 1000;
    store.ao_private_sites = JSON.stringify({ ts: enTime, sites: [] });
    expect(hasFreshPrivateSitesCache()).toBe(false);
  });

  it('men en helt fersk tom cache skal ikke gi et nytt kall per panorering', () => {
    // Gjeninnfører ikke ytelsesfeilen fra v1.53.19.
    store.ao_private_sites = JSON.stringify({ ts: Date.now(), sites: [] });
    expect(hasFreshPrivateSitesCache()).toBe(true);
  });

  it('er usann uten cache', () => {
    expect(hasFreshPrivateSitesCache()).toBe(false);
  });
});
