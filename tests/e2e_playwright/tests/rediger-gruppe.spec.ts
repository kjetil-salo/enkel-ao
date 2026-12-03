import { test, expect } from '../fixtures';
import type { Page } from '@playwright/test';

/**
 * ✏️ i gruppeoverskrifta i ③: «Rediger gruppe» endrer lokalitet, aktivitet og
 * tid for hele besøket. Testene dekker det som skjer UTENFOR selve modalen —
 * kartturen, aktiv plass og allerede sendte obser. Tidsvalideringen står i
 * time-validation.spec.ts, reglene i tests/unit/gruppe-redigering.test.js.
 */

const BASE = process.env.BASE_URL || 'http://localhost:3000';

function obs(taxonName: string, extra: Record<string, unknown> = {}) {
  return {
    species: { taxonName, taxonId: 58482, taxonGroupId: 8 },
    count: 2,
    placeName: 'Feil sted',
    placeId: null,
    position: null,
    activity: 'Stasjonær',
    visitId: 'visit:name:feil sted:1:abc',
    visitLocked: false,
    timestamp: '2026-08-26T09:00:00',
    age: '',
    gender: '',
    coObservers: [],
    ...extra,
  };
}

async function seed(page: Page, observations: object[]) {
  await page.goto(BASE);
  await page.evaluate((o) => {
    localStorage.clear();
    localStorage.setItem('fugleobservasjoner_v1', JSON.stringify({ version: 1, observations: o }));
  }, observations);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('.obs-group-edit-btn').first()).toBeVisible({ timeout: 3000 });
}

async function lagrede(page: Page): Promise<any[]> {
  return page.evaluate(() => JSON.parse(localStorage.getItem('fugleobservasjoner_v1') || '{}').observations || []);
}

test.describe('«Rediger gruppe» (✏️)', () => {
  test('kartvalget kommer tilbake til modalen, med utkastet i behold', async ({ page }) => {
    // Siste obs bestemmer aktiv plass ved innlasting — legg den på et annet sted
    await seed(page, [
      obs('Blåmeis'),
      obs('Gråtrost', { placeName: 'Annet sted', visitId: 'visit:name:annet sted:1:def' }),
    ]);
    await page.locator('.obs-group-edit-btn').first().click();
    await page.selectOption('#group-edit-activity', 'Rastende');
    await page.click('#group-edit-map-btn');
    await page.waitForURL(/map\.html/);

    // Samme vei som et trykk på en lokalitet i kartet
    await page.waitForFunction(() => typeof (window as any).selectLocation === 'function');
    await page.evaluate(() => (window as any).selectLocation('Kartsted', 555));
    await page.waitForURL((url) => !url.pathname.includes('map.html'));

    await expect(page.locator('#group-edit-modal')).toBeVisible({ timeout: 3000 });
    await expect(page.locator('#group-edit-place')).toHaveValue('Kartsted');
    await expect(page.locator('#group-edit-activity')).toHaveValue('Rastende');
    await page.click('#group-edit-save');

    const [o, annen] = await lagrede(page);
    expect(o).toMatchObject({ placeName: 'Kartsted', placeId: 555, activity: 'Rastende' });
    expect(annen.placeName).toBe('Annet sted');
    // Kartvalget gjaldt gruppa, ikke aktiv plass
    expect(await page.evaluate(() => localStorage.getItem('selectedLocation'))).toBeNull();
    await expect(page.locator('#place')).toHaveValue('Annet sted');
  });

  test('et kart forlatt uten valg kaprer ikke et senere, vanlig kartvalg', async ({ page }) => {
    await seed(page, [obs('Blåmeis')]);
    await page.click('.obs-group-edit-btn');
    await page.click('#group-edit-map-btn');
    await page.waitForURL(/map\.html/);
    await page.goto(BASE); // «← Tilbake» uten å velge noe
    await expect(page.locator('#group-edit-modal')).toHaveCount(0);

    // Et vanlig kartvalg senere skal sette aktiv plass, ikke åpne gruppa
    await page.evaluate(() => {
      localStorage.setItem('selectedLocation', 'Vanlig valg');
      localStorage.setItem('selectedLocationId', '777');
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#place')).toHaveValue('Vanlig valg');
    await expect(page.locator('#group-edit-modal')).toHaveCount(0);
    const [o] = await lagrede(page);
    expect(o.placeName).toBe('Feil sted');
  });

  test('aktiv ↩-gruppe tar med seg ny lokalitet, så neste art havner i samme besøk', async ({ page }) => {
    await seed(page, [obs('Blåmeis')]);
    await page.click('.obs-group-place-btn');
    await expect(page.locator('#loc-pinned-visit')).toBeVisible();

    await page.click('.obs-group-edit-btn');
    await page.fill('#group-edit-place', 'Riktig sted');
    await page.click('#group-edit-save');

    await expect(page.locator('#loc-pinned-name')).toHaveText('Riktig sted');
    await expect(page.locator('#loc-pinned-visit')).toBeVisible();
    await expect(page.locator('#place')).toHaveValue('Riktig sted');
  });

  test('allerede sendte obser blir stående, og resten får eget besøk', async ({ page }) => {
    await seed(page, [obs('Blåmeis', { sentTs: 1756200000000 }), obs('Kjøttmeis')]);
    await page.click('.obs-group-edit-btn');
    await expect(page.locator('#group-edit-modal')).toContainText('1 av 2 er allerede sendt');
    await page.fill('#group-edit-place', 'Riktig sted');
    await page.click('#group-edit-save');

    await expect(page.locator('#registered-toast')).toContainText('1 allerede sendt ble ikke endret');
    const lagret = await lagrede(page);
    const blameis = lagret.find((o) => o.species.taxonName === 'Blåmeis');
    const kjottmeis = lagret.find((o) => o.species.taxonName === 'Kjøttmeis');
    expect(blameis.placeName).toBe('Feil sted');
    expect(kjottmeis.placeName).toBe('Riktig sted');
    expect(kjottmeis.visitId).not.toBe(blameis.visitId);
    await expect(page.locator('.obs-group-name')).toHaveText(['Feil sted', 'Riktig sted']);
  });
});
