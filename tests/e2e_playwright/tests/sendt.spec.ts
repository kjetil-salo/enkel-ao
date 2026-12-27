import { test, expect } from '../fixtures';
import type { Page } from '@playwright/test';
import { resolve } from 'node:path';

const funn = [
  { sightingId: 1, taxonName: 'Stokkand', quantity: '12', date: '2026-11-18', time: '10:42',
    activity: 'Næringssøk', siteId: 10, siteName: 'Mosvatnet', isReporter: true, canRemoveSelf: false,
    hasImage: false, reporter: 'meg', triggeredRules: '', url: 'https://www.artsobservasjoner.no/Sighting/1' },
  { sightingId: 2, taxonName: 'Toppand', quantity: '2', date: '2026-11-18', time: '10:45',
    activity: 'Rastende', siteId: 10, siteName: 'Mosvatnet', isReporter: false, canRemoveSelf: true,
    hasImage: false, reporter: 'tursekretæren', triggeredRules: 'Kontroller antallet', url: 'https://www.artsobservasjoner.no/Sighting/2' },
  { sightingId: 3, taxonName: 'Gråhegre', quantity: '1', date: '2026-11-18', time: '11:00',
    activity: 'Rastende', siteId: 20, siteName: 'Mosvatnet', isReporter: false, canRemoveSelf: false,
    hasImage: true, reporter: '', triggeredRules: '', url: 'https://www.artsobservasjoner.no/Sighting/3' },
];

async function aapne(page: Page, rader = funn, ekstra = {}) {
  let hentinger = 0;
  await page.addInitScript(() => {
    localStorage.setItem('ao_tokens', JSON.stringify({ loginToken: 'TEST', authCookie: 'TEST' }));
  });
  // Ingen av testene skal kontakte AO, heller ikke køkontrollen ved sidelast.
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/ao-my-sightings') {
      hentinger++;
      await route.fulfill({ json: { sightings: rader, total: rader.length, ...ekstra } });
    } else {
      await route.fulfill({ json: { count: 0 } });
    }
  });
  await page.goto('/sendt.html');
  await expect(page.locator('.sted-gruppe')).toHaveCount(new Set(rader.map(f => f.siteId)).size);
  return () => hentinger;
}

test('folder steder og bevarer valgene ved filter og oppdatering uten å slå sammen like navn', async ({ page }) => {
  const antallHentinger = await aapne(page);
  const steder = page.locator('.sted-gruppe');
  await expect(steder.nth(0)).toHaveAttribute('open', '');
  await expect(steder.nth(1)).not.toHaveAttribute('open', '');
  await expect(steder.nth(0).locator('.sted-tall')).toContainText('2 uten bilde');
  await expect(steder.nth(0).locator('.sted-tall')).toContainText('1 med merknad');
  await page.getByRole('button', { name: 'Skjul alle', exact: true }).click();
  await expect(page.locator('.sted-gruppe[open]')).toHaveCount(0);
  await page.getByLabel('Bare uten bilde').check();
  await expect(steder).toHaveCount(1);
  await expect(page.locator('.sted-gruppe[open]')).toHaveCount(0);
  expect(antallHentinger()).toBe(1);
  await page.getByLabel('Bare uten bilde').uncheck();
  await page.getByRole('button', { name: 'Vis alle', exact: true }).click();
  await expect(page.locator('.sted-gruppe[open]')).toHaveCount(2);
  await page.getByRole('button', { name: 'Oppdater' }).click();
  await expect(page.locator('.sted-gruppe[open]')).toHaveCount(2);
  expect(antallHentinger()).toBe(2);
  await expect(page.locator('.lokal-logg')).not.toHaveAttribute('open', '');
  await page.locator('.lokal-overskrift').click();
  await expect(page.locator('#liste')).toContainText('Ingen kvitteringer');
});

test('viser riktige handlinger for rapportør, medobservatør og ukjent rolle', async ({ page }) => {
  await aapne(page);
  await expect(page.locator('#funn-1 [data-endre]')).toBeVisible();
  await expect(page.locator('#funn-1 [data-fjern-meg]')).toHaveCount(0);
  await expect(page.locator('#funn-2 [data-endre]')).toHaveCount(0);
  await expect(page.locator('#funn-2 [data-fjern-meg]')).toBeVisible();
  await expect(page.locator('#funn-2 .advarsel')).toContainText('Kontroller antallet');
  await page.getByRole('button', { name: 'Vis alle', exact: true }).click();
  await expect(page.locator('#funn-3 [data-fjern-meg]')).toHaveCount(0);
  await expect(page.locator('#funn-3 [data-bilde]')).toBeVisible();
  await page.locator('#funn-3 [data-bilde]').click();
  await expect(page.locator('#bilde-modal')).toBeVisible();
  await expect(page.locator('#bm-funn')).toContainText('Gråhegre');
});

test('støtter tastatur for folding av stedsgrupper', async ({ page }) => {
  await aapne(page);
  const overskrift = page.locator('.sted-overskrift').first();
  await overskrift.focus();
  await overskrift.press('Enter');
  await expect(page.locator('.sted-gruppe').first()).not.toHaveAttribute('open', '');
  await overskrift.press('Space');
  await expect(page.locator('.sted-gruppe').first()).toHaveAttribute('open', '');
});

