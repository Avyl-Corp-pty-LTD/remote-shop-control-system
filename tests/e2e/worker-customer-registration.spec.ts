import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

type E2EBridge = Record<string, (...args: unknown[]) => unknown>;

async function bridgeCall<T>(page: Page, method: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    async ({ callName, callArgs }) => {
      const bridge = (window as Window & { __avylE2E?: E2EBridge }).__avylE2E;
      if (!bridge) throw new Error('Production AVYL E2E bridge is unavailable.');
      return (await bridge[callName]!(...callArgs)) as T;
    },
    { callName: method, callArgs: args },
  );
}

test('Worker registration is usable at approved tablet and mobile sizes', async ({ page }) => {
  const screenshotDir =
    process.env.RCSS_REGISTRATION_SCREENSHOT_DIR ?? '/private/tmp/rcss-b3-worker-registration';
  mkdirSync(screenshotDir, { recursive: true, mode: 0o700 });
  await page.route('**/rest/v1/rpc/search_worker_credit_customers', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  );
  await page.addInitScript(() => {
    (window as Window & { __avylE2E_MANUAL_STARTUP__?: boolean }).__avylE2E_MANUAL_STARTUP__ = true;
  });
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  await bridgeCall(page, 'seedWorkerAuthority');
  await bridgeCall(page, 'readWorkerHomeData');
  await page.getByRole('link', { name: 'Register Customer' }).click();
  await expect(page.getByRole('heading', { name: 'Register Customer' })).toBeVisible();

  const viewports = [
    { width: 1024, height: 768 },
    { width: 820, height: 1180 },
    { width: 768, height: 1024 },
    { width: 390, height: 844 },
  ];

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    const suffix = `${viewport.width}x${viewport.height}`;
    await page.getByLabel('First name').fill('Synthetic');
    await page.getByLabel('Surname').fill('Customer');
    await page.getByLabel('Mobile number').fill('0820000000');
    await page.getByLabel('South African ID number').fill('8001015009087');
    const idInspection = page.getByLabel('I physically inspected the customer’s ID');
    await expect(
      page.getByText("Confirm that you physically inspected the customer's ID before continuing."),
    ).toBeVisible();
    await idInspection.focus();
    await idInspection.press('Space');
    await expect(idInspection).toBeChecked();
    await idInspection.press('Space');
    await expect(idInspection).not.toBeChecked();
    await expect(
      page.getByText("Confirm that you physically inspected the customer's ID before continuing."),
    ).toBeVisible();
    await idInspection.check();
    await expect(page.getByRole('button', { name: 'Review customer' })).toBeEnabled();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
    await expect
      .poll(() =>
        page
          .getByRole('navigation', { name: 'Worker navigation' })
          .evaluate((nav) => nav.scrollWidth <= nav.clientWidth),
      )
      .toBe(true);
    await page.screenshot({
      path: join(screenshotDir, `registration-details-${suffix}.png`),
      fullPage: true,
    });

    await page.getByRole('button', { name: 'Review customer' }).click();
    await expect(page.getByRole('region', { name: 'Review customer registration' })).toBeVisible();
    await page.screenshot({
      path: join(screenshotDir, `registration-review-${suffix}.png`),
      fullPage: true,
    });
    await page.getByRole('button', { name: 'Edit details' }).click();
    await page.getByLabel('First name').fill('');
    await page.getByLabel('Surname').fill('');
    await page.getByLabel('Mobile number').fill('');
    await page.getByLabel('South African ID number').fill('');
    await page.getByLabel('I physically inspected the customer’s ID').uncheck();
  }
});
