import { describe, it, expect } from 'vitest';
import { offentligOpphav } from '../../public/js/utils.js';

// Delings- og fellestur-lenker må peke på serveren, også i iPhone-appen,
// der siden kjører fra capacitor://localhost. Se ios-kontrakt.md.
describe('offentligOpphav', () => {
  it('bruker sidens eget opphav i nettleseren', () => {
    const loc = { protocol: 'https:', origin: 'https://ao.efugl.no' };
    expect(offentligOpphav(loc, 'https://aos.efugl.no')).toBe('https://ao.efugl.no');
    expect(offentligOpphav({ protocol: 'http:', origin: 'http://localhost:3000' })).toBe('http://localhost:3000');
  });

  it('bruker serveradressen fra app-skallet i appen', () => {
    const app = { protocol: 'capacitor:', origin: 'capacitor://localhost' };
    expect(offentligOpphav(app, 'https://aos.efugl.no')).toBe('https://aos.efugl.no');
    expect(offentligOpphav(app, 'https://aos.efugl.no/')).toBe('https://aos.efugl.no');
  });

  it('faller tilbake til prod uten gyldig serveradresse, aldri capacitor://', () => {
    const app = { protocol: 'capacitor:', origin: 'capacitor://localhost' };
    for (const base of [undefined, '', 'capacitor://localhost', 'javascript:alert(1)']) {
      expect(offentligOpphav(app, base)).toBe('https://ao.efugl.no');
    }
  });
});
