import { test, expect } from '@playwright/test';
import { CURRENT_NEWS_SPLASH, STORAGE_KEY } from '../../../public/js/news-splash.js';

for (const modus of ['Felt', 'Etterregistrering']) {
  test(`bred visning i ${modus} viser publisering ved siden av en lang liste`, async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.route('**/api/**', route => route.fulfill({ json: {} }));
    await page.addInitScript(({ newsKey, newsId, etterregistrering }) => {
      localStorage.setItem(newsKey, newsId);
      localStorage.setItem('enkelAoHintRead', 'start-with-location-v1');
      localStorage.setItem('afterRegistrationMode', etterregistrering ? '1' : '0');
      localStorage.setItem('ao_username', 'Testbruker');
      localStorage.setItem('ao_password', 'lokal-testverdi');
      localStorage.setItem('selectedLocation', 'Herdla');
      localStorage.setItem('selectedLocationId', '1');
      const observations = Array.from({ length: 24 }, (_, index) => ({
        species: { taxonId: index + 1, taxonName: `Testart ${index + 1}` },
        count: 1,
        placeName: 'Herdla',
        activity: 'Næringssøkende',
        timestamp: new Date(2026, 9, 1, 9, index).toISOString(),
      }));
      localStorage.setItem('fugleobservasjoner_v1', JSON.stringify({ version: 1, observations }));
    }, { newsKey: STORAGE_KEY, newsId: CURRENT_NEWS_SPLASH.id, etterregistrering: modus === 'Etterregistrering' });

    await page.goto('/');
    await expect(page.locator('#obs-list-count')).toHaveText(/24/);
    const publiser = page.locator('#ao-direct-btn');
    await expect(publiser).toBeEnabled();
    await expect(publiser).toBeInViewport({ ratio: 1 });
    await expect(page.locator('.tablet-input-column .section-handlinger')).toHaveCount(1);
    await expect(page.locator('.tablet-list-column #clear-btn')).toHaveCount(1);
    if (modus === 'Etterregistrering') {
      await expect(page.locator('#datetime-fields')).toBeVisible();
    }
  });
}

