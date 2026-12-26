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
    const ao3 = route.request().method() === 'POST' && route.request().postDataJSON()?.mode === 'ao3';
    if (!ao3 && /ao-(login|import|queue-count)/.test(sti)) ao2Kall.push(sti);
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

test('arts-tall, artsliste og meldinger hentes fra AO 3', async ({ page, context }) => {
  const sendt: any[] = [];
  const svar = (json: object) => (route) => { sendt.push(route.request().postDataJSON()); return route.fulfill({ json }); };
  await context.route('**/api/ao-my-species-stats', svar({ fuglerTotalt: 339, fuglerIAr: 224 }));
  await context.route('**/api/ao-messages', svar({ nyeMeldinger: 2, nyeVarsler: 0 }));
  await context.route('**/api/ao-my-species-list', svar({ arter: [
    { taxonId: 4514, navn: 'sørnattergal', latin: 'Luscinia megarhynchos', dato: '2026-10-10' },
    { taxonId: 4372, navn: 'kjøttmeis', latin: 'Parus major', dato: '' },
  ] }));
  await context.route('**/api/ao-messages-preview', svar({ meldinger: [{ ulest: true, tittel: 'Emne', avsender: 'Ola',
    dato: '26.12.2026 00:30', href: 'https://mobil.artsobservasjoner.no/conversations/5', samtaleId: 5 }] }));
  await context.route('**/api/ao-notifications-preview', svar({ meldinger: [{ ulest: false, avsender: 'Ola',
    tekst: 'kommenterte et funn', tidIso: '', tidTekst: '' }] }));
  await context.route('**/api/ao-conversation-latest', svar({ melding: { avsender: 'Ola', tekst: 'Hei <b>du</b>',
    tidIso: '', tidTekst: '' } }));
  await seed(page, 'test@example.org', [], { aoModus_v1: 'ao3', ao_tokens: '{}' });
  await page.goto('/artsobservasjoner.html');
  await expect(page.locator('#ao-species-body')).toContainText('339');
  await expect(page.locator('#ao-species-body')).toContainText('224');
  await expect(page.locator('#ao-messages-body a')).toHaveAttribute('href', 'https://mobil.artsobservasjoner.no/conversations');
  await page.locator('#ao-messages-fetch-preview-btn').click();
  await expect(page.locator('#ao-notifications-preview-body')).toContainText('kommenterte et funn');
  await page.locator('.ao-vis-siste-btn').click();
  await expect(page.locator('.ao-siste-melding')).toContainText('Hei <b>du</b>');
  expect(sendt.at(-1).samtaleId).toBe(5);

  await page.locator('#ao-species-body a').first().click();
  await expect(page.locator('#liste li')).toHaveCount(2);
  await expect(page.locator('#liste li').first()).toContainText('10.10.2026');
  await expect(page.locator('#liste li').nth(1)).not.toContainText('undefined');
  for (const s of sendt) expect(s).toMatchObject({ mode: 'ao3', username: 'test@example.org', password: 'testpass' });
});

test('kø-varsel, prosjekt og ny lokalitet går via AO 3', async ({ page, context }) => {
  const sendt: Record<string, any> = {};
  const svar = (json: object) => (route) => {
    sendt[new URL(route.request().url()).pathname] = route.request().postDataJSON();
    return route.fulfill({ json });
  };
  await context.route('**/api/ao-queue-count', svar({ count: 2 }));
  await context.route('**/api/ao-projects', svar({ projects: [{ id: '4045', name: 'Testprosjekt', mine: true }], needsLogin: false }));
  await context.route('**/api/ao-create-site', svar({ success: true, siteId: 55, siteName: 'Dammen', message: 'Lokasjon "Dammen" opprettet (ID: 55).' }));
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 60.4, longitude: 5.1 });
  await seed(page, 'test@example.org', [funn()], { aoModus_v1: 'ao3', ao_tokens: '{}' });
  await page.goto('/');
  await expect(page.locator('#ao-queue-hint')).toContainText('2 funn');
  await expect(page.locator('#ao-queue-hint a')).toHaveAttribute('href', 'https://mobil.artsobservasjoner.no/contribute/unpublished-sightings');

  await page.getByRole('button', { name: 'Bytt lokasjon' }).click();
  await page.locator('#loc-btn').click();
  await page.locator('#create-site-btn').click();
  await page.locator('#create-site-name').fill('Dammen');
  await page.locator('#create-site-submit').click();
  await expect(page.locator('#create-site-status')).toContainText('opprettet');
  await expect(page.locator('#create-site-modal')).toBeHidden();

  await page.evaluate(() => {
    for (let el = document.getElementById('extra-project'); el; el = el.parentElement) {
      el.hidden = false;
      if (getComputedStyle(el).display === 'none') el.style.display = 'block';
    }
  });
  await page.locator('#extra-project').focus();
  await expect(page.locator('.prosjekt-treff')).toHaveText('👤 Testprosjekt');
  await page.locator('#extra-project').blur();

  expect(sendt['/api/ao-create-site']).toMatchObject({ name: 'Dammen', lat: 60.4, lon: 5.1, accuracy: 50 });
  for (const s of Object.values(sendt)) expect(s).toMatchObject({ mode: 'ao3', username: 'test@example.org', password: 'testpass' });
  expect(await page.evaluate(() => localStorage.getItem('ao_private_sites'))).toContain('Dammen');
});

test('merket «interessant» som AO 3 mangler, nevnes etter sending', async ({ page, context }) => {
  await context.route('**/api/ao3-import', (route) => route.fulfill({
    json: { success: true, via: 'ao3', published: true, count: 1, merkeUtelatt: ['Kjøttmeis'] },
  }));
  await seed(page, 'test@example.org', [funn({ interesting: true })]);
  page.on('dialog', (d) => d.dismiss());
  await page.goto('/');
  await expect(page.locator('#ao-nede-banner')).toBeVisible();
  await page.locator('#ao-direct-btn').click();
  await expect(page.locator('#ao-direct-status')).toContainText('«interessant» finnes ikke i AO 3, og ble ikke med for: Kjøttmeis');
});
