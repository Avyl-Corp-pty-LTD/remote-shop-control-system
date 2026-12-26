import { expect, test, type Page } from '@playwright/test';
import {
  bootSignedIn,
  bridgeCall,
  expectNoCall,
  navigateInApp,
  readAttempt,
  stubOperationsRead,
  stubRpc,
  type RecordedCall,
  type SeededAttempt,
} from './support/inventory-browser';

const PRODUCT = '8c3e0000-0000-4000-8000-000000000001';
const PURCHASE = '8c3e0000-0000-4000-8000-000000000002';
const PURCHASE_LINE = '8c3e0000-0000-4000-8000-000000000003';
const RECEIPT = '8c3e0000-0000-4000-8000-000000000004';
const RECEIPT_LINE = '8c3e0000-0000-4000-8000-000000000005';

function receivePayload() {
  return {
    receiptId: RECEIPT,
    purchaseId: PURCHASE,
    lines: [
      { receiptLineId: RECEIPT_LINE, purchaseLineId: PURCHASE_LINE, quantityThousandths: '1000' },
    ],
  };
}

function emergencyPayload(supplierName: string) {
  return {
    purchaseId: PURCHASE,
    receiptId: RECEIPT,
    supplierName,
    reason: 'urgent_restock',
    paymentSource: 'till_cash',
    paymentAmountCents: '500',
    lines: [
      {
        purchaseLineId: PURCHASE_LINE,
        receiptLineId: RECEIPT_LINE,
        productId: PRODUCT,
        quantityThousandths: '1000',
        lineCostCents: null,
      },
    ],
  };
}

function recoveryPanel(page: Page) {
  return page.getByRole('region', { name: 'Unfinished inventory entries on this device' });
}

function entry(page: Page) {
  return recoveryPanel(page).getByRole('listitem').first();
}

