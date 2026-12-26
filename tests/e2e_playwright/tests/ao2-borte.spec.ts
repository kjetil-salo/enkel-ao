import { test, expect } from '../fixtures';

/**
 * AO 2 er varig nede: appen skal gå over til AO 3 uten at brukeren gjør noe
 * (docs/ao2-ao3-modus.md). Alle /api/-kall besvares lokalt, ingen AO-kall.
 */

const NEDE = { nede: true, status: 'ConnectError', borte: false, varig: true };

const funn = (ekstra = {}) => ({
  species: { taxonName: 'Kjøttmeis', taxonId: 4372, taxonGroupId: 8 },
  count: 1, placeName: 'Teststed', placeId: 123, activity: 'Stasjonær',
  timestamp: '2026-07-26T15:00:00', age: '', gender: '', coObservers: [], ...ekstra,
});

async function seed(page, brukernavn: string, liste: object[] = [funn()], ekstra: Record<string, string> = {}) {
  await page.addInitScript(({ brukernavn, liste, ekstra }) => {
    if (sessionStorage.getItem('__seedet')) return;
    sessionStorage.setItem('__seedet', '1');
    localStorage.setItem('ao_username', brukernavn);
    localStorage.setItem('ao_password', 'testpass');
    localStorage.setItem('ao_tokens', JSON.stringify({ loginToken: 'lt', authCookie: 'ac' }));
    localStorage.setItem('fugleobservasjoner_v1', JSON.stringify({ version: 1, observations: liste }));
    for (const [k, v] of Object.entries(ekstra)) localStorage.setItem(k, v as string);
  }, { brukernavn, liste, ekstra });
}

let ao2Kall: string[];
let ao3Import: any[];

test.beforeEach(async ({ context }) => {
  ao2Kall = [];
  ao3Import = [];
  await context.route('**/api/**', (route) => {
    const sti = new URL(route.request().url()).pathname;
    if (sti === '/api/ao-status') return route.fulfill({ json: NEDE });
    if (sti === '/api/ao3-import') {
      const data = route.request().postDataJSON();
      ao3Import.push(data);
      return route.fulfill({ json: { success: true, via: 'ao3', published: true, count: data.observations.length } });
    }
    if (/ao-(login|import|queue-count)/.test(sti)) ao2Kall.push(sti);
    return route.fulfill({ json: { sites: [], count: 0 } });
  });
});

test('e-postbruker publiserer via AO 3 uten ny innlogging eller valg', async ({ page }) => {
  await seed(page, 'test@example.org');
  page.on('dialog', (d) => d.dismiss());
  await page.goto('/');
  await expect(page.locator('#ao-nede-banner')).toContainText('bruker nå den nye Artsobservasjoner');
  ao2Kall = [];
  await page.locator('#ao-direct-btn').click();
  await expect(page.locator('#ao-direct-status')).toContainText('1 observasjon sendt til AO3');
  expect(ao3Import).toHaveLength(1);
  expect(ao2Kall).toEqual([]);
  // Sesjonen mot AO 2 er urørt, så veien tilbake er like sømløs.
  expect(await page.evaluate(() => localStorage.getItem('ao_tokens'))).toContain('lt');
  expect(await page.evaluate(() => localStorage.getItem('aoModus_v1'))).toBeNull();
});

test('funn med bilde og medobservatør sendes rett til AO 3', async ({ page }) => {
  await seed(page, 'test@example.org', [funn({
    photo: 'data:image/jpeg;base64,YWJj', coObservers: [{ name: 'Ola', alias: 'ola' }],
  })]);
  page.on('dialog', (d) => d.dismiss());
  await page.goto('/');
  await expect(page.locator('#ao-nede-banner')).toBeVisible();
  await page.locator('#ao-direct-btn').click();
  await expect(page.locator('#ao-direct-status')).toContainText('1 observasjon sendt til AO3');
  expect(ao3Import[0].observations[0].photo).toContain('YWJj');
  expect(ao3Import[0].observations[0].coObservers[0].alias).toBe('ola');
});

