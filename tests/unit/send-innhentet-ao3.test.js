/**
 * En innhentet arbeidsliste sendt via AO 3: eieren følger med, så serveren kan stoppe
 * før noe er opprettet hvis den innloggede kontoen er en annen (docs/ao2-ao3-modus.md).
 */
import { it, expect, vi, beforeEach } from 'vitest';

const store = {};
vi.stubGlobal('localStorage', {
  getItem: (k) => store[k] ?? null,
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: (k) => { delete store[k]; },
});
vi.stubGlobal('confirm', vi.fn(() => true));
vi.mock('../../public/js/arbeidsliste-lokal.js', () => ({
  aktivInnhentetListe: () => ({ kopiId: 'k1', eier: 'ao:17', lagretTs: 1790000000 }),
}));

const { handleDirectSend } = await import('../../public/js/export-operations.js');

let status;
beforeEach(() => {
  Object.keys(store).forEach((k) => delete store[k]);
  Object.assign(store, { ao_username: 'test@example.org', ao_password: 'x', ao2Nede_v1: String(Date.now()) });
  status = { style: {}, textContent: '', innerHTML: '' };
});

it('sender eieren med, og beholder lista urørt når kontoen er feil', async () => {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true, status: 200, json: () => Promise.resolve({ success: false, code: 'ao3_feil_eier' }),
  });
  vi.stubGlobal('fetch', fetchMock);
  const liste = [{ species: { taxonName: 'Kjøttmeis' }, count: 1, placeId: 5, timestamp: '2026-05-10T12:00:00' }];
  await handleDirectSend(liste, { aoDirectStatus: status, aoDirectBtn: {} },
    { doRenderObservations: vi.fn(), saveState: vi.fn() });

  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, valg] = fetchMock.mock.calls[0];
  expect(url).toBe('/api/ao3-import');
  expect(JSON.parse(valg.body).arbeidslisteEier).toBe('ao:17');
  expect(status.textContent).toContain('annen AO-konto');
  expect(liste[0].sentTs).toBeUndefined();
  // Ingenting ble sendt, så funnet er ikke uavklart ved neste forsøk.
  expect(JSON.parse(store.ao_uavklarte_funn_v1)).toEqual([]);
});
