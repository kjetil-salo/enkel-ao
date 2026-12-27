import { beforeEach, describe, expect, it } from 'vitest';
import {
  DELTE_BILDER_KEY, dagerSomDekker, foreslaFunn, lagreDelteBilder, lesDelteBilder, minutterFra,
} from '../../public/js/delt-bilde.js';

const obs = (kl, ekstra = {}) => ({ timestamp: `2026-12-27T${kl}:00`, species: { taxonName: 'Blåmeis' }, ...ekstra });
const ao = (time, ekstra = {}) => ({ sightingId: 1, date: '2026-12-27', time, ...ekstra });

beforeEach(() => sessionStorage.clear());

describe('minutterFra', () => {
  it('er 0 inne i besøket, og måler til nærmeste kant utenfor', () => {
    const besok = { dato: '2026-12-27', fra: '2026-12-27T10:00', til: '2026-12-27T11:00' };
    expect(minutterFra('2026-12-27T10:30:00', besok)).toBe(0);
    expect(minutterFra('2026-12-27T11:20:00', besok)).toBe(20);
    expect(minutterFra('2026-12-27T09:45:00', besok)).toBe(15);
  });

  it('er null for en annen dag og når bildet mangler tid', () => {
    const besok = { dato: '2026-12-27', fra: '2026-12-27T00:05' };
    expect(minutterFra('2026-12-26T23:59:00', besok)).toBeNull();
    expect(minutterFra(null, besok)).toBeNull();
  });
});

describe('foreslaFunn', () => {
  it('blander usendte og sendte funn med nærmeste først', () => {
    const svar = foreslaFunn('2026-12-27T10:30:00', [obs('12:00'), obs('10:20')], [ao('10:00-11:00'), ao('')]);
    expect(svar.map((k) => [k.type, k.minutter])).toEqual([['ao', 0], ['liste', 10], ['liste', 90], ['ao', 1440]]);
    expect(svar[1].indeks).toBe(1);
  });

  it('hopper over sendte rader i arbeidslista uten å forskyve indeksen', () => {
    const svar = foreslaFunn('2026-12-27T10:30:00', [obs('10:30', { sentTs: 'x' }), obs('10:30')], []);
    expect(svar.map((k) => k.indeks)).toEqual([1]);
  });

  it('setter funn uten bilde først når tiden er lik', () => {
    const svar = foreslaFunn('2026-12-27T10:30:00', [], [ao('10:30', { hasImage: true }), ao('10:30', { sightingId: 2 })]);
    expect(svar.map((k) => k.funn.sightingId)).toEqual([2, 1]);
  });

  it('viser bare usendte funn når bildet mangler tid', () => {
    expect(foreslaFunn(null, [obs('10:30')], [ao('10:30')]).map((k) => k.type)).toEqual(['liste']);
  });
});

it('velger minste tidsrom som dekker bildet', () => {
  const naa = new Date(2026, 11, 27, 9);
  const valg = [2, 7, 14, 30, 60];
  expect(dagerSomDekker('2026-12-26T23:00:00', valg, naa)).toBe(2);
  expect(dagerSomDekker('2026-12-25T01:00:00', valg, naa)).toBe(7);
  expect(dagerSomDekker('2026-01-01T01:00:00', valg, naa)).toBe(60);
  expect(dagerSomDekker(null, valg, naa)).toBe(2);
});

it('tåler ødelagt kø og rydder når den er tom', () => {
  sessionStorage.setItem(DELTE_BILDER_KEY, '{');
  expect(lesDelteBilder()).toEqual([]);
  lagreDelteBilder([{ url: 'a', tatt: null }]);
  expect(lesDelteBilder()).toHaveLength(1);
  lagreDelteBilder([]);
  expect(sessionStorage.getItem(DELTE_BILDER_KEY)).toBeNull();
});
