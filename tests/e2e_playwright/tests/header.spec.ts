import { test, expect } from '@playwright/test';
import { CURRENT_NEWS_SPLASH, STORAGE_KEY } from '../fixtures';

test.use({ serviceWorkers: 'block' });

// Den delte fixturen importerer storage.js med en versjonert nettleserimport
// som Playwrights Node-loader ikke løser. Hold headertestene uavhengige av den.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(({ newsKey, newsId }) => {
    localStorage.setItem(newsKey, newsId);
    localStorage.setItem('enkelAoHintRead', 'start-with-location-v1');
  }, { newsKey: STORAGE_KEY, newsId: CURRENT_NEWS_SPLASH.id });
  await page.route('**/api/**', route => route.fulfill({ json: {} }));
});

for (const width of [320, 360, 390, 430, 599]) {
  test(`headeren holder én rad på ${width}px i begge moduser og innloggingstilstander`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/');
    // Nettverkspillen vises bare utenom Hybrid, så Offline er tilfellet som
    // faktisk tar plass i raden.
    for (const nett of ['hybrid', 'offline']) {
    for (const after of [false, true]) {
      for (const online of [false, true]) {
        await page.evaluate(({ after, online, nett }) => {
          localStorage.setItem('network_mode_v1', nett);
          localStorage.setItem('afterRegistrationMode', after ? '1' : '0');
          if (online) {
            localStorage.setItem('ao_username', 'KS');
            localStorage.setItem('ao_password', 'testpassord');
          } else {
            localStorage.removeItem('ao_username');
            localStorage.removeItem('ao_password');
          }
        }, { after, online, nett });
        await page.reload();
        await expect(page.locator('#ao-status-dot')).toHaveText(online ? 'KS' : /^Logg inn$/i);
        await expect(page.locator('#mode-pill')).toHaveAccessibleName(
          after ? /Modus: Etterregistrering/ : /Modus: Felt/,
        );

        const boxes = await page.locator('.app-header').evaluate(header => {
          const rect = header.getBoundingClientRect();
          const controls = ['#mode-pill', '#offline-mode-toggle', '#ao-status-dot', '.header-menu summary'].map(selector => {
            const box = header.querySelector(selector)!.getBoundingClientRect();
            return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right };
          }).filter(box => box.width > 0);
          return { height: rect.height, y: rect.y, controls };
        });
        expect(boxes.controls.length).toBe(nett === 'hybrid' ? 3 : 4);
        expect(boxes.height).toBe(44);
        for (const box of boxes.controls) {
          expect(box.y).toBe(boxes.y);
          expect(box.height).toBeGreaterThanOrEqual(44);
          expect(box.width).toBeGreaterThanOrEqual(44);
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.right).toBeLessThanOrEqual(width);
        }
        for (let i = 0; i < boxes.controls.length - 1; i++) {
          expect(boxes.controls[i].right).toBeLessThanOrEqual(boxes.controls[i + 1].x);
        }
      }
    }
    }
  });

}

test('nettverksmodus velges i ⋯-menyen, og Offline-pillen åpner valget', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const pille = page.locator('#offline-mode-toggle');
  await expect(pille).toBeHidden();

  await page.locator('#header-menu summary').click();
  await page.getByRole('radio', { name: /Offline/ }).check();
  await expect(page.locator('#header-menu')).not.toHaveAttribute('open', '');
  await expect(pille).toBeVisible();
  await expect(pille).toContainText('Offline');
  expect(await page.evaluate(() => localStorage.getItem('network_mode_v1'))).toBe('offline');

  await pille.click();
  const hybrid = page.getByRole('radio', { name: /Hybrid/ });
  await expect(hybrid).toBeVisible();
  await expect(page.getByRole('radio', { name: /Offline/ })).toBeChecked();
  await hybrid.check();
  await expect(pille).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('network_mode_v1'))).toBe('hybrid');
});

test('mobilmenyen ligger over skjemaet og kan lukkes med Escape og trykk utenfor', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/');
  const menu = page.locator('#header-menu');
  const trigger = menu.locator('summary');
  const location = page.locator('.section-lokasjon');
  const before = await location.boundingBox();

  await trigger.press('Enter');
  const help = menu.getByRole('link', { name: 'Hjelp', exact: true });
  await expect(help).toBeVisible();
  await expect(menu.getByRole('link', { name: 'Fellestur', exact: true })).toHaveAttribute('href', '/fellestur.html');
  await expect(menu.getByRole('link', { name: 'Innstillinger', exact: true })).toHaveAttribute('href', '/settings.html');
  expect((await location.boundingBox())!.y).toBe(before!.y);
  await expect(menu.getByRole('button', { name: 'Hent liste fra en annen enhet' })).toBeVisible();
  await expect(menu.locator('#arbeidsliste-overfor')).toBeHidden();
  // Et faktisk treff i panelet, ikke bare et synlig element bak skjemaet.
  await help.click({ trial: true });
  await page.keyboard.press('Escape');
  await expect(help).toBeHidden();
  await expect(trigger).toBeFocused();

  await trigger.click();
  await page.locator('#place').click({ position: { x: 12, y: 14 } });
  await expect(help).toBeHidden();
  await expect(page.locator('#place')).toBeFocused();

  await trigger.click();
  await help.click();
  await expect(page).toHaveURL(/\/help.html$/);
});

