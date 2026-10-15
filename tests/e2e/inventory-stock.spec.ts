import { expect, test, type Page } from '@playwright/test';

type E2EBridge = Record<string, (...args: unknown[]) => unknown>;

const PARAFFIN = '6a1f0000-0000-4000-8000-000000000001';
const CANDLE = '6a1f0000-0000-4000-8000-000000000002';
const PURCHASE = '6a1f0000-0000-4000-8000-000000000010';
const PURCHASE_LINE = '6a1f0000-0000-4000-8000-000000000011';
const OPERATION = '6a1f0000-0000-4000-8000-000000000020';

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

async function bootWorker(page: Page, offline = true) {
  await page.addInitScript(() => {
    (window as Window & { __avylE2E_MANUAL_STARTUP__?: boolean }).__avylE2E_MANUAL_STARTUP__ = true;
  });
  // The local auth server is not part of this spec. Stub only the user lookup and refresh that the
  // bridge session install performs; RPC answers are stubbed separately by each test.
  let userId = '';
  await page.route('**/auth/v1/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/user'))
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: userId,
          aud: 'authenticated',
          role: 'authenticated',
          email: 'worker@example.test',
          app_metadata: {},
          user_metadata: {},
          created_at: new Date().toISOString(),
        }),
      });
    return route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'invalid_grant', error_description: 'E2E stub' }),
    });
  });
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  const authority = await bridgeCall<{ userId: string }>(page, 'seedWorkerAuthority');
  userId = authority.userId;
  await bridgeCall(page, 'setSupabaseIdentity', authority.userId);
  await bridgeCall(page, 'readWorkerHomeData');
  await expect(page.getByRole('heading', { name: 'Today at E2E Shop' })).toBeVisible();
  if (offline) await bridgeCall(page, 'installOfflineReady');
  return authority;
}

/** Client-side navigation: the app keeps its seeded authority and does not reload. */
async function navigateInApp(page: Page, path: string) {
  await page.evaluate((target) => {
    window.history.pushState({}, '', target);
    window.dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }, path);
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
};

/**
 * Answers the inventory RPCs with contract-shaped responses. The server rules themselves are proven by
 * the pgTAP and Node API suites; this route stub exists to exercise the production UI, client and the
 * durable attempt engine against a known server answer.
 */
async function stubRpc(
  page: Page,
  handlers: Record<string, (body: unknown) => unknown>,
  calls: string[],
) {
  await page.route('**/rest/v1/rpc/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const name = new URL(request.url()).pathname.split('/').pop() ?? '';
    calls.push(name);
    const handler = handlers[name];
    if (!handler)
      return route.fulfill({
        status: 404,
        headers: CORS,
        contentType: 'application/json',
        body: JSON.stringify({ code: 'PGRST202', message: `Not stubbed: ${name}` }),
      });
    return route.fulfill({
      status: 200,
      headers: CORS,
      contentType: 'application/json',
      body: JSON.stringify(handler(request.postDataJSON())),
    });
  });
}

const stockRows = [
  {
    productId: PARAFFIN,
    name: 'Paraffin',
    unitCode: 'litre',
    unitMaxDecimals: 3,
    isActive: true,
    isSellable: true,
    isInitialized: true,
    expectedQuantityThousandths: '4000',
    lowStockThresholdThousandths: null,
    thresholdVersion: null,
    inTransitThousandths: '0',
    lastReceiptAt: null,
  },
  {
    productId: CANDLE,
    name: 'Candle',
    unitCode: 'each',
    unitMaxDecimals: 0,
    isActive: true,
    isSellable: true,
    isInitialized: false,
    expectedQuantityThousandths: '0',
    lowStockThresholdThousandths: null,
    thresholdVersion: null,
    inTransitThousandths: '0',
    lastReceiptAt: null,
  },
];

const receivingLines = [
  {
    purchaseId: PURCHASE,
    purchaseDate: '2026-10-12',
    supplierName: 'Corner Supply',
    purchaseLineId: PURCHASE_LINE,
    productId: PARAFFIN,
    productName: 'Paraffin',
    unitCode: 'litre',
    unitMaxDecimals: 3,
    orderedThousandths: '5000',
    receivedThousandths: '0',
    remainingThousandths: '5000',
    fulfilmentState: 'open',
    isInitialized: true,
    isActive: true,
  },
];