test('avbrutt bekreftelse sender ingen forespørsel om fjerning', async ({ page }) => {
  let kall = 0;
  await aapne(page);
  await page.route('**/api/ao-remove-me', async route => {
    kall++;
    await route.fulfill({ json: { ok: true, verified: true } });
  });
  page.once('dialog', async dialog => {
    expect(dialog.message()).toContain('Toppand, Mosvatnet, 18. november');
    await dialog.dismiss();
  });
  await page.locator('#funn-2 [data-fjern-meg]').click();
  await expect(page.locator('#funn-2')).toBeVisible();
  expect(kall).toBe(0);
});

test('fjerner raden bare etter bekreftet svar og oppdaterer antall og fokus', async ({ page }) => {
  await aapne(page);
  let fullfoer!: () => void;
  const vent = new Promise<void>(resolve => { fullfoer = resolve; });
  let kall = 0;
  await page.route('**/api/ao-remove-me', async route => {
    kall++;
    expect(route.request().postDataJSON()).toEqual({ sightingId: 2, loginToken: 'TEST', authCookie: 'TEST' });
    await vent;
    await route.fulfill({ json: { ok: true, verified: true } });
  });
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#funn-2 [data-fjern-meg]').click();
  await expect(page.locator('#funn-2 .rad-status')).toContainText('Fjerner deg');
  await expect(page.locator('#funn-2 [data-fjern-meg]')).toBeDisabled();
  fullfoer();
  await expect(page.locator('#funn-2')).toHaveCount(0);
  await expect(page.locator('.sammendrag')).toContainText('2 funn');
  await expect(page.locator('.sted-tall').first()).toContainText('1 uten bilde');
  await expect(page.locator('#ao-status')).toContainText('fjernet som observatør på Toppand');
  await expect(page.locator('.sted-overskrift').first()).toBeFocused();
  expect(kall).toBe(1);
});

test('filterbytte under fjerning låser ikke den nye knappen etter avvist svar', async ({ page }) => {
  await aapne(page);
  let fullfoer!: () => void;
  const vent = new Promise<void>(resolve => { fullfoer = resolve; });
  await page.route('**/api/ao-remove-me', async route => {
    await vent;
    await route.fulfill({ json: { ok: false, error: 'Kunne ikke kontrollere funnet. Ingen endring er sendt.' } });
  });
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#funn-2 [data-fjern-meg]').click();
  await expect(page.locator('#funn-2 .rad-status')).toContainText('Fjerner deg');
  await page.getByLabel('Bare uten bilde').check();
  await expect(page.locator('#funn-2 [data-fjern-meg]')).toBeDisabled();
  fullfoer();
  await expect(page.locator('#funn-2 .rad-status')).toContainText('Ingen endring er sendt');
  await expect(page.locator('#funn-2 [data-fjern-meg]')).toBeEnabled();
});

test('eldre hentesvar gjeninnfører ikke et bekreftet fjernet funn', async ({ page }) => {
  await aapne(page);
  let fullfoerFjerning!: () => void;
  const ventFjerning = new Promise<void>(resolve => { fullfoerFjerning = resolve; });
  await page.route('**/api/ao-remove-me', async route => {
    await ventFjerning;
    await route.fulfill({ json: { ok: true, verified: true } });
  });
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#funn-2 [data-fjern-meg]').click();
  let fullfoerHenting!: () => void;
  const ventHenting = new Promise<void>(resolve => { fullfoerHenting = resolve; });
  await page.route('**/api/ao-my-sightings', async route => {
    await ventHenting;
    await route.fulfill({ json: { sightings: funn, total: 3 } });
  });
  await page.getByRole('button', { name: 'Oppdater' }).click();
  await expect(page.locator('#ao-liste .laster')).toBeVisible();
  fullfoerFjerning();
  await expect(page.locator('#ao-status')).toContainText('fjernet som observatør');
  fullfoerHenting();
  await expect(page.locator('#ao-oppdater')).toBeEnabled();
  await expect(page.locator('#funn-2')).toHaveCount(0);
  await expect(page.locator('.sammendrag')).toContainText('2 funn');
});

for (const utfall of ['usikkert', 'nettverksfeil', 'ubekreftet suksess']) {
  test(`beholder funnet ved ${utfall} og gjentar ikke toggle`, async ({ page }) => {
    await aapne(page);
    let kall = 0;
    await page.route('**/api/ao-remove-me', async route => {
      kall++;
      if (utfall === 'nettverksfeil') await route.abort();
      else await route.fulfill({ json: utfall === 'usikkert'
        ? { ok: false, uncertain: true, error: 'Kunne ikke bekrefte fjerningen.' }
        : { ok: true } });
    });
    page.once('dialog', dialog => dialog.accept());
    await page.locator('#funn-2 [data-fjern-meg]').click();
    await expect(page.locator('#funn-2 .rad-status.feil')).not.toBeEmpty();
    await expect(page.locator('#funn-2')).toBeVisible();
    await expect(page.locator('.sammendrag')).toContainText('3 funn');
    expect(kall).toBe(1);
  });
}

test('bevarer avkortingsvarsel når bildefilteret gir tom liste', async ({ page }) => {
  await aapne(page, funn.map(f => ({ ...f, hasImage: true })), { truncated: true, total: 100 });
  await page.getByLabel('Bare uten bilde').check();
  await expect(page.locator('#ao-liste')).toContainText('Viser 3 av 100 funn');
  await expect(page.locator('#ao-liste')).toContainText('Alle funnene i dette tidsrommet har bilde');
});

