import { describe, expect, it } from 'vitest';
import { settHerUrl } from '../../public/js/sett-her.js';

const naa = new Date(2026, 11, 26, 12);
const funn = { siteId: 349566, date: '2026-12-26' };

describe('settHerUrl', () => {
  it('sender bare lokalitets-ID-en til Dagens funn', () => {
    expect(settHerUrl({ ...funn, taxonName: 'Hubro', sightingId: 7, reporter: 'meg' }, new Set(), naa))
      .toBe('https://dagens.efugl.no/lokalitet?site=349566&dager=10&fra=enkel-ao');
  });

  it('gir ingen lenke for egne private lokaliteter, eller når de ikke er kjent', () => {
    expect(settHerUrl(funn, new Set(['349566']), naa)).toBeNull();
    expect(settHerUrl(funn, null, naa)).toBeNull();
  });

  it('gjelder bare de ti dagene Dagens funn viser', () => {
    expect(settHerUrl({ ...funn, date: '2026-12-17' }, new Set(), naa)).not.toBeNull();
    expect(settHerUrl({ ...funn, date: '2026-12-16' }, new Set(), naa)).toBeNull();
  });

  it.each([[null, '2026-12-26'], [0, '2026-12-26'], ['abc', '2026-12-26'], [5, ''], [5, undefined]])(
    'gir ingen lenke for sted %s og dato %s', (siteId, date) => {
      expect(settHerUrl({ siteId, date }, new Set(), naa)).toBeNull();
    });
});
