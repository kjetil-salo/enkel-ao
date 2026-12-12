import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { byggIndeks, taksonomiskPlass } from '../../public/js/taksonomisk-rekkefolge.js';

const arter = JSON.parse(readFileSync('public/data/norske_arter.json', 'utf8'));
const indeks = byggIndeks(arter);
const art = (navn) => arter.find((a) => a.norwegian === navn);
const plass = (navn) => taksonomiskPlass({ taxonId: art(navn).taxonId }, indeks);

describe('taksonomisk rekkefølge', () => {
  it('følger systematikken: ender før spetter før spurvefugler', () => {
    expect(plass('sangsvane')).toBeLessThan(plass('grønnspett'));
    expect(plass('grønnspett')).toBeLessThan(plass('kjøttmeis'));
  });

  it('plasserer underarten rett etter arten', () => {
    const ringgaas = art('ringgås');
    const sub = ringgaas.subspecies.find((s) => s.taxonId);
    const p = taksonomiskPlass({ taxonId: sub.taxonId }, indeks);
    expect(p).toBeGreaterThan(plass('ringgås'));
    expect(p).toBeLessThan(plass('rødhalsgås'));
  });

  it('finner arten på latinsk navn når id mangler', () => {
    expect(taksonomiskPlass({ scientificName: 'Parus major' }, indeks)).toBe(plass('kjøttmeis'));
  });

  it('gruppe-takson og ukjente arter havner sist', () => {
    const gruppe = arter.find((a) => a.erGruppe);
    expect(taksonomiskPlass({ taxonId: gruppe.taxonId ?? gruppe.id }, indeks)).toBe(Infinity);
    expect(taksonomiskPlass({ taxonId: 'finnes-ikke' }, indeks)).toBe(Infinity);
    expect(taksonomiskPlass(null, indeks)).toBe(Infinity);
  });
});