test('bildeopplasting beholder raden med aktivt filter og oppdaterer stedets teller', async ({ page }) => {
  await aapne(page);
  await page.route('**/api/ao-upload-image', route => route.fulfill({
    json: { ok: true, verified: true, imageCount: 1 },
  }));
  await page.getByLabel('Bare uten bilde').check();
  await page.locator('#funn-2 > .funn-handling > [data-bilde]').click();
  await page.locator('#bm-fil-input').setInputFiles(resolve(__dirname, '../../../public/favicon.png'));
  await expect(page.locator('#bm-send')).toBeEnabled();
  await page.locator('#bm-send').click();
  await expect(page.locator('#bm-kvittering')).toBeVisible();
  await page.locator('#bm-avbryt').click();
  await expect(page.locator('#funn-2')).toBeVisible();
  await expect(page.locator('#funn-2 .har-bilde')).toBeVisible();
  await expect(page.locator('.sted-tall')).toContainText('1 uten bilde');
  // Legg-til-knappen blir stående i hovedraden (ikke flyttet inn i ⋯-menyen) —
  // bilde-indikator og legg-til er to atskilte, alltid synlige ikoner.
  await expect(page.locator('#funn-2 > .funn-handling > [data-bilde]')).toBeVisible();
  await expect(page.locator('#funn-2 [data-fjern-meg]')).toBeVisible();
});

test('endre åpner eksisterende skjema og oppdaterer raden uten å endre folding', async ({ page }) => {
  await aapne(page);
  await page.route('**/api/ao-sighting-details', route => route.fulfill({
    json: { ok: true, funn: { quantity: '12', activity_navn: 'Stasjonær', taxon_id: 1, comment: 'Sett fra land' } },
  }));
  await page.route('**/api/ao-sighting-save', async route => {
    expect(route.request().postDataJSON().endringer).toEqual({ quantity: '13' });
    await route.fulfill({ json: { ok: true, bekreftet: true, ao: { Quantity: '13', ActivityName: 'Stasjonær' } } });
  });
  await page.locator('#funn-1 [data-endre]').click();
  await expect(page.locator('#em-kommentar')).toHaveValue('Sett fra land');
  await page.locator('#em-antall').fill('13');
  await page.locator('#em-lagre').click();
  await expect(page.locator('#em-kvittering')).toBeVisible();
  await page.locator('#em-avbryt').click();
  await expect(page.locator('#funn-1 .funn-art')).toContainText('13 Stokkand');
  await expect(page.locator('.sted-gruppe[open]')).toHaveCount(1);
});

test('endre viser flaggene og sender bare de som faktisk endres', async ({ page }) => {
  await aapne(page);
  await page.route('**/api/ao-sighting-details', route => route.fulfill({
    json: { ok: true, funn: { quantity: '12', activity_navn: 'Stasjonær', taxon_id: 1,
      flagg: { uncertain: true, notSpontaneous: null, interesting: false } } },
  }));
  let sendt: object | null = null;
  await page.route('**/api/ao-sighting-save', async route => {
    sendt = route.request().postDataJSON().endringer;
    await route.fulfill({ json: { ok: true, bekreftet: true, ao: { Quantity: '12' } } });
  });
  await page.locator('#funn-1 [data-endre]').click();
  await expect(page.locator('[data-flagg="uncertain"]')).toBeChecked();
  // Ukjent verdi fra AO: låst, så et urørt «av» aldri kan slå av et ekte «på».
  await expect(page.locator('[data-flagg="notSpontaneous"]')).toBeDisabled();
  await page.getByLabel('Interessant kommentar').check();
  await page.locator('#em-lagre').click();
  await expect(page.locator('#em-kvittering')).toBeVisible();
  expect(sendt).toEqual({ flagg: { interesting: true } });
});

test('endre viser dagens medobservatører og sender bare en faktisk endring', async ({ page }) => {
  await aapne(page);
  await page.route('**/api/ao-sighting-details', route => route.fulfill({
    json: { ok: true, funn: { quantity: '12', activity_navn: 'Stasjonær', taxon_id: 1 },
      coobservers: [{ alias: 'kari1', name: 'Kari Nordmann' }] },
  }));
  const sendt: object[] = [];
  await page.route('**/api/ao-sighting-save', async route => {
    sendt.push(route.request().postDataJSON().endringer);
    await route.fulfill({ json: { ok: true, bekreftet: true, ao: { Quantity: '12' } } });
  });
  await page.locator('#funn-1 [data-endre]').click();
  const kari = page.locator('#em-medobs-liste label', { hasText: 'Kari Nordmann' }).locator('input');
  await expect(kari).toBeChecked();
  // Urørt: ingen medobservatør-endring sendes.
  await page.locator('#em-antall').fill('13');
  await page.locator('#em-lagre').click();
  await expect(page.locator('#em-kvittering')).toBeVisible();
  expect(sendt[0]).toEqual({ quantity: '13' });
  // Fjernet: hele den nye lista sendes som «erstatt».
  await page.locator('#em-avbryt').click();
  await page.locator('#funn-1 [data-endre]').click();
  await kari.uncheck();
  await page.locator('#em-lagre').click();
  await expect(page.locator('#em-kvittering')).toBeVisible();
  expect(sendt[1]).toEqual({ coobservers: { mode: 'replace', aliases: [] } });
});

