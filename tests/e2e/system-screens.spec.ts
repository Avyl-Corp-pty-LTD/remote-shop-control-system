import { expect, test, type Page } from '@playwright/test';

/**
 * LUNA system screens, exercised in a real browser against the production build.
 * Each transient state is genuinely held in place (a script or an auth request is paused), so what is
 * screenshotted is the state the person would actually see, not a mock-up.
 */
const SHOTS = process.env.SYSTEM_SCREENS_OUT ?? 'test-results-system-screens/shots';

async function shot(page: Page, name: string) {
  await page.screenshot({
    path: `${SHOTS}/${test.info().project.name}-${name}.png`,
    animations: 'disabled',
  });
}

/**
 * While the app script is still being downloaded the page is "loading", and Playwright's own screenshot
 * waits for it to settle. A direct DevTools capture takes the picture of exactly what is on screen.
 */
async function shotWhileLoading(page: Page, name: string) {
  const session = await page.context().newCDPSession(page);
  const { data } = await session.send('Page.captureScreenshot', { format: 'png' });
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(`${SHOTS}/${test.info().project.name}-${name}.png`, Buffer.from(data, 'base64'));
}

async function noHorizontalScroll(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

async function brandBackground(page: Page, selector: string) {
  const style = await page
    .locator(selector)
    .first()
    .evaluate((el) => {
      const css = getComputedStyle(el);
      return { image: css.backgroundImage, colour: css.backgroundColor };
    });
  expect(style.image).toContain('luna-background.webp');
}

/** A stored session whose access token has expired, so a refresh request is genuinely needed. */
async function seedExpiredSession(page: Page) {
  await page.addInitScript(() => {
    const expired = Math.floor(Date.now() / 1000) - 3600;
    localStorage.setItem(
      'avyl-remote-shop-auth-v1',
      JSON.stringify({
        access_token: 'expired.access.token',
        refresh_token: 'stub-refresh-token',
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: expired,
        user: {
          id: '00000000-0000-4000-8000-000000000001',
          aud: 'authenticated',
          role: 'authenticated',
          email: 'stub@example.test',
          app_metadata: {},
          user_metadata: {},
          created_at: new Date().toISOString(),
        },
      }),
    );
  });
}

function pausedAuth(page: Page, status: number) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requests: string[] = [];
  void page.route('**/auth/v1/**', async (route) => {
    requests.push(new URL(route.request().url()).pathname);
    await gate;
    await route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(
        status >= 500
          ? { error: 'server_error', error_description: 'E2E stub unavailable' }
          : { error: 'invalid_grant', error_description: 'E2E stub: session expired' },
      ),
    });
  });
  return { release, requests };
}

