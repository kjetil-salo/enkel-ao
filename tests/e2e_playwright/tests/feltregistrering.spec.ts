import { test, expect } from '../fixtures';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', route => route.fulfill({ json: {} }));
  await page.route('https://**/*', route => route.abort());
  await page.addInitScript(() => {
    localStorage.setItem('selectedLocation', 'Herdla');
    localStorage.setItem('selectedLocationId', '1');
  });
});

async function velgArt(page, art = 'kjøttmeis') {
  await page.locator('#search').fill(art);
  await page.locator('#results .result-item').filter({ hasText: new RegExp(`^${art}`, 'i') }).first().click();
}

async function lagretListe(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('fugleobservasjoner_v1') || '{"observations":[]}').observations);
}

test('ett trykk registrerer, og Angre gjenoppretter antall, alder og kjønn', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#age')).toBeDisabled();
  await expect(page.locator('#gender')).toBeDisabled();
  await expect(page.locator('.activity-pill').first()).toBeDisabled();
  await expect(page.locator('#registration-locked-hint')).toBeVisible();
  await expect(page.locator('#age')).toBeVisible();
  await expect(page.locator('#gender')).toBeVisible();

  await velgArt(page);
  await expect(page.locator('#age')).toBeEnabled();
  await expect(page.locator('#registration-locked-hint')).toBeHidden();
  await page.locator('#count').fill('3');
  await page.locator('#age').selectOption('Adult');
  await page.locator('#gender').selectOption('Hann');
  await page.locator('.activity-pill').filter({ hasText: 'Rastende' }).click();
  await expect(page.locator('#registered-toast')).toContainText('3 kjøttmeis · Rastende lagt til');
  expect(await lagretListe(page)).toHaveLength(1);
  await page.getByRole('button', { name: 'Angre', exact: true }).click();
  expect(await lagretListe(page)).toHaveLength(0);
  await expect(page.locator('#count')).toHaveValue('3');
  await expect(page.locator('#age')).toHaveValue('Adult');
  await expect(page.locator('#gender')).toHaveValue('Hann');
  await expect(page.locator('.activity-pill').first()).toBeEnabled();
});

test('nytt artssøk sperrer feltene igjen, og Angre overskriver ikke søket', async ({ page }) => {
  await page.goto('/'); await velgArt(page);
  await page.locator('.activity-pill').first().click();
  await page.locator('#search').fill('svart');
  await expect(page.locator('#age')).toBeDisabled();
  await expect(page.locator('.activity-pill').first()).toBeDisabled();
  await page.getByRole('button', { name: 'Angre', exact: true }).click();
  expect(await lagretListe(page)).toHaveLength(0);
  await expect(page.locator('#search')).toHaveValue('svart');
});

test('førstegangsveiledningen forklarer ett trykk og Angre', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.removeItem('enkelAoHintRead');
    localStorage.removeItem('selectedLocation');
    localStorage.removeItem('selectedLocationId');
  });
  await page.goto('/');
  const intro = page.getByRole('dialog', { name: 'Slik kommer du i gang' });
  await expect(intro).toContainText('Du trenger ikke trykke ✓ etterpå');
  await expect(intro).toContainText('Angre');
  await intro.getByRole('button', { name: 'Skjønner' }).click();
  await expect(intro).toBeHidden();
});

for (const tema of ['light', 'dark', 'clean']) {
  test(`knapper er lette å treffe uten sideoverflyt i ${tema}`, async ({ page }, testInfo) => {
    await page.addInitScript(tema => localStorage.setItem('ao_theme', tema), tema);
    await page.goto('/');
    if (testInfo.project.name === 'samsung-galaxy-s23-360') {
      await page.screenshot({ path: `/tmp/enkel-ao-laast-${tema}.png`, fullPage: true });
    }
    await velgArt(page);
    const knapp = page.locator('.activity-pill').first();
    const boks = await knapp.boundingBox();
    expect(boks!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
    if (testInfo.project.name === 'samsung-galaxy-s23-360') {
      await page.screenshot({ path: `/tmp/enkel-ao-registrering-${tema}.png`, fullPage: true });
    }
  });
}

test('Angre er tilgjengelig over feiringen av et sjeldent funn på kort skjerm', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 480 });
  await page.goto('/'); await velgArt(page);
  await page.locator('#rarity-warning-header').evaluate(el => {
    el.textContent = 'Sjelden';
    document.getElementById('rarity-warning')!.style.display = 'block';
  });
  await page.locator('.activity-pill').first().click();
  const angre = page.getByRole('button', { name: 'Angre', exact: true });
  await expect(angre).toBeVisible();
  expect(await angre.evaluate(el => {
    const r = el.getBoundingClientRect();
    return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
  })).toBe(true);
  await angre.click(); expect(await lagretListe(page)).toHaveLength(0);
});