test('massehandling kan legge til medobservatører uten å røre de andre', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('medobs_list_v1', JSON.stringify([{ name: 'Per Hansen', alias: 'perh', active: false }]));
  });
  await aapne(page, blandetGruppe());
  await page.route('**/api/ao-coobserver-setup', route => route.fulfill({
    json: { ok: true, selfAlias: 'meg', coobservers: [], observerFields: {} } }));
  const sendt: object[] = [];
  await page.route('**/api/ao-sighting-save', async route => {
    sendt.push(route.request().postDataJSON().endringer);
    await route.fulfill({ json: { ok: true, bekreftet: true } });
  });
  page.on('dialog', d => d.accept());
  await page.locator('[data-sted-handlinger]').click();
  await page.locator('#gm-handling').selectOption('medobs');
  await expect(page.locator('#gm-utfor')).toBeVisible();
  // Legg til uten noen valgt gir ingenting å gjøre.
  await expect(page.locator('#gm-utfor')).toBeDisabled();
  await page.locator('#gm-medobs-liste label', { hasText: 'Per Hansen' }).locator('input').check();
  await expect(page.locator('#gm-utfor')).toHaveText('Legg til 1 medobservatør på 2 funn');
  await page.locator('#gm-utfor').click();
  await expect(page.locator('#gm-status')).toContainText('Ferdig. 2 av 2');
  expect(sendt).toEqual([
    { coobservers: { mode: 'add', aliases: ['perh'] } },
    { coobservers: { mode: 'add', aliases: ['perh'] } },
  ]);
});

test('320 px og lange navn gir ingen horisontal scrolling og beholder 44 px trykkflater', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await aapne(page, funn.map(f => ({ ...f,
    taxonName: 'Ubestemt dvergspett eller hvitryggspett',
    siteName: 'Langt lokalitetsnavn ved den ytterste bukta i Mosvatnet',
    reporter: 'Tursekretær med et langt observatørnavn',
  })));
  for (const tema of ['light', 'dark', 'clean']) {
    await page.evaluate(tema => {
      document.body.classList.toggle('theme-light', tema !== 'dark');
      document.body.classList.toggle('theme-clean', tema === 'clean');
    }, tema);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (const selector of ['.sted-overskrift', '#funn-2 [data-fjern-meg]', '#funn-1 > .funn-handling > [data-bilde]']) {
      const boks = await page.locator(selector).first().boundingBox();
      expect(boks!.height).toBeGreaterThanOrEqual(44);
    }
  }
});

function blandetGruppe() {
  return [funn[0], funn[1], { ...funn[0], sightingId: 4, taxonName: 'Gråmåke', hasImage: true },
    { ...funn[2], siteId: 10 }];
}

test('stedets handlinger virker lukket og viser hele utvalget med bildefilter og avkorting', async ({ page }, testInfo) => {
  await aapne(page, blandetGruppe(), { truncated: true, total: 100 });
  await page.getByLabel('Bare uten bilde').check();
  await page.getByRole('button', { name: 'Skjul alle', exact: true }).click();
  await page.locator('[data-sted-handlinger]').click();
  await expect(page.locator('.sted-gruppe')).not.toHaveAttribute('open', '');
  await expect(page.locator('#gm-utvalg')).toContainText('4 funn: 2 egne og 1 du er med på');
  await expect(page.locator('#gm-utvalg')).toContainText('1 med ukjent rolle');
  await expect(page.locator('#gm-omfang')).toContainText('også dem bildefilteret skjuler');
  await expect(page.locator('#gm-omfang')).toContainText('AO-listen er avkortet');
  await expect(page.locator('#gm-utfor')).toHaveText('Sett aktivitet på 2 funn');
  await page.locator('#gm-handling').selectOption('slett');
  await expect(page.locator('#gm-aktivitet-felt')).not.toBeVisible();
  await expect(page.locator('#gm-tid-felt')).not.toBeVisible();
  await expect(page.locator('#gm-advarsel')).toContainText('Sletter 2 egne funn');
  if (testInfo.project.name === 'chromium') await page.screenshot({ path: '/tmp/enkel-ao-sted-handlinger.png' });
  await page.keyboard.press('Escape');
  await expect(page.locator('.gruppe-modal')).not.toBeVisible();
  await expect(page.locator('[data-sted-handlinger]')).toBeFocused();
});

test('aktivitet endres sekvensielt bare på egne funn og lar senere AO-oppdatering vinne', async ({ page }) => {
  const rader = blandetGruppe();
  await aapne(page, rader);
  const kall: number[] = [];
  await page.route('**/api/ao-sighting-save', async route => {
    const data = route.request().postDataJSON();
    kall.push(data.sightingId);
    expect(data.expectedGroup).toEqual({ date: '2026-11-18', siteId: 10 });
    expect(data.endringer).toEqual({ activity_id: '23', activity_navn: 'Stasjonær' });
    await route.fulfill({ json: { ok: true, bekreftet: true, ao: { ActivityName: 'Stasjonær' } } });
  });
  await page.locator('[data-sted-handlinger]').click();
  await page.locator('#gm-aktivitet').selectOption('23');
  await page.locator('#gm-utfor').click();
  await expect(page.locator('#gm-status')).toContainText('Ferdig. 2 av 2');
  expect(kall).toEqual([1, 4]);
  await page.locator('#gm-avbryt').click();
  await expect(page.locator('#funn-1 .funn-meta')).toContainText('Stasjonær');
  await expect(page.locator('#funn-2 .funn-meta')).toContainText('Rastende');
  await page.route('**/api/ao-my-sightings', route => route.fulfill({
    json: { sightings: rader.map(f => ({ ...f, activity: 'Overflygende' })) },
  }));
  await page.locator('#ao-oppdater').click();
  await expect(page.locator('#funn-1 .funn-meta')).toContainText('Overflygende');
});

