import { test, expect } from '../fixtures';

test('engelsk språkvalg overlever navigasjon og endrer ikke AO-verdiene', async ({ page }) => {
  await page.route('https://**/*', (route) => route.abort());
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/ao-login') {
      await route.fulfill({ json: { success: true, loginToken: 'test', authCookie: 'test', userId: 1 } });
    } else if (path === '/api/ao-import-stream') {
      await route.fulfill({
        contentType: 'text/event-stream',
        body: 'data: {"phase":"done","success":true,"count":1}\n\n',
      });
    } else {
      await route.fulfill({ json: {} });
    }
  });
  await page.addInitScript(() => {
    localStorage.setItem('selectedLocation', 'Herdla');
    localStorage.setItem('selectedLocationId', '1');
    localStorage.setItem('ao_username', 'test');
    localStorage.setItem('ao_password', 'test');
  });

  await page.goto('/settings.html');
  await page.getByRole('radio', { name: 'English', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();

  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByText('② Add observation', { exact: true })).toBeVisible();
  await page.locator('#search').fill('great tit');
  await page.locator('#results .result-item').filter({ hasText: /^Great Tit/ }).first().click();
  await page.locator('#count').fill('3');
  await page.locator('#gender').selectOption({ label: 'Male' });
  await page.getByRole('button', { name: 'Add observation with activity: Resting' }).click();
  await expect(page.locator('#registered-toast')).toContainText('Resting');
  await expect(page.locator('#obs-list')).toContainText('Great Tit');

  await page.getByRole('button', { name: 'Edit observation', exact: true }).click();
  await page.locator('#em-activity').selectOption({ label: 'Foraging' });
  await page.locator('#em-save-btn').click();
  await expect(page.locator('#obs-list')).toContainText('Foraging');

  const send = page.waitForRequest('**/api/ao-import-stream');
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Publish to AO' }).click();
  const request = await send;
  expect(request.postDataJSON().observations).toMatchObject([{
    activity: 'Næringssøkende',
    count: 3,
    gender: 'Hann',
    species: { taxonName: 'kjøttmeis' },
  }]);
  await expect(page.locator('#ao-direct-status')).toContainText('Published to AO: 1 observation.');

  await page.goto('/help.html#tidligere-sendt');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('heading', { name: 'Submitted observations' })).toBeVisible();
  await expect(page.locator('#tidligere-sendt')).toHaveAttribute('open', '');
});
