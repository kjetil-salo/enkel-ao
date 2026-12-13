import { describe, it, expect, vi } from 'vitest';

vi.mock('../../public/js/species_offline.js', () => ({ searchOfflineSpecies: vi.fn() }));
vi.mock('../../public/js/api.js', () => ({
  fetchAoSites: vi.fn(), ensureAoPrivateSites: vi.fn(), hasActiveAoLogin: vi.fn(),
  hasFreshPrivateSitesCache: vi.fn(), getCachedPrivateSites: vi.fn(() => []),
}));
vi.mock('../../public/js/location.js', () => ({
  mergeAoSitesWithPrivateCache: (s) => s, isPrivateSite: () => false, shouldShowOthersPrivateSites: () => false,
}));

const { velgLokalitet, velgAktivitet, naermesteLokalitet, finnObsAaOke, matchNaerLokalitet, radiusTekst } = await import('../../public/js/tale.js');

describe('velgLokalitet', () => {
  const res = [{ value: 'Solheimsviken nord' }, { value: 'Solheimsviken' }, { value: 'Nordnes' }];
  it('foretrekker eksakt treff', () => {
    expect(velgLokalitet('solheimsviken', res).value).toBe('Solheimsviken');
  });
  it('faller tilbake på første (nærmeste)', () => {
    expect(velgLokalitet('Nygårdsparken', res).value).toBe('Solheimsviken nord');
  });
  it('null uten treff', () => {
    expect(velgLokalitet('x', [])).toBeNull();
  });
});

describe('velgAktivitet', () => {
  const opts = ['', 'Stasjonær', 'Næringssøkende', 'Overflygende'].map(t => ({ value: t ? t : '', textContent: t || 'Ikke oppgitt' }));
  it('matcher uavhengig av store bokstaver', () => {
    expect(velgAktivitet('næringssøkende', opts).textContent).toBe('Næringssøkende');
  });
  it('null for ukjent aktivitet', () => {
    expect(velgAktivitet('danser', opts)).toBeNull();
  });
});

describe('naermesteLokalitet', () => {
  it('velger kortest avstand', () => {
    const pos = { lat: 60.38, lon: 5.33 };
    const sites = [
      { name: 'Langt unna', lat: 60.5, lon: 5.5 },
      { name: 'Nær', lat: 60.3801, lon: 5.3301 },
      { name: 'Uten koordinater' },
    ];
    expect(naermesteLokalitet(pos, sites).site.name).toBe('Nær');
  });
  it('null uten lokaliteter', () => {
    expect(naermesteLokalitet({ lat: 1, lon: 1 }, [])).toBeNull();
  });
});

describe('finnObsAaOke', () => {
  const g = (placeName, activity, count, sentTs) => ({ species: { taxonName: 'gråmåke' }, placeName, activity, count, sentTs });
  it('én rad på stedet → den økes', () => {
    const obs = [g('Nordnes', 'Stasjonær', 1), g('Solheimsviken', 'Næringssøkende', 4), g('Solheimsviken', 'Overflygende', 2, 123)];
    expect(finnObsAaOke(obs, 'Gråmåke', 'solheimsviken').obs.count).toBe(4);
  });
  it('to rader med ulik aktivitet uten aktivitet sagt → tvetydig', () => {
    const obs = [g('Solheimsviken', 'Næringssøkende', 4), g('Solheimsviken', 'Overflygende', 2)];
    expect(finnObsAaOke(obs, 'gråmåke', 'Solheimsviken').tvetydig).toEqual(['Næringssøkende', 'Overflygende']);
  });
  it('to rader, aktivitet sagt → riktig rad', () => {
    const obs = [g('Solheimsviken', 'Næringssøkende', 4), g('Solheimsviken', 'Overflygende', 2)];
    expect(finnObsAaOke(obs, 'gråmåke', 'Solheimsviken', 'overflygende').obs.count).toBe(2);
  });
  it('ingen rad → ingen', () => {
    expect(finnObsAaOke([g('Nordnes', '', 1)], 'gråmåke', 'Solheimsviken').ingen).toBe(true);
  });
});

describe('matchNaerLokalitet', () => {
  const pos = { lat: 60.38, lon: 5.33 };
  const sites = [
    { name: 'Solheimsviken', lat: 60.381, lon: 5.331 },
    { name: 'Solheimsviken nord', lat: 60.385, lon: 5.335 },
    { name: 'Nordnes', lat: 60.39, lon: 5.31 },
    { name: 'Store Lungegårdsvann', lat: 60.385, lon: 5.34 },
  ];
  it('eksakt navn vinner', () => {
    expect(matchNaerLokalitet('solheimsviken', sites, pos).site.name).toBe('Solheimsviken');
  });
  it('feilhørt navn treffer likevel', () => {
    expect(matchNaerLokalitet('Solheimsvika', sites, pos).site.name).toBe('Solheimsviken');
  });
  it('ord inne i navnet', () => {
    expect(matchNaerLokalitet('Lungegårdsvann', sites, pos).site.name).toBe('Store Lungegårdsvann');
  });
  it('ved lik likhet vinner den nærmeste', () => {
    const like = [{ name: 'Vika', lat: 60.5, lon: 5.5 }, { name: 'Vika', lat: 60.3801, lon: 5.3301 }];
    expect(matchNaerLokalitet('vika', like, pos).site.lat).toBe(60.3801);
  });
  it('null når ingenting ligner', () => {
    expect(matchNaerLokalitet('Trondheim', sites, pos)).toBeNull();
  });
});

describe('radiusTekst', () => {
  it('meter under 1 km, ellers km med komma', () => {
    expect(radiusTekst(800)).toBe('800 m');
    expect(radiusTekst(1000)).toBe('1 km');
    expect(radiusTekst(1500)).toBe('1,5 km');
  });
});