test('modusbyttet beholder full tilgjengelig tekst på mobil', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/');
  const mode = page.locator('#mode-pill');
  await mode.press('Space');
  await expect(mode).toHaveAccessibleName(/Modus: Etterregistrering/);
  await expect(page.locator('.mode-pill-short')).toBeVisible();
  await expect(page.locator('#mode-pill-text')).toBeHidden();
  await expect(page.locator('#datetime-fields')).toBeVisible();
  await mode.press('Space');
  await expect(mode).toHaveAccessibleName(/Modus: Felt/);
  await expect(page.locator('.mode-pill-short')).toBeHidden();
  await expect(page.locator('#datetime-fields')).toBeHidden();
});

test('menypanelet følger alle tre temaer', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  for (const theme of ['light', 'dark', 'clean']) {
    await page.evaluate(theme => localStorage.setItem('ao_theme', theme), theme);
    await page.reload();
    await page.locator('#header-menu summary').click();
    const panel = page.locator('.header-menu-links');
    await expect(panel).toBeVisible();
    const colors = await panel.evaluate(nav => {
      const style = getComputedStyle(nav);
      const link = getComputedStyle(nav.querySelector('a')!);
      return { background: style.backgroundColor, text: link.color };
    });
    expect(colors.background).not.toBe('rgba(0, 0, 0, 0)');
    expect(colors.text).not.toBe(colors.background);
  }
});

test('desktop viser listeoverføring i menyen og beholder ikonlenkene', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto('/');
  await page.locator('#mode-pill').click();
  await expect(page.locator('#mode-pill-text')).toBeVisible();
  await expect(page.locator('#mode-pill-text')).toHaveText('Etterregistrering');
  const menu = page.locator('#header-menu');
  const trigger = menu.locator('summary');
  await expect(trigger).toBeVisible();
  const actions = page.locator('.header-actions');
  await expect(actions.getByRole('link', { name: 'Hjelp', exact: true })).toBeVisible();
  await expect(actions.getByRole('link', { name: 'Innstillinger', exact: true })).toBeVisible();
  // Fellestur brukes sjelden og står i ⋯-menyen, ikke som eget ikon.
  await expect(actions.locator('> a[href="/fellestur.html"]')).toHaveCount(0);
  await expect(page.locator('.section-liste [id^="arbeidsliste-"]')).toHaveCount(0);
  await trigger.press('Enter');
  await expect(menu.getByRole('link', { name: 'Fellestur', exact: true })).toBeVisible();
  await menu.getByRole('button', { name: 'Hent liste fra en annen enhet' }).press('Enter');
  await expect(page.locator('#arbeidsliste-dialog')).toBeVisible();
  await expect(menu).not.toHaveAttribute('open', '');
  await page.getByRole('button', { name: 'Lukk', exact: true }).click();
  await expect(trigger).toBeFocused();
});

// Prioriteringen i trinn-systemet: nettverksmodusen (Online/Hybrid/Offline) er
// driftsinfo man må kunne lese i felt, appnavnet er bare identitet - og logoen
// bærer den alene. Appnavnet ofres derfor i to steg FØR ordet røres.
// Grensene er målt, ikke valgt: de følger av 44px-trykkflatene. Varselbjella
// (v1.74.1) står i raden og flytter grensene for appnavnet oppover; ved 320px
// har den flyttet inn i ⋯-menyen så nettverksordet beholdes. WebKit tegner
// litt bredere enn Chromium, så breddene er valgt der begge er enige.
for (const [bredde, forventet] of [[450, 'Enkel-AO'], [410, 'EAO'], [375, 'ingen'], [360, 'ingen'], [320, 'ingen']] as const) {
  test(`${bredde}px viser appnavnet som «${forventet}» og beholder alltid nettverksordet`, async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('network_mode_v1', 'offline'));
    await page.setViewportSize({ width: bredde, height: 844 });
    await page.goto('/');
    const navn = page.locator('#app-title');

    if (forventet === 'Enkel-AO') {
      await expect(navn).toBeVisible();
      await expect(navn).toHaveText('Enkel-AO');
      await expect(navn).not.toHaveCSS('font-size', '0px');
    } else if (forventet === 'EAO') {
      // Kortformen tegnes med ::before, så elementet er synlig uten egen tekst.
      await expect(navn).toBeVisible();
      await expect(navn).toHaveCSS('font-size', '0px');
    } else {
      await expect(navn).toBeHidden();
    }

    // Uansett trinn: ordet Online/Hybrid/Offline skal stå så lenge det er mulig.
    const pill = page.locator('#offline-mode-toggle');
    await expect(pill).toContainText(/Offline/);
    await expect(pill).not.toHaveCSS('font-size', '0px');

    // Logoen er aldri forhandlingsbar.
    await expect(page.locator('.title img')).toBeVisible();
  });
}