function serverResult(state: 'accepted' | 'rejected', code: string) {
  const now = new Date().toISOString();
  return {
    kind: 'result',
    operationId: OPERATION,
    state,
    code,
    metadata: {},
    payloadHash: '0'.repeat(64),
    receivedAt: now,
    processedAt: now,
    replayed: false,
  };
}

async function readAttempts(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('avyl-remote-shop-control');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = await new Promise<unknown[]>((resolve, reject) => {
      const transaction = db.transaction('inventoryOperationAttempts', 'readonly');
      const request = transaction.objectStore('inventoryOperationAttempts').getAll();
      request.onsuccess = () => resolve(request.result as unknown[]);
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => db.close();
    });
    return rows as {
      operationType: string;
      state: string;
      terminalOutcome: string | null;
      resultCode: string | null;
    }[];
  });
}

test('Worker stock hides cached Expected while offline and visibility is unconfirmed', async ({
  page,
}) => {
  await bootWorker(page);
  const calls: string[] = [];
  await stubRpc(page, { list_stock_products: () => stockRows }, calls);
  await navigateInApp(page, '/worker/stock');
  await expect(page.getByRole('heading', { name: 'Stock' })).toBeVisible();
  await expect(page.getByText('Paraffin').first()).toBeVisible();
  await expect(page.getByText('Expected stock (system record, not counted)')).toHaveCount(0);
  await expect(page.getByText('In stock')).toHaveCount(0);
  await expect(page.getByText('Not initialized')).toHaveCount(0);
  expect(calls).toContain('list_stock_products');
});

test('Worker may render Expected after confirmed CLOSED without a count or ACTIVE grant', async ({
  page,
}) => {
  const authority = await bootWorker(page, false);
  const calls: string[] = [];
  await stubRpc(
    page,
    {
      worker_sync_snapshot_v3: () => ({
        snapshot_version: 3,
        inventory: {
          visibility: {
            sessionId: authority.sessionId,
            state: 'closed',
            visibilityGeneration: 4,
            postCount: null,
          },
        },
      }),
      list_stock_products: () => stockRows,
    },
    calls,
  );
  await navigateInApp(page, '/worker/stock');
  await expect(page.getByRole('heading', { name: 'Stock' })).toBeVisible();
  await expect(page.getByText('Expected stock (system record, not counted)').first()).toBeVisible();
  await expect(page.getByText('4.000 litre').first()).toBeVisible();
});

