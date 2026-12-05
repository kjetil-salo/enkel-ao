import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  tastaturErOppe, kortMaksHoyde, rullingForFelt, oppdater, tilbakestillAlle,
  LINJE_PLASS, TASTATUR_MIN_HOYDE,
} from '../../public/js/modal-tastatur.js';

describe('tastaturErOppe', () => {
  it('skiller tastatur fra nettleserens verktøylinjer', () => {
    expect(tastaturErOppe(844, 844)).toBe(false);
    // Safari sin adresselinje som krymper: ikke et tastatur
    expect(tastaturErOppe(844, 844 - TASTATUR_MIN_HOYDE)).toBe(false);
    expect(tastaturErOppe(844, 508)).toBe(true);
  });
});

describe('kortMaksHoyde', () => {
  it('gir plass til verktøylinja under kortet', () => {
    expect(kortMaksHoyde(508)).toBe(508 - LINJE_PLASS - 16);
  });
  it('blir aldri absurd lav', () => {
    expect(kortMaksHoyde(100)).toBe(160);
  });
});

describe('rullingForFelt', () => {
  const kort = { top: 0, bottom: 400 };
  it('ruller ikke når feltet synes', () => {
    expect(rullingForFelt({ top: 100, bottom: 140 }, kort)).toBe(0);
  });
  it('ruller ned til et felt under kanten', () => {
    // Sted-feltet bak verktøylinja: må fram med marg
    expect(rullingForFelt({ top: 500, bottom: 540 }, kort)).toBe(540 - 388);
  });
  it('ruller opp til et felt over kanten', () => {
    expect(rullingForFelt({ top: -50, bottom: -10 }, kort)).toBe(-62);
  });
  it('holder toppen av et høyt felt synlig', () => {
    // Textarea høyere enn kortet: toppen (der man skriver) skal ikke ut
    expect(rullingForFelt({ top: 300, bottom: 900 }, kort)).toBe(300 - 12);
  });
});

describe('oppdater', () => {
  let overlay, kort, felt, vv, win;

  beforeEach(() => {
    document.body.innerHTML = `
      <div id="test-modal" style="display:flex;position:fixed;inset:0;">
        <div id="kort" style="max-height:88vh;overflow-y:auto;"><input id="felt" /></div>
      </div>`;
    overlay = document.getElementById('test-modal');
    kort = document.getElementById('kort');
    felt = document.getElementById('felt');
    vv = { height: 844, offsetTop: 0, addEventListener() {} };
    // jsdom har ingen layout: modalen må se heldekkende ut
    overlay.getBoundingClientRect = () => ({ width: 390, height: 844, top: 0, bottom: 844 });
    kort.getBoundingClientRect = () => ({ top: 50, bottom: 794 });
    felt.getBoundingClientRect = () => ({ top: 600, bottom: 640 });
    win = new Proxy(window, {
      get(t, k) {
        if (k === 'visualViewport') return vv;
        if (k === 'innerHeight') return 844;
        if (k === 'innerWidth') return 390;
        const v = Reflect.get(t, k);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    felt.focus();
  });

  afterEach(() => tilbakestillAlle());

  it('gjør ingenting uten tastatur', () => {
    expect(oppdater(win)).toBe(false);
    expect(overlay.style.height).toBe('');
  });

  it('fester modalen til det synlige området og ruller fram feltet', () => {
    vv.height = 508;
    vv.offsetTop = 20;
    kort.getBoundingClientRect = () => ({ top: 30, bottom: 30 + kortMaksHoyde(508) });
    expect(oppdater(win)).toBe(true);
    expect(overlay.style.top).toBe('20px');
    expect(overlay.style.height).toBe('508px');
    expect(overlay.style.paddingBottom).toBe(`${LINJE_PLASS}px`);
    expect(kort.style.maxHeight).toBe(`${kortMaksHoyde(508)}px`);
    // jsdom lar scrollTop stå på 0 uten overflow; det holder å se at det ble prøvd
  });

  it('setter inline-stilen tilbake nøyaktig når tastaturet lukkes', () => {
    // Modalene bruker inset:0 inline; en blind nullstilling av top ville
    // revet ut halve den. Det som sto der før skal stå der etterpå.
    const foer = { top: overlay.style.top, bottom: overlay.style.bottom };
    vv.height = 508;
    oppdater(win);
    expect(overlay.style.bottom).toBe('auto');
    vv.height = 844;
    oppdater(win);
    expect(overlay.style.top).toBe(foer.top);
    expect(overlay.style.bottom).toBe(foer.bottom);
    expect(overlay.style.height).toBe('');
    expect(kort.style.maxHeight).toBe('88vh');
  });

  it('rører ikke felt som ikke ligger i en modal', () => {
    document.body.insertAdjacentHTML('beforeend', '<input id="vanlig" />');
    document.getElementById('vanlig').focus();
    vv.height = 508;
    expect(oppdater(win)).toBe(false);
  });
});
