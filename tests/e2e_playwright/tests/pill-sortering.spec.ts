import { test, expect } from '../fixtures';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', (route) => route.fulfill({ json: {} }));
  await page.route('https://**/*', (route) => route.abort());
  await page.addInitScript(() => {
    window.__vibrasjoner = [];
    Object.defineProperty(navigator, 'vibrate', {
      configurable: true,
      value: (ms) => {
        window.__vibrasjoner.push(ms);
        return true;
      },
    });
    localStorage.setItem('selectedLocation', 'Herdla');
    localStorage.setItem('selectedLocationId', '1');
  });
});

test('langt trykk på hurtigknapp starter ristemodus med vibrasjon, omsortering og låsing ved trykk utenfor', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('#activity-pills .activity-pill');

  // Velg art slik at knappene er aktive og vi kan verifisere at vanlig registrering
  // sperres i ristemodus og gjenopprettes etter låsing.
  await page.locator('#search').fill('kjøttmeis');
  await page.locator('#results .result-item').filter({ hasText: /^kjøttmeis/i }).first().click();

  const pills = page.locator('#activity-pills .activity-pill');
  await expect(pills).toHaveCount(4);

  const forsteBoks = await pills.nth(0).boundingBox();
  const tredjeBoks = await pills.nth(2).boundingBox();
  expect(forsteBoks).not.toBeNull();
  expect(tredjeBoks).not.toBeNull();

  // Langt trykk på første knapp (>= 450 ms)
  const startX = forsteBoks!.x + forsteBoks!.width / 2;
  const startY = forsteBoks!.y + forsteBoks!.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.waitForTimeout(550);

  await expect(page.locator('#activity-pills')).toHaveClass(/is-reordering/);
  await expect(page.locator('.activity-pill-floating')).toBeVisible();
  const vibrasjoner = await page.evaluate(() => (window as any).__vibrasjoner);
  expect(vibrasjoner.length).toBe(1);

  const klonStart = await page.locator('.activity-pill-floating').boundingBox();

  // Dra første knapp forbi tredje knapp og slipp
  const maalX = tredjeBoks!.x + tredjeBoks!.width - 5;
  await page.mouse.move(maalX, startY, { steps: 10 });

  const klonUnderDra = await page.locator('.activity-pill-floating').boundingBox();
  expect(klonUnderDra!.x).toBeGreaterThan(klonStart!.x + 50);

  await page.mouse.up();
  await expect(page.locator('.activity-pill-floating')).toHaveCount(0);

  // Knappene forblir i redigeringsmodus etter dra
  await expect(page.locator('#activity-pills')).toHaveClass(/is-reordering/);

  const nyTekst = await pills.allTextContents();
  expect(nyTekst[0]).toBe('Rastende');
  expect(nyTekst[2]).toBe('Stasjonær');

  // Trykk på en knapp i redigeringsmodus skal ikke registrere funn (force: knappene rister)
  await pills.nth(0).click({ force: true });
  const antallFunnFor = await page.evaluate(
    () => JSON.parse(localStorage.getItem('fugleobservasjoner_v1') || '{"observations":[]}').observations.length,
  );
  expect(antallFunnFor).toBe(0);

  // Trykk utenfor feltet låser hurtigknappene
  await page.locator('.section-observasjon legend').click();
  await expect(page.locator('#activity-pills')).not.toHaveClass(/is-reordering/);

  // Nå fungerer ett trykk for å registrere igjen, og rekkefølgen overlever reload
  await pills.nth(0).click();
  await expect(page.locator('#registered-toast')).toContainText('kjøttmeis · Rastende lagt til');

  await page.reload();
  await page.waitForSelector('#activity-pills .activity-pill');
  const etterReload = await page.locator('#activity-pills .activity-pill').allTextContents();
  expect(etterReload[0]).toBe('Rastende');
  expect(etterReload[2]).toBe('Stasjonær');
});
