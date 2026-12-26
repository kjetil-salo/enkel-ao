/**
 * AO2/AO3-modus (docs/ao2-ao3-modus.md): i AO3-modus skal appen aldri spørre AO 2.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = {};
vi.stubGlobal('localStorage', {
  getItem: vi.fn((k) => store[k] ?? null),
  setItem: vi.fn((k, v) => { store[k] = String(v); }),
  removeItem: vi.fn((k) => { delete store[k]; }),
});
const fetchMock = vi.fn();
vi.stubGlobal('fetch', fetchMock);

const { hentAoModus, erAo3Modus, erValgtAo3, settAo2Nede, ao2ErNede, settAoModus, ao3Mangler, AO_MODUS_NOKKEL, SESJONSNOKLER } =
  await import('../../public/js/ao-modus.js');
const { sjekkAoStatus, bannernokkel } = await import('../../public/js/ao-status.js');
const { loggInnMedLagretLegitimasjon, ensureAoTokens, createAoSite, getCachedPrivateSites, searchSpecies } = await import('../../public/js/api.js');

beforeEach(() => {
  Object.keys(store).forEach((k) => delete store[k]);
  fetchMock.mockReset();
});

describe('modusvalget', () => {
  it('er AO 2 som standard, også for ukjente verdier', () => {
    expect(hentAoModus()).toBe('ao2');
    store[AO_MODUS_NOKKEL] = 'tull';
    expect(hentAoModus()).toBe('ao2');
    expect(erAo3Modus()).toBe(false);
  });

  it('lagrer AO 3, og AO 2 som fravær av nøkkelen', () => {
    settAoModus('ao3');
    expect(store[AO_MODUS_NOKKEL]).toBe('ao3');
    expect(erAo3Modus()).toBe(true);
    settAoModus('ao2');
    expect(AO_MODUS_NOKKEL in store).toBe(false);
  });

  it('fjerner sesjonen, men ikke brukernavn og passord, ved bytte', () => {
    expect(SESJONSNOKLER).not.toContain('ao_password');
    expect(SESJONSNOKLER).toContain('ao_tokens');
    expect(SESJONSNOKLER).not.toContain('ao_username');
  });

  it('forklarer hva som mangler og hvordan man får det tilbake', () => {
    settAoModus('ao3');
    expect(ao3Mangler('Prosjekter')).toBe('Prosjekter er ikke tilgjengelig med AO 3 ennå. Bytt til AO 2 under Profil for å bruke det.');
  });
});

describe('AO3-modus spør aldri AO 2', () => {
  beforeEach(() => {
    store[AO_MODUS_NOKKEL] = 'ao3';
    store.ao_username = 'test@example.org';
    store.ao_password = 'hemmelig';
  });

  it('logger ikke inn på AO 2 i bakgrunnen', async () => {
    expect(await loggInnMedLagretLegitimasjon('token-avvist')).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('henter egne lokaliteter rett fra AO 3 og gir ingen AO2-tokens', async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve({ success: true, via: 'ao3', sites: [{ id: 7, name: 'Hjemme' }] }) });
    expect(await ensureAoTokens()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, valg] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/ao-private-sites');
    expect(valg.method).toBe('POST');
    expect(JSON.parse(store.ao_private_sites).sites[0]).toMatchObject({ id: 7, fraAo3: true });
  });

  it('oppretter lokaliteter via AO 3, og bare med e-post', async () => {
    store.ao_tokens = JSON.stringify({ loginToken: 'x', authCookie: 'y' });
    fetchMock.mockResolvedValue({ ok: true, json: () => Promise.resolve({ success: false, message: 'nei' }) });
    await createAoSite('Ny', 60, 5, 50);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      name: 'Ny', lat: 60, lon: 5, accuracy: 50, mode: 'ao3', username: 'test@example.org', password: 'hemmelig',
    });
    fetchMock.mockClear();
    store.ao_username = 'testalias';
    expect(await createAoSite('Ny', 60, 5, 50)).toMatchObject({ success: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('automatisk overgang når AO 2 er nede', () => {
  const epost = () => { store.ao_username = 'test@example.org'; store.ao_password = 'hemmelig'; };
  const alias = () => { store.ao_username = 'testalias'; store.ao_password = 'hemmelig'; };
  const status = (svar) => fetchMock.mockResolvedValueOnce({ ok: true, json: () => Promise.resolve(svar) });

  it('gjelder bare e-postinnlogging, og endrer ikke brukerens valg', () => {
    settAo2Nede(true);
    epost();
    expect(erAo3Modus()).toBe(true);
    expect(erValgtAo3()).toBe(false);
    expect(ao3Mangler('Prosjekter')).not.toContain('Bytt til AO 2');
    alias();
    expect(erAo3Modus()).toBe(false);
  });

  it('går tilbake når AO 2 svarer, og når statusen er gammel', () => {
    epost();
    settAo2Nede(true);
    settAo2Nede(false);
    expect(erAo3Modus()).toBe(false);
    store.ao2Nede_v1 = String(Date.now() - 31 * 60 * 1000);
    expect(ao2ErNede()).toBe(false);
  });

  it('beholder tokens og passord gjennom overgangen', async () => {
    epost();
    store.ao_tokens = JSON.stringify({ loginToken: 'x', authCookie: 'y' });
    settAo2Nede(true);
    fetchMock.mockResolvedValue({ ok: true, json: () => Promise.resolve({ sites: [], via: 'ao3' }) });
    expect(await ensureAoTokens()).toBe(false);
    settAo2Nede(false);
    expect(JSON.parse(store.ao_tokens)).toEqual({ loginToken: 'x', authCookie: 'y' });
    expect(store.ao_password).toBe('hemmelig');
  });

  it('ett tregt svar flytter ingen, men en varig feil gjør det', async () => {
    epost();
    status({ nede: true, varig: false });
    await sjekkAoStatus();
    expect(erAo3Modus()).toBe(false);
    status({ nede: true, varig: true });
    await sjekkAoStatus();
    expect(erAo3Modus()).toBe(true);
    status({ nede: true, varig: false });
    await sjekkAoStatus();
    expect(erAo3Modus()).toBe(true);
    status({ nede: false });
    await sjekkAoStatus();
    expect(erAo3Modus()).toBe(false);
  });

  it('banneret sier det som gjelder innloggingen', () => {
    expect(bannernokkel(true, true, true)).toBe('ao_nede.tekst');
    epost();
    expect(bannernokkel(true, true, true)).toBe('ao_nede.via_ao3');
    expect(bannernokkel(true, false, true)).toBe('ao_nede.tekst');
    expect(bannernokkel(false, false, true)).toBe(null);
    alias();
    expect(bannernokkel(true, true, true)).toBe('ao_nede.trenger_epost');
    expect(bannernokkel(false, false, true)).toBe('ao_epost.tips');
    expect(bannernokkel(false, false, false)).toBe(null);
    store.aoEpostTipsLukket_v1 = String(Date.now());
    expect(bannernokkel(false, false, true)).toBe(null);
    epost();
    settAoModus('ao3');
    expect(bannernokkel(true, true, true)).toBe(null);
  });

  it('beholder egne lokaliteter selv om lista er over et døgn gammel', () => {
    alias();
    store.ao_private_sites = JSON.stringify({ ts: Date.now() - 48 * 3600 * 1000, sites: [{ id: 7, name: 'Hjemme' }] });
    expect(getCachedPrivateSites()).toEqual([]);
    settAo2Nede(true);
    expect(getCachedPrivateSites()).toHaveLength(1);
  });

  it('husker ikke et tomt artssøk', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: () => Promise.resolve([]) });
    await searchSpecies('kjøttmeis');
    await searchSpecies('kjøttmeis');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