test.describe('LUNA system screens', () => {
  test('before the app script loads, a refresh shows the LUNA start-up, never a blank white page', async ({
    page,
  }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/assets/*.js', async (route) => {
      await gate;
      await route.continue();
    });
    const navigation = page.goto('/owner', { waitUntil: 'commit' });
    const splash = page.locator('.luna-boot');
    await expect(splash).toBeVisible();
    await expect(splash).toContainText('Starting LUNA…');
    await expect(page).toHaveTitle('LUNA');
    await brandBackground(page, '.luna-boot');
    await expect(page.locator('img[src="/brand/luna/luna-symbol.png"]')).toBeVisible();
    expect(await page.locator('body').innerText()).not.toMatch(/AVYL|shop|owner|worker/iu);
    await noHorizontalScroll(page);
    await shotWhileLoading(page, '1-static-startup-before-script');
    release();
    await navigation;
  });

  test('if the app script cannot be downloaded, the start-up says so and offers a reload (no endless "Starting")', async ({
    page,
  }) => {
    await page.route('**/assets/*.js', (route) => route.abort('failed'));
    await page.goto('/owner', { waitUntil: 'domcontentloaded' });
    const splash = page.locator('.luna-boot');
    await expect(splash).toContainText('LUNA could not load. Check your connection, then reload.');
    await expect(splash).not.toContainText('Starting LUNA…');
    const reload = page.getByRole('button', { name: 'Reload LUNA' });
    await expect(reload).toBeVisible();
    await noHorizontalScroll(page);
    await shot(page, '1b-startup-script-download-failed');
    // Reload works once the connection is back.
    await page.unroute('**/assets/*.js');
    await reload.click();
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  });

  test('refreshing a protected Owner page shows the branded access check, then a definitive state', async ({
    page,
  }) => {
    await seedExpiredSession(page);
    const auth = pausedAuth(page, 400);
    await page.goto('/owner/stock?view=costing', { waitUntil: 'domcontentloaded' });

    const heading = page.getByRole('heading', { name: 'Checking your access…' });
    await expect(heading).toBeVisible();
    await expect(page.getByRole('status')).toContainText('Preparing your LUNA workspace.');
    await brandBackground(page, '.luna-system-page');
    await expect(page.locator('.luna-system-spin')).toBeVisible();
    // No protected workspace, navigation, shop or legacy header while authority is unknown.
    await expect(page.getByRole('navigation')).toHaveCount(0);
    await expect(page.getByText('AVYL Digital Labs')).toHaveCount(0);
    expect(await page.locator('body').innerText()).not.toMatch(/AVYL|Sign out|Stock Valuation/u);
    await noHorizontalScroll(page);
    await shot(page, '2-auth-check-refresh-owner-deep-link');

    // The check must end: once the server gives a definitive answer, the loading screen goes away.
    auth.release();
    await expect(heading).toHaveCount(0, { timeout: 20_000 });
    await expect(page.locator('h1').first()).toHaveText(/Sign in|Please sign in again/u);
    await noHorizontalScroll(page);
    await shot(page, '3-after-definitive-expiry');
  });

  test('refreshing a protected Worker page shows the branded LUNA startup, not Worker content', async ({
    page,
  }) => {
    await seedExpiredSession(page);
    const auth = pausedAuth(page, 400);
    await page.goto('/worker/sale', { waitUntil: 'domcontentloaded' });
    await expect(
      page.getByRole('heading', { name: /Starting LUNA…|Checking your access…/u }),
    ).toBeVisible();
    await brandBackground(page, '.luna-system-page');
    expect(await page.locator('body').innerText()).not.toMatch(/AVYL|Today at/u);
    await noHorizontalScroll(page);
    await shot(page, '4-startup-refresh-worker-deep-link');
    auth.release();
    await expect(
      page.getByRole('heading', { name: /Starting LUNA…|Checking your access…/u }),
    ).toHaveCount(0, {
      timeout: 20_000,
    });
  });

  test('a temporary network failure while checking access is a retryable error, not an endless spinner or a sign-out', async ({
    page,
  }) => {
    await seedExpiredSession(page);
    // The auth library retries a failing refresh for up to ~30s before it reports a failure; the screen
    // truthfully says "Checking" for that bounded window and then must end in a definitive state.
    test.setTimeout(120_000);
    const auth = pausedAuth(page, 503);
    await page.goto('/owner', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Checking your access…' })).toBeVisible();
    auth.release();
    await expect(page.getByRole('heading', { name: 'Checking your access…' })).toHaveCount(0, {
      timeout: 75_000,
    });
    const heading = page.locator('h1').first();
    await expect(heading).toBeVisible();
    await brandBackground(page, '.luna-system-page');
    await noHorizontalScroll(page);
    await shot(page, '5-network-failure-state');
    // The person is not signed out: the stored session is still there to retry with.
    expect(
      await page.evaluate(() => localStorage.getItem('avyl-remote-shop-auth-v1')),
    ).not.toBeNull();
  });

  test('an unknown address shows a branded Page not found with a way home', async ({ page }) => {
    await page.goto('/this-page-does-not-exist');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await brandBackground(page, '.luna-system-page');
    const home = page.getByRole('link', { name: 'Go to LUNA home' });
    await expect(home).toHaveAttribute('href', '/');
    await noHorizontalScroll(page);
    await shot(page, '6-page-not-found');
    await home.click();
    await expect(page).not.toHaveURL(/this-page-does-not-exist/u);
  });

  test('an unexpected failure shows the LUNA recovery screen, hides the error and stays usable', async ({
    page,
  }) => {
    await page.goto('/e2e-crash');
    await expect(page.getByRole('heading', { name: 'Something went wrong' })).toBeVisible();
    await brandBackground(page, '.luna-system-page');
    expect(await page.locator('body').innerText()).not.toMatch(/e2e deliberate render failure/u);
    await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reload LUNA' })).toBeVisible();
    await noHorizontalScroll(page);
    await shot(page, '7-error-boundary-recovery');
    // Retry that fails again stays on the recovery screen rather than going blank.
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('heading', { name: 'Something went wrong' })).toBeVisible();
  });

  test('reduced motion stops the spinner but keeps the status announced', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await seedExpiredSession(page);
    const auth = pausedAuth(page, 400);
    await page.goto('/owner', { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: 'Checking your access…' })).toBeVisible();
    const animation = await page
      .locator('.luna-system-spin')
      .evaluate((el) => getComputedStyle(el).animationName);
    expect(animation).toBe('none');
    await expect(page.getByRole('status')).toContainText('Preparing your LUNA workspace.');
    await shot(page, '8-reduced-motion-access-check');
    auth.release();
  });

  test('the sign-in page keeps the same LUNA identity as the system screens', async ({ page }) => {
    await page.goto('/sign-in');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await brandBackground(page, '.luna-onboarding-page');
    await noHorizontalScroll(page);
    await shot(page, '9-sign-in-reference');
  });
});
