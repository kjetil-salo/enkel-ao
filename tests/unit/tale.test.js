import { describe, it, expect, vi } from 'vitest';

vi.mock('../../public/js/species_offline.js', () => ({ searchOfflineSpecies: vi.fn() }));
vi.mock('../../public/js/api.js', () => ({ fetchAoSites: vi.fn() }));
vi.mock('../../public/js/location.js', () => ({ mergeAoSitesWithPrivateCache: (s) => s }));

const { velgLokalitet, velgAktivitet, naermesteLokalitet, finnObsAaOke } = await import('../../public/js/tale.js');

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
  const obs = [
    { species: { taxonName: 'gråmåke' }, placeName: 'Nordnes', count: 1 },
    { species: { taxonName: 'gråmåke' }, placeName: 'Solheimsviken', count: 2, sentTs: 1 },
    { species: { taxonName: 'gråmåke' }, placeName: 'Solheimsviken', count: 4 },
  ];
  it('finner nyeste usendte på samme sted', () => {
    expect(finnObsAaOke(obs, 'Gråmåke', 'solheimsviken').count).toBe(4);
  });
  it('null når arten ikke er registrert der', () => {
    expect(finnObsAaOke(obs, 'sidensvans', 'Solheimsviken')).toBeNull();
  });
});
