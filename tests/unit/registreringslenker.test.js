/**
 * Vokter registreringslenkene til Artsobservasjoner.
 *
 * Nye brukere uten AO-konto sendes til AOs nye registreringsside, ikke det gamle,
 * tunge skjemaet på /UserAccount. Lenken MÅ åpne i ny fane: arbeidslista ligger i
 * localStorage, og en navigering i samme vindu ville tatt brukeren ut av appen —
 * i en standalone-PWA uten tilbakeknapp.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import nb from '../../public/js/i18n/nb.js';
import nn from '../../public/js/i18n/nn.js';
import en from '../../public/js/i18n/en.js';

const ROT = join(__dirname, '..', '..');
const PUBLIC = join(ROT, 'public');
const NY_ADRESSE = 'https://login.artsobservasjoner.no/account/register';

function filer(mappe, filter) {
  return readdirSync(mappe).flatMap((navn) => {
    const sti = join(mappe, navn);
    if (statSync(sti).isDirectory()) return filer(sti, filter);
    return filter(navn) ? [sti] : [];
  });
}

const kildefiler = filer(PUBLIC, (n) => /\.(html|js)$/.test(n));

function registreringslenker(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  // Nynorsk-hjelpen ligger i en <template>, som querySelectorAll ikke går inn i.
  const rotter = [doc, ...[...doc.querySelectorAll('template')].map((t) => t.content)];
  return rotter.flatMap((r) => [...r.querySelectorAll('a[href*="account/register"]')]);
}

describe('registreringslenker til Artsobservasjoner', () => {
  it('ingen fil lenker lenger til det gamle /UserAccount-skjemaet', () => {
    // «Glemt passord» ligger fortsatt under /UserAccount hos AO.
    const gammel = /artsobservasjoner\.no\/UserAccount(?!\/ResetPasswordReq)/;
    const treff = kildefiler.filter((f) => gammel.test(readFileSync(f, 'utf8')));
    expect(treff.map((f) => relative(ROT, f))).toEqual([]);
  });

  it('alle registreringslenker i HTML-sidene peker til ny adresse og åpner i ny fane', () => {
    const sider = kildefiler.filter((f) => f.endsWith('.html'));
    const lenker = sider.flatMap((f) => registreringslenker(readFileSync(f, 'utf8')).map((a) => ({ f, a })));
    expect(lenker.length).toBeGreaterThanOrEqual(4); // help nb+nn, profil (blokk + desc2)
    for (const { f, a } of lenker) {
      const hvor = relative(ROT, f);
      expect(a.getAttribute('href'), hvor).toBe(NY_ADRESSE);
      expect(a.getAttribute('target'), hvor).toBe('_blank');
      expect(a.getAttribute('rel') || '', hvor).toContain('noopener');
    }
  });

  it('i18n-teksten med registreringslenke er lik i nb og nn', () => {
    for (const ordbok of [nb, nn]) {
      const lenker = registreringslenker(ordbok['settings.ao_login.desc2']);
      expect(lenker).toHaveLength(1);
      expect(lenker[0].getAttribute('href')).toBe(NY_ADRESSE);
      expect(lenker[0].getAttribute('target')).toBe('_blank');
    }
  });
});

describe('hjelpen etter avvist innlogging', () => {
  const doc = new DOMParser().parseFromString(readFileSync(join(PUBLIC, 'profil.html'), 'utf8'), 'text/html');
  const blokk = doc.getElementById('ao-login-hjelp');

  it('er skjult fra start, og AO-lenkene åpner i ny fane', () => {
    expect(blokk.hidden).toBe(true);
    const lenker = [...blokk.querySelectorAll('a[href^="https://"]')];
    expect(lenker).toHaveLength(2);
    for (const a of lenker) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toContain('noopener');
    }
  });

  it('har hver tekst på bokmål, nynorsk og engelsk', () => {
    for (const { dataset } of blokk.querySelectorAll('[data-i18n]')) {
      for (const ordbok of [nb, nn, en]) expect(ordbok[dataset.i18n], dataset.i18n).toBeTruthy();
    }
  });
});

describe('«Ny her?»-blokken på profilsiden', () => {
  const doc = new DOMParser().parseFromString(readFileSync(join(PUBLIC, 'profil.html'), 'utf8'), 'text/html');
  const blokk = doc.getElementById('ny-ao-bruker');

  it('finnes, med én registreringsknapp som åpner i ny fane', () => {
    expect(blokk).not.toBeNull();
    const knapp = blokk.querySelector('#ny-ao-bruker-knapp');
    expect(knapp.getAttribute('href')).toBe(NY_ADRESSE);
    expect(knapp.getAttribute('target')).toBe('_blank');
    expect(knapp.getAttribute('rel')).toContain('noopener');
  });

  it('bruker ingen inline-stiler', () => {
    expect(blokk.querySelectorAll('[style]')).toHaveLength(0);
    expect(blokk.hasAttribute('style')).toBe(false);
  });

  it('har oversettelse i både nb og nn for hver tekst', () => {
    const nokler = [...blokk.querySelectorAll('[data-i18n]')].map((el) => el.dataset.i18n);
    expect(nokler.length).toBeGreaterThan(0);
    for (const nokkel of nokler) {
      expect(nb[nokkel], `nb: ${nokkel}`).toBeTruthy();
      expect(nn[nokkel], `nn: ${nokkel}`).toBeTruthy();
    }
  });
});
