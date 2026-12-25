import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { searchSpecies } from '../../public/js/species-matcher.js';
import { byggEngelskIndeks } from '../../public/js/engelske-artsnavn.js';

const arter = JSON.parse(readFileSync('public/data/norske_arter.json', 'utf8'));
const sok = (q, sprak = 'en') => searchSpecies(q, arter.map((a) => ({ ...a })), sprak).map((a) => a.norwegian);

describe('engelske artsnavn i søket', () => {
  it.each([
    ['herring', 'gråmåke'], ['hooded crow', 'kråke'], ['great tit', 'kjøttmeis'], ['robin', 'rødstrupe'],
    ['arctic skua', 'tyvjo'], ['parasitic jaeger', 'tyvjo'], ['goosander', 'laksand'],
    ['gråmåke', 'gråmåke'], ['raudstrupe', 'rødstrupe'], ['Larus argentatus', 'gråmåke'],
  ])('«%s» gir %s øverst', (q, forventet) => {
    expect(sok(q)[0]).toBe(forventet);
  });

  it('engelske navn påvirker ikke søket på bokmål og nynorsk', () => {
    expect(sok('herring', 'nb')).toEqual([]);
    expect(sok('herring', 'nn')).toEqual([]);
  });
});

describe('byggEngelskIndeks', () => {
  const indeks = byggEngelskIndeks(arter);
  it('slår opp art, underart og gruppe på AOs norske navn', () => {
    expect(indeks.get('gråmåke')).toBe('European Herring Gull');
    expect(indeks.get('såerle')).toBe('Grey-headed Wagtail');
    expect(indeks.get('rødvingetrost, underarten iliacus')).toBe('Redwing, subspecies iliacus');
    expect(indeks.get('måkefamilien')).toBe('Gulls and terns (family)');
  });
  it('bruker ikke «nan» fra underarter uten eget navn', () => {
    expect(indeks.has('nan')).toBe(false);
  });
});