test('tidsrom valideres og sendes bare på egne funn', async ({ page }) => {
  await aapne(page, blandetGruppe());
  const kall: number[] = [];
  await page.route('**/api/ao-sighting-save', async route => {
    const data = route.request().postDataJSON();
    kall.push(data.sightingId);
    expect(data.endringer).toEqual({ time_from: '09:00', time_to: '11:30' });
    await route.fulfill({ json: { ok: true, bekreftet: true } });
  });
  await page.locator('[data-sted-handlinger]').click();
  await page.locator('#gm-handling').selectOption('tid');
  await expect(page.locator('#gm-aktivitet-felt')).not.toBeVisible();
  await expect(page.locator('#gm-tid-felt')).toBeVisible();
  await page.locator('#gm-fra').fill('11:00');
  await page.locator('#gm-til').fill('09:00');
  await page.locator('#gm-utfor').click();
  await expect(page.locator('#gm-status')).toContainText('Til-tid må være lik eller etter');
  expect(kall).toHaveLength(0);
  await page.locator('#gm-fra').fill('09:00');
  await page.locator('#gm-til').fill('11:30');
  await page.locator('#gm-utfor').click();
  await expect(page.locator('#gm-status')).toContainText('Ferdig. 2 av 2');
  expect(kall).toEqual([1, 4]);
  await page.locator('#gm-avbryt').click();
  await expect(page.locator('#funn-1 .funn-meta')).toContainText('09:00-11:30');
});

test('avmelding på stedet omfatter bare bekreftede medobservatørroller', async ({ page }) => {
  await aapne(page, blandetGruppe());
  const kall: number[] = [];
  await page.route('**/api/ao-remove-me', async route => {
    kall.push(route.request().postDataJSON().sightingId);
    await route.fulfill({ json: { ok: true, verified: true } });
  });
  await page.locator('[data-sted-handlinger]').click();
  await page.locator('#gm-handling').selectOption('fjern');
  page.once('dialog', async dialog => {
    expect(dialog.message()).toContain('Fjern meg fra 1 funn');
    expect(dialog.message()).toContain('Mosvatnet · 2026-11-18');
    await dialog.accept();
  });
  await page.locator('#gm-utfor').click();
  await expect(page.locator('#gm-status')).toContainText('Ferdig. 1 av 1');
  expect(kall).toEqual([2]);
  await page.locator('#gm-avbryt').click();
  await expect(page.locator('#funn-2')).toHaveCount(0);
  await expect(page.locator('#funn-1')).toBeVisible();
  await expect(page.locator('#funn-3')).toHaveCount(1);
});

test('sletting av stedet omfatter skjulte egne funn og bevarer andres', async ({ page }) => {
  await aapne(page, blandetGruppe());
  const kall: number[] = [];
  await page.route('**/api/ao-delete-sighting', async route => {
    kall.push(route.request().postDataJSON().sightingId);
    await route.fulfill({ json: { ok: true, verified: true } });
  });
  await page.getByLabel('Bare uten bilde').check();
  await page.locator('[data-sted-handlinger]').click();
  await page.locator('#gm-handling').selectOption('slett');
  page.once('dialog', dialog => dialog.dismiss());
  await page.locator('#gm-utfor').click();
  expect(kall).toHaveLength(0);
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#gm-utfor').click();
  await expect(page.locator('#gm-status')).toContainText('Ferdig. 2 av 2');
  expect(kall).toEqual([1, 4]);
  await page.locator('#gm-avbryt').click();
  await page.getByLabel('Bare uten bilde').uncheck();
  await expect(page.locator('#funn-1')).toHaveCount(0);
  await expect(page.locator('#funn-4')).toHaveCount(0);
  await expect(page.locator('#funn-2')).toBeVisible();
  await expect(page.locator('#funn-3')).toHaveCount(1);
});

test('delvis resultat stopper videre kall og modalen kan ikke lukkes under sending', async ({ page }) => {
  await aapne(page, [...blandetGruppe(), { ...funn[0], sightingId: 5, taxonName: 'Spurv' }]);
  let fullfoer!: () => void;
  const vent = new Promise<void>(resolve => { fullfoer = resolve; });
  const kall: number[] = [];
  await page.route('**/api/ao-sighting-save', async route => {
    kall.push(route.request().postDataJSON().sightingId);
    if (kall.length === 1) {
      await vent;
      await route.fulfill({ json: { ok: true, bekreftet: true, ao: { ActivityName: 'Stasjonær' } } });
    } else await route.fulfill({ json: { ok: true, bekreftet: null } });
  });
  await page.locator('[data-sted-handlinger]').click();
  await page.locator('#gm-aktivitet').selectOption('23');
  await page.locator('#gm-utfor').click();
  await expect(page.locator('#gm-avbryt')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('.gruppe-modal')).toBeVisible();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.closest('dialog') !== null)).toBe(true);
  expect(kall).toEqual([1]);
  fullfoer();
  await expect(page.locator('#gm-status')).toContainText('Stoppet. 1 av 3');
  await expect(page.locator('#gm-utfor')).toBeDisabled();
  expect(kall).toEqual([1, 4]);
  await expect(page.locator('#gm-resultater li')).toHaveCount(2);
});

test('enkeltfunn har blyant og AO-lenke, og sletting krever bekreftelse med sted og dato', async ({ page }) => {
  await aapne(page);
  await expect(page.locator('#funn-1 > .funn-handling > [data-endre]')).toBeVisible();
  await expect(page.locator('#funn-1 > .funn-handling > a')).toHaveText('AO ↗');
  await expect(page.locator('#funn-1 > .funn-handling > [data-slett]')).toBeVisible();
  await page.locator('#funn-1 [data-slett]').click();
  let kall = 0;
  await page.route('**/api/ao-delete-sighting', async route => {
    kall++;
    await route.fulfill({ json: { ok: true, verified: false } });
  });
  page.once('dialog', async dialog => {
    expect(dialog.message()).toContain('Mosvatnet · 2026-11-18');
    expect(dialog.message()).toContain('12 Stokkand');
    await dialog.accept();
  });
  await page.locator('#gm-utfor').click();
  await expect(page.locator('#gm-status')).toContainText('Stoppet. 0 av 1');
  expect(kall).toBe(1);
  await page.locator('#gm-avbryt').click();
  await expect(page.locator('#funn-1')).toBeVisible();
});

