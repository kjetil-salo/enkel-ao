import { describe, it, expect } from 'vitest';
import { aoMerknad } from '../../public/js/ao-merknad.js';

describe('aoMerknad', () => {
  it.each([
    ['Forekomst: Meget sjelden (11-100) i Hordaland', 'Status: Very rare (11-100) in Hordaland'],
    ['Forekomst: Ekstremt sjelden (1-10) i Møre og Romsdal', 'Status: Extremely rare (1-10) in Møre og Romsdal'],
    ['Arten er ekstremt sjelden (1-10) i Hordaland', 'Status: Extremely rare (1-10) in Hordaland'],
    ['Arten er ikke funnet i Hordaland', 'Status: Not recorded in Hordaland'],
    ['Forekomst: Ikke funnet i Hordaland', 'Status: Not recorded in Hordaland'],
    ['Forekomst: Uregelmessig i Hordaland', 'Status: Irregular in Hordaland'],
    ['Forekomst: Sparsom(t) i Hordaland mellom 05. okt - 15. apr', 'Status: Scarce in Hordaland between 5 Oct and 15 Apr'],
    ['Observasjonen er veldig interessant!', 'This is a very interesting record!'],
    ['Observasjonen er interessant.', 'This is an interesting record.'],
    ['Funn i perioden 1.12 til 31.3 må beskrives for godkjenning', 'Records from 1 Dec to 31 Mar need a description for approval'],
    ['Funn utenfor perioden 15. september til 15. oktober skal beskrives for godkjenning av LRSK.',
      'Records outside 15 Sep to 15 Oct need a description for approval by the regional rarities committee (LRSK).'],
  ])('%s', (norsk, engelsk) => {
    expect(aoMerknad(norsk, 'en')).toBe(engelsk);
    expect(aoMerknad(norsk, 'nb')).toBe(norsk);
  });

  it('lar ukjente setninger stå på norsk og tåler tom verdi', () => {
    expect(aoMerknad('Forekomst: Noe nytt i Hordaland', 'en')).toBe('Forekomst: Noe nytt i Hordaland');
    expect(aoMerknad('Kontroller antallet', 'en')).toBe('Kontroller antallet');
    expect(aoMerknad(null, 'en')).toBe('');
  });
});
