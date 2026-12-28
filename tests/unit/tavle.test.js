// Stillingen i en konkurranse (public/tavle.html og public/js/tavle.js).
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { visTavle } from '../../public/js/tavle.js';

const SIDE = {
  id: 'kryss', navn: 'Nyttårskryss', slutterTs: null, oppdatertTs: 1798700000,
  innhold: {
    venstre: { navn: 'Midthordland', tall: '2', farge: '#ff5a5f' }, hoyre: { navn: 'Resten', tall: '1' },
    rader: [{ navn: 'Voss', tall: '1' }], undertekst: 'Voss 1',
  },
  grupper: [{ navn: 'Bare Midthordland', arter: ['kjøttmeis', 'blåmeis'] }, { navn: 'Bare resten', arter: [] },
    { navn: 'Begge lag', arter: ['<b>x</b>'] }],
};
const svar = (side) => fetch.mockResolvedValueOnce({ ok: true, json: async () => ({ side }) });
const $ = (s) => document.querySelector(s);

beforeEach(() => {
  localStorage.clear();
  document.body.innerHTML = '<h1 id="tittel"></h1><div id="innhold"></div><div id="melding">henter</div>';
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

it('viser stillingen og artslistene, uten å tolke HTML fra serveren', async () => {
  svar(SIDE);
  await visTavle(document, 'kryss');
  expect(fetch).toHaveBeenCalledWith('/api/lomme-side?id=kryss');
  expect($('#tittel').textContent).toBe('Nyttårskryss');
  expect([...document.querySelectorAll('.lag .tall')].map((e) => e.textContent)).toEqual(['2', '1']);
  expect([...document.querySelectorAll('summary')].map((e) => e.textContent))
    .toEqual(['Bare Midthordland (2)', 'Bare resten (0)', 'Begge lag (1)']);
  expect($('#innhold b')).toBeNull();
  expect($('#melding').hidden).toBe(true);
});

it('en oppdatering beholder hvilke lister brukeren har åpnet', async () => {
  svar(SIDE);
  await visTavle(document, 'kryss');
  const [a, , c] = document.querySelectorAll('details');
  a.open = false;
  c.open = true;
  svar(SIDE);
  await visTavle(document, 'kryss');
  expect([...document.querySelectorAll('details')].map((d) => d.open)).toEqual([false, true, true]);
});

it('mister vi nettet, blir forrige stilling stående', async () => {
  svar(SIDE);
  await visTavle(document, 'kryss');
  fetch.mockRejectedValueOnce(new Error('nett'));
  await visTavle(document, 'kryss');
  expect(document.querySelectorAll('.lag .tall')).toHaveLength(2);
});

it('sier fra når det ikke er noen stilling, eller den ikke kan hentes', async () => {
  svar(null);
  await visTavle(document, 'kryss');
  expect($('#melding').textContent).toBe('Ingen stilling å vise nå.');
  fetch.mockRejectedValueOnce(new Error('nett'));
  await visTavle(document, 'kryss');
  expect($('#melding').textContent).toMatch(/^Fikk ikke hentet/);
});