test('avbrutt enkeltsletting gir fokus til synlig slett-knapp', async ({ page }) => {
  await aapne(page);
  const slettKnapp = page.locator('#funn-1 [data-slett]');
  for (const maate of ['Escape', 'Avbryt']) {
    await slettKnapp.click();
    if (maate === 'Escape') await page.keyboard.press('Escape');
    else await page.locator('#gm-avbryt').click();
    await expect(page.locator('.gruppe-modal')).not.toBeVisible();
    await expect(slettKnapp).toBeFocused();
  }
});

test('manglende steds-ID gir ingen massehandling', async ({ page }) => {
  await aapne(page, [{ ...funn[0], siteId: 0 }]);
  await expect(page.locator('[data-sted-handlinger]')).toHaveCount(0);
  await expect(page.locator('#funn-1 [data-endre]')).toBeVisible();
});

test('medobservatører venter på AO-bekreftelse før massehandling tilbys', async ({ page }) => {
  await aapne(page, blandetGruppe());
  let kall = 0;
  await page.route('**/api/ao-coobserver-setup', async route => {
    kall++;
    // Liten forsinkelse slik at «skjult mens vi venter»-tilstanden faktisk
    // er mulig å observere i testen, i stedet for at svaret kommer før
    // assertionen under rekker å kjøre.
    await new Promise((r) => setTimeout(r, 50));
    await route.fulfill({ json: { ok: true, selfAlias: 'meg',
      coobservers: [{ alias: 'annen', name: 'En annen' }], observerFields: {} } });
  });
  await page.locator('[data-sted-handlinger]').click();
  await page.locator('#gm-handling').selectOption('medobs');
  await expect(page.locator('#gm-aktivitet-felt')).not.toBeVisible();
  // «Utfør» skal ikke bare virke deaktivert — den skal være helt borte til
  // AO har bekreftet medobservatørvalgene, slik at ingen kan trykke gjennom
  // en masseendring som aldri ble kontrollert.
  await expect(page.locator('#gm-utfor')).not.toBeVisible();
  await expect(page.locator('#gm-status')).toContainText('Kontrollerer');
  await expect(page.locator('#gm-utfor')).toBeVisible();
  expect(kall).toBe(1);
});

test('et eldre hentesvar overskriver ikke aktivitet som ble bekreftet mens hentingen pågikk', async ({ page }) => {
  await aapne(page, blandetGruppe());
  let fullfoer!: () => void;
  const vent = new Promise<void>(resolve => { fullfoer = resolve; });
  await page.route('**/api/ao-my-sightings', async route => {
    await vent;
    await route.fulfill({ json: { sightings: blandetGruppe() } });
  });
  await page.route('**/api/ao-sighting-save', route => route.fulfill({
    json: { ok: true, bekreftet: true, ao: { ActivityName: 'Stasjonær' } },
  }));
  await page.locator('[data-sted-handlinger]').click();
  // Simuler en bakgrunnsoppdatering som allerede er i luften mens modalen er åpen.
  await page.evaluate(() => document.getElementById('ao-oppdater')!.click());
  await page.locator('#gm-aktivitet').selectOption('23');
  await page.locator('#gm-utfor').click();
  await expect(page.locator('#gm-status')).toContainText('Ferdig. 2 av 2');
  fullfoer();
  await expect(page.locator('#ao-oppdater')).toBeEnabled();
  await page.locator('#gm-avbryt').click();
  await expect(page.locator('#funn-1 .funn-meta')).toContainText('Stasjonær');
});

test('endre krever artsvalg fra liste ved artsbytte og sender ny taxon_id ved lagring', async ({ page }) => {
  await aapne(page);
  await page.route('**/api/ao-sighting-details', route => route.fulfill({
    json: { ok: true, funn: { quantity: '12', activity_navn: 'Stasjonær', taxon_id: 1 } },
  }));
  let saveKall = 0;
  let sendtEndringer: Record<string, unknown> | null = null;
  await page.route('**/api/ao-sighting-save', async route => {
    saveKall++;
    sendtEndringer = route.request().postDataJSON().endringer;
    await route.fulfill({ json: { ok: true, bekreftet: true, ao: { Quantity: '12', ActivityName: 'Stasjonær' } } });
  });

  await page.locator('#funn-1 [data-endre]').click();
  await page.locator('#em-art-bytt').click();
  await expect(page.locator('#em-art')).toBeVisible();

  await page.locator('#em-art').fill('Fritekstfugl');
  await page.locator('#em-lagre').click();
  await expect(page.locator('#em-status')).toContainText('Velg en art fra trefflisten før du lagrer');
  expect(saveKall).toBe(0);

  await page.locator('#em-art').fill('kjøttmeis');
  const treff = page.locator('#em-art-treff button[data-i]').first();
  await expect(treff).toBeVisible();
  await expect(treff).toContainText(/kjøttmeis/i);
  await treff.click();

  await expect(page.locator('#em-art')).toBeHidden();
  await expect(page.locator('#em-art-navn')).toContainText(/kjøttmeis/i);

  await page.locator('#em-lagre').click();
  await expect(page.locator('#em-kvittering')).toBeVisible();
  expect(saveKall).toBe(1);
  expect(Number(sendtEndringer?.taxon_id)).toBeGreaterThan(0);

  await page.locator('#em-avbryt').click();
  await expect(page.locator('#funn-1 .funn-art')).toContainText(/kjøttmeis/i);
});


