import { beforeEach, afterEach, it, expect, vi } from 'vitest';

let rarity;
let dom;
const date = '2026-06-01';
const state = (taxonId) => ({ selectedSpecies: { taxonId }, currentPlaceId: 200, observations: [] });

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.setSystemTime(new Date(`${date}T12:00:00`));
  localStorage.clear();
  localStorage.setItem('ao_tokens', JSON.stringify({ loginToken: 'test' }));
  rarity = await import('../../public/js/rarity.js');
  dom = Object.fromEntries(['rarityWarning', 'rarityWarningHeader', 'rarityWarningBody'].map(key => [key, document.createElement('div')]));
});
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.restoreAllMocks(); });

it('skiller observasjonsdatoer og ignorerer gamle udaterte cachetreff', () => {
  rarity.setCachedRarity(100, 200, date, '12,34', { Header: 'Juni' });
  expect(rarity.getCachedRarity(100, 200, date).warning.Header).toBe('Juni');
  expect(rarity.getCachedRarity(100, 200, '2026-11-01')).toBeNull();
  localStorage.setItem('ao_rarity_cache_v1', JSON.stringify({ 'site:200::100': { warning: null, ts: Date.now() } }));
  expect(rarity.getCachedRarity(100, 200, date)).toBeNull();
});

it('følger appens modus: hybrid bruker datert cache, online oppdaterer og offline bruker ikke nett', async () => {
  rarity.setCachedRarity(100, 200, date, '12,34', { Header: 'Cachet' });
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => ({ warning: null, areas: '12,34' }) });
  localStorage.setItem('network_mode_v1', 'hybrid');
  rarity.checkRarity(state(100), dom);
  await vi.advanceTimersByTimeAsync(500);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(dom.rarityWarningHeader.textContent).toBe('Cachet');
  localStorage.setItem('network_mode_v1', 'online');
  rarity.checkRarity(state(100), dom);
  await vi.advanceTimersByTimeAsync(500);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
  localStorage.setItem('network_mode_v1', 'offline');
  rarity.checkRarity(state(101), dom);
  await vi.advanceTimersByTimeAsync(500);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

it('henter nytt svar når observasjonsdatoen endres', async () => {
  rarity.setCachedRarity(100, 200, date, '12,34', { Header: 'Juni' });
  vi.setSystemTime(new Date('2026-11-01T12:00:00'));
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => ({ warning: null }) });
  rarity.checkRarity(state(100), dom);
  await vi.advanceTimersByTimeAsync(500);
  expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining('date=2026-11-01'), expect.anything());
});

it('forkaster forsinket svar for A etter bytte til cachet B', async () => {
  let complete;
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  rarity.checkRarity(state(301), dom);
  await vi.advanceTimersByTimeAsync(500);
  rarity.setCachedRarity(302, 200, date, '12,34', { Header: 'Art B' });
  rarity.checkRarity(state(302), dom);
  complete({ ok: true, json: async () => ({ warning: { Header: 'Art A' }, areas: '12,34' }) });
  await vi.advanceTimersByTimeAsync(1);
  expect(dom.rarityWarningHeader.textContent).toBe('Art B');
});

it('starter ikke kølagt nettverksjobb etter overgang til offline', async () => {
  let complete;
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  rarity.checkRarity(state(401), dom);
  await vi.advanceTimersByTimeAsync(500);
  rarity.checkRarity(state(402), dom);
  await vi.advanceTimersByTimeAsync(500);
  localStorage.setItem('network_mode_v1', 'offline');
  complete({ ok: true, json: async () => ({ warning: null }) });
  await vi.advanceTimersByTimeAsync(1);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

it('logger inn på nytt med lokalt passord og prøver igjen når serveren svarer needsLogin', async () => {
  localStorage.setItem('network_mode_v1', 'online');
  localStorage.setItem('ao_username', 'bruker');
  localStorage.setItem('ao_password', 'hemmelig');
  const svar = (body) => ({ ok: true, json: async () => body });
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    if (String(url).startsWith('/api/ao-login')) return svar({ success: true, loginToken: 'nytt', authCookie: 'c', userId: '1' });
    return fetchSpy.mock.calls.filter(([u]) => String(u).includes('ao-rarity')).length === 1
      ? svar({ needsLogin: true })
      : svar({ warning: { Header: 'Sjelden' } });
  });
  rarity.checkRarity(state(100), dom);
  await vi.advanceTimersByTimeAsync(500);
  const urler = fetchSpy.mock.calls.map(([u]) => String(u));
  expect(urler.filter(u => u.includes('ao-rarity'))).toHaveLength(2);
  expect(urler.some(u => u.startsWith('/api/ao-login'))).toBe(true);
  expect(JSON.parse(localStorage.getItem('ao_tokens')).loginToken).toBe('nytt');
  expect(dom.rarityWarningHeader.textContent).toBe('Sjelden');
});

it('prøver ikke igjen uten lokalt lagret passord', async () => {
  localStorage.setItem('network_mode_v1', 'online');
  localStorage.setItem('ao_username', 'bruker');
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, json: async () => ({ needsLogin: true }) });
  rarity.checkRarity(state(100), dom);
  await vi.advanceTimersByTimeAsync(500);
  expect(fetchSpy).toHaveBeenCalledTimes(1);
});

it('AO 3: sender e-post og passord i en POST, aldri i adressen', async () => {
  for (const [k, v] of [['aoModus_v1', 'ao3'], ['ao_username', 'a@example.org'], ['ao_password', 'hemmelig'], ['network_mode_v1', 'online']]) {
    localStorage.setItem(k, v);
  }
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
    ok: true, json: async () => ({ warning: { Header: 'Arten er meget sjelden (11-100) i Hordaland', Body: '' } }),
  });
  rarity.checkRarity(state(100), dom);
  await vi.advanceTimersByTimeAsync(500);
  const [url, valg] = fetchSpy.mock.calls[0];
  expect(url).toBe('/api/ao-rarity');
  expect(JSON.parse(valg.body)).toEqual({
    mode: 'ao3', username: 'a@example.org', password: 'hemmelig', taxonId: 100, siteId: 200, date,
  });
  expect(dom.rarityWarningHeader.textContent).toContain('meget sjelden');
});

it('AO 3 uten e-postinnlogging spør ikke', async () => {
  localStorage.setItem('aoModus_v1', 'ao3');
  localStorage.setItem('ao_username', 'alias');
  localStorage.setItem('network_mode_v1', 'online');
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  rarity.checkRarity(state(100), dom);
  await vi.advanceTimersByTimeAsync(500);
  expect(fetchSpy).not.toHaveBeenCalled();
});
