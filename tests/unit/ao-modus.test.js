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

const { hentAoModus, erAo3Modus, settAoModus, ao3Mangler, AO_MODUS_NOKKEL, SESJONSNOKLER } =
  await import('../../public/js/ao-modus.js');
const { loggInnMedLagretLegitimasjon, ensureAoTokens, createAoSite } = await import('../../public/js/api.js');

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

  it('fjerner passord og sesjon, men ikke brukernavnet, ved bytte', () => {
    expect(SESJONSNOKLER).toContain('ao_password');
    expect(SESJONSNOKLER).toContain('ao_tokens');
    expect(SESJONSNOKLER).not.toContain('ao_username');
  });

  it('forklarer hva som mangler og hvordan man får det tilbake', () => {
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

  it('oppretter ikke lokaliteter via AO 2', async () => {
    store.ao_tokens = JSON.stringify({ loginToken: 'x', authCookie: 'y' });
    const svar = await createAoSite('Ny', 60, 5, 50);
    expect(svar.success).toBe(false);
    expect(svar.message).toContain('AO 3');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