test.describe('AO 3', () => {
  const ao3Funn = funn.map((f) => ({ ...f, canRemoveSelf: false, url: `https://mobil.artsobservasjoner.no/sighting/${f.sightingId}` }));

  async function aapneAo3(page: Page, svar: object, lagret: Record<string, string>) {
    const kall: { path: string; body: any }[] = [];
    await page.addInitScript((l) => {
      Object.entries(l).forEach(([k, v]) => localStorage.setItem(k, v));
    }, lagret);
    await page.route('**/api/**', async route => {
      kall.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() });
      await route.fulfill({ json: kall.at(-1)!.path === '/api/ao-my-sightings' ? svar : { count: 0 } });
    });
    await page.goto('/sendt.html');
    return kall;
  }
  const modus = { aoModus_v1: 'ao3', ao_username: 'test@example.org', ao_password: 'pw' };

  test('viser funnene med handlingene AO 3 har', async ({ page }) => {
    const kall = await aapneAo3(page, { sightings: ao3Funn, total: 3, truncated: false, utenDetaljer: 1 }, modus);
    await expect(page.locator('.funn')).toHaveCount(3);
    await expect(page.locator('#funn-1')).toContainText('Stokkand');
    await expect(page.locator('#funn-1 a.ikonknapp')).toHaveAttribute('href', 'https://mobil.artsobservasjoner.no/sighting/1');
    await expect(page.locator('#ao-liste')).toContainText('Hentet fra AO 3');
    await expect(page.locator('#ao-liste')).toContainText('1 av funnene vises uten antall');
    await expect(page.locator('#funn-2')).toContainText('Med på');
    await expect(page.locator('#funn-1 [data-endre]')).toBeVisible();
    await expect(page.locator('#funn-1 [data-slett]')).toBeVisible();
    await expect(page.locator('#funn-2 [data-bilde]')).toBeVisible();
    // Andres funn: ingen endring, og AO 3 kan ikke fjerne en medobservatør.
    await expect(page.locator('#funn-2 [data-endre], #funn-2 [data-slett], [data-fjern-meg]')).toHaveCount(0);
    expect(kall.filter((k) => k.path === '/api/ao-my-sightings').map((k) => k.body)).toEqual(
      [{ mode: 'ao3', username: 'test@example.org', password: 'pw', days: 2 }]);
    expect(kall.map((k) => k.path)).not.toContain('/api/ao-login');
    expect(kall.map((k) => k.path)).not.toContain('/api/ao-queue-count');
  });

  test('endrer, sletter og masseendrer via AO 3, aldri AO 2', async ({ page }) => {
    const innlogging = { mode: 'ao3', username: 'test@example.org', password: 'pw' };
    await aapneAo3(page, { sightings: ao3Funn, total: 3 }, { ...modus,
      ao_tokens: JSON.stringify({ loginToken: 'GAMMEL', authCookie: 'GAMMEL' }) });
    const kall: any[] = [];
    await page.route(/api\/(ao-(sighting-(details|save)|delete-sighting|coobserver-setup)|activities)/, async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/activities') return route.fallback();
      kall.push({ path, ...route.request().postDataJSON() });
      await route.fulfill({ json: path.endsWith('details') ? { ok: true, coobservers: [], funn: {
        taxon_id: '4', dato: '01.11.2026', activity_navn: 'Stasjonær', age_navn: '', gender_navn: '', comment: '', quantity: 2,
        flagg: { uncertain: false, notSpontaneous: null, interesting: null } } }
        : { ok: true, bekreftet: true, verified: true, avvik: [], ao: { Quantity: '7', ActivityName: 'Stasjonær' } } });
    });
    await page.locator('#funn-1 [data-endre]').click();
    await expect(page.locator('#em-fast')).toContainText('kan forsvinne når funnet lagres');
    await expect(page.locator('#em-flagg input[data-flagg="uncertain"]')).toBeEnabled();
    await expect(page.locator('#em-flagg input[data-flagg="interesting"]')).toBeDisabled();
    await page.locator('#em-antall').fill('7');
    await page.locator('#em-lagre').click();
    await expect(page.locator('#em-kvittering')).toBeVisible();
    await page.locator('#em-avbryt').click();
    await expect(page.locator('#funn-1 .antall')).toHaveText('7');

    await page.locator('[data-sted-handlinger]').first().click();
    await expect(page.locator('#gm-utvalg')).not.toContainText('ukjent');
    await expect(page.locator('#gm-gjelder')).toContainText('kan forsvinne når funnet lagres');
    await page.locator('#gm-handling').selectOption('tid');
    await page.locator('#gm-fra').fill('08:00');
    await page.locator('#gm-til').fill('09:00');
    await page.locator('#gm-utfor').click();
    await expect(page.locator('#gm-resultater')).toContainText('✓');
    await page.locator('#gm-avbryt').click();

    page.on('dialog', (d) => d.accept());
    await page.locator('#funn-1 [data-slett]').click();
    await page.locator('#gm-utfor').click();
    await expect(page.locator('#funn-1')).toHaveCount(0);

    expect(kall.map((k) => k.path)).toEqual(['/api/ao-sighting-details', '/api/ao-sighting-save',
      '/api/ao-sighting-save', '/api/ao-delete-sighting']);
    for (const k of kall) {
      expect(k).toMatchObject(innlogging);
      expect(JSON.stringify(k)).not.toContain('GAMMEL');
    }
    expect(kall[1].endringer).toEqual({ quantity: '7' });
  });

  test('AO 3-reserven i AO 2-modus henter også lista fra AO 3', async ({ page }) => {
    await aapneAo3(page, { sightings: ao3Funn, total: 3 }, { ao_username: 'test@example.org', ao_password: 'pw' });
    await expect(page.locator('.funn')).toHaveCount(3);
    await expect(page.locator('#ao-liste')).toContainText('Logg inn på nytt på profilen');
  });

  test('skiller nede, avvist innlogging og ingen funn', async ({ page }) => {
    const svar: any = { sightings: [], degradert: true };
    await aapneAo3(page, svar, modus);
    await expect(page.locator('#ao-liste')).toContainText('Kunne ikke hente funnene fra AO 3');
    delete svar.degradert; svar.needsLogin = true;
    await page.getByRole('button', { name: 'Oppdater' }).click();
    await expect(page.locator('#ao-liste')).toContainText('AO 3 trenger innlogging');
    delete svar.needsLogin;
    await page.getByRole('button', { name: 'Oppdater' }).click();
    await expect(page.locator('#ao-liste')).toContainText('Ingen');
  });

  test('uten lagret innlogging spørres ikke serveren', async ({ page }) => {
    const kall = await aapneAo3(page, { sightings: [] }, { aoModus_v1: 'ao3' });
    await expect(page.locator('#ao-liste')).toContainText('AO 3 trenger innlogging');
    expect(kall.map((k) => k.path)).not.toContain('/api/ao-my-sightings');
  });
});

