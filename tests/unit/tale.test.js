import { describe, it, expect, vi } from 'vitest';

vi.mock('../../public/js/species_offline.js', () => ({ searchOfflineSpecies: vi.fn() }));
vi.mock('../../public/js/api.js', () => ({ fetchAoSites: vi.fn(), ensureAoPrivateSites: vi.fn(), hasActiveAoLogin: vi.fn() }));
vi.mock('../../public/js/location.js', () => ({ mergeAoSitesWithPrivateCache: (s) => s }));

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
  it('matcher norsk kommando når aktivitetsnavnet vises på engelsk', () => {
    const foraging = { value: '25', textContent: 'Foraging', dataset: { aoLabel: 'Næringssøkende' } };
    expect(velgAktivitet('næringssøkende', [foraging])).toBe(foraging);
  });
  it('matcher fortsatt nynorsk visningsnavn', () => {
    const næringssøk = { value: '25', textContent: 'Næringssøkjande', dataset: { aoLabel: 'Næringssøkende' } };
    expect(velgAktivitet('næringssøkjande', [næringssøk])).toBe(næringssøk);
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
  it('samme art og aktivitet på stedet → den raden økes', () => {
    const obs = [g('Nordnes', 'Næringssøkende', 1), g('Solheimsviken', 'Næringssøkende', 4), g('Solheimsviken', 'Overflygende', 2)];
    expect(finnObsAaOke(obs, 'Gråmåke', 'solheimsviken', 'Næringssøkende').obs.count).toBe(4);
  });
  it('ingen aktivitet sagt øker ikke en rad med aktivitet', () => {
    const obs = [g('Solheimsviken', 'Næringssøkende', 4)];
    expect(finnObsAaOke(obs, 'gråmåke', 'Solheimsviken').ingen).toBe(true);
  });
  it('ingen aktivitet sagt øker raden uten aktivitet', () => {
    const obs = [g('Solheimsviken', 'Næringssøkende', 4), g('Solheimsviken', '', 2)];
    expect(finnObsAaOke(obs, 'gråmåke', 'Solheimsviken').obs.count).toBe(2);
    expect(finnObsAaOke(obs, 'gråmåke', 'Solheimsviken', '').obs.count).toBe(2);
  });
  it('«Ikke oppgitt» som tekst regnes som uten aktivitet', () => {
    expect(finnObsAaOke([g('Solheimsviken', 'Ikke oppgitt', 3)], 'gråmåke', 'Solheimsviken').obs.count).toBe(3);
  });
  it('aktiviteten må stemme helt, ikke bare begynne likt', () => {
    const obs = [g('Solheimsviken', 'Næringssøkende', 4)];
    expect(finnObsAaOke(obs, 'gråmåke', 'Solheimsviken', 'Næring').ingen).toBe(true);
  });
  it('sendte rader økes aldri', () => {
    expect(finnObsAaOke([g('Solheimsviken', 'Overflygende', 2, 123)], 'gråmåke', 'Solheimsviken', 'Overflygende').ingen).toBe(true);
  });
  it('samme kombinasjon flere ganger → den nyeste (først i lista)', () => {
    const obs = [g('Solheimsviken', 'Overflygende', 5), g('Solheimsviken', 'Overflygende', 2)];
    expect(finnObsAaOke(obs, 'gråmåke', 'Solheimsviken', 'Overflygende').obs.count).toBe(5);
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