test('medobservatør uten AO-konto navngis, og lista blir liggende', async ({ page, context }) => {
  await context.route('**/api/ao3-import', (route) => route.fulfill({
    json: { success: false, code: 'ao3_manual', ukjentMedobservator: 'Ola <b>N</b>' },
  }));
  await seed(page, 'test@example.org', [funn({ coObservers: ['Ola <b>N</b>'] })]);
  page.on('dialog', (d) => d.dismiss());
  await page.goto('/');
  await expect(page.locator('#ao-nede-banner')).toBeVisible();
  await page.locator('#ao-direct-btn').click();
  await expect(page.locator('#ao-direct-status')).toContainText('«Ola <b>N</b>» er ikke koblet til en AO-konto');
  await expect(page.locator('#ao-direct-status button')).toHaveText('Kopier og åpne AO3');
  expect(await page.evaluate(() => localStorage.getItem('fugleobservasjoner_v1'))).toContain('Kjøttmeis');
});

test('bruker med bare brukernavn får rolig beskjed, og funnene blir liggende', async ({ page }) => {
  await page.route('**/api/ao-login', (route) => route.fulfill({
    status: 503, json: { code: 'ao2_unavailable_before_import', error: 'nede' },
  }));
  await seed(page, 'testalias');
  await page.goto('/');
  const banner = page.locator('#ao-nede-banner');
  await expect(banner).toContainText('Funnene dine ligger trygt i appen');
  await page.locator('#ao-direct-btn').click();
  await expect(page.locator('#ao-direct-status')).toContainText('e-postadressen til samme AO-konto');
  expect(ao3Import).toHaveLength(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('fugleobservasjoner_v1')!).observations.length)).toBe(1);
  await banner.getByRole('link').click();
  await expect(page).toHaveURL(/profil\.html#ao-username$/);
  await expect(page.locator('#ao-epost-hint')).toBeVisible();
  await page.locator('#ao-username').fill('test@example.org');
  await expect(page.locator('#ao-epost-hint')).toBeHidden();
});

test('ber om e-post i god tid mens AO 2 virker, og tar nei for et nei', async ({ page }) => {
  await page.route('**/api/ao-status', (route) => route.fulfill({ json: { nede: false, status: 200 } }));
  await seed(page, 'testalias');
  await page.goto('/');
  const banner = page.locator('#ao-nede-banner');
  await expect(banner).toContainText('Logg inn med e-post i stedet for brukernavn');
  await banner.locator('.ao-nede-lukk').click();
  await expect(banner).toBeHidden();
  const svar = page.waitForResponse('**/api/ao-status');
  await page.reload();
  await svar;
  await expect(page.locator('#ao-status-dot')).toHaveText('TE');
  await expect(banner).toBeHidden();
});

test('«Tidligere sendt» henter fra AO 3 når AO 2 ikke svarer på lista', async ({ page }) => {
  // Statusen er ikke rukket å bli kjent: lista må klare overgangen selv.
  await page.route('**/api/ao-status', (route) => route.fulfill({ json: { nede: true, varig: false } }));
  const modus: any[] = [];
  await page.route('**/api/ao-my-sightings', (route) => {
    const data = route.request().postDataJSON();
    modus.push(data.mode);
    return route.fulfill({ json: data.mode === 'ao3' ? {
      via: 'ao3', total: 1, truncated: false, utenDetaljer: 0,
      sightings: [{ sightingId: 5, taxonName: 'Kjøttmeis', quantity: '1', activity: '', date: '2026-07-26', time: '',
        siteName: 'Teststed', siteId: 1, hasImage: false, isReporter: true, url: 'https://mobil.artsobservasjoner.no/sighting/5' }],
    } : { sightings: [], total: 0, truncated: false, feilet: true } });
  });
  await seed(page, 'test@example.org');
  await page.goto('/sendt.html');
  await expect(page.locator('#ao-liste')).toContainText('Teststed');
  expect(modus).toEqual([undefined, 'ao3']);
});

test('et uavklart funn sendes ikke til AO 3 før brukeren velger det', async ({ page }) => {
  await seed(page, 'test@example.org');
  await page.goto('/');
  await expect(page.locator('#ao-nede-banner')).toBeVisible();
  // Merk funnet uavklart slik appen selv gjør det: en AO3-sending uten kvittering.
  await page.route('**/api/ao3-import', (route) => {
    ao3Import.push(route.request().postDataJSON());
    return route.fulfill({ json: { success: false, code: 'ao3_unconfirmed' } });
  });
  const status = page.locator('#ao-direct-status');
  await page.locator('#ao-direct-btn').click();
  await expect.poll(() => ao3Import.length).toBe(1);
  await expect(page.locator('#ao-direct-btn')).toBeEnabled();
  page.once('dialog', (d) => d.accept());
  await page.locator('#ao-direct-btn').click();
  await expect(status.getByRole('button', { name: 'Publiser via AO3' })).toBeVisible();
  expect(ao3Import).toHaveLength(1);
});
