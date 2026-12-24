import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';

const fixture = (name: string) => join(__dirname, 'fixtures', name);
const api = 'http://127.0.0.1:52442';

test.beforeEach(async ({ page, baseURL }) => {
  // Keep the real upload, validation, job and subscription paths local.
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL && url.pathname === '/config.js') {
      return route.fulfill({
        contentType: 'application/javascript',
        body: 'window.ANTARES_CONFIG = ' + JSON.stringify({ apiBaseUrl: api }),
      });
    }
    if (url.origin === api && url.pathname === '/targets/info')
      return route.fulfill({ status: 404 });
    if (url.origin === baseURL || url.origin === api) return route.continue();
    return route.abort();
  });
});

async function openUpload(page: Page, path: string) {
  await page.goto(path);
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
}

async function choose(page: Page, name: string, button = 'Choose file') {
  const picker = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: button }).click();
  await (await picker).setFiles(fixture(name));
}

test('Home validates the chosen file before opening Select and extracts its transit', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 610 });
  await openUpload(page, '/');
  await choose(page, 'kepler_llc.fits');
  await expect(page.getByText('Validating your file')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeInViewport();
  await expect(page).toHaveURL('/');
  await expect(page).toHaveURL('/select');
  await expect(
    page.getByRole('heading', { name: 'KIC 12345678' }),
  ).toBeVisible();
  const summary = page.locator('an-upload-summary');
  await expect(summary).toContainText('kepler_llc.fits');
  await expect(summary).toContainText('Kepler, quarter 6');
  await expect(summary).toContainText('1,440');
  await expect(page.getByText('Download all data points')).toHaveCount(0);

  const extract = page.waitForRequest(api + '/pipeline/extract');
  await page
    .getByRole('button', {
      name: 'Extract lightcurve features from file',
      exact: true,
    })
    .click();
  expect((await extract).postDataJSON()).toEqual({
    upload_token: expect.any(String),
  });
  await page.getByRole('link', { name: 'Continue to processing' }).click();
  const table = page.locator('an-features-preview table');
  const candidate = table.locator('tbody tr').first();
  await expect(candidate).toBeVisible({ timeout: 45_000 });
  const columns = await table.locator('th').allTextContents();
  const period = columns.findIndex((name) => name.trim() === 'period_days');
  expect(period).toBeGreaterThanOrEqual(0);
  const days = await candidate.locator('td').nth(period).innerText();
  expect(Number(days)).toBeCloseTo(3, 1);
});

test('Select cancels validation and returns to the drop zone', async ({
  page,
}) => {
  await openUpload(page, '/select');
  await choose(page, 'tess_lc.fits');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('Drop a .fits file here')).toBeVisible();
  await expect(page.locator('an-upload-summary')).toHaveCount(0);
});

test('Select rejects multiple files, accepts a dropped TESS curve and removes it', async ({
  page,
}) => {
  await openUpload(page, '/select');
  const zone = page.getByText('Drop a .fits file here');
  await zone.drop({
    files: [fixture('kepler_llc.fits'), fixture('tess_lc.fits')],
  });
  await expect(page.getByText('Choose one file at a time.')).toBeVisible();
  await zone.drop({ files: fixture('tess_lc.fits') });
  await expect(
    page.getByRole('heading', { name: 'TIC 87654321' }),
  ).toBeVisible();
  const summary = page.locator('an-upload-summary');
  await expect(summary).toContainText('tess_lc.fits');
  await expect(summary).toContainText('TESS, sector 12');
  const revoked = page.waitForResponse(api + '/uploads/remove');
  await page.getByRole('button', { name: 'Remove file' }).click();
  expect((await revoked).status()).toBe(204);
  await expect(zone).toBeVisible();
  await expect(summary).toHaveCount(0);
});

test('Home stays put after a pixel file or a missing identity and allows another choice', async ({
  page,
}) => {
  await openUpload(page, '/');
  await page
    .getByText('Drop a .fits file here')
    .drop({ files: fixture('pixels.fits') });
  await expect(page.getByText(/target pixel file/)).toBeVisible();
  await expect(page.getByText(/failed check 2 of 5/)).toBeVisible();
  const body = page.locator('an-welcome > section > div').last();
  await expect(body).toHaveCSS('overflow-y', 'visible');
  expect(
    await body.evaluate((el) => el.scrollHeight - el.clientHeight),
  ).toBeLessThanOrEqual(1);
  await expect(
    page.getByRole('button', { name: 'Choose another file' }),
  ).toBeInViewport();
  await expect(page).toHaveURL('/');
  await choose(page, 'missing-star.fits', 'Choose another file');
  await expect(page.getByText(/failed check 5 of 5/)).toBeVisible();
  await expect(page).toHaveURL('/');
  await choose(page, 'tess_lc.fits', 'Choose another file');
  await expect(page).toHaveURL('/select');
  await expect(page.locator('an-upload-summary')).toContainText('tess_lc.fits');
});

