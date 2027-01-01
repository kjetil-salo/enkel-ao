import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const arter = JSON.parse(readFileSync('public/data/norske_arter.json', 'utf8'));

describe('underarter får navnet AO godtar', () => {
  beforeEach(() => {
    vi.resetModules();
    global.fetch = vi.fn(async () => ({ ok: true, json: async () => arter }));
  });

  const forsteTreff = async (sok) => {
    const { searchOfflineSpecies } = await import('../../public/js/species_offline.js');
    return (await searchOfflineSpecies(sok, true, 'nb'))[0];
  };
  const artIcsv = async (species) => {
    const { toCsv } = await import('../../public/js/observations.js');
    return toCsv([{ species, count: 1 }]).split('\n')[1].split(/[;\t]/)[0];
  };

  it('viser «mørkbuket ringgås», men eksporterer AOs navn', async () => {
    const art = await forsteTreff('mørkbuket ringgås');
    expect(art.taxonName).toBe('mørkbuket ringgås');
    expect(await artIcsv(art)).toBe('ringgås, underarten bernicla');
  });

  it('en underart uten eget navn blir ikke til hovedarten', async () => {
    const art = await forsteTreff('sildemåke, underarten intermedius');
    expect(art.taxonName).toBe('sildemåke, underarten intermedius');
    expect(await artIcsv(art)).toBe('sildemåke, underarten intermedius');
  });
});
