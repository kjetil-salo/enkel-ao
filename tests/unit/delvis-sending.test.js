import { beforeEach, describe, expect, it, vi } from 'vitest';

const { handleDirectSend } = await import('../../public/js/export-operations.js');

const funn = (art, tid) => ({ species: { taxonName: art }, count: 1, placeName: 'Fana', timestamp: `2026-05-10T${tid}:00` });
const RINGGAS = { art: 'mørkbuket ringgås', dato: '10.05.2026', tider: ['12:00', '12:00'], kode: 'art', tekst: '' };

async function send(observasjoner, svar) {
  localStorage.setItem('ao_username', 'test');
  localStorage.setItem('ao_password', 'test');
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    if (url === '/api/ao-login') {
      return { ok: true, json: async () => ({ success: true, loginToken: 'l', authCookie: 'a', userId: 1 }) };
    }
    if (url === '/api/ao-import-stream') {
      return new Response(`data: ${JSON.stringify({ phase: 'done', success: true, ...svar })}\n\n`);
    }
    return { ok: true, json: async () => ({}) };
  }));
  const dom = { aoDirectStatus: document.createElement('div'), aoDirectBtn: document.createElement('button') };
  const callbacks = { doRenderObservations: vi.fn(), saveState: vi.fn() };
  await handleDirectSend(observasjoner, dom, callbacks);
  return { boks: dom.aoDirectStatus, knapp: dom.aoDirectBtn, callbacks };
}

describe('når AO ikke publiserer alt', () => {
  beforeEach(() => localStorage.clear());

  it('sier hvilket funn og hvorfor, og merker resten som sendt', async () => {
    const liste = [funn('gråmåke', '11:00'), funn('mørkbuket ringgås', '12:00'), funn('ørn', '13:00')];
    const { boks, knapp, callbacks } = await send(liste, { count: 3, heldBack: 1, holdt: [RINGGAS], publisertNr: [0, 2] });

    expect(boks.textContent).toContain('1 observasjon ble IKKE publisert');
    expect(boks.querySelector('li').textContent).toBe('mørkbuket ringgås 12:00: AO godtok ikke artsnavnet.');
    expect(boks.textContent).toContain('merket med ✓ i lista. Ikke send dem på nytt.');
    expect(boks.querySelector('a').href).toBe('https://www.artsobservasjoner.no/ReviewSighting');
    expect(boks.getAttribute('role')).toBe('alert');

    expect(liste.map((o) => Boolean(o.sentTs))).toEqual([true, false, true]);
    expect(liste).toHaveLength(3);
    expect(callbacks.saveState).toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('sent_observations_v1'))).toBeTruthy();
    // Dublettvernet står igjen bare for funnet som ligger i AOs kø
    expect(JSON.parse(localStorage.getItem('ao_uavklarte_funn_v1'))).toHaveLength(1);
    expect(knapp.disabled).toBe(false);
  });

  it('merker ingenting når serveren ikke vet hvilke som ble publisert', async () => {
    const liste = [funn('gråmåke', '11:00'), funn('ørn', '13:00')];
    const { boks } = await send(liste, { count: 2, heldBack: 1, holdt: [] });
    expect(liste.some((o) => o.sentTs)).toBe(false);
    expect(boks.textContent).toContain('vi vet ikke sikkert hvilke');
  });

  it('viser AOs egen grunn som ren tekst', async () => {
    const { boks } = await send([funn('ørn', '13:00')], {
      count: 1, heldBack: 1, holdt: [{ art: 'ørn', tider: [], kode: 'ao', tekst: '<img src=x onerror=1>' }], publisertNr: [] });
    expect(boks.querySelector('img')).toBeNull();
    expect(boks.textContent).not.toContain('✅');
  });
});
