import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  kompassretning,
  formaterAvstand,
  velgStedsnavnForslag,
  forslagEtikett,
  hentStedsnavnForslag,
  initStedsnavnForslag,
  retningErTroverdig,
} from '../../public/js/stedsnavn.js';

const PIN = { lat: 60.75, lon: 6.6 };

describe('kompassretning', () => {
  it('gir de åtte strekene', () => {
    expect(kompassretning(60, 6, 60.1, 6)).toBe('N');
    expect(kompassretning(60, 6, 59.9, 6)).toBe('S');
    expect(kompassretning(60, 6, 60, 6.2)).toBe('Ø');
    expect(kompassretning(60, 6, 60, 5.8)).toBe('V');
    expect(kompassretning(60, 6, 60.05, 6.1)).toBe('NØ');
    expect(kompassretning(60, 6, 59.95, 5.9)).toBe('SV');
  });
  it('gir null ved ugyldige koordinater', () => {
    expect(kompassretning(60, 6, undefined, 6)).toBeNull();
  });
});

describe('formaterAvstand', () => {
  it('runder til ti meter under én km, og bruker komma for km', () => {
    expect(formaterAvstand(85)).toBe('90 m');
    expect(formaterAvstand(3)).toBe('3 m');
    expect(formaterAvstand(1234)).toBe('1,2 km');
    expect(formaterAvstand(12400)).toBe('12 km');
    expect(formaterAvstand(NaN)).toBe('');
  });
});

describe('velgStedsnavnForslag', () => {
  it('sorterer på avstand, fjerner dubletter og tar maks tre', () => {
    const navn = [
      { navn: 'Langt', type: 'Fjell', lat: 60.78, lon: 6.6, avstand: 3300 },
      { navn: 'Kvitanosi', type: 'Topp', lat: 60.76, lon: 6.62, avstand: 1550 },
      { navn: 'Sauatjørnane', type: 'Gruppe av tjern', lat: 60.7505, lon: 6.6011, avstand: 85 },
      { navn: 'kvitanosi', type: 'Fjell', lat: 60.77, lon: 6.63, avstand: 2000 },
      { navn: 'Nasabrekkena', type: 'Bakke', lat: 60.7548, lon: 6.6083, avstand: 703 },
    ];
    const valgt = velgStedsnavnForslag(navn, PIN.lat, PIN.lon);
    expect(valgt.map((f) => f.navn)).toEqual(['Sauatjørnane', 'Nasabrekkena', 'Kvitanosi']);
    expect(valgt[0].retning).toBeNull(); // for nær til at retning gir mening
    expect(valgt[2].retning).toBe('NØ');
  });

  it('regner luftlinje når avstand mangler (offline) og dropper alt over 5 km', () => {
    const navn = [
      { navn: 'Nær', lat: 60.76, lon: 6.6 },
      { navn: 'Fjern', lat: 60.9, lon: 6.6 },
      { navn: '', lat: 60.75, lon: 6.6 },
    ];
    const valgt = velgStedsnavnForslag(navn, PIN.lat, PIN.lon);
    expect(valgt.map((f) => f.navn)).toEqual(['Nær']);
    expect(valgt[0].avstand).toBeGreaterThan(1000);
    expect(valgt[0].avstand).toBeLessThan(1200);
    expect(valgt[0].retning).toBe('N');
  });

  it('tåler tull', () => {
    expect(velgStedsnavnForslag(null, 1, 2)).toEqual([]);
  });
});

describe('forslagEtikett', () => {
  it('lager «navn · type · avstand retning»', () => {
    expect(forslagEtikett({ navn: 'Kvitanosi', type: 'Topp', avstand: 1234, retning: 'NØ' })).toBe('Kvitanosi · topp · 1,2 km NØ');
    expect(forslagEtikett({ navn: 'Tjernet', type: '', avstand: 40, retning: null })).toBe('Tjernet · 40 m');
  });
});

