import { describe, it, expect, beforeEach } from 'vitest';
import {
  samleFunnPerLokalitet,
  formaterFunnDato,
  lagFunnSirkelStorrelse,
  byggFunnPopupDom,
} from '../../public/js/funn-kart.js';

describe('funn-kart', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('samleFunnPerLokalitet', () => {
    it('slår sammen observasjoner fra flere besøk på samme lokalitet til én sirkel', () => {
      const observations = [
        {
          id: '1',
          placeName: 'Rekkje, aust',
          placeId: '100',
          visitId: 'visit:id:100:1',
          species: { taxonName: 'kjøttmeis' },
          count: 1,
          timestamp: '2026-12-06T08:15:00',
          position: { lat: 59.75, lon: 5.18 },
        },
        {
          id: '2',
          placeName: 'Rekkje, aust',
          placeId: '100',
          visitId: 'visit:id:100:2',
          species: { taxonName: 'kråke' },
          count: 1,
          timestamp: '2026-12-06T10:30:00',
          position: { lat: 59.75, lon: 5.18 },
        },
        {
          id: '3',
          placeName: 'Rekkje, aust',
          placeId: '100',
          visitId: 'visit:id:100:2',
          species: { taxonName: 'stillits' },
          count: 1,
          timestamp: '2026-12-06T10:32:00',
          position: { lat: 59.75, lon: 5.18 },
        },
      ];

      const res = samleFunnPerLokalitet(observations, [
        { id: '100', name: 'Rekkje, aust', lat: 59.7512, lon: 5.1834 },
      ]);

      expect(res.punkter).toHaveLength(1);
      expect(res.manglerKoordinater).toHaveLength(0);
      expect(res.totalObservasjoner).toBe(3);

      const punkt = res.punkter[0];
      expect(punkt.placeName).toBe('Rekkje, aust');
      expect(punkt.antallObservasjoner).toBe(3);
      expect(punkt.lat).toBe(59.7512);
      expect(punkt.lon).toBe(5.1834);
      expect(punkt.datoer).toEqual(['2026-12-06']);
      expect(punkt.arter).toEqual([
        { navn: 'kjøttmeis', antall: 1, observasjoner: 1 },
        { navn: 'kråke', antall: 1, observasjoner: 1 },
        { navn: 'stillits', antall: 1, observasjoner: 1 },
      ]);
    });

    it('prioriterer koordinater fra kjent lokalitet (placeId) over gammel GPS-posisjon på observasjonen', () => {
      const observations = [
        {
          id: '1',
          placeName: 'Ny lokalitet',
          placeId: '200',
          species: { taxonName: 'Blåmeis' },
          count: 2,
          timestamp: '2026-12-06T09:00:00',
          // Gammel posisjon fra før brukeren flyttet funnet til ny lokalitet
          position: { lat: 59.10, lon: 5.10 },
        },
      ];

      const res = samleFunnPerLokalitet(observations, [
        { id: '200', name: 'Ny lokalitet', lat: 59.80, lon: 5.30 },
      ]);

      expect(res.punkter).toHaveLength(1);
      expect(res.punkter[0].lat).toBe(59.80);
      expect(res.punkter[0].lon).toBe(5.30);
    });

    it('faller tilbake til navn-oppslag og deretter gyldig obs.position, og ignorerer isFallback', () => {
      const observations = [
        {
          id: '1',
          placeName: '  Svortland  ',
          placeId: null,
          species: { taxonName: 'Gråspurv' },
          count: 4,
          timestamp: '2026-12-06T09:00:00',
        },
        {
          id: '2',
          placeName: 'Egen plass',
          placeId: null,
          species: { taxonName: 'Svarttrost' },
          count: 1,
          timestamp: '2026-12-06T09:15:00',
          position: { lat: 59.79, lon: 5.21 },
        },
        {
          id: '3',
          placeName: 'Uten GPS',
          placeId: null,
          species: { taxonName: 'Skjære' },
          count: 2,
          timestamp: '2026-12-06T09:30:00',
          position: { lat: 59.795, lon: 5.181, isFallback: true },
        },
      ];

      const res = samleFunnPerLokalitet(observations, [
        { id: '999', name: 'svortland', lat: 59.796, lon: 5.182 },
      ]);

      expect(res.punkter).toHaveLength(2);
      expect(res.punkter.find((p) => p.placeName === 'Svortland')).toMatchObject({
        lat: 59.796,
        lon: 5.182,
      });
      expect(res.punkter.find((p) => p.placeName === 'Egen plass')).toMatchObject({
        lat: 59.79,
        lon: 5.21,
      });
      expect(res.manglerKoordinater).toHaveLength(1);
      expect(res.manglerKoordinater[0].placeName).toBe('Uten GPS');
    });

    it('summerer antall når samme art er registrert flere ganger på samme lokalitet', () => {
      const observations = [
        {
          id: '1',
          placeName: 'Moster',
          placeId: '300',
          species: { taxonName: 'kjøttmeis' },
          count: 2,
          timestamp: '2026-12-06T08:00:00',
          position: { lat: 59.70, lon: 5.38 },
        },
        {
          id: '2',
          placeName: 'Moster',
          placeId: '300',
          species: { taxonName: 'kjøttmeis' },
          count: 3,
          timestamp: '2026-12-06T11:00:00',
          position: { lat: 59.70, lon: 5.38 },
        },
      ];

      const res = samleFunnPerLokalitet(observations);
      expect(res.punkter[0].antallObservasjoner).toBe(2);
      expect(res.punkter[0].arter).toEqual([
        { navn: 'kjøttmeis', antall: 5, observasjoner: 2 },
      ]);
    });
  });

  describe('formaterFunnDato', () => {
    it('formaterer én dato på norsk', () => {
      expect(formaterFunnDato(['2026-12-06'])).toBe('6. desember 2026');
    });

    it('formaterer datospann innenfor samme måned og over måneds-/årsskifte', () => {
      expect(formaterFunnDato(['2026-12-05', '2026-12-06'])).toBe('5.–6. desember 2026');
      expect(formaterFunnDato(['2026-11-30', '2026-12-06'])).toBe('30. november – 6. desember 2026');
      expect(formaterFunnDato(['2025-12-30', '2026-01-02'])).toBe('30. desember 2025 – 2. januar 2026');
      expect(formaterFunnDato([])).toBe('');
    });
  });

  describe('lagFunnSirkelStorrelse', () => {
    it('tilpasser sirkeldiameter etter antall sifre', () => {
      expect(lagFunnSirkelStorrelse(1)).toBe(34);
      expect(lagFunnSirkelStorrelse(9)).toBe(34);
      expect(lagFunnSirkelStorrelse(10)).toBe(38);
      expect(lagFunnSirkelStorrelse(99)).toBe(38);
      expect(lagFunnSirkelStorrelse(120)).toBe(44);
    });
  });

  describe('byggFunnPopupDom', () => {
    it('bygger popup med lokalitetsnavn, dato og «art × antall» uten å tolke HTML', () => {
      const dom = byggFunnPopupDom({
        placeName: 'Rekkje, aust <script>alert(1)</script>',
        antallObservasjoner: 3,
        datoer: ['2026-12-06'],
        arter: [
          { navn: 'kjøttmeis', antall: 1 },
          { navn: 'kråke', antall: 1 },
          { navn: 'stillits', antall: null },
        ],
      });

      expect(dom.querySelector('.obs-map-popup-header')).not.toBeNull();
      expect(dom.querySelector('.obs-map-popup-pin')?.textContent).toBe('📍');
      expect(dom.querySelector('.obs-map-popup-title').textContent).toBe('Rekkje, aust <script>alert(1)</script>');
      expect(dom.querySelector('script')).toBeNull();
      expect(dom.querySelector('.obs-map-popup-date').textContent).toBe('6. desember 2026');

      const rader = Array.from(dom.querySelectorAll('.obs-map-popup-list li')).map((li) => li.textContent);
      expect(rader).toEqual([
        'kjøttmeis × 1',
        'kråke × 1',
        'stillits',
      ]);
    });
  });
});
