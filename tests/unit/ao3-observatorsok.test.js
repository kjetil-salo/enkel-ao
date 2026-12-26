/** Medobservatørsøket går til AO 3 uten tokens i AO3-modus, og er ellers som før. */
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { attachAoObserverAutocomplete } from '../../public/js/ao-observer-autocomplete.js';

const store = {};
beforeEach(() => {
  Object.keys(store).forEach((k) => delete store[k]);
  vi.stubGlobal('localStorage', { getItem: (k) => store[k] ?? null, setItem: vi.fn(), removeItem: vi.fn() });
  vi.useFakeTimers();
  document.body.innerHTML = '<div><input></div>';
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function sok(tekst) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => [{ name: 'Ola N', alias: 'ola', city: '' }] });
  vi.stubGlobal('fetch', fetchMock);
  const valgt = vi.fn();
  const inp = document.querySelector('input');
  attachAoObserverAutocomplete(inp, valgt);
  inp.value = tekst;
  inp.dispatchEvent(new Event('input'));
  await vi.advanceTimersByTimeAsync(500);
  document.querySelector('.medobs-ac-item')?.dispatchEvent(new Event('mousedown'));
  return { fetchMock, valgt };
}

it('søker hos AO 3 og gir aliaset videre', async () => {
  store.aoModus_v1 = 'ao3';
  const { fetchMock, valgt } = await sok('ola');
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ search: 'ola', mode: 'ao3' });
  expect(valgt).toHaveBeenCalledWith('Ola N', 'ola');
});

it('spør ikke uten innlogging i AO2-modus', async () => {
  const { fetchMock } = await sok('ola');
  expect(fetchMock).not.toHaveBeenCalled();
});