test('Worker completes a blind count with explicit zero and sees the server result only after acceptance', async ({
  page,
}) => {
  const authority = await bootWorker(page, false);
  let canonicalState = 'closing';
  await page.route('**/rest/v1/shop_sessions*', (route) =>
    route.fulfill({
      status: 200,
      headers: CORS,
      contentType: 'application/json',
      body: JSON.stringify({
        id: authority.sessionId,
        shop_id: authority.shopId,
        state: canonicalState,
        business_date: '2026-10-13',
        opened_at: '2026-10-13T08:00:00Z',
        closed_at: null,
        opened_by: authority.userId,
        closed_by: null,
        created_at: '2026-10-13T08:00:00Z',
      }),
    }),
  );
  await page.route('**/rest/v1/shop_session_state_history*', (route) =>
    route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: '[]' }),
  );
  const calls: string[] = [];
  const closingAttemptSeq = 2;
  const visibilityGeneration = 3;
  let countSubmitted = false;
  let submittedCountId = '';
  await stubRpc(
    page,
    {
      worker_sync_snapshot_v3: () => ({
        snapshot_version: 3,
        inventory: {
          visibility: {
            sessionId: authority.sessionId,
            state: canonicalState,
            visibilityGeneration,
            postCount: countSubmitted
              ? { countId: submittedCountId, closingAttemptSeq, visibilityGeneration }
              : null,
          },
        },
      }),
      list_count_scope: () => ({
        products: [
          {
            productId: PARAFFIN,
            name: 'Paraffin',
            unitCode: 'litre',
            unitMaxDecimals: 3,
            isActive: true,
          },
        ],
        blindContext: {
          sessionId: authority.sessionId,
          closingAttemptSeq,
          visibilityGeneration,
          contextId: '6a1f0000-0000-4000-8000-000000000099',
        },
      }),
      stock_count_submit: (body) => {
        countSubmitted = true;
        submittedCountId = (body as { p_envelope: { payload: { countId: string } } }).p_envelope
          .payload.countId;
        return {
          state: 'accepted',
          code: 'stock_count_recorded',
          operationId: (body as { operationId: string }).operationId,
        };
      },
      get_stock_count_result: (body) => ({
        visibility: 'revealed_post_window',
        countId: (body as { p_count_id: string }).p_count_id,
        sessionId: authority.sessionId,
        closingAttemptSeq,
        visibilityGeneration,
        lines: [
          {
            productId: PARAFFIN,
            productName: 'Paraffin',
            unitCode: 'litre',
            unitMaxDecimals: 3,
            expectedThousandths: '4000',
            countedThousandths: '0',
            differenceThousandths: '-4000',
          },
        ],
      }),
    },
    calls,
  );
  await navigateInApp(page, '/worker/stock-count');
  await expect(page.getByRole('heading', { name: 'Stock count' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Paraffin' })).toBeVisible();
  await expect(page.getByText(/Expected 4\.000/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Confirm zero' }).click();
  await page.getByRole('button', { name: 'Review count' }).click();
  await expect(page.getByRole('button', { name: 'Confirm and submit count' })).toBeDisabled();
  await page.getByLabel('I have finished counting every product').check();
  await page.getByRole('button', { name: 'Confirm and submit count' }).click();
  await expect(page.getByRole('heading', { name: 'Your count result' })).toBeVisible();
  await expect(page.getByText(/Expected 4\.000 · Counted 0\.000/)).toBeVisible();
  expect(calls).toContain('stock_count_submit');
  expect(calls).toContain('get_stock_count_result');
  canonicalState = 'active';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('heading', { name: 'Your count result' })).toHaveCount(0);
  await expect(page.getByText(/Expected 4\.000 · Counted 0\.000/)).toHaveCount(0);
});

test('Worker count waits for this tablet’s unresolved physical Sale to sync', async ({ page }) => {
  const authority = await bootWorker(page, false);
  const queued = await bridgeCall<{ operationType: string; deliveryState: string }>(
    page,
    'enqueueSale',
  );
  expect(queued).toMatchObject({ operationType: 'sale.create', deliveryState: 'QUEUED' });
  await page.route('**/rest/v1/shop_sessions*', (route) =>
    route.fulfill({
      status: 200,
      headers: CORS,
      contentType: 'application/json',
      body: JSON.stringify({
        id: authority.sessionId,
        shop_id: authority.shopId,
        state: 'closing',
        business_date: '2026-10-13',
        opened_at: '2026-10-13T08:00:00Z',
        closed_at: null,
        opened_by: authority.userId,
        closed_by: null,
        created_at: '2026-10-13T08:00:00Z',
      }),
    }),
  );
  await page.route('**/rest/v1/shop_session_state_history*', (route) =>
    route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: '[]' }),
  );
  const calls: string[] = [];
  await stubRpc(
    page,
    {
      worker_sync_snapshot_v3: () => ({
        snapshot_version: 3,
        inventory: {
          visibility: {
            sessionId: authority.sessionId,
            state: 'closing',
            visibilityGeneration: 3,
            postCount: null,
          },
        },
      }),
      list_count_scope: () => ({
        products: [
          {
            productId: authority.productId,
            name: 'Flour',
            unitCode: 'bag',
            unitMaxDecimals: 0,
            isActive: true,
          },
        ],
        blindContext: {
          sessionId: authority.sessionId,
          closingAttemptSeq: 2,
          visibilityGeneration: 3,
          contextId: '6a1f0000-0000-4000-8000-000000000099',
        },
      }),
    },
    calls,
  );

  await navigateInApp(page, '/worker/stock-count');
  await expect(page.getByRole('heading', { name: 'Stock count' })).toBeVisible();
  await expect(
    page.getByText(/1 pending physical sale need to sync before counting/),
  ).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Flour' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Confirm and submit count' })).toHaveCount(0);
  expect(calls).toContain('list_count_scope');
  expect(calls).not.toContain('stock_count_submit');
});

