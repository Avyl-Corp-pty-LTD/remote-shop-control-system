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

async function bootWorker(page: Page) {
  await page.addInitScript(() => {
    (window as Window & { __avylE2E_MANUAL_STARTUP__?: boolean }).__avylE2E_MANUAL_STARTUP__ = true;
  });
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  const authority = await bridgeCall<{ userId: string }>(page, 'seedWorkerAuthority');
  await bridgeCall(page, 'readWorkerHomeData');
  await expect(page.getByRole('heading', { name: 'Today at E2E Shop' })).toBeVisible();
  return authority;
}

test('Worker Home shows operational status and preserves queued work when sign-out is cancelled', async ({
  page,
}) => {
  const authority = await bootWorker(page);
  await expect(page.getByRole('heading', { name: 'Shop open' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New sale' })).toHaveCount(2);
  await expect(
    page
      .getByRole('navigation', { name: 'Worker navigation' })
      .getByRole('button', { name: 'New sale' }),
  ).toBeDisabled();
  await expect(
    page.locator('.worker-next-action').getByRole('button', { name: 'New sale' }),
  ).toBeDisabled();
  await expect(
    page.getByRole('navigation', { name: 'Worker navigation' }).getByText('Home'),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: /Owner|Catalogue|Prices|Users|Recovery/i }),
  ).toHaveCount(0);

  const row = await bridgeCall<{ operationId: string }>(page, 'enqueueSale', {
    userId: authority.userId,
  });
  await expect(page.getByText('1 item waiting to sync.')).toBeVisible();
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText(/Some work is still waiting to sync \(1\)/)).toBeVisible();
  await expect(page.locator('body')).not.toContainText(row.operationId);
  await dialog.getByRole('button', { name: 'Stay signed in' }).click();

  expect(
    await bridgeCall<Array<{ operationId: string; deliveryState: string }>>(page, 'readOutbox'),
  ).toEqual([expect.objectContaining({ operationId: row.operationId, deliveryState: 'QUEUED' })]);
  await expect(page.getByRole('heading', { name: 'Today at E2E Shop' })).toBeVisible();
});

test('Worker navigation moves to a bottom bar in portrait and a side rail in landscape', async ({
  page,
}) => {
  await bootWorker(page);
  const navigation = page.getByRole('navigation', { name: 'Worker navigation' });
  await page.setViewportSize({ width: 800, height: 1280 });
  await expect
    .poll(() => navigation.evaluate((element) => getComputedStyle(element).position))
    .toBe('fixed');
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect
    .poll(() => navigation.evaluate((element) => getComputedStyle(element).position))
    .toBe('static');
});

test('expired Worker session reaches sign-in without deleting saved work', async ({ page }) => {
  const authority = await bootWorker(page);
  const row = await bridgeCall<{ operationId: string }>(page, 'enqueueSale', {
    userId: authority.userId,
  });
  await bridgeCall(page, 'installAuthExpiredForTest');

  await expect(page.getByRole('heading', { name: 'Your session has expired' })).toBeVisible();
  await page.getByRole('link', { name: 'Sign in again' }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Today at E2E Shop' })).toHaveCount(0);
  expect(
    await bridgeCall<Array<{ operationId: string; deliveryState: string }>>(page, 'readOutbox'),
  ).toEqual([expect.objectContaining({ operationId: row.operationId, deliveryState: 'QUEUED' })]);
});

test('saved items remain readable after reload without restoring offline creation authority', async ({
  page,
}) => {
  const authority = await bootWorker(page);
  const row = await bridgeCall<{ operationId: string }>(page, 'enqueueSale', {
    userId: authority.userId,
  });

  await page.reload();
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');

  expect(await bridgeCall<boolean>(page, 'runtimeCreationGrantIsAbsentForTest')).toBe(true);
  const items = await bridgeCall<Array<{ type: string; totalCents: string | null; state: string }>>(
    page,
    'readOwnWorkerSavedItems',
  );
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    type: 'Sale',
    totalCents: '100',
    state: 'Saved. Waiting to send.',
  });
  expect(JSON.stringify(items)).not.toContain(row.operationId);
});

test('offline sign-out warns that a connection is required before another sign-in', async ({
  page,
}) => {
  await bootWorker(page);
  await bridgeCall(page, 'installOfflineReady');
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByRole('heading', { name: 'Cannot sign back in until connected' }),
  ).toBeVisible();
  await expect(dialog).toContainText('Connect to the internet before signing in again.');
  await expect(dialog.getByRole('button', { name: 'Sign out anyway' })).toBeEnabled();
});

test('visible Worker runtime advances its clock high-water on the five-minute heartbeat', async ({
  page,
}) => {
  await page.clock.install({ time: new Date() });
  await bootWorker(page);
  const before = await bridgeCall<{ lastObservedAt: string }>(page, 'readDeviceClock');
  const baseline = Date.parse(before.lastObservedAt);
  await page.clock.fastForward(5 * 60_000);
  await expect
    .poll(async () => {
      const clock = await bridgeCall<{ lastObservedAt: string }>(page, 'readDeviceClock');
      return Date.parse(clock.lastObservedAt);
    })
    .toBeGreaterThanOrEqual(baseline + 5 * 60_000);
});
