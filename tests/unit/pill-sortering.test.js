import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  initPillSortering,
  LANG_TRYKK_MS,
  VIBRASJON_MS,
} from '../../public/js/pill-sortering.js';
import { renderActivityPills } from '../../public/js/observation-commit.js';
import { loadActivityPills } from '../../public/js/storage.js';

function lagPilleContainer() {
  const container = document.createElement('div');
  container.id = 'activity-pills';
  container.className = 'activity-pills';
  document.body.appendChild(container);

  const select = document.createElement('select');
  select.id = 'activity';
  [
    ['23', 'Stasjonær'],
    ['22', 'Rastende'],
    ['24', 'Overflygende'],
    ['25', 'Næringssøkende'],
  ].forEach(([val, text]) => {
    const opt = document.createElement('option');
    opt.value = val;
    opt.text = text;
    select.appendChild(opt);
  });
  document.body.appendChild(select);

  return { container, select };
}

function mockPillRects(container, widths = [100, 100, 100, 120]) {
  const pills = Array.from(container.querySelectorAll('button.activity-pill'));
  pills.forEach((pill, origIdx) => {
    const w = widths[origIdx] ?? 100;
    pill.dataset.mockWidth = String(w);
    pill.getBoundingClientRect = () => {
      const alle = Array.from(container.querySelectorAll('button.activity-pill'));
      let x = 0;
      for (const el of alle) {
        const ew = Number(el.dataset.mockWidth || 100);
        if (el === pill) {
          return { left: x, right: x + ew, top: 10, bottom: 54, width: ew, height: 44 };
        }
        x += ew + 10;
      }
      return { left: 0, right: w, top: 10, bottom: 54, width: w, height: 44 };
    };
  });
  const totalWidth = pills.reduce((sum, _, i) => sum + (widths[i] ?? 100) + 10, 0);
  container.getBoundingClientRect = () => ({
    left: 0,
    right: totalWidth,
    top: 6,
    bottom: 58,
    width: totalWidth,
    height: 52,
  });
}

function dispatchTouch(target, type, clientX, clientY) {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  ev.touches = type === 'touchend' || type === 'touchcancel'
    ? []
    : [{ clientX, clientY }];
  target.dispatchEvent(ev);
  return ev;
}

function dispatchMouse(target, type, clientX, clientY) {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    clientX,
    clientY,
  });
  target.dispatchEvent(ev);
  return ev;
}

