import { test, expect } from '../fixtures';
import type { Page } from '@playwright/test';

/** Dra et funn fra ett besøk til et annet i ③. Reglene står i tests/unit/flytt-funn.test.js. */

const BASE = process.env.BASE_URL || 'http://localhost:3000';

function obs(taxonName: string, sted: string, extra: Record<string, unknown> = {}) {
  return {
    species: { taxonName, taxonId: 58482, taxonGroupId: 8 },
    count: 2, placeName: sted, placeId: null, position: null, activity: 'Stasjonær',
    visitId: `visit:name:${sted.toLowerCase()}:1:abc`, visitLocked: false,
    timestamp: '2026-08-26T09:00:00', age: '', gender: '', coObservers: [], ...extra,
  };
}

async function seed(page: Page, observations: object[]) {
  await page.goto(BASE);
  await page.evaluate((o) => {
    localStorage.clear();
    localStorage.setItem('fugleobservasjoner_v1', JSON.stringify({ version: 1, observations: o }));
  }, observations);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('.obs-species').first()).toBeVisible();
}

const stedFor = (page: Page, art: string) => page.evaluate((a) => (
  JSON.parse(localStorage.getItem('fugleobservasjoner_v1') || '{}').observations
    .find((o: any) => o.species.taxonName === a).placeName), art);

const rad = (page: Page, art: string) => page.locator('.obs-species', { hasText: art });

async function midt(page: Page, sel: ReturnType<Page['locator']>) {
  const b = (await sel.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** Lista midt på skjermen, utenfor sonen der et drag ruller siden. */
const midtstill = (page: Page) => page.locator('.obs-table').evaluate((el) => el.scrollIntoView({ block: 'center' }));

/** Berøring som pekerhendelser; `hold` er tiden fingeren ligger stille først. */
async function dragMedFinger(page: Page, fra: any, til: any, hold: number) {
  const send = (type: string, p: any) => page.evaluate(({ type, p }) => {
    (document.elementFromPoint(p.x, p.y) || document.body).dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: p.x, clientY: p.y,
    }));
  }, { type, p });
  await send('pointerdown', fra);
  await page.waitForTimeout(hold);
  await send('pointermove', til);
  await send('pointerup', til);
}

test.describe('Dra funn mellom grupper', () => {
  test.beforeEach(async ({ page }) => {
    await seed(page, [obs('Blåmeis', 'Plass A'), obs('Kjøttmeis', 'Plass A'), obs('Gråtrost', 'Plass B')]);
    await page.locator('.obs-table').scrollIntoViewIfNeeded();
  });

  test('mus: funnet flyttes, og Angre setter det tilbake', async ({ page }) => {
    await midtstill(page);
    const fra = await midt(page, rad(page, 'Blåmeis'));
    const til = await midt(page, page.locator('.obs-group-name', { hasText: 'Plass B' }));
    await page.mouse.move(fra.x, fra.y);
    await page.mouse.down();
    await page.mouse.move(til.x, til.y, { steps: 5 });
    // Hele raden følger pekeren, synlig og der den ble grepet
    const brikke = page.locator('.flytt-brikke');
    await expect(brikke.locator('.obs-species')).toHaveText('Blåmeis');
    await expect(brikke).toContainText('Stasjonær');
    const b = (await brikke.boundingBox())!;
    expect(til.y).toBeGreaterThan(b.y);
    expect(til.y).toBeLessThan(b.y + b.height);
    await page.mouse.up();

    await expect(page.locator('#registered-toast')).toContainText('Blåmeis flyttet til Plass B');
    expect(await stedFor(page, 'Blåmeis')).toBe('Plass B');
    expect(await stedFor(page, 'Kjøttmeis')).toBe('Plass A');
    await expect(page.locator('.flytt-brikke')).toHaveCount(0);

    await page.locator('#registered-toast button').click();
    expect(await stedFor(page, 'Blåmeis')).toBe('Plass A');
  });

  test('finger: hold inne og dra flytter, rask sveip gjør ingenting', async ({ page }) => {
    await midtstill(page);
    const fra = await midt(page, rad(page, 'Blåmeis'));
    const til = await midt(page, rad(page, 'Gråtrost'));
    await dragMedFinger(page, fra, til, 0);
    expect(await stedFor(page, 'Blåmeis')).toBe('Plass A');
    await dragMedFinger(page, fra, til, 500);
    expect(await stedFor(page, 'Blåmeis')).toBe('Plass B');
  });

  test('ekte berøring: siden ruller ikke mens funnet dras', async ({ page, browserName, hasTouch }) => {
    test.skip(browserName !== 'chromium' || !hasTouch, 'krever CDP-berøring');
    await midtstill(page);
    const fra = await midt(page, rad(page, 'Blåmeis'));
    const til = await midt(page, rad(page, 'Gråtrost'));
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: any, p?: any) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
    await touch('touchStart', fra);
    await page.waitForTimeout(500);
    for (let i = 1; i <= 8; i++) {
      await touch('touchMove', { x: fra.x + (til.x - fra.x) * i / 8, y: fra.y + (til.y - fra.y) * i / 8 });
    }
    // Raden ligger over fingeren, så arten ikke dekkes av den
    const art = page.locator('.flytt-brikke .obs-species');
    await expect(art).toBeInViewport();
    const b = (await art.boundingBox())!;
    expect(b.y + b.height).toBeLessThan(til.y);
    if (process.env.BILDE) await page.screenshot({ path: `${process.env.BILDE}-${test.info().project.name}.png` });
    await touch('touchEnd');
    expect(await stedFor(page, 'Blåmeis')).toBe('Plass B');
  });
});

test('valgt plass uten gruppe får et slippfelt øverst', async ({ page }) => {
  await seed(page, [obs('Blåmeis', 'Plass A'), obs('Kjøttmeis', 'Plass A')]);
  await page.evaluate(() => {
    const el = document.getElementById('place') as HTMLInputElement;
    el.value = 'Plass C';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await rad(page, 'Kjøttmeis').scrollIntoViewIfNeeded();
  const fra = await midt(page, rad(page, 'Blåmeis'));
  await page.mouse.move(fra.x, fra.y);
  await page.mouse.down();
  await page.mouse.move(fra.x + 20, fra.y + 5, { steps: 3 });
  const sone = page.locator('.flytt-ny-gruppe');
  await expect(sone).toContainText('Plass C');
  const til = await midt(page, sone);
  await page.mouse.move(til.x, til.y, { steps: 5 });
  await page.mouse.up();
  expect(await stedFor(page, 'Blåmeis')).toBe('Plass C');
  await expect(page.locator('.obs-group-name')).toHaveCount(2);
});
