import { test, expect } from '@playwright/test';

const FLIS = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

test('Satellitt henter fliser fra Esri og krediterer dem', async ({ page }) => {
  const esri: string[] = [];
  await page.route(/tile\.openstreetmap\.org|cache\.kartverket\.no/, (r) => r.fulfill({ contentType: 'image/png', body: FLIS }));
  await page.route('https://server.arcgisonline.com/**', (r) => {
    esri.push(r.request().url());
    return r.fulfill({ contentType: 'image/png', body: FLIS, headers: { 'Access-Control-Allow-Origin': '*' } });
  });
  await page.addInitScript(() => localStorage.setItem('network_mode_v1', 'online'));
  await page.goto('/map.html');
  await expect(page.locator('.leaflet-tile-loaded').first()).toBeVisible({ timeout: 15000 });
  expect(esri).toHaveLength(0);

  // Velgeren er sammenfoldet; radioknappen velges direkte.
  await page.locator('.leaflet-control-layers-base label', { hasText: 'Satellitt' }).locator('input')
    .evaluate((el: HTMLInputElement) => el.click());
  await expect(page.locator('.leaflet-control-attribution')).toContainText('Esri');
  await expect(page.locator('#map-corner-attribution')).toBeHidden();
  // Krediteringen er lang; målestokken skal ligge over den, også på smal skjerm.
  const maal = await page.locator('.leaflet-control-scale').boundingBox();
  const kreditering = await page.locator('.leaflet-control-attribution').boundingBox();
  expect(maal!.y + maal!.height).toBeLessThanOrEqual(kreditering!.y);
  await expect.poll(() => esri.length).toBeGreaterThan(0);
  expect(esri[0]).toMatch(/World_Imagery\/MapServer\/tile\/15\/\d+\/\d+$/);

  // Bakover til Kartverket: krediteringen i hjørnet skal være på plass.
  await page.locator('.leaflet-control-layers-base label', { hasText: 'Kartverket Topo' }).locator('input')
    .evaluate((el: HTMLInputElement) => el.click());
  await expect(page.locator('#map-corner-attribution')).toBeVisible();
});