describe('hentStedsnavnForslag', () => {
  const svar = (navn) => ({ ok: true, json: async () => ({ navn }) });

  it('bruker nettet i hybrid når det svarer', async () => {
    const fetchFn = vi.fn(async () => svar([{ navn: 'Fra nett', lat: 60.751, lon: 6.6, avstand: 100 }]));
    const hentLokalt = vi.fn(async () => []);
    const res = await hentStedsnavnForslag(PIN.lat, PIN.lon, { mode: 'hybrid', fetchFn, hentLokalt });
    expect(res.kilde).toBe('nett');
    expect(res.forslag[0].navn).toBe('Fra nett');
    expect(fetchFn.mock.calls[0][0]).toBe('/api/stedsnavn?lat=60.75&lon=6.6');
    expect(hentLokalt).not.toHaveBeenCalled();
  });

  it('faller tilbake på lokale navn når nettkallet feiler', async () => {
    const fetchFn = vi.fn(async () => { throw new Error('ingen dekning'); });
    const hentLokalt = vi.fn(async () => [{ navn: 'Lokalt', lat: 60.76, lon: 6.6 }]);
    const res = await hentStedsnavnForslag(PIN.lat, PIN.lon, { mode: 'hybrid', fetchFn, hentLokalt });
    expect(res).toMatchObject({ kilde: 'lokal', forslag: [{ navn: 'Lokalt' }] });
  });

  it('faller tilbake på lokale navn når serveren svarer tomt (Kartverket nede)', async () => {
    const fetchFn = vi.fn(async () => svar([]));
    const hentLokalt = vi.fn(async () => [{ navn: 'Lokalt', lat: 60.76, lon: 6.6 }]);
    const res = await hentStedsnavnForslag(PIN.lat, PIN.lon, { mode: 'online', fetchFn, hentLokalt });
    expect(res.kilde).toBe('lokal');
  });

  it('gjør aldri nettverkskall i offline-modus', async () => {
    const fetchFn = vi.fn();
    const hentLokalt = vi.fn(async () => [{ navn: 'Lokalt', lat: 60.76, lon: 6.6 }]);
    const res = await hentStedsnavnForslag(PIN.lat, PIN.lon, { mode: 'offline', fetchFn, hentLokalt });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(res.forslag.map((f) => f.navn)).toEqual(['Lokalt']);
  });
});

describe('initStedsnavnForslag (UI)', () => {
  let container, input;
  beforeEach(() => {
    document.body.innerHTML = '<input id="navn"><div id="forslag" hidden></div>';
    container = document.getElementById('forslag');
    input = document.getElementById('navn');
  });

  it('viser knapper med kildeangivelse, og fyller feltet KUN ved trykk', async () => {
    const hent = vi.fn(async () => ({ forslag: [{ navn: 'Kvitanosi', type: 'Topp', avstand: 1200, retning: 'NØ' }] }));
    const ui = initStedsnavnForslag({ container, input, debounceMs: 0, hent });
    ui.oppdater(60.75, 6.6);
    await vi.waitFor(() => expect(container.hidden).toBe(false));

    expect(input.value).toBe('');
    const knapp = container.querySelector('button.stedsnavn-forslag');
    expect(knapp.textContent).toBe('Kvitanosi · topp · 1,2 km NØ');
    expect(container.textContent).toContain('Stedsnavn © Kartverket');

    knapp.click();
    expect(input.value).toBe('Kvitanosi');

    ui.tom();
    expect(container.hidden).toBe(true);
    expect(container.innerHTML).toBe('');
  });

  it('forkaster et eldre svar når pinnen er flyttet', async () => {
    let slipp;
    const hent = vi.fn()
      .mockImplementationOnce(() => new Promise((r) => { slipp = () => r({ forslag: [{ navn: 'Gammel', avstand: 10 }] }); }))
      .mockImplementationOnce(async () => ({ forslag: [{ navn: 'Ny', avstand: 10 }] }));
    const ui = initStedsnavnForslag({ container, input, debounceMs: 0, hent });
    ui.oppdater(60.75, 6.6);
    await vi.waitFor(() => expect(hent).toHaveBeenCalledTimes(1));
    ui.oppdater(60.76, 6.6);
    await vi.waitFor(() => expect(container.textContent).toContain('Ny'));
    slipp();
    await new Promise((r) => setTimeout(r, 0));
    expect(container.textContent).not.toContain('Gammel');
  });

  it('skjuler seg når det ikke er noen forslag', async () => {
    const ui = initStedsnavnForslag({ container, input, debounceMs: 0, hent: async () => ({ forslag: [] }) });
    ui.oppdater(60.75, 6.6);
    await new Promise((r) => setTimeout(r, 5));
    expect(container.hidden).toBe(true);
  });
});

describe('retning bare når den peker mot samme sted som avstanden', () => {
  it('Bukkafjellet: Kartverket sier 361 m, hovedpunktet ligger ~640 m unna → ingen retning', () => {
    const pin = { lat: 60.5157, lon: 5.9625 };
    const [f] = velgStedsnavnForslag(
      [{ navn: 'Bukkafjellet', type: 'Fjell', lat: 60.52034, lon: 5.95566, avstand: 361 }],
      pin.lat, pin.lon,
    );
    expect(f.avstand).toBe(361);
    expect(f.retning).toBeNull();
    expect(forslagEtikett(f)).toBe('Bukkafjellet · fjell · 360 m');
  });

  it('beholder retningen når avstandene stemmer', () => {
    expect(retningErTroverdig(750, 760)).toBe(true);
    expect(retningErTroverdig(750, 1100)).toBe(false);
    expect(retningErTroverdig(100, 100)).toBe(false); // for nært til at retning betyr noe
  });
});