test('Select keeps the sky in place across selection modes', async ({
  page,
}) => {
  await page.goto('/select');
  const sky = page.locator('an-sky-viewer');
  await expect(sky).toBeVisible();
  for (const width of [390, 768, 900, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const bounds = await sky.boundingBox();
    for (const mode of ['manual', 'upload', 'aladin']) {
      const button = page.locator('[data-mode=' + mode + ']');
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      expect
        .soft(await sky.boundingBox(), width + 'px ' + mode)
        .toEqual(bounds);
    }
  }
});

test('a VarAstro-style single night fails coverage even with over 50 samples', async ({
  page,
}) => {
  await openUpload(page, '/select');
  await choose(page, 'varastro-night.fits');
  await expect(page.getByText(/failed check 4 of 5/)).toBeVisible();
  await expect(page.getByText(/at least 50 usable points/)).toBeVisible();
  const hint = page.getByRole('button', {
    name: 'Help for Enough data to search for transits',
  });
  const card = page.locator('an-select section[aria-label]');
  await expect(card).toHaveCSS('overflow-y', 'visible');
  expect(
    await card.evaluate((el) => el.scrollHeight - el.clientHeight),
  ).toBeLessThanOrEqual(1);
  const row = page.getByRole('listitem').filter({ has: hint });
  const muted = await row.evaluate((el) => getComputedStyle(el).color);
  const label = await row
    .getByText('Enough data to search for transits', { exact: true })
    .boundingBox();
  const icon = await hint.boundingBox();
  expect(icon!.x).toBeGreaterThanOrEqual(label!.x + label!.width - 1);
  await expect(hint).toHaveCSS('color', muted);
  await hint.hover();
  await expect(hint).toHaveCSS('color', muted);
  await expect(page.getByRole('tooltip')).toContainText('1.5 days');
  await page.locator('[data-mode=aladin]').click();
  await page.locator('[data-mode=upload]').click();
  await hint.focus();
  await expect(page.getByRole('tooltip')).toContainText('TESS');
  await expect(page.locator('an-upload-summary')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Choose another file' }),
  ).toBeVisible();
});

for (const path of ['/', '/select']) {
  test(
    path + ' keeps the card and tabs fixed across selection modes',
    async ({ page }) => {
      await page.goto(path);
      const tabs = page.locator('an-mode-switch');
      const card = page.locator(
        path === '/' ? 'an-welcome > section' : 'an-select section[aria-label]',
      );
      await expect(tabs).toBeVisible();
      for (const width of [390, 652, 900, 1440]) {
        await page.setViewportSize({
          width,
          height: width === 390 ? 610 : 900,
        });
        const tabBounds = await tabs.boundingBox();
        let cardBounds;
        for (const mode of ['aladin', 'manual', 'upload', 'aladin']) {
          const button = tabs.locator('[data-mode=' + mode + ']');
          await button.click();
          await expect(button).toHaveAttribute('aria-pressed', 'true');
          const label = width + 'px ' + mode;
          expect
            .soft(await tabs.boundingBox(), label + ' tabs')
            .toEqual(tabBounds);
          if (path === '/select' && mode === 'aladin') continue;
          await expect(card).toBeVisible();
          cardBounds ??= await card.boundingBox();
          expect
            .soft(await card.boundingBox(), label + ' card')
            .toEqual(cardBounds);
        }
      }
    },
  );
}

for (const path of ['/', '/select']) {
  test(
    path + ' keeps one validation running when switching modes',
    async ({ page }) => {
      await openUpload(page, path);
      let sends = 0;
      page.on('request', (req) => {
        if (req.url() === api + '/uploads' && req.method() === 'POST') sends++;
      });
      const card = page.locator(
        path === '/' ? 'an-welcome > section' : 'an-select section[aria-label]',
      );
      const before = await card.boundingBox();
      const body =
        path === '/' ? page.locator('an-welcome > section > div').last() : card;
      await choose(page, 'tess_lc.fits');
      await expect(page.getByText('Validating your file')).toBeVisible();
      expect((await card.boundingBox())!.height).toBeGreaterThan(
        before!.height,
      );
      expect(
        await body.evaluate((el) => el.scrollHeight - el.clientHeight),
      ).toBeLessThanOrEqual(1);
      await page.locator('[data-mode=manual]').click();
      await expect(page.locator('an-manual-select')).toBeVisible();
      expect(await card.boundingBox()).toEqual(before);
      await page.locator('[data-mode=upload]').click();
      await expect(page.getByText('tess_lc.fits')).toBeVisible({
        timeout: 3000,
      });
      await expect(
        page.getByRole('heading', { name: 'TIC 87654321' }),
      ).toBeVisible({ timeout: 8000 });
      expect(sends).toBe(1);
    },
  );
}
