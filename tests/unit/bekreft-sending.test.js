import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { handleDirectSend } from '../../public/js/export-operations.js';
import { saveBekreftSending, loadBekreftSending } from '../../public/js/storage.js';

// Frivillig ekstra trinn mot utilsiktede trykk på Send (Innstillinger).
const funn = (taxonName) => ({
  species: { taxonName, taxonId: 1 }, count: 1, placeName: 'Herdla', timestamp: '2026-08-26T09:00:00',
});
const vindu = () => document.getElementById('send-bekreft-modal');
const tikk = () => new Promise((r) => setTimeout(r, 0));

describe('bekreftelse før sending til AO', () => {
  let dom;
  let fetchMock;
  const send = (obs) => {
    handleDirectSend(obs, dom, { doRenderObservations() {}, saveState() {} });
    return tikk();
  };

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('ao_username', 'bruker');
    localStorage.setItem('ao_password', 'passord');
    document.body.innerHTML = '<button id="b"></button><div id="s"></div>';
    dom = { aoDirectBtn: document.getElementById('b'), aoDirectStatus: document.getElementById('s') };
    // Svarer aldri: testen gjelder bare om sendingen starter.
    fetchMock = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('er av som standard', () => {
    expect(loadBekreftSending()).toBe(false);
  });

  it('viser antall arter, og sender ikke ved Avbryt, Escape eller trykk utenfor', async () => {
    saveBekreftSending(true);
    const obs = [funn('Gråspurv'), funn('Gråspurv'), funn('Kjøttmeis')];
    const avbryt = [
      () => document.getElementById('send-bekreft-avbryt').click(),
      () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
      () => vindu().click(),
    ];
    for (const handling of avbryt) {
      await send(obs);
      expect(vindu().textContent).toContain('2 arter');
      expect(vindu().textContent).toContain('3 observasjoner');
      expect(document.activeElement.id).toBe('send-bekreft-avbryt');
      handling();
      await tikk();
      expect(vindu()).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(dom.aoDirectBtn.disabled).toBe(false);
    }
  });

  // Står sist: sendingen blir hengende og sperrer for nye i samme modul.
  it('sender først etter Bekreft', async () => {
    saveBekreftSending(true);
    await send([funn('Gråspurv')]);
    expect(vindu().textContent).toContain('1 art');
    expect(fetchMock).not.toHaveBeenCalled();
    document.getElementById('send-bekreft-ja').click();
    await tikk();
    expect(vindu()).toBeNull();
    expect(dom.aoDirectBtn.disabled).toBe(true);
    expect(fetchMock).toHaveBeenCalled();
  });
});
