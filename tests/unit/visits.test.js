import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  findOpenVisitId,
  getObservationVisitKey,
  resolveVisitIdForNewObservation,
  setVisitLocked,
  skalForlengeBesok,
} from '../../public/js/visits.js';

describe('besøk', () => {
  it('gjenbruker åpent besøk for samme lokalitet', () => {
    const observations = [
      { placeName: 'Herdla', placeId: 42, visitId: 'visit-a', visitLocked: false },
      { placeName: 'Bøneset', placeId: 7, visitId: 'visit-b', visitLocked: false },
    ];

    expect(findOpenVisitId(observations, 'Herdla', 42)).toBe('visit-a');
    expect(resolveVisitIdForNewObservation(observations, 'Herdla', 42)).toBe('visit-a');
  });

  it('starter nytt besøk når eksisterende besøk er låst', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.123456);

    const observations = [
      { placeName: 'Herdla', placeId: 42, visitId: 'visit-a', visitLocked: true },
    ];
    const visitId = resolveVisitIdForNewObservation(
      observations,
      'Herdla',
      42,
      new Date('2026-07-03T10:00:00')
    );

    expect(visitId).not.toBe('visit-a');
    expect(visitId).toContain('visit:id:42:');

    Math.random.mockRestore();
  });

  it('kan låse eldre observasjoner uten visitId som ett legacy-besøk', () => {
    const observations = [
      { placeName: 'Herdla', species: { taxonName: 'Heilo' } },
      { placeName: 'Herdla', species: { taxonName: 'Sandlo' } },
      { placeName: 'Bøneset', species: { taxonName: 'Kråke' } },
    ];
    const visitKey = getObservationVisitKey(observations[0]);

    expect(setVisitLocked(observations, visitKey, true)).toBe(2);
    expect(observations[0].visitLocked).toBe(true);
    expect(observations[1].visitLocked).toBe(true);
    expect(observations[2].visitLocked).toBeUndefined();
  });
});

describe('skalForlengeBesok', () => {
  const naa = new Date('2026-12-26T12:00:00');
  const obs = (over = {}) => ({ visitId: 'a', visitLocked: false, timestamp: '2026-12-26T10:00:00', ...over });
  let etterreg = null;
  beforeEach(() => {
    etterreg = null;
    vi.stubGlobal('localStorage', { getItem: () => etterreg });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('forlenger det pågående besøket', () => {
    const o = obs();
    expect(skalForlengeBesok([o], o, { naa })).toBe(true);
  });

  it.each([
    ['låst besøk', { visitLocked: true }],
    ['besøk fra en tidligere dag', { timestamp: '2026-12-25T23:50:00' }],
    ['eldre observasjon uten visitId', { visitId: undefined }],
  ])('bevarer tidene for %s', (_navn, over) => {
    const o = obs(over);
    expect(skalForlengeBesok([o], o, { naa })).toBe(false);
  });

  it('bevarer tidene for et tidligere besøk samme dag', () => {
    const gammel = obs();
    const ny = obs({ visitId: 'b', timestamp: '2026-12-26T11:30:00' });
    expect(skalForlengeBesok([ny, gammel], gammel, { naa })).toBe(false);
    expect(skalForlengeBesok([ny, gammel], ny, { naa })).toBe(true);
  });

  it('bevarer tidene ved ↩ og i etterregistrering', () => {
    const o = obs();
    expect(skalForlengeBesok([o], o, { naa, tilbakeTilBesok: 'a' })).toBe(false);
    etterreg = '1';
    expect(skalForlengeBesok([o], o, { naa })).toBe(false);
  });
});