describe('pill-sortering (langt trykk i iPad-stil)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    document.body.innerHTML = '';
    localStorage.setItem('activityPills_v1', JSON.stringify({
      version: 1,
      pills: [
        { label: 'Stasjonær', value: '23', short: 'Stasj' },
        { label: 'Rastende', value: '22' },
        { label: 'Overflygende', value: '24' },
      ],
    }));
  });

  afterEach(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
    document.body.innerHTML = '';
  });

  it('aktiverer ikke omsortering ved kort trykk eller ved rulling', () => {
    const vibrateMock = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { value: vibrateMock, configurable: true });

    const { container, select } = lagPilleContainer();
    const commitFn = vi.fn();
    renderActivityPills({ activityPillsEl: container, activitySelect: select }, commitFn);

    const firstPill = container.querySelector('.activity-pill');

    // Kort trykk (< 450 ms)
    dispatchTouch(firstPill, 'touchstart', 30, 30);
    vi.advanceTimersByTime(LANG_TRYKK_MS - 100);
    dispatchTouch(window, 'touchend', 30, 30);

    expect(container.dataset.reordering).toBe('false');
    expect(container.classList.contains('is-reordering')).toBe(false);
    expect(vibrateMock).not.toHaveBeenCalled();

    // Bevegelse > terskel før langt trykk avbryter timeren (lar rulling passere)
    dispatchTouch(firstPill, 'touchstart', 30, 30);
    dispatchTouch(firstPill, 'touchmove', 50, 30);
    vi.advanceTimersByTime(LANG_TRYKK_MS + 50);
    dispatchTouch(window, 'touchend', 50, 30);

    expect(container.dataset.reordering).toBe('false');
    expect(vibrateMock).not.toHaveBeenCalled();
  });

  it('vibrerer, setter knappene i ristemodus ved langt trykk og hindrer registrering', () => {
    const vibrateMock = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { value: vibrateMock, configurable: true });

    const { container, select } = lagPilleContainer();
    const commitFn = vi.fn();
    renderActivityPills({ activityPillsEl: container, activitySelect: select }, commitFn);
    mockPillRects(container);

    const firstPill = container.querySelector('.activity-pill');
    dispatchTouch(firstPill, 'touchstart', 30, 30);
    vi.advanceTimersByTime(LANG_TRYKK_MS);

    expect(vibrateMock).toHaveBeenCalledTimes(1);
    expect(vibrateMock).toHaveBeenCalledWith(VIBRASJON_MS);
    expect(container.dataset.reordering).toBe('true');
    expect(container.classList.contains('is-reordering')).toBe(true);
    expect(firstPill.classList.contains('is-reordering-drag')).toBe(true);

    // Løft finger uten flytting — skal fortsatt være i redigeringsmodus og ikke registrere
    dispatchTouch(window, 'touchend', 30, 30);
    firstPill.click();

    expect(commitFn).not.toHaveBeenCalled();
    expect(container.dataset.reordering).toBe('true');
  });

  it('støtter langt trykk og dra på deaktiverte knapper via koordinat-treff', () => {
    const vibrateMock = vi.fn();
    Object.defineProperty(navigator, 'vibrate', { value: vibrateMock, configurable: true });

    const { container, select } = lagPilleContainer();
    select.disabled = true;
    renderActivityPills({ activityPillsEl: container, activitySelect: select }, vi.fn());
    mockPillRects(container, [100, 100, 100]);

    const pills = container.querySelectorAll('.activity-pill');
    expect(pills[0].disabled).toBe(true);

    // Når knappen har pointer-events: none, treffer trykket selve containeren
    dispatchTouch(container, 'touchstart', 30, 30);
    vi.advanceTimersByTime(LANG_TRYKK_MS);

    expect(vibrateMock).toHaveBeenCalledTimes(1);
    expect(container.dataset.reordering).toBe('true');
    expect(pills[0].classList.contains('is-reordering-drag')).toBe(true);

    // Dra første knapp forbi andre og tredje knapp (midtpunkt ~160 og ~270)
    dispatchTouch(container, 'touchmove', 175, 30);
    mockPillRects(container, [100, 100, 100]);
    dispatchTouch(container, 'touchmove', 280, 30);
    dispatchTouch(window, 'touchend', 280, 30);

    const nyRekkefolge = loadActivityPills();
    expect(nyRekkefolge.map((p) => p.label)).toEqual(['Rastende', 'Overflygende', 'Stasjonær']);
    expect(nyRekkefolge[2].short).toBe('Stasj');
  });

  it('lar brukeren dra flere knapper etter hverandre uten å vente på nytt langt trykk, og lagrer på nynorsk også', () => {
    localStorage.setItem('app_language_v1', 'nn');
    const { container, select } = lagPilleContainer();
    renderActivityPills({ activityPillsEl: container, activitySelect: select }, vi.fn());
    mockPillRects(container, [100, 100, 100]);

    // Inn i redigeringsmodus via mus (langt trykk på siste knapp)
    const pillsBefore = Array.from(container.querySelectorAll('.activity-pill'));
    dispatchMouse(pillsBefore[2], 'mousedown', 250, 30);
    vi.advanceTimersByTime(LANG_TRYKK_MS);
    dispatchMouse(window, 'mouseup', 250, 30);
    expect(container.dataset.reordering).toBe('true');

    // Dra siste knapp til første plass uten å vente på langt trykk
    mockPillRects(container, [100, 100, 100]);
    dispatchMouse(pillsBefore[2], 'mousedown', 250, 30);
    dispatchMouse(window, 'mousemove', 20, 30);
    dispatchMouse(window, 'mouseup', 20, 30);

    const lagra = loadActivityPills();
    // Kanonisk bokmålslabel skal alltid tas vare på i lagringen
    expect(lagra.map((p) => p.label)).toEqual(['Overflygende', 'Stasjonær', 'Rastende']);
    expect(lagra[1].short).toBe('Stasj');
  });

  it('holder knappene opplåst ved trykk inni feltet, men låser ved trykk utenfor feltet', () => {
    const { container, select } = lagPilleContainer();
    const commitFn = vi.fn();
    renderActivityPills({ activityPillsEl: container, activitySelect: select }, commitFn);
    mockPillRects(container, [100, 100, 100]);

    const firstPill = container.querySelector('.activity-pill');
    dispatchTouch(firstPill, 'touchstart', 30, 30);
    vi.advanceTimersByTime(LANG_TRYKK_MS);
    dispatchTouch(window, 'touchend', 30, 30);
    expect(container.dataset.reordering).toBe('true');

    // Trykk i mellomrom inni #activity-pills -> fortsetter redigering
    dispatchTouch(container, 'touchstart', 105, 30);
    dispatchTouch(window, 'touchend', 105, 30);
    expect(container.dataset.reordering).toBe('true');

    // Trykk utenfor feltet -> låser knappene
    const outside = document.createElement('div');
    outside.textContent = 'Utenfor';
    document.body.appendChild(outside);

    vi.advanceTimersByTime(300);
    dispatchTouch(outside, 'touchstart', 10, 200);
    dispatchTouch(window, 'touchend', 10, 200);

    expect(container.dataset.reordering).toBe('false');
    expect(container.classList.contains('is-reordering')).toBe(false);

    // Etter låsing fungerer vanlig klikk for registrering igjen
    vi.advanceTimersByTime(100);
    firstPill.click();
    expect(commitFn).toHaveBeenCalledTimes(1);
  });

  it('støtter piltaster for flytting og Escape for å låse', () => {
    const onSave = vi.fn();
    const onOrderChanged = vi.fn();
    const { container, select } = lagPilleContainer();
    renderActivityPills({ activityPillsEl: container, activitySelect: select }, vi.fn());
    initPillSortering(container, { onSave, onOrderChanged });
    mockPillRects(container, [100, 100, 100]);

    const pills = Array.from(container.querySelectorAll('.activity-pill'));
    dispatchMouse(pills[0], 'mousedown', 30, 30);
    vi.advanceTimersByTime(LANG_TRYKK_MS);
    dispatchMouse(window, 'mouseup', 30, 30);

    pills[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].map((p) => p.label)).toEqual(['Rastende', 'Stasjonær', 'Overflygende']);

    pills[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(container.dataset.reordering).toBe('false');
  });

  it('viser en flytende kopi som følger pekeren og animerer naboknappene mykt ved flytting', () => {
    const animateMock = vi.fn(() => ({ cancel: vi.fn(), onfinish: null }));
    HTMLElement.prototype.animate = animateMock;

    const { container, select } = lagPilleContainer();
    renderActivityPills({ activityPillsEl: container, activitySelect: select }, vi.fn());
    mockPillRects(container, [100, 100, 100]);

    const pills = Array.from(container.querySelectorAll('.activity-pill'));
    dispatchTouch(pills[0], 'touchstart', 40, 30);
    vi.advanceTimersByTime(LANG_TRYKK_MS);

    const klon = document.body.querySelector('.activity-pill-floating');
    expect(klon).not.toBeNull();
    expect(klon.textContent).toBe('Stasj');
    expect(klon.style.left).toBe('0px');

    // Flytt fingeren 170 px til høyre — kopien skal følge fingeren og naboen skal gli mykt
    dispatchTouch(pills[0], 'touchmove', 210, 38);
    expect(klon.style.left).toBe('170px');
    expect(klon.style.top).toBe('18px');
    expect(animateMock).toHaveBeenCalled();

    // Slipp fingeren — den flytende kopien fjernes
    dispatchTouch(window, 'touchend', 210, 38);
    expect(document.body.querySelector('.activity-pill-floating')).toBeNull();
    delete HTMLElement.prototype.animate;
  });
});