test('Receiving is refused by the server when the remaining quantity has changed, and the refusal is kept as a terminal local attempt', async ({
  page,
}) => {
  await bootWorker(page);
  const calls: string[] = [];
  await stubRpc(
    page,
    {
      list_receiving_lines: () => receivingLines,
      list_stock_products: () => stockRows,
      purchase_receive: () => serverResult('rejected', 'quantity_exceeds_remaining'),
    },
    calls,
  );
  await navigateInApp(page, '/worker/receive');
  await expect(page.getByRole('heading', { name: 'Receive expected delivery' })).toBeVisible();
  await page.getByRole('button', { name: /Corner Supply/ }).click();
  await page.getByRole('button', { name: 'Received' }).click();
  await page.getByRole('button', { name: 'Review receipt' }).click();
  await page.getByRole('button', { name: 'Record receipt' }).click();
  await expect(
    page.getByText('That is more than still expected. Nothing was added to stock.'),
  ).toBeVisible();
  expect(calls.filter((name) => name === 'purchase_receive')).toHaveLength(1);
  const attempts = (await readAttempts(page)).filter(
    (row) => row.operationType === 'purchase.receive',
  );
  expect(attempts).toHaveLength(1);
  expect(attempts[0]).toMatchObject({
    state: 'TERMINAL',
    terminalOutcome: 'REJECTED',
    resultCode: 'quantity_exceeds_remaining',
  });
});

test('An emergency purchase is recorded through the durable attempt and reports the server result', async ({
  page,
}) => {
  await bootWorker(page);
  const calls: string[] = [];
  await stubRpc(
    page,
    {
      list_stock_products: () => stockRows,
      purchase_record_emergency: () => serverResult('accepted', 'emergency_purchase_recorded'),
    },
    calls,
  );
  await navigateInApp(page, '/worker/emergency');
  await expect(page.getByRole('heading', { name: 'Emergency purchase' })).toBeVisible();
  await page.getByLabel('Supplier name').fill('Corner Supply');
  await page.getByRole('button', { name: 'Urgent restock' }).click();
  await page.getByRole('button', { name: 'Add Paraffin' }).click();
  await page.getByLabel('Quantity').fill('2');
  await page.getByLabel('Recorded cost (cents, leave empty if unknown)').fill('');
  await page.getByLabel('Amount paid (cents)').fill('500');
  await page.getByRole('button', { name: 'Till cash' }).click();
  await page.getByRole('button', { name: 'Review purchase' }).click();
  await expect(page.getByText(/Till cash will decrease by/)).toBeVisible();
  await page.getByRole('button', { name: 'Record emergency purchase' }).click();
  await expect(page.getByText('Emergency purchase recorded.')).toBeVisible();
  expect(calls.filter((name) => name === 'purchase_record_emergency')).toHaveLength(1);
  const attempts = (await readAttempts(page)).filter(
    (row) => row.operationType === 'purchase.record_emergency',
  );
  expect(attempts).toHaveLength(1);
  expect(attempts[0]).toMatchObject({
    state: 'TERMINAL',
    terminalOutcome: 'ACCEPTED',
    resultCode: 'emergency_purchase_recorded',
  });
});

test('Emergency purchase is withheld offline: the review cannot be recorded, and no attempt is created', async ({
  page,
  context,
}) => {
  await bootWorker(page);
  const calls: string[] = [];
  await stubRpc(page, { list_stock_products: () => stockRows }, calls);
  await navigateInApp(page, '/worker/emergency');
  await expect(page.getByRole('heading', { name: 'Emergency purchase' })).toBeVisible();
  await page.getByLabel('Supplier name').fill('Corner Supply');
  await page.getByRole('button', { name: 'Urgent restock' }).click();
  await page.getByRole('button', { name: 'Add Paraffin' }).click();
  await page.getByLabel('Quantity').fill('2');
  await page.getByLabel('Amount paid (cents)').fill('500');
  await page.getByRole('button', { name: 'Till cash' }).click();

  // Going offline, then installing the offline-ready state, is the order the app's connectivity handling expects.
  await context.setOffline(true);
  await bridgeCall(page, 'installOfflineReady');
  await page.getByRole('button', { name: 'Review purchase' }).click();
  await expect(page.getByRole('alert')).toContainText('Emergency purchases need a connection');
  await expect(page.getByRole('button', { name: 'Record emergency purchase' })).toBeDisabled();
  expect(calls.filter((name) => name === 'purchase_record_emergency')).toHaveLength(0);
  expect(await bridgeCall<unknown[]>(page, 'readRecoveryEntries')).toHaveLength(0);
});
