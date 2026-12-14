import { test, expect } from '../fixtures';

/**
 * AO2/AO3-modus på profilsiden (docs/ao2-ao3-modus.md).
 *
 * Et bytte skal logge ut av tjenesten man forlater (passord, tokens og cacher
 * fjernes, brukernavnet beholdes), og innloggingen i AO3-modus skal sende
 * `mode: 'ao3'` — aldri AO2-reserveflagget `allowAo3`. Ingen ekte AO-kall:
 * alle /api/-kall besvares lokalt av routes.
 */

const SESJON = {
  ao_username: 'test@example.org',
  ao_password: 'hemmelig',
  ao_tokens: JSON.stringify({ loginToken: 'lt', authCookie: 'ac', userId: '42' }),
  ao_private_sites: JSON.stringify({ ts: Date.now(), sites: [{ id: 1, name: 'Gammel' }] }),
  ao_messages_cache_v1: JSON.stringify({ username: 'test@example.org', ts: Date.now(), data: {} }),
};

async function seed(page, verdier: Record<string, string>) {
  // Bare første lasting: ellers ville en reload skrevet sesjonen tilbake og skjult feil.
  await page.addInitScript((v) => {
    if (sessionStorage.getItem('__seedet')) return;
    sessionStorage.setItem('__seedet', '1');
    for (const [k, verdi] of Object.entries(v)) localStorage.setItem(k, verdi as string);
  }, verdier);
}

const ls = (page, k: string) => page.evaluate((n) => localStorage.getItem(n), k);

test.beforeEach(async ({ context }) => {
  await context.route('**/api/**', route => route.fulfill({ json: { sites: [], count: 0 } }));
});

test('AO 2 er valgt som standard', async ({ page }) => {
  await page.goto('/profil.html');
  await expect(page.locator('input[name="ao-modus"][value="ao2"]')).toBeChecked();
  await expect(page.locator('input[name="ao-modus"][value="ao3"]')).not.toBeChecked();
  await expect(page.locator('#ao-reserve-hint')).toBeVisible();
  await expect(page.locator('#ao-modus-bytte')).toBeHidden();
});

test('bytte til AO 3 logger ut, beholder brukernavnet og overlever reload', async ({ page }) => {
  await seed(page, SESJON);
  await page.goto('/profil.html');
  await expect(page.locator('#ao-password')).not.toHaveValue('');

  await page.locator('input[name="ao-modus"][value="ao3"]').check();

  await expect(page.locator('#ao-modus-bytte')).toBeVisible();
  await expect(page.locator('#ao-password')).toHaveValue('');
  await expect(page.locator('#ao-username')).toHaveValue('test@example.org');
  await expect(page.locator('#ao-username-label')).toHaveText('E-post');
  await expect(page.locator('#ao-reserve-hint')).toBeHidden();
  expect(await ls(page, 'aoModus_v1')).toBe('ao3');
  expect(await ls(page, 'ao_username')).toBe('test@example.org');
  for (const k of ['ao_password', 'ao_tokens', 'ao_private_sites', 'ao_messages_cache_v1']) {
    expect(await ls(page, k), k).toBeNull();
  }

  await page.reload();
  await expect(page.locator('input[name="ao-modus"][value="ao3"]')).toBeChecked();
  await expect(page.locator('#ao-modus-bytte')).toBeHidden();

  // Tilbake til AO 2: nøkkelen fjernes (fravær = standard).
  await page.locator('input[name="ao-modus"][value="ao2"]').check();
  expect(await ls(page, 'aoModus_v1')).toBeNull();
  await expect(page.locator('#ao-reserve-hint')).toBeVisible();
});

test('AO 3 avviser brukernavn uten @ før noe sendes', async ({ page }) => {
  await seed(page, { aoModus_v1: 'ao3' });
  const kall: string[] = [];
  page.on('request', r => { if (r.url().includes('/api/ao-login')) kall.push(r.url()); });
  await page.goto('/profil.html');

  await page.locator('#ao-username').fill('testalias');
  await page.locator('#ao-password').fill('hemmelig');
  await page.locator('#test-ao-login').click();

  await expect(page.locator('#ao-login-status')).toContainText('krever e-postadressen');
  expect(kall).toHaveLength(0);
});

test('AO 3-innlogging sender mode:ao3 og lagrer ingen AO2-tokens', async ({ page }) => {
  await seed(page, { aoModus_v1: 'ao3' });
  let body: any = null;
  await page.route('**/api/ao-login', async route => {
    body = route.request().postDataJSON();
    await route.fulfill({ json: { success: true, via: 'ao3', sites: [{ id: 7, name: 'Hjemme', lat: 60, lon: 10 }] } });
  });
  await page.goto('/profil.html');

  await page.locator('#ao-username').fill('test@example.org');
  await page.locator('#ao-password').fill('hemmelig');
  await page.locator('#test-ao-login').click();

  await expect(page.locator('#ao-login-status')).toContainText('Innlogget på AO 3');
  expect(body).toMatchObject({ username: 'test@example.org', mode: 'ao3', includePrivateSites: true });
  expect(body).not.toHaveProperty('allowAo3');
  expect(await ls(page, 'ao_tokens')).toBeNull();
  expect(JSON.parse((await ls(page, 'ao_private_sites')) || '{}').sites?.[0]).toMatchObject({ id: 7 });
});

test('avvist AO 3-innlogging gir AO3-melding, ikke AO2-reservetekst', async ({ page }) => {
  await seed(page, { aoModus_v1: 'ao3' });
  await page.route('**/api/ao-login', route => route.fulfill({
    status: 401, json: { code: 'ao3_login_failed', error: 'AO 3 godtok ikke innloggingen.' } }));
  await page.goto('/profil.html');

  await page.locator('#ao-username').fill('test@example.org');
  await page.locator('#ao-password').fill('feil');
  await page.locator('#test-ao-login').click();

  await expect(page.locator('#ao-login-status')).toContainText('AO 3 godtok ikke innloggingen');
  expect(await ls(page, 'ao_tokens')).toBeNull();
});

test('kontomerket på forsiden viser AO3 i AO3-modus', async ({ page }) => {
  await seed(page, { aoModus_v1: 'ao3', ao_username: 'test@example.org', ao_password: 'hemmelig' });
  await page.goto('/');
  await expect(page.locator('#ao-status-dot')).toHaveText('TE · AO3');
});
