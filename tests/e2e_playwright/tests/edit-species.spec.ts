import { test, expect } from '../fixtures';
import type { Page } from '@playwright/test';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const STORAGE_KEY = 'fugleobservasjoner_v1';

function obs(extra: Record<string, unknown> = {}) {
  return {
    species: {
      id: 5968,
      taxonId: 5968,
      taxonName: 'Blåmeis',
      scientificName: 'Cyanistes caeruleus',
      taxonGroupId: 8,
    },
    count: 2,
    placeName: 'Teststed',
    placeId: null,
    position: null,
    activity: 'Stasjonær',
    timestamp: '2026-07-26T15:00:00',
    age: '',
    gender: '',
    coObservers: [],
    ...extra,
  };
}

async function seed(page: Page, observations: object[]) {
  await page.evaluate(
    ({ key, o }) => {
      localStorage.setItem(key, JSON.stringify({ version: 1, observations: o }));
    },
    { key: STORAGE_KEY, o: observations },
  );
}

test.describe('Rediger funn: strengt artsvalg fra artsliste', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      if (navigator.serviceWorker) {
        navigator.serviceWorker.register = async () => {
          throw new Error('Service worker avskrudd i test');
        };
      }
    });
    await page.route('**/api/**', async (route) => {
      await route.fulfill({ json: [] });
    });
  });

  test('blokkerer lagring av fri tekst og krever valg fra artsliste etter Bytt art', async ({ page }) => {
    await page.goto(BASE);
    await seed(page, [obs()]);
    await page.goto(BASE);

    await page.locator('.edit-obs-btn').first().click();
    await expect(page.locator('#observation-edit-modal')).toBeVisible();
    await expect(page.locator('#em-species-selected-row')).toBeVisible();
    await expect(page.locator('#em-species-display')).toHaveText('Blåmeis');
    await expect(page.locator('#em-species-change-btn')).toBeVisible();
    await expect(page.locator('#em-species-search-wrap')).toBeHidden();

    await page.locator('#em-species-change-btn').click();
    await expect(page.locator('#em-species-selected-row')).toBeHidden();
    await expect(page.locator('#em-species-search-wrap')).toBeVisible();

    await page.locator('#em-species').fill('Fritekstfugl');
    await page.locator('#em-form button[type="submit"]').click();

    await expect(page.locator('#observation-edit-modal')).toBeVisible();
    await expect(page.locator('#em-species-error')).toBeVisible();
    await expect(page.locator('#em-species-error')).toContainText('trefflisten');

    const rawBefore = await page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY);
    expect(JSON.parse(rawBefore as string).observations[0].species.taxonName).toBe('Blåmeis');

    await page.locator('#em-species').fill('kjøtt');
    const results = page.locator('#em-species-results .result-item');
    await expect(results.first()).toBeVisible();
    await expect(results.first()).toContainText(/kjøttmeis/i);
    await results.first().click();

    await expect(page.locator('#em-species-selected-row')).toBeVisible();
    await expect(page.locator('#em-species-search-wrap')).toBeHidden();
    await expect(page.locator('#em-species-display')).toContainText(/kjøttmeis/i);
    await expect(page.locator('#em-species-display')).toContainText('(var Blåmeis)');
    await expect(page.locator('#em-species-error')).toBeHidden();
    await page.locator('#em-form button[type="submit"]').click();

    await expect(page.locator('#observation-edit-modal')).toBeHidden();
    await expect(page.locator('.obs-species').first()).toContainText(/kjøttmeis/i);

    const rawAfter = await page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY);
    const savedSpecies = JSON.parse(rawAfter as string).observations[0].species;
    expect(savedSpecies.taxonName.toLowerCase()).toBe('kjøttmeis');
    expect(Number(savedSpecies.taxonId)).toBeGreaterThan(0);
    expect(savedSpecies.scientificName).toBe('Parus major');
  });

  test('støtter «Vis underarter» ved redigering av art via Bytt art', async ({ page }) => {
    await page.goto(BASE);
    await seed(page, [obs()]);
    await page.goto(BASE);

    await page.locator('.edit-obs-btn').first().click();
    await expect(page.locator('#observation-edit-modal')).toBeVisible();
    await page.locator('#em-species-change-btn').click();

    await page.locator('#em-species').fill('coburni');
    await expect(page.locator('#em-species-empty')).toBeVisible();
    await expect(page.locator('#em-species-results')).toBeHidden();

    await page.locator('#em-include-subtaxa').check();
    const firstResult = page.locator('#em-species-results .result-item').first();
    await expect(firstResult).toBeVisible();
    await expect(firstResult).toContainText(/coburni/i);
    await firstResult.click();

    await page.locator('#em-form button[type="submit"]').click();
    await expect(page.locator('#observation-edit-modal')).toBeHidden();

    const rawAfter = await page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY);
    const savedSpecies = JSON.parse(rawAfter as string).observations[0].species;
    expect(savedSpecies.taxonName).toContain('coburni');
    expect(savedSpecies.isSub).toBe(true);
  });
});

test('trykk på antall markerer tallet, så et nytt tall erstatter det', async ({ page, hasTouch }) => {
  await page.route('**/api/**', (route) => route.fulfill({ json: [] }));
  await page.goto(BASE);
  await seed(page, [obs({ count: 23 })]);
  await page.goto(BASE);

  await page.locator('.edit-obs-btn').first().click();
  const emAntall = page.locator('#em-count');
  await (hasTouch ? emAntall.tap() : emAntall.click());
  await page.keyboard.type('7');
  await expect(page.locator('#em-count')).toHaveValue('7');
  await page.locator('#em-cancel-btn').click();

  // Registreringsfeltet: tilbake til et antall man alt har skrevet
  const antall = page.locator('#count');
  await antall.evaluate((el: HTMLInputElement) => { el.disabled = false; el.value = '12'; });
  await (hasTouch ? antall.tap() : antall.click());
  await page.keyboard.type('5');
  await expect(antall).toHaveValue('5');
});
