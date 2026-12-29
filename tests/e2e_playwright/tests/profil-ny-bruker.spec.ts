import { test, expect } from '../fixtures';

/**
 * «Ny her?» på profilsiden: nye brukere uten AO-konto skal sendes til AOs
 * registreringsside i en NY fane, slik at appen (og arbeidslista i localStorage)
 * blir stående der de var. Testen kontakter aldri artsobservasjoner.no —
 * registreringssiden fanges av en route og besvares lokalt.
 */
const NY_ADRESSE = 'https://login.artsobservasjoner.no/account/register';
const ARBEIDSLISTE_NOKKEL = 'fugleobservasjoner_v1';
const ARBEIDSLISTE = JSON.stringify([{ id: 'e2e-1', species: 'Kjøttmeis', count: '2', timestamp: Date.now() }]);

test.beforeEach(async ({ context }) => {
  await context.route('https://login.artsobservasjoner.no/**', route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Registrering (testside)</title>' }));
  await context.route('**/api/**', route => route.fulfill({ json: { sites: [], count: 0 } }));
});

test('uten innlogging vises «Ny her?», og registreringen åpner i ny fane uten å røre arbeidslista', async ({ page, context }) => {
  await page.addInitScript(([nokkel, liste]) => {
    if (!localStorage.getItem(nokkel)) localStorage.setItem(nokkel, liste);
  }, [ARBEIDSLISTE_NOKKEL, ARBEIDSLISTE]);
  await page.goto('/profil.html');

  const blokk = page.locator('#ny-ao-bruker');
  await expect(blokk).toBeVisible();
  await expect(blokk).toContainText('Ny her?');
  await expect(blokk).toContainText('søppelpost');
  await expect(page.locator('#ao-login-desc2')).toBeHidden();

  const knapp = page.locator('#ny-ao-bruker-knapp');
  await expect(knapp).toHaveAttribute('href', NY_ADRESSE);
  await expect(knapp).toHaveAttribute('target', '_blank');
  await expect(knapp).toHaveAttribute('rel', /noopener/);

  const [ny] = await Promise.all([context.waitForEvent('page'), knapp.click()]);
  await ny.waitForLoadState();
  expect(ny.url()).toBe(NY_ADRESSE);
  // Appen sto stille i sin egen fane.
  expect(new URL(page.url()).pathname).toBe('/profil.html');
  await ny.close();

  // Tilbake i appen: arbeidslista er uendret.
  await page.goto('/');
  expect(await page.evaluate(n => localStorage.getItem(n), ARBEIDSLISTE_NOKKEL)).toBe(ARBEIDSLISTE);
});

test('blokken forsvinner ikke mens brukeren skriver, men etter vellykket innlogging', async ({ page }) => {
  await page.route('**/api/ao-login', route => route.fulfill({
    json: { success: true, loginToken: 'test-token', authCookie: 'test-cookie', userId: '42' } }));
  await page.goto('/profil.html');
  await expect(page.locator('#ny-ao-bruker')).toBeVisible();

  await page.locator('#ao-username').fill('ny@eksempel.no');
  await page.locator('#ao-password').fill('testpassord');
  await expect(page.locator('#ny-ao-bruker')).toBeVisible();

  await page.locator('#test-ao-login').click();
  await expect(page.locator('#ao-login-status')).toContainText('Innlogget!');
  await expect(page.locator('#ny-ao-bruker')).toBeHidden();

  await page.locator('#clear-ao-login').click();
  await expect(page.locator('#ny-ao-bruker')).toBeVisible();
});

test('innlogget bruker ser ikke «Ny her?», bare den korte registreringslenka', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('ao_username', 'testalias');
    localStorage.setItem('ao_tokens', JSON.stringify({ loginToken: 'test-token', authCookie: 'test-cookie' }));
  });
  await page.goto('/profil.html');
  await expect(page.locator('#ny-ao-bruker')).toBeHidden();
  const lenke = page.locator('#ao-login-desc2 a');
  await expect(lenke).toHaveAttribute('href', NY_ADRESSE);
  await expect(lenke).toHaveAttribute('target', '_blank');
});

for (const [navn, bruker, svar] of [
  ['e-post', 'ny@eksempel.no', { code: 'ao_innlogging_avvist', error: 'Avvist' }],
  ['brukernavn', 'testalias', { code: 'ao_innlogging_avvist', error: 'Avvist' }],
] as const) {
  test(`avvist innlogging med ${navn} viser hjelp, som forsvinner når man kommer inn`, async ({ page }) => {
    let avvis = true;
    await page.route('**/api/ao-login', route => route.fulfill(avvis
      ? { status: 401, json: svar }
      : { json: { success: true, loginToken: 't', authCookie: 'c', userId: '42' } }));
    await page.goto('/profil.html');
    const hjelp = page.locator('#ao-login-hjelp');
    await expect(hjelp).toBeHidden();
    await page.locator('#ao-username').fill(bruker);
    await page.locator('#ao-password').fill('feil');
    await page.locator('#test-ao-login').click();
    await expect(page.locator('#ao-login-status')).toContainText('Artsobservasjoner godtok ikke');
    await expect(hjelp).toBeVisible();
    await expect(hjelp.getByRole('link', { name: /Glemt passord/ })).toHaveAttribute('target', '_blank');

    avvis = false;
    await page.locator('#test-ao-login').click();
    await expect(page.locator('#ao-login-status')).toContainText('Innlogget!');
    await expect(hjelp).toBeHidden();
  });
}

test('hjelpen vises ikke når Artsobservasjoner er nede', async ({ page }) => {
  await page.route('**/api/ao-login', route => route.fulfill({
    status: 503, json: { code: 'ao3_login_unconfirmed' } }));
  await page.goto('/profil.html');
  await page.locator('#ao-username').fill('ny@eksempel.no');
  await page.locator('#ao-password').fill('testpassord');
  await page.locator('#test-ao-login').click();
  await expect(page.locator('#ao-login-status')).toContainText('nede akkurat nå');
  await expect(page.locator('#ao-login-hjelp')).toBeHidden();
});