test('sendeseksjonen beholder avkrysning og fokus når visningen bytter kolonne for en lang liste', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/**', route => route.fulfill({ json: {} }));
  await page.addInitScript(({ newsKey, newsId }) => {
    localStorage.setItem(newsKey, newsId);
    localStorage.setItem('enkelAoHintRead', 'start-with-location-v1');
    localStorage.setItem('ao_username', 'Testbruker');
    localStorage.setItem('ao_password', 'lokal-testverdi');
    localStorage.setItem('selectedLocation', 'Herdla');
    localStorage.setItem('selectedLocationId', '1');
    const observations = Array.from({ length: 24 }, (_, index) => ({
      species: { taxonId: index + 1, taxonName: `Testart ${index + 1}` },
      count: 1,
      placeName: 'Herdla',
      activity: 'Næringssøkende',
      timestamp: new Date(2026, 9, 1, 9, index).toISOString(),
    }));
    localStorage.setItem('fugleobservasjoner_v1', JSON.stringify({ version: 1, observations }));
  }, { newsKey: STORAGE_KEY, newsId: CURRENT_NEWS_SPLASH.id });

  await page.goto('/');
  const underLista = page.locator('.tablet-list-column .section-liste + .section-handlinger');
  await expect(underLista).toHaveCount(1);

  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(underLista).toHaveCount(0);
  const tomAutomatisk = page.locator('.tablet-input-column #ao-direct-auto-clear');
  await tomAutomatisk.check();
  await tomAutomatisk.focus();

  await page.setViewportSize({ width: 879, height: 768 });
  const etterSmalning = underLista.locator('#ao-direct-auto-clear');
  await expect(etterSmalning).toBeChecked();
  await expect(etterSmalning).toBeFocused();

  await page.setViewportSize({ width: 880, height: 768 });
  await expect(tomAutomatisk).toBeChecked();
});

test('④ Send inn blir under ③ Lista di når lista er kortere enn registreringsdelen', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/**', route => route.fulfill({ json: {} }));
  await page.addInitScript(({ newsKey, newsId }) => {
    localStorage.setItem(newsKey, newsId);
    localStorage.setItem('enkelAoHintRead', 'start-with-location-v1');
    localStorage.setItem('ao_username', 'Testbruker');
    localStorage.setItem('ao_password', 'lokal-testverdi');
    localStorage.setItem('selectedLocation', 'Herdla');
    localStorage.setItem('selectedLocationId', '1');
    localStorage.setItem('fugleobservasjoner_v1', JSON.stringify({
      version: 1,
      observations: [
        {
          species: { taxonId: 1, taxonName: 'Kjøttmeis' },
          count: 2,
          placeName: 'Herdla',
          activity: 'Stasjonær',
          timestamp: new Date(2026, 9, 1, 9, 0).toISOString(),
        },
      ],
    }));
  }, { newsKey: STORAGE_KEY, newsId: CURRENT_NEWS_SPLASH.id });

  await page.goto('/');
  await expect(page.locator('.tablet-list-column .section-liste + .section-handlinger')).toHaveCount(1);
  await expect(page.locator('.tablet-input-column .section-handlinger')).toHaveCount(0);
});

for (const viewport of [
  { navn: '13" laptop skalert (960×480)', width: 960, height: 480 },
  { navn: '13" laptop FHD 150 % (1280×555)', width: 1280, height: 555 },
  { navn: 'iPad liggende', width: 1024, height: 768 },
  { navn: 'MacBook 16:10 (1440×900)', width: 1440, height: 900 },
  { navn: 'Desktop 16:9 (1920×1080)', width: 1920, height: 1080 },
  { navn: 'Desktop stående bred (1080×1920)', width: 1080, height: 1920 },
]) {
  test(`to-kolonne utnytter full skjermbredde med minimumskrav på ${viewport.navn}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.route('**/api/**', route => route.fulfill({ json: {} }));
    await page.addInitScript(({ newsKey, newsId }) => {
      localStorage.setItem(newsKey, newsId);
      localStorage.setItem('enkelAoHintRead', 'start-with-location-v1');
      localStorage.setItem('ao_username', 'Testbruker');
      localStorage.setItem('ao_password', 'lokal-testverdi');
      localStorage.setItem('selectedLocation', 'Herdla');
      localStorage.setItem('selectedLocationId', '1');
      localStorage.setItem('activityPills_v1', JSON.stringify({
        version: 1,
        pills: [
          { label: 'Stasjonær', value: '23' },
          { label: 'Rastende', value: '22' },
          { label: 'Overflygende', value: '24' },
          { label: 'Næringssøkende', value: '25' },
          { label: 'Trekkende', value: '32' },
          { label: 'Sang/spill, ikke hekking', value: '52' },
          { label: 'Lokkelyd, øvrige lyder', value: '53' },
          { label: 'Sang/spill i hekketid og passende hekkebiotop', value: '54' },
        ],
      }));
      localStorage.setItem('fugleobservasjoner_v1', JSON.stringify({
        version: 1,
        observations: [
          {
            species: { taxonId: 1, taxonName: 'Kjøttmeis' },
            count: 2,
            placeName: 'Herdla',
            activity: 'Stasjonær',
            timestamp: new Date(2026, 9, 1, 9, 0).toISOString(),
          },
        ],
      }));
    }, { newsKey: STORAGE_KEY, newsId: CURRENT_NEWS_SPLASH.id });

    await page.goto('/');

    const shellBoks = await page.locator('.shell').boundingBox();
    const regBoks = await page.locator('.section-observasjon').boundingBox();
    const listeBoks = await page.locator('.section-liste').boundingBox();
    expect(shellBoks).not.toBeNull();
    expect(regBoks).not.toBeNull();
    expect(listeBoks).not.toBeNull();

    // Full skjermbredde uten tomme sidefelt.
    expect(shellBoks!.width).toBeGreaterThanOrEqual(viewport.width - 20);

    // Venstre kolonne oppfyller minimumskravet på 360 px (Dato og tid).
    expect(regBoks!.width).toBeGreaterThanOrEqual(360);

    // ③ Lista di oppfyller minimumskravet på 450 px og står ved siden av registrering.
    expect(listeBoks!.x).toBeGreaterThan(regBoks!.x + 350);
    expect(listeBoks!.width).toBeGreaterThanOrEqual(450);
    expect(listeBoks!.x + listeBoks!.width).toBeLessThanOrEqual(viewport.width + 1);

    // Ingen horisontal overflyt på dokumentet.
    const docScrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(docScrollWidth).toBeLessThanOrEqual(viewport.width + 1);
  });
}

for (const viewport of [
  { navn: 'iPad portrett (820×1180)', width: 820, height: 1180 },
  { navn: '13" laptop portrett (720×1150)', width: 720, height: 1150 },
  { navn: 'Smalt vindu med lav høyde (680×555)', width: 680, height: 555 },
]) {
  test(`smalvisning under 880 px på ${viewport.navn} stabler i én kolonne i full bredde`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.route('**/api/**', route => route.fulfill({ json: {} }));
    await page.addInitScript(({ newsKey, newsId }) => {
      localStorage.setItem(newsKey, newsId);
      localStorage.setItem('enkelAoHintRead', 'start-with-location-v1');
      localStorage.setItem('ao_username', 'Testbruker');
      localStorage.setItem('ao_password', 'lokal-testverdi');
      localStorage.setItem('selectedLocation', 'Herdla');
      localStorage.setItem('selectedLocationId', '1');
      localStorage.setItem('fugleobservasjoner_v1', JSON.stringify({
        version: 1,
        observations: [
          {
            species: { taxonId: 1, taxonName: 'Kjøttmeis' },
            count: 2,
            placeName: 'Herdla',
            activity: 'Stasjonær',
            timestamp: new Date(2026, 9, 1, 9, 0).toISOString(),
          },
        ],
      }));
    }, { newsKey: STORAGE_KEY, newsId: CURRENT_NEWS_SPLASH.id });

    await page.goto('/');

    const shellBoks = await page.locator('.shell').boundingBox();
    const regBoks = await page.locator('.section-observasjon').boundingBox();
    const listeBoks = await page.locator('.section-liste').boundingBox();
    const sendInnBoks = await page.locator('.section-handlinger').boundingBox();
    expect(shellBoks).not.toBeNull();
    expect(regBoks).not.toBeNull();
    expect(listeBoks).not.toBeNull();
    expect(sendInnBoks).not.toBeNull();

    expect(shellBoks!.width).toBeGreaterThanOrEqual(viewport.width - 20);
    expect(listeBoks!.y).toBeGreaterThan(regBoks!.y);
    expect(sendInnBoks!.y).toBeGreaterThan(listeBoks!.y);
    expect(listeBoks!.x + listeBoks!.width).toBeLessThanOrEqual(viewport.width + 1);
    expect(sendInnBoks!.x + sendInnBoks!.width).toBeLessThanOrEqual(viewport.width + 1);

    const docScrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(docScrollWidth).toBeLessThanOrEqual(viewport.width + 1);
  });
}

