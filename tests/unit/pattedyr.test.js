/**
 * Pattedyrsiden (MVP): de rene funksjonene i public/js/pattedyr.js.
 * Se docs/pattedyr-mvp.md.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { lagFunn, sorterLokaliteter, lastListe, lagreListe, LISTE_KEY, formaterTid, sendeKvittering, artsoppsummering, etterSending, huskBrukt, ao2Mangler, kanSendeViaAo3 } from '../../public/js/pattedyr.js';

const RÅDYR = { taxonId: 205990, taxonName: 'Rådyr' };
const LOK = { id: 3654379, name: 'Testpunkt' };

function gyldig(ekstra = {}) {
  return { art: RÅDYR, lokalitet: LOK, tidspunkt: '2026-12-01T09:15', antall: '2', ...ekstra };
}

describe('lagFunn', () => {
  it('bygger et funn med lokal tid uten tidssone', () => {
    const { funn, feil } = lagFunn(gyldig({ enhet: 'Individer', aktivitet: 'Hvilende', metode: 'Viltkamera', kommentar: ' k ' }));
    expect(feil).toBeUndefined();
    expect(funn).toMatchObject({
      species: RÅDYR, placeId: 3654379, placeName: 'Testpunkt',
      timestamp: '2026-12-01T09:15:00', count: 2,
      unit: 'Individer', activity: 'Hvilende', discoveryMethod: 'Viltkamera', comment: 'k',
    });
  });

  it('krever art, privat lokalitet og tidspunkt', () => {
    expect(lagFunn(gyldig({ art: null })).feil).toMatch(/art/);
    expect(lagFunn(gyldig({ lokalitet: null })).feil).toMatch(/lokalitet/);
    expect(lagFunn(gyldig({ tidspunkt: '' })).feil).toMatch(/dato/);
  });

  it('godtar tomt antall som ukjent, men ikke 0 eller desimaltall', () => {
    expect(lagFunn(gyldig({ antall: '' })).funn.count).toBeNull();
    expect(lagFunn(gyldig({ antall: '0' })).feil).toBeTruthy();
    expect(lagFunn(gyldig({ antall: '1.5' })).feil).toBeTruthy();
  });

  it('avviser tidspunkt frem i tid', () => {
    const om_en_time = new Date(Date.now() + 3600_000);
    const p = n => String(n).padStart(2, '0');
    const t = `${om_en_time.getFullYear()}-${p(om_en_time.getMonth() + 1)}-${p(om_en_time.getDate())}T${p(om_en_time.getHours())}:${p(om_en_time.getMinutes())}`;
    expect(lagFunn(gyldig({ tidspunkt: t })).feil).toMatch(/frem i tid/);
  });

  it('utelater tomme valgfrie felt', () => {
    const { funn } = lagFunn(gyldig({ enhet: '', aktivitet: '' }));
    expect(funn).not.toHaveProperty('unit');
    expect(funn).not.toHaveProperty('activity');
  });
});

describe('sorterLokaliteter', () => {
  const sites = [
    { id: 1, name: 'Ås', lat: 60.0, lon: 10.0 },
    { id: 2, name: 'Bø', lat: 61.0, lon: 10.0 },
    { id: 3, name: 'Alta', lat: null, lon: null },
  ];

  it('sorterer etter avstand når posisjon er kjent, uten koordinater sist', () => {
    expect(sorterLokaliteter(sites, { lat: 61.01, lon: 10 }).map(s => s.id)).toEqual([2, 1, 3]);
  });

  it('sorterer alfabetisk (norsk, Å sist) uten posisjon', () => {
    expect(sorterLokaliteter(sites, null).map(s => s.name)).toEqual(['Alta', 'Bø', 'Ås']);
  });
});

describe('lista', () => {
  beforeEach(() => localStorage.clear());

  it('lagrer og leser egen nøkkel, uavhengig av fuglelista', () => {
    expect(LISTE_KEY).toBe('pattedyr_obs_v1');
    lagreListe([{ id: 'a' }]);
    expect(lastListe()).toEqual([{ id: 'a' }]);
    expect(localStorage.getItem('observations')).toBeNull();
  });

  it('tåler ødelagt innhold', () => {
    localStorage.setItem(LISTE_KEY, '{ikke json');
    expect(lastListe()).toEqual([]);
  });
});

it('formaterTid viser norsk dato og klokkeslett', () => {
  expect(formaterTid('2026-12-01T09:05:00')).toBe('01.12.2026 09:05');
});

describe('kjerneområde', async () => {
  const { kjerneområde } = await import('../../public/js/pattedyr-kart.js?v=p11');
  it('ser bort fra lokaliteter langt unna der de fleste ligger', () => {
    const sites = [
      { id: 1, lat: 60.39, lon: 5.32 }, { id: 2, lat: 60.40, lon: 5.30 },
      { id: 3, lat: 60.35, lon: 5.40 }, { id: 4, lat: 78.22, lon: 15.65 },
    ];
    expect(kjerneområde(sites).map(s => s.id)).toEqual([1, 2, 3]);
  });
  it('gir alle tilbake når ingen ligger samlet', () => {
    const sites = [{ id: 1, lat: 59, lon: 10 }, { id: 2, lat: 69, lon: 18 }];
    expect(kjerneområde(sites).length).toBeGreaterThan(0);
  });
});

describe('sendeKvittering', () => {
  const liste = [
    { species: { taxonName: 'rådyr' }, count: 2 },
    { species: { taxonName: 'elg' }, count: 1 },
  ];

  it('oppsummerer artene med stor forbokstav og antall over 1', () => {
    expect(artsoppsummering(liste)).toBe('Rådyr × 2, Elg');
  });

  it('vellykket sending sier hvor mange og hvilke, og lenker til AO', () => {
    const k = sendeKvittering({ success: true, count: 2 }, liste);
    expect(k.type).toBe('ok');
    expect(k.tittel).toMatch(/2 funn publisert/);
    expect(k.tekst).toMatch(/Rådyr × 2, Elg/);
    expect(k.lenke.href).toMatch(/artsobservasjoner\.no/);
  });

  it('funn holdt tilbake hos AO er en advarsel med lenke til gjennomgangskøen', () => {
    const k = sendeKvittering({ success: true, count: 2, heldBack: 1, heldBackDetails: 'ukjent lokalitet' }, liste);
    expect(k.type).toBe('feil');
    expect(k.tittel).toMatch(/1 er ikke publisert/);
    expect(k.lenke.href).toMatch(/ReviewSighting/);
  });

  it('uavklart sending (fra AO eller nettbrudd underveis) ber om sjekk før ny sending', () => {
    for (const svar of [{ code: 'ao2_import_unconfirmed' }, { uavklart: true }]) {
      const k = sendeKvittering(svar, liste);
      expect(k.tekst).toMatch(/Sjekk Artsobservasjoner før du sender på nytt/);
      expect(k.tekst).not.toMatch(/Ingenting er sendt/);
    }
  });

  it('feil, nettverksfeil og manglende innlogging sier at ingenting er sendt', () => {
    expect(sendeKvittering({ success: false, error: 'AO nede.' }, liste).tekst).toMatch(/AO nede\. Ingenting er publisert/);
    expect(sendeKvittering({ nettverksfeil: true }, liste).tekst).toMatch(/Ingenting er sendt/);
    expect(sendeKvittering({ needsLogin: true }, liste).tekst).toMatch(/Ingenting er sendt/);
  });
});

describe('etterSending', () => {
  const liste = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];

  it('fjerner bare funnene som var med i sendingen', () => {
    // «c» ble lagt til mens sendingen pågikk og skal ikke forsvinne
    expect(etterSending(liste, ['a', 'b'])).toEqual([{ id: 'c' }]);
  });

  it('beholder og merker sendte funn som uavklart når svaret er ukjent', () => {
    expect(etterSending(liste, ['a'], { uavklart: true })).toEqual([
      { id: 'a', uavklart: true }, { id: 'b' }, { id: 'c' }]);
  });
});

describe('lagFunn peker på feltet som er feil', () => {
  it('gir felt-nøkkel for fokus og aria-invalid', () => {
    expect(lagFunn(gyldig({ art: null })).felt).toBe('art');
    expect(lagFunn(gyldig({ lokalitet: null })).felt).toBe('lokalitet');
    expect(lagFunn(gyldig({ tidspunkt: '' })).felt).toBe('tid');
    expect(lagFunn(gyldig({ antall: '0' })).felt).toBe('antall');
  });
});

describe('kartdata', async () => {
  it('husker brukte lokaliteter nyeste først, uten dubletter og maks 20', () => {
    let brukte = [];
    for (let i = 0; i < 25; i++) brukte = huskBrukt(brukte, { id: i, name: `L${i}`, lat: 60, lon: 5, ekstra: 'x' });
    brukte = huskBrukt(brukte, { id: 10, name: 'L10', lat: 60, lon: 5 });
    expect(brukte).toHaveLength(20);
    expect(brukte[0].id).toBe(10);
    expect(brukte.filter(b => b.id === 10)).toHaveLength(1);
    expect(brukte[1]).not.toHaveProperty('ekstra');
  });
});

describe('formFor (polygon foran radius, som fuglekartet)', async () => {
  const { formFor } = await import('../../public/js/pattedyr-kart.js?v=p11');

  it('bruker hentet polygon først', () => {
    const poly = [[60, 5], [60, 5.1], [60.1, 5.1]];
    expect(formFor({ acc: 50 }, { polygon: poly })).toEqual({ polygon: poly });
  });

  it('bruker polygon fra rådata (lon/lat snus til lat/lon)', () => {
    const site = { raw: { isPolygon: true, polygonCoordinates: [[5, 60], [5.1, 60], [5.1, 60.1]] } };
    expect(formFor(site, undefined)).toEqual({ polygon: [[60, 5], [60, 5.1], [60.1, 5.1]] });
  });

  it('faller tilbake til radius fra AO, så fra lista over egne', () => {
    expect(formFor({ acc: 50 }, { polygon: null, radius: 100 })).toEqual({ radius: 100 });
    expect(formFor({ acc: 50 }, {})).toEqual({ radius: 50 });
    expect(formFor({}, {})).toBeNull();
  });
});

it('e-postkontoer (AO3) får en egen forklaring når AO2-innloggingen mangler', () => {
  expect(ao2Mangler('espen@eksempel.no', 'sende pattedyr')).toMatch(/e-post \(AO3\).*sende pattedyr/);
  expect(ao2Mangler('kjetils', 'sende pattedyr')).toMatch(/Logg inn på nytt/);
});

describe('kanSendeViaAo3', () => {
  const med = [{ count: 1 }], uten = [{ count: null }];
  it('krever e-post, passord og antall på alle funn', () => {
    expect(kanSendeViaAo3('a@b.no', 'pw', med).ok).toBe(true);
    expect(kanSendeViaAo3('kjetils', 'pw', med).ok).toBe(false);
    expect(kanSendeViaAo3('a@b.no', '', med).ok).toBe(false);
    expect(kanSendeViaAo3('a@b.no', 'pw', uten).feil).toMatch(/antall/);
  });
});

it('AO3-svar oversettes: manual = ikke sendt, unconfirmed = uavklart', () => {
  const liste = [{ species: { taxonName: 'elg' }, count: 1 }];
  expect(sendeKvittering({ success: false, code: 'ao3_manual' }, liste).tekst).toMatch(/Ingenting er publisert/);
  expect(sendeKvittering({ success: false, code: 'ao3_unconfirmed' }, liste).tekst).toMatch(/Sjekk Artsobservasjoner før du sender på nytt/);
});