test('lenker til Dagens funn, men aldri for egne private lokaliteter', async ({ page }) => {
  const d = new Date();
  const idag = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  await page.addInitScript(() => localStorage.setItem('ao_private_sites',
    JSON.stringify({ ts: Date.now(), sites: [{ id: 20, name: 'Hagen' }] })));
  await aapne(page, funn.map(f => ({ ...f, date: idag })));
  await page.getByRole('button', { name: 'Vis alle', exact: true }).click();
  const lenker = page.locator('.sett-her:visible');
  await expect(lenker).toHaveCount(1);
  await expect(lenker).toHaveAttribute('href', 'https://dagens.efugl.no/lokalitet?site=10&dager=10&fra=enkel-ao');
});

test('viser ingen lenke til Dagens funn når private lokaliteter ikke er kjent', async ({ page }) => {
  const d = new Date();
  const idag = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  await aapne(page, funn.map(f => ({ ...f, date: idag })));
  await page.getByRole('button', { name: 'Vis alle', exact: true }).click();
  await page.waitForTimeout(500);
  await expect(page.locator('.sett-her:visible')).toHaveCount(0);
});

// Bilder delt fra Bilder på iPhone: skallet legger dem i sessionStorage (docs/delt-bilde.md).
async function delBilder(page: Page, antall: number, obs: object[] = []) {
  await page.addInitScript(({ antall, obs }) => {
    if (sessionStorage.getItem('deltTest')) return;
    sessionStorage.setItem('deltTest', '1');
    sessionStorage.setItem('delteBilder_v1', JSON.stringify(
      Array(antall).fill({ url: '/icon-192.png', tatt: '2026-11-18T10:43:00' })));
    localStorage.setItem('fugleobservasjoner_v1', JSON.stringify({ version: 1, observations: obs }));
  }, { antall, obs });
}

test('delt bilde foreslår nærmeste funn og lastes opp til AO', async ({ page }) => {
  await delBilder(page, 2);
  await aapne(page);
  let kropp: any;
  await page.route('**/api/ao-upload-image', async route => {
    kropp = route.request().postDataJSON();
    await route.fulfill({ json: { ok: true, imageId: 9, imageCount: 1 } });
  });
  const forslag = page.locator('[data-delt-forslag]');
  await expect(forslag).toHaveCount(3);
  await expect(forslag.first()).toContainText('Stokkand');
  await expect(page.locator('#delt-panel')).toContainText('1 til etter dette');
  await forslag.first().click();
  await expect(page.locator('#bm-rediger')).toBeVisible();
  await page.locator('#bm-send').click();
  await expect(page.locator('#bm-kvittering')).toBeVisible();
  expect(kropp.sightingId).toBe(1);
  expect(kropp.photo).toMatch(/^data:image\/jpeg/);
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('delteBilder_v1')!).length)).toBe(1);
});

test('delt bilde kan legges på et usendt funn', async ({ page }) => {
  await delBilder(page, 1, [{ species: { taxonName: 'Kvinand' }, count: '3', activity: 'Rastende',
    placeName: 'Mosvatnet', timestamp: '2026-11-18T10:43:00' }]);
  await aapne(page);
  const forslag = page.locator('[data-delt-forslag]').first();
  await expect(forslag).toContainText('Kvinand');
  await expect(forslag).toContainText('ikke sendt ennå');
  await forslag.click();
  await page.locator('#bilde-rediger-lag [data-brl="bruk"]').click();
  await expect(page.locator('#delt-panel')).toContainText('Bildet er lagt på funnet');
  const lagret = await page.evaluate(() => JSON.parse(localStorage.getItem('fugleobservasjoner_v1')!).observations[0].photo);
  expect(lagret).toMatch(/^data:image\/jpeg/);
  expect(await page.evaluate(() => sessionStorage.getItem('delteBilder_v1'))).toBeNull();
});