test('nettverksordet ofres først når selv et navnløst navn ikke er nok', async ({ page }) => {
  // 280px er smalere enn noen telefon vi støtter og finnes her bare for å
  // bevise rekkefølgen: appnavnet må være borte før ordet i det hele tatt røres.
  await page.addInitScript(() => {
    localStorage.setItem('network_mode_v1', 'offline');
    localStorage.setItem('afterRegistrationMode', '1');
  });
  await page.setViewportSize({ width: 280, height: 844 });
  await page.goto('/');
  const trinn = Number(await page.locator('.app-header').getAttribute('data-komprimering'));
  expect(trinn).toBeGreaterThanOrEqual(2);
  await expect(page.locator('#app-title')).toBeHidden();
  await expect(page.locator('.title img')).toBeVisible();
});

test('headeren komprimerer aldri mer enn nødvendig', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('network_mode_v1', 'hybrid'));
  await page.setViewportSize({ width: 360, height: 844 });
  await page.goto('/');
  // Trinnet under det valgte skal faktisk renne over - ellers ga vi fra oss
  // tekst vi kunne ha beholdt.
  const resultat = await page.evaluate(() => {
    const h = document.querySelector('.app-header') as HTMLElement;
    const valgt = Number(h.dataset.komprimering);
    if (valgt === 0) return { valgt, rennerOver: null };
    h.dataset.komprimering = String(valgt - 1);
    const rennerOver = h.scrollWidth > h.clientWidth + 1;
    h.dataset.komprimering = String(valgt);
    return { valgt, rennerOver };
  });
  if (resultat.valgt > 0) expect(resultat.rennerOver).toBe(true);
});

test('varselbjella står i raden på mobil og flytter inn i ⋯-menyen når plassen tar slutt', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('network_mode_v1', 'offline'));
  await page.setViewportSize({ width: 410, height: 844 });
  await page.goto('/');
  const bjelle = page.locator('#varsler-header-btn');
  await expect(bjelle).toBeVisible();
  await expect(bjelle).toHaveAttribute('href', '/varsler.html');
  await expect(bjelle).toHaveText('🔕');
  await page.locator('#header-menu summary').click();
  await expect(page.locator('.varsler-meny-lenke')).toBeHidden();

  await page.setViewportSize({ width: 320, height: 844 });
  await page.reload();
  await expect(bjelle).toBeHidden();
  await page.locator('#header-menu summary').click();
  const menyLenke = page.locator('#header-menu').getByRole('link', { name: /Varsler/ });
  await expect(menyLenke).toBeVisible();
  await expect(menyLenke).toHaveAttribute('href', '/varsler.html');
  // Nettverksordet går foran bjella.
  await expect(page.locator('#offline-mode-toggle')).not.toHaveCSS('font-size', '0px');
});

for (const [width, navn, tekst] of [[320, 'Anne-Margrethe', 'Anne-Margre… · AO3'], [390, 'Kari', 'Kari · AO3']] as const) {
  test(`fornavnet «${navn}» får plass i toppraden på ${width}px`, async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('ao_username', 'k@example.org');
      localStorage.setItem('ao_password', 'testpassord');
      localStorage.setItem('aoModus_v1', 'ao3');
      localStorage.setItem('network_mode_v1', 'hybrid');
      localStorage.setItem('afterRegistrationMode', '1');
    });
    await page.route('**/api/ao-messages', route => route.fulfill({ json: { nyeMeldinger: 2, nyeVarsler: 0 } }));
    await page.route('**/api/ao-fornavn', route => route.fulfill({ json: { fornavn: navn } }));
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/');
    await expect(page.locator('#ao-status-dot')).toHaveText(tekst);
    await expect(page.locator('#ao-mail-link')).toBeVisible();
    await expect.poll(() => page.locator('.app-header').evaluate(h => h.scrollWidth - h.clientWidth)).toBeLessThanOrEqual(1);
    await page.locator('.app-header').screenshot({ path: test.info().outputPath('header.png') });
  });
}