async function openOwnerRecovery(page: Page) {
  await navigateInApp(page, '/owner/stock?view=reconciliation');
  await expect(page.getByRole('heading', { name: 'Shop Stock', exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Unfinished inventory entries on this device' }),
  ).toBeVisible();
}

async function openWorkerAccountMenu(page: Page) {
  const drawer = page.getByRole('dialog', { name: 'Worker menu' });
  if (await drawer.isVisible()) {
    await drawer.getByRole('button', { name: 'Account' }).click();
    return;
  }
  const menu = page.getByRole('button', { name: 'Menu', exact: true });
  if (await menu.isVisible()) {
    await menu.click();
    await drawer.getByRole('button', { name: 'Account' }).click();
    return;
  }
  await page.locator('.worker-sidebar-account').getByRole('button', { name: 'Account' }).click();
}

/** Owner stock RPCs answer empty so only the recovery panel is under test. */
async function stubEmptyOwnerRpc(page: Page, calls: RecordedCall[]) {
  await stubRpc(
    page,
    {
      list_stock_products: () => [],
      list_stock_reconciliation: () => [],
      list_excess_delivery_attention: () => ({
        items: [],
        hasMore: false,
        nextCursor: null,
        totalCount: '0',
      }),
      list_emergency_cost_attention: () => [],
    },
    calls,
  );
}

test('Owner closes a PREPARED entry only after explicit confirmation, and it is never sent', async ({
  page,
}) => {
  const calls: RecordedCall[] = [];
  const owner = await bootSignedIn(page, 'owner');
  await stubEmptyOwnerRpc(page, calls);
  const attempt = await bridgeCall<SeededAttempt>(page, 'seedInventoryAttempt', {
    state: 'PREPARED',
    operationType: 'purchase.receive',
    payloadVersion: 1,
    payload: receivePayload(),
  });
  const before = await readAttempt(page, attempt.attemptId);
  const sequenceBefore = await bridgeCall<number>(page, 'readDeviceNextSequence');
  expect(before?.state).toBe('PREPARED');

  await openOwnerRecovery(page);
  const item = entry(page);
  await expect(item).toContainText('Not sent');
  await expect(item).toContainText('Receive expected delivery');

  // The first click only asks; nothing is closed until the explicit confirmation.
  await item.getByRole('button', { name: 'Close: never sent' }).click();
  await expect(page.getByRole('group', { name: 'Confirm closing this entry' })).toBeVisible();
  expect((await readAttempt(page, attempt.attemptId))?.state).toBe('PREPARED');
  await page.getByRole('button', { name: 'Keep entry' }).click();
  await expect(item.getByRole('button', { name: 'Close: never sent' })).toBeVisible();
  expect((await readAttempt(page, attempt.attemptId))?.state).toBe('PREPARED');

  await item.getByRole('button', { name: 'Close: never sent' }).click();
  await page.getByRole('button', { name: 'Confirm: close, never sent' }).click();
  await expect(
    page.getByText('Closed. Nothing was recorded for that entry, and it cannot be sent again.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(recoveryPanel(page).getByText('None.')).toBeVisible();

  // Terminal local cancellation: the attempt no longer accepts a submit, and its sequence stays consumed.
  const after = await readAttempt(page, attempt.attemptId);
  expect(after).toMatchObject({ state: 'CANCELLED_NEVER_SENT', terminalOutcome: null });
  expect(after?.localSequence).toBe(before?.localSequence);
  expect(await bridgeCall<number>(page, 'readDeviceNextSequence')).toBe(sequenceBefore);
  expect(
    await bridgeCall<{ kind: string; reason?: string }>(
      page,
      'trySubmitInventoryAttempt',
      attempt.attemptId,
    ),
  ).toMatchObject({
    kind: 'refused',
  });

  // The original business operation was never sent by the Owner's recovery.
  await expectNoCall(calls, 'purchase_receive');
  expect(owner.role).toBe('owner');
});

test('a SUBMITTED entry is uncertain: Owner can check its status but cannot close, resend, edit or adopt it', async ({
  page,
}) => {
  const calls: RecordedCall[] = [];
  const operationsCalls: RecordedCall[] = [];
  await bootSignedIn(page, 'owner');
  await stubEmptyOwnerRpc(page, calls);
  await stubOperationsRead(page, [], operationsCalls);
  const attempt = await bridgeCall<SeededAttempt>(page, 'seedInventoryAttempt', {
    state: 'SUBMITTED',
    operationType: 'purchase.receive',
    payloadVersion: 1,
    payload: receivePayload(),
  });

  await openOwnerRecovery(page);
  const item = entry(page);
  await expect(item).toContainText('Sent, outcome unknown');
  await expect(item.getByRole('button', { name: 'Close: never sent' })).toHaveCount(0);
  await expect(item.locator('input, textarea, select')).toHaveCount(0);
  await expect(item.getByRole('button')).toHaveCount(1);
  await expect(item.getByRole('button', { name: 'Check status' })).toBeVisible();

  await item.getByRole('button', { name: 'Check status' }).click();
  await expect(item).toContainText(
    'The server has no record yet. Do not enter it again; check again later.',
  );
  expect(operationsCalls).toHaveLength(1);
  expect(operationsCalls[0]?.body).toContain(`operation_id=eq.${attempt.operationId}`);
  expect(operationsCalls[0]?.body).toContain(`shop_id=eq.${attempt.shopId}`);

  // Still unresolved after the check, and nothing was resent or recorded.
  expect((await readAttempt(page, attempt.attemptId))?.state).toBe('SUBMITTED');
  await expectNoCall(calls, 'purchase_receive');
  expect(
    await bridgeCall<{ kind: string }>(page, 'trySubmitInventoryAttempt', attempt.attemptId),
  ).toMatchObject({
    kind: 'refused',
  });
});

test('the recovery panel shows safe metadata only, never another actor payload', async ({
  page,
}) => {
  const calls: RecordedCall[] = [];
  await bootSignedIn(page, 'owner');
  await stubEmptyOwnerRpc(page, calls);
  await bridgeCall(page, 'seedInventoryAttempt', {
    state: 'PREPARED',
    operationType: 'purchase.record_emergency',
    payloadVersion: 2,
    payload: emergencyPayload('Marker Supplier 91'),
  });

  await openOwnerRecovery(page);
  const panel = recoveryPanel(page);
  await expect(panel.getByText('Emergency purchase', { exact: true })).toBeVisible();
  await expect(panel.getByText('Not sent')).toBeVisible();
  await expect(panel.getByText('Marker Supplier 91')).toHaveCount(0);
  await expect(panel.getByText(PRODUCT)).toHaveCount(0);
  await expect(panel.getByText(RECEIPT)).toHaveCount(0);
  await expect(page.getByText('Marker Supplier 91')).toHaveCount(0);
});

test('Worker sign-out keeps a SUBMITTED entry when cancelled, and keeps it through an explicit override', async ({
  page,
}) => {
  const calls: RecordedCall[] = [];
  const worker = await bootSignedIn(page, 'worker', () =>
    stubRpc(page, { purchase_receive: () => ({ kind: 'result', state: 'rejected' }) }, calls),
  );
  const attempt = await bridgeCall<SeededAttempt>(page, 'seedInventoryAttempt', {
    state: 'SUBMITTED',
    operationType: 'purchase.receive',
    payloadVersion: 1,
    payload: receivePayload(),
  });
  await navigateInApp(page, '/worker');
  await expect(page.getByRole('heading', { name: 'Today at E2E Shop' })).toBeVisible();

  await openWorkerAccountMenu(page);
  await page
    .getByRole('dialog', { name: 'Your account' })
    .getByRole('button', { name: 'Sign out' })
    .click();
  await expect(
    page.getByRole('heading', { name: 'A stock action is still being confirmed' }),
  ).toBeVisible();
  await expect(
    page.getByRole('dialog', { name: 'A stock action is still being confirmed' }),
  ).not.toContainText(attempt.operationId);
  await page.getByRole('button', { name: 'Stay signed in' }).click();
  await expect(
    page.getByRole('dialog', { name: 'A stock action is still being confirmed' }),
  ).toHaveCount(0);
  expect((await readAttempt(page, attempt.attemptId))?.state).toBe('SUBMITTED');
  await expect(page).not.toHaveURL(/sign-in/);

  await openWorkerAccountMenu(page);
  await page
    .getByRole('dialog', { name: 'Your account' })
    .getByRole('button', { name: 'Sign out' })
    .click();
  await page.getByRole('button', { name: 'Sign out anyway' }).click();
  await expect(page).toHaveURL(/\/sign-in$/);

  // The override signs the Worker out and does not delete, resend or close the unresolved attempt.
  expect(await readAttempt(page, attempt.attemptId)).toMatchObject({ state: 'SUBMITTED' });
  await expectNoCall(calls, 'purchase_receive');
  expect(worker.role).toBe('worker');
});

test('Worker sign-out discards an unsent entry through the explicit warning, which cancels it locally', async ({
  page,
}) => {
  const calls: RecordedCall[] = [];
  await bootSignedIn(page, 'worker', () => stubRpc(page, {}, calls));
  const attempt = await bridgeCall<SeededAttempt>(page, 'seedInventoryAttempt', {
    state: 'PREPARED',
    operationType: 'purchase.receive',
    payloadVersion: 1,
    payload: receivePayload(),
  });
  const before = await readAttempt(page, attempt.attemptId);
  const sequenceBefore = await bridgeCall<number>(page, 'readDeviceNextSequence');
  await navigateInApp(page, '/worker');
  await expect(page.getByRole('heading', { name: 'Today at E2E Shop' })).toBeVisible();

  await openWorkerAccountMenu(page);
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'A stock entry was not sent' })).toBeVisible();
  await page.getByRole('button', { name: 'Discard entry' }).click();
  await expect(page.getByRole('heading', { name: 'A stock entry was not sent' })).toHaveCount(0);

  const after = await readAttempt(page, attempt.attemptId);
  expect(after).toMatchObject({ state: 'CANCELLED_NEVER_SENT' });
  expect(after?.localSequence).toBe(before?.localSequence);
  expect(await bridgeCall<number>(page, 'readDeviceNextSequence')).toBe(sequenceBefore);
  expect(
    await bridgeCall<{ kind: string }>(page, 'trySubmitInventoryAttempt', attempt.attemptId),
  ).toMatchObject({
    kind: 'refused',
  });
  await expectNoCall(calls, 'purchase_receive');
});
