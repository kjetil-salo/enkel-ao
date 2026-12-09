// Hjelpesiden er delt i lukkede temaseksjoner (<details>). Disse testene vokter
// at ankerlenkene fortsatt treffer (også fra andre sider, f.eks.
// /help.html#tidligere-sendt fra «Tidligere sendt»), at begge språkversjonene
// har samme temaer, at lenker åpner riktig seksjon, og at siden er precachet
// for offline-bruk.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const html = readFileSync(resolve(__dirname, '../../public/help.html'), 'utf8');
const sw = readFileSync(resolve(__dirname, '../../public/sw.js'), 'utf8');

const doc = new DOMParser().parseFromString(html, 'text/html');
const nb = doc.querySelector('.card');
const nn = doc.getElementById('help-card-nn').content;

// Ankre andre deler av appen lenker inn til.
const EKSTERNE_ANKRE = ['tidligere-sendt'];

// Skriptet som åpner seksjoner (det siste inline-skriptet uten type="module").
const aapneSkript = [...doc.querySelectorAll('script:not([src]):not([type])')]
  .map((s) => s.textContent)
  .find((t) => t.includes('data-vis-alt'));

function idEr(rot) {
  return new Set([...rot.querySelectorAll('[id]')].map((e) => e.id));
}

describe('hjelpesiden', () => {
  it('ligger i service workerens STATIC_ASSETS', () => {
    expect(sw).toMatch(/['"]\/help\.html['"]/);
  });

  it.each([['bokmål', nb], ['nynorsk', nn]])('%s: alle interne lenker treffer et anker', (_navn, rot) => {
    const ider = idEr(rot);
    const mål = [...rot.querySelectorAll('a[href^="#"]')].map((a) => a.getAttribute('href').slice(1));
    expect(mål.length).toBeGreaterThan(0);
    for (const id of mål) expect(ider.has(id), `#${id}`).toBe(true);
    for (const id of EKSTERNE_ANKRE) expect(ider.has(id), `#${id}`).toBe(true);
  });

  it('bokmål og nynorsk har de samme temaseksjonene', () => {
    const tema = (rot) => [...rot.querySelectorAll('details.tema')].map((d) => d.id).sort();
    expect(tema(nn)).toEqual(tema(nb).filter((id) => id !== 'liste'));
  });

  it('hver temaseksjon har id og en h2 i summary', () => {
    for (const d of nb.querySelectorAll('details.tema')) {
      expect(d.id).not.toBe('');
      expect(d.querySelector(':scope > summary > h2')).not.toBeNull();
      expect(d.open).toBe(false);
    }
  });

  it('«Kom i gang» står åpent, ikke inne i en lukket seksjon', () => {
    const kom = nb.querySelector('#kom-i-gang');
    expect(kom).not.toBeNull();
    expect(kom.closest('details')).toBeNull();
  });
});

describe('åpning av seksjoner', () => {
  // Skriptet legger lyttere på document, så det kjøres bare én gang.
  beforeAll(() => {
    document.body.innerHTML = `<div class="card">${nb.innerHTML}</div>`;
    history.replaceState(null, '', '/help.html#kart');
    // eslint-disable-next-line no-new-func
    new Function(aapneSkript)();
  });
  beforeEach(() => {
    document.body.innerHTML = `<div class="card">${nb.innerHTML}</div>`;
    history.replaceState(null, '', '/help.html');
  });

  it('åpner seksjonen adressen peker på', () => {
    history.replaceState(null, '', '/help.html#tidligere-sendt');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(document.getElementById('tidligere-sendt').open).toBe(true);
    expect(document.getElementById('kart').open).toBe(false);
  });

  it('en ankerlenke åpner målet', () => {
    const lenke = document.querySelector('a[href="#installer"]');
    lenke.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(document.getElementById('installer').open).toBe(true);
  });

  it('«Vis alt» åpner og lukker alle seksjoner, også de nestede', () => {
    const knapp = document.querySelector('[data-vis-alt]');
    knapp.click();
    const alle = [...document.querySelectorAll('.card details')];
    expect(alle.length).toBeGreaterThan(10);
    expect(alle.every((d) => d.open)).toBe(true);
    expect(knapp.textContent).toBe('Skjul alt');
    expect(document.getElementById('kart').open).toBe(true);
    knapp.click();
    expect(alle.some((d) => d.open)).toBe(false);
  });
});
