import { expect, test, type Page } from '@playwright/test';

type E2EBridge = Record<string, (...args: unknown[]) => unknown>;

/** Opens a Worker destination from the sidebar, or from the drawer on phones and portrait tablets. */
async function gotoWorkerDestination(page: Page, name: string) {
  const menu = page.getByRole('button', { name: 'Menu' });
  if (await menu.isVisible()) {
    await menu.click();
    await page
      .getByRole('navigation', { name: 'Worker menu navigation' })
      .getByRole('link', { name })
      .click();
  } else {
    await page
      .getByRole('navigation', { name: 'Worker navigation' })
      .getByRole('link', { name })
      .click();
  }
}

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

async function bootOfflineWorker(page: Page) {
  await page.addInitScript(() => {
    (window as Window & { __avylE2E_MANUAL_STARTUP__?: boolean }).__avylE2E_MANUAL_STARTUP__ = true;
  });
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  await bridgeCall(page, 'seedWorkerAuthority');
  await bridgeCall(page, 'readWorkerHomeData');
  await expect(page.getByRole('heading', { name: 'Today at E2E Shop' })).toBeVisible();
  await bridgeCall(page, 'installOfflineReady');
  await expect(page.getByRole('main').getByRole('link', { name: 'Record expense' })).toBeEnabled();
}

async function openExpense(page: Page) {
  await page.getByRole('main').getByRole('link', { name: 'Record expense' }).click();
  await expect(page.getByRole('heading', { name: 'What was the cash for?' })).toBeVisible();
}

async function enterAmount(page: Page, keys: readonly string[]) {
  for (const key of keys)
    await page
      .getByRole('button', { name: key === '.' ? 'Decimal point' : key, exact: true })
      .click();
}

test('records an offline cash expense with the save-first order and a durable queued operation', async ({
  page,
}) => {
  await bootOfflineWorker(page);
  await openExpense(page);

  await expect(page.getByRole('button', { name: /bank charges|purchase payment/i })).toHaveCount(0);
  await page.getByRole('button', { name: /Transport/ }).click();
  await expect(page.getByRole('heading', { name: 'How much cash?' })).toBeVisible();
  await enterAmount(page, ['1', '2', '.', '5']);
  await expect(page.getByRole('status', { name: 'Amount entered' })).toHaveText('R12.5');
  await page.getByRole('button', { name: 'Continue' }).click();

  // PREPARED has no physical, sequence, outbox or projection effect.
  await expect(page.getByRole('heading', { name: 'Check before you take cash.' })).toBeVisible();
  await expect(
    page.getByText('Do not take cash from the till until this expense is saved.'),
  ).toBeVisible();
  expect(await bridgeCall<unknown[]>(page, 'readOutbox')).toEqual([]);
  expect(await bridgeCall<Array<{ state: string }>>(page, 'readExpenseAttempts')).toEqual([
    expect.objectContaining({ state: 'PREPARED' }),
  ]);
  // Seeded base is R0.00, so this expense honestly drives expected cash negative.
  await expect(page.getByText(/Expected cash would be -R12\.50 after this expense/)).toBeVisible();

  await page.getByRole('button', { name: 'Save first, then take cash' }).click();
  await expect(page.getByRole('heading', { name: 'Saved on this tablet' })).toBeVisible();
  await expect(
    page.getByText('Saved on this tablet. You may take R12.50 from the till. Waiting to sync.'),
  ).toBeVisible();

  const outbox = await bridgeCall<
    Array<{
      operationType: string;
      payloadVersion: number;
      deliveryState: string;
      dependencyIds: string[];
      payload: Record<string, string>;
    }>
  >(page, 'readOutbox');
  expect(outbox).toHaveLength(1);
  expect(outbox[0]).toMatchObject({
    operationType: 'expense.record',
    payloadVersion: 2,
    deliveryState: 'QUEUED',
    dependencyIds: [],
    payload: {
      categoryCode: 'purchase_transport',
      description: 'Transport',
      amountCents: '1250',
      paymentSource: 'till_cash',
    },
  });
  expect(await bridgeCall<Array<{ state: string }>>(page, 'readExpenseAttempts')).toEqual([
    expect.objectContaining({ state: 'QUEUED' }),
  ]);

  await page.getByRole('link', { name: 'Done' }).click();
  await expect(page.getByRole('heading', { name: 'Today at E2E Shop' })).toBeVisible();
  await expect(page.getByText('1 item waiting to sync.')).toBeVisible();
  // Expected cash now lives in Operations (it is the same projected figure, never shown while closing).
  await gotoWorkerDestination(page, 'Operations');
  await expect(page.getByText('-R12.50')).toBeVisible();
});

test('Other requires a guarded note and the draft survives leaving the review', async ({
  page,
}) => {
  await bootOfflineWorker(page);
  await openExpense(page);
  await page.getByRole('button', { name: 'Other' }).click();
  await enterAmount(page, ['5']);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Add a short note' })).toBeVisible();
  await expect(page.getByText(/Do not enter personal or card details/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review' })).toBeDisabled();
  await page.getByLabel('What was the cash for?').fill('8001015009087');
  await expect(page.getByRole('alert')).toContainText('Remove long numbers');
  await page.getByLabel('What was the cash for?').fill('Bread for staff');
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByRole('heading', { name: 'Check before you take cash.' })).toBeVisible();
  await expect(page.getByText('Bread for staff')).toBeVisible();

  // Leaving without confirming keeps one durable PREPARED draft and no operation.
  await page.getByRole('link', { name: /home/i }).first().click();
  await expect(page.getByRole('heading', { name: 'Today at E2E Shop' })).toBeVisible();
  await expect(page.getByText(/You have 1 unfinished expense\. Not saved yet/)).toBeVisible();
  expect(await bridgeCall<unknown[]>(page, 'readOutbox')).toEqual([]);

  await page.getByRole('link', { name: 'Review expense' }).first().click();
  await expect(page.getByRole('heading', { name: 'Check before you take cash.' })).toBeVisible();
  await page.getByRole('button', { name: 'Discard draft' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Discard draft' }).click();
  await expect(page.getByRole('heading', { name: 'What was the cash for?' })).toBeVisible();
  expect(await bridgeCall<unknown[]>(page, 'readExpenseAttempts')).toEqual([]);
});

test('expense entry is blocked while the shop is closing and a prepared draft cannot be saved', async ({
  page,
}) => {
  await bootOfflineWorker(page);
  await openExpense(page);
  await page.getByRole('button', { name: /Utilities/ }).click();
  await enterAmount(page, ['2', '5']);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Check before you take cash.' })).toBeVisible();

  await bridgeCall(page, 'setCachedSessionState', 'closing');
  await expect(page.getByRole('button', { name: 'Save first, then take cash' })).toBeDisabled();
  expect(await bridgeCall<unknown[]>(page, 'readOutbox')).toEqual([]);
  // The shell no longer carries a Record expense control; Operations and Home re-check the gate.
  await expect(page.getByRole('button', { name: 'Save first, then take cash' })).toBeDisabled();
});

test('expense layout stays usable in portrait and landscape without horizontal overflow', async ({
  page,
}) => {
  await bootOfflineWorker(page);
  await openExpense(page);
  await page.getByRole('button', { name: /Supplies/ }).click();
  for (const size of [
    { width: 800, height: 1280 },
    { width: 1280, height: 800 },
  ]) {
    await page.setViewportSize(size);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    const key = page.getByRole('button', { name: '5', exact: true });
    const box = await key.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
});
