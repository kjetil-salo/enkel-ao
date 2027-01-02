import { test, expect } from '../fixtures';

const BASE = process.env.BASE_URL || 'http://localhost:3000';

/** Siktet i lokasjonslinja: velg nærmeste lokalitet og vis kort hvilken det ble. */
test('siktet velger nærmeste lokalitet og viser navnet', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 60.393, longitude: 5.323 });
  await page.route('**/api/ao-sites*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ sites: [
      { id: 2, name: 'Langt unna', lat: 60.398, lon: 5.323 },
      { id: 1, name: 'Rett ved', lat: 60.3931, lon: 5.323 },
    ] }),
  }));
  await page.addInitScript(() => {
    localStorage.setItem('fugleobservasjoner_v1', JSON.stringify({ version: 1, observations: [{
      species: { taxonName: 'Polarsnipe', taxonId: 58482, taxonGroupId: 8 }, count: 2,
      placeName: 'Et ganske langt lokalitetsnavn', placeId: null, position: null, activity: 'Stasjonær',
      visitId: 'visit:a', visitLocked: false, timestamp: '2026-08-26T09:00:00', age: '', gender: '', coObservers: [],
    }] }));
  });
  await page.goto(BASE);
  const splash = page.locator('.news-splash-button');
  await page.waitForTimeout(600);
  if (await splash.count()) await splash.click();
  await page.locator('.obs-group-place-btn').first().click();
  await expect(page.locator('#loc-pinned-name')).toHaveText('Et ganske langt lokalitetsnavn');

  const knapp = page.locator('#loc-pinned-naermeste-btn');
  await expect(knapp).toBeInViewport({ ratio: 1 });
  await page.locator('#loc-pinned').screenshot({ path: test.info().outputPath('linje.png') });
  await knapp.click();

  await expect(page.locator('#loc-pinned-name')).toHaveText('Rett ved');
  await expect(page.locator('#registered-toast')).toContainText('Rett ved');
  await expect(knapp).toBeEnabled();
});

/** Uten valgt lokasjon er linja skjult, og da må siktet ligge i den åpne boksen. */
for (const etterreg of [false, true]) {
  test(`siktet er tilgjengelig før lokasjon er valgt (${etterreg ? 'etterregistrering' : 'felt'})`, async ({ page, context }) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 60.393, longitude: 5.323 });
    await page.route('**/api/ao-sites*', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ sites: [{ id: 1, name: 'Rett ved', lat: 60.3931, lon: 5.323 }] }),
    }));
    await page.addInitScript((paa) => {
      if (paa) localStorage.setItem('afterRegistrationMode', '1');
    }, etterreg);
    await page.goto(BASE);
    const splash = page.locator('.news-splash-button');
    await page.waitForTimeout(600);
    if (await splash.count()) await splash.click();

    await expect(page.locator('#loc-pinned')).toBeHidden();
    // Innlogget med posisjon vises også ➕. Raden må ha plass til alle.
    await page.evaluate(() => { document.getElementById('create-site-btn')!.style.display = ''; });
    const knapp = page.locator('#loc-naermeste-btn');
    await expect(knapp).toBeInViewport({ ratio: 1 });
    await expect(page.locator('#create-site-btn')).toBeInViewport({ ratio: 1 });
    const overflyt = await page.locator('#gps-controls-row').evaluate((el) => el.scrollWidth - el.clientWidth);
    await page.locator('.section-lokasjon').screenshot({ path: test.info().outputPath('boks.png') });
    expect(overflyt).toBeLessThanOrEqual(0);
    await knapp.click();

    await expect(page.locator('#loc-pinned-name')).toHaveText('Rett ved');
    await expect(page.locator('#loc-pinned-naermeste-btn')).toBeEnabled();
  });
}
