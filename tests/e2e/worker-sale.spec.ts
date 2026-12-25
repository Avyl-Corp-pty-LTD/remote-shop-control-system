import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';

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

async function readCreditRecoveryClaim(page: Page, scopeId: string): Promise<unknown> {
  return page.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('avyl-remote-shop-control');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const value = await new Promise<unknown>((resolve, reject) => {
      const transaction = db.transaction('creditRecoveryClaims', 'readonly');
      const request = transaction.objectStore('creditRecoveryClaims').get(id);
      request.onsuccess = () => resolve(request.result ?? null);
      request.onerror = () => reject(request.error);
      transaction.oncomplete = () => db.close();
    });
    return value;
  }, scopeId);
}

async function bootOfflineWorker(page: Page) {
  await page.addInitScript(() => {
    (window as Window & { __avylE2E_MANUAL_STARTUP__?: boolean }).__avylE2E_MANUAL_STARTUP__ = true;
  });
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  const authority = await bridgeCall<{ userId: string }>(page, 'seedWorkerAuthority');
  await bridgeCall(page, 'readWorkerHomeData');
  await expect(page.getByRole('heading', { name: 'Today at E2E Shop' })).toBeVisible();
  await bridgeCall(page, 'installOfflineReady');
  await expect(page.getByRole('main').getByRole('link', { name: 'New sale' })).toBeEnabled();
  await page.locator('.worker-luna-sale').getByRole('link', { name: 'New sale' }).click();
  await expect(page.getByRole('heading', { name: 'New sale' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Add E2E test item/ })).toBeEnabled();
  return authority;
}

async function bootOnlineCreditWorker(
  page: Page,
  context: BrowserContext,
  availableCreditCents = '20000',
  creditEligible = true,
) {
  await page.addInitScript(() => {
    (window as Window & { __avylE2E_MANUAL_STARTUP__?: boolean }).__avylE2E_MANUAL_STARTUP__ = true;
  });
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  const authority = await bridgeCall<{
    userId: string;
    shopId: string;
    membershipId: string;
    deviceId: string;
    sessionId: string;
    productId: string;
    authGeneration: number;
  }>(page, 'seedWorkerAuthority');
  const customerId = '80000000-0000-4000-8000-000000000001';
  let saleEnvelope: Record<string, unknown> | null = null;
  const reservationOperationIds = new Map<string, string>();

  await context.route('**/auth/v1/user*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: authority.userId,
        app_metadata: {},
        user_metadata: {},
        aud: 'authenticated',
        role: 'authenticated',
        created_at: '2026-01-01T00:00:00Z',
      }),
    });
  });
  await context.route('**/rest/v1/shop_sessions**', async (route) => {
    const now = new Date().toISOString();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        {
          id: authority.sessionId,
          shop_id: authority.shopId,
          state: 'active',
          business_date: now.slice(0, 10),
          opened_at: now,
          created_at: now,
        },
      ]),
    });
  });
  await context.route('**/rest/v1/shop_session_state_history**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
  });
  await context.route('**/rest/v1/rpc/search_worker_credit_customers', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([
        { customer_id: customerId, name: 'Amina', surname: 'Dube', phone_e164: '+27111222333' },
      ]),
    });
  });
  await context.route('**/rest/v1/rpc/get_customer_credit_position', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: true,
        shopId: authority.shopId,
        customerId,
        policyConfigured: true,
        effectiveLimitCents: '20000',
        outstandingCents: '0',
        availableHeadroomCents: availableCreditCents,
        overdueOutstandingCents: '0',
        hasUnpaidOverdue: false,
        openObligationCount: 0,
        oldestOpenDueOn: null,
        banActive: !creditEligible,
        banStartedOn: creditEligible ? null : '2026-10-01',
        banUntilExclusive: creditEligible ? null : '2026-11-01',
        asOfDate: '2026-10-11',
        eligible: creditEligible,
        eligibilityReason: creditEligible ? 'eligible' : 'credit_ban_active',
      }),
    });
  });
  await context.route('**/rest/v1/rpc/reserve_credit_sale_operation', async (route) => {
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({
      p_shop_id: authority.shopId,
      p_reservation_request_id: expect.any(String),
      p_operation_type: 'sale.create',
      p_payload_version: 3,
    });
    expect(body).not.toHaveProperty('p_operation_id');
    let operationId = reservationOperationIds.get(body.p_reservation_request_id);
    const replayed = Boolean(operationId);
    if (!operationId) {
      operationId = crypto.randomUUID();
      reservationOperationIds.set(body.p_reservation_request_id, operationId);
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        kind: 'reserved',
        operationId,
        replayed,
      }),
    });
  });
  await context.route('**/rest/v1/rpc/create_sale', async (route) => {
    const body = route.request().postDataJSON();
    saleEnvelope = body.p_envelope;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        kind: 'result',
        operationId: body.p_envelope.operationId,
        state: 'accepted',
        code: 'sale_recorded',
        metadata: {},
        payloadHash: 'a'.repeat(64),
        receivedAt: new Date().toISOString(),
        processedAt: new Date().toISOString(),
        replayed: false,
      }),
    });
  });
  await context.route('**/rest/v1/rpc/worker_sync_snapshot', async (route) => {
    const now = new Date().toISOString();
    const saleOperationId = (saleEnvelope?.operationId as string | undefined) ?? null;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        shop_id: authority.shopId,
        fetched_at: now,
        catalogue: [],
        projection_product_references: [
          { product_id: authority.productId, shop_id: authority.shopId, product_kind: 'physical' },
        ],
        sessions: [
          {
            id: authority.sessionId,
            shop_id: authority.shopId,
            state: 'active',
            business_date: now.slice(0, 10),
            opened_at: now,
            created_at: now,
          },
        ],
        inventory: {
          balances: [
            {
              shop_id: authority.shopId,
              product_id: authority.productId,
              expected_quantity_thousandths: '0',
              is_active: true,
              is_sellable: true,
              unit_code: 'each',
            },
          ],
          movements: saleOperationId
            ? [{ shop_id: authority.shopId, operation_id: saleOperationId }]
            : [],
        },
        cash: {
          position: {
            shop_id: authority.shopId,
            shop_session_id: authority.sessionId,
            state: 'active',
            expected_cash_cents: '0',
            basis_cents: '0',
            movement_net_cents: '0',
          },
          movements: [],
        },
      }),
    });
  });
  await bridgeCall(page, 'setSupabaseIdentity', authority.userId);
  await bridgeCall(page, 'readWorkerHomeData');
  await expect(page.getByRole('heading', { name: 'Today at E2E Shop' })).toBeVisible();
  await page.locator('.worker-luna-sale').getByRole('link', { name: 'New sale' }).click();
  await expect(page.getByRole('heading', { name: 'New sale' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Add E2E test item/ })).toBeEnabled();
  return { authority, customerId, readSale: () => saleEnvelope };
}

async function restoreOnlineWorkerAfterReload(
  page: Page,
  authority: {
    userId: string;
    shopId: string;
    membershipId: string;
    deviceId: string;
    sessionId: string;
    productId: string;
    authGeneration: number;
  },
) {
  await page.waitForFunction(() => Boolean((window as Window & { __avylE2E?: unknown }).__avylE2E));
  await bridgeCall(page, 'ready');
  await bridgeCall(page, 'adoptWorkerAuthority', authority);
  await bridgeCall(page, 'setSupabaseIdentity', authority.userId);
  await bridgeCall(page, 'readWorkerHomeData');
  const home = page.getByRole('heading', { name: 'Today at E2E Shop' });
  if (await home.isVisible().catch(() => false))
    await page.locator('.worker-luna-sale').getByRole('link', { name: 'New sale' }).click();
  await expect(page.getByRole('heading', { name: 'New sale' })).toBeVisible();
}

test('Worker can start a new digital sale after confirmed cash and card records', async ({
  page,
  context,
}) => {
  const { authority } = await bootOnlineCreditWorker(page, context);
  const digitalProductId = 'a0000000-0000-4000-8000-000000000001';
  await page.evaluate(
    async ({ shopId, productId }) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('avyl-remote-shop-control');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('catalogueProducts', 'readwrite');
        transaction.objectStore('catalogueProducts').put({
          id: productId,
          shopId,
          name: 'Synthetic Airtime',
          kind: 'digital_service',
          unitCode: 'each',
          unitMaxDecimals: 0,
          pricingMode: 'entered_at_sale',
          isActive: true,
          priceId: null,
          priceCents: null,
          priceEffectiveFrom: null,
          updatedAt: new Date().toISOString(),
          fetchedAt: new Date().toISOString(),
        });
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
      database.close();
    },
    { shopId: authority.shopId, productId: digitalProductId },
  );
  await gotoWorkerDestination(page, 'Home');
  await page.locator('.worker-luna-sale').getByRole('link', { name: 'New sale' }).click();

  const recorded = new Map<
    string,
    {
      saleId: string;
      operationId: string;
      payload: {
        lines: Array<{ productId: string; unitPriceCents: string }>;
        payments: Array<{ method: string; amountCents: string }>;
      };
      recordedAt: string;
    }
  >();
  await context.route('**/rest/v1/rpc/digital_sale_policy', async (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, enabled: true, ceilingCents: '10000', version: 1 }),
    }),
  );
  await context.route('**/rest/v1/rpc/record_digital_sale', async (route) => {
    const { p_envelope: envelope } = route.request().postDataJSON();
    const operationId = envelope.operationId as string;
    const existing = recorded.get(operationId);
    const payload = envelope.payload as (typeof recorded extends Map<string, infer R>
      ? R
      : never)['payload'];
    const sale = existing ?? {
      saleId: crypto.randomUUID(),
      operationId,
      payload,
      recordedAt: new Date().toISOString(),
    };
    recorded.set(operationId, sale);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        kind: 'result',
        operationId,
        state: 'accepted',
        code: 'sale_recorded',
        metadata: {},
        payloadHash: 'a'.repeat(64),
        receivedAt: sale.recordedAt,
        processedAt: sale.recordedAt,
        replayed: Boolean(existing),
      }),
    });
  });
  const requestedSaleIds = (url: URL) => {
    const filter = url.searchParams.get('sale_id');
    if (!filter) return [...recorded.values()];
    if (filter.startsWith('eq.')) {
      const id = filter.slice(3);
      return [...recorded.values()].filter((sale) => sale.saleId === id);
    }
    if (filter.startsWith('in.(')) {
      const ids = new Set(filter.slice(4, -1).split(','));
      return [...recorded.values()].filter((sale) => ids.has(sale.saleId));
    }
    return [];
  };
  await context.route('**/rest/v1/sale_read_view**', async (route) => {
    const url = new URL(route.request().url());
    const operationFilter = url.searchParams.get('operation_id');
    const sales = operationFilter?.startsWith('eq.')
      ? [...recorded.values()].filter((sale) => sale.operationId === operationFilter.slice(3))
      : [...recorded.values()];
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        sales.map((sale) => ({
          sale_id: sale.saleId,
          shop_id: authority.shopId,
          operation_id: sale.operationId,
          actor_user_id: authority.userId,
          recorded_at: sale.recordedAt,
          total_cents: sale.payload.lines[0]?.unitPriceCents,
        })),
      ),
    });
  });
  await context.route('**/rest/v1/sale_line_read_view**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        requestedSaleIds(new URL(route.request().url())).flatMap((sale) =>
          sale.payload.lines.map((line) => ({
            sale_id: sale.saleId,
            product_id: line.productId,
            product_name: 'Synthetic Airtime',
            product_kind: 'digital_service',
            line_total_cents: line.unitPriceCents,
          })),
        ),
      ),
    });
  });
  await context.route('**/rest/v1/sale_payment_view**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        requestedSaleIds(new URL(route.request().url())).map((sale) => ({
          sale_id: sale.saleId,
          method: sale.payload.payments[0]?.method,
          amount_cents: sale.payload.payments[0]?.amountCents,
          terminal_approved: sale.payload.payments[0]?.method === 'card',
        })),
      ),
    });
  });

  const navigationEntry = await page.evaluate(
    () => performance.getEntriesByType('navigation')[0]?.type,
  );
  await page.getByRole('button', { name: 'Digital services' }).click();
  await page.getByLabel('Digital service').selectOption(digitalProductId);
  await page.getByLabel('Transaction value (R)').fill('20.00');
  const screenshotDir =
    process.env.RCSS_DIGITAL_SALE_SCREENSHOT_DIR ?? join(tmpdir(), 'rcss-b3-digital-sale-redesign');
  mkdirSync(screenshotDir, { recursive: true, mode: 0o700 });
  const viewports = [
    { width: 1024, height: 768, label: '1024x768' },
    { width: 820, height: 1180, label: '820x1180' },
    { width: 768, height: 1024, label: '768x1024' },
    { width: 1440, height: 900, label: '1440x900' },
    { width: 390, height: 844, label: '390x844' },
  ];
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({
      path: join(screenshotDir, `digital-cash-${viewport.label}.png`),
      fullPage: true,
    });
  }
  await page.getByRole('radio', { name: 'Card' }).check();
  await page.getByRole('checkbox', { name: /external card terminal approved/u }).check();
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({
      path: join(screenshotDir, `digital-card-${viewport.label}.png`),
      fullPage: true,
    });
  }
  await page.getByRole('radio', { name: 'Cash' }).check();
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.getByLabel('Transaction value (R)').fill('10.00');
  await page.getByRole('button', { name: 'Record cash sale' }).click();
  await expect(page.getByRole('heading', { name: 'Sale recorded' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New sale' })).toBeVisible();
  const firstOperationId = [...recorded.keys()][0];
  expect(firstOperationId).toBeTruthy();
  await page.getByRole('button', { name: 'New sale' }).click();
  await expect(page.getByLabel('Digital service')).toHaveValue('');
  await expect(page.getByLabel('Transaction value (R)')).toHaveValue('');

  await page.getByLabel('Digital service').selectOption(digitalProductId);
  await page.getByLabel('Transaction value (R)').fill('15.00');
  await page.getByRole('radio', { name: 'Card' }).check();
  await page.getByRole('checkbox', { name: /external card terminal approved/u }).check();
  await page.getByRole('button', { name: 'Record card sale' }).click();
  await expect(page.getByRole('heading', { name: 'Sale recorded' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New sale' })).toBeVisible();
  expect(recorded.size).toBe(2);
  const secondOperationId = [...recorded.keys()][1];
  expect(secondOperationId).toBeTruthy();
  expect(secondOperationId).not.toBe(firstOperationId);
  expect([...recorded.values()].map((sale) => sale.payload.payments[0]?.method)).toEqual([
    'cash',
    'card',
  ]);
  expect(await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.type)).toBe(
    navigationEntry,
  );

  // Recorded sales are read from the server in Past Sales (not from Home or the saved-work queue).
  await context.route('**/rest/v1/rpc/worker_sales_history_v1', async (route) => {
    const sales = [...recorded.values()];
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        contractVersion: 1,
        asOf: new Date().toISOString(),
        filters: {
          fromDate: null,
          toDate: null,
          method: null,
          item: null,
          reference: null,
          kind: null,
        },
        rows: sales.map((sale) => ({
          saleId: sale.saleId,
          reference: sale.saleId,
          recordedAt: sale.recordedAt,
          totalCents: String(sale.payload.lines[0]?.unitPriceCents),
          kind: 'digital',
          tenders: [sale.payload.payments[0]?.method],
          lines: [{ name: 'Synthetic Airtime', quantity: '1.000', unitCode: 'each' }],
          changedAfterSale: false,
        })),
        hasMore: false,
        nextCursor: null,
      }),
    });
  });
  await gotoWorkerDestination(page, 'Past Sales');
  await expect(page.getByRole('heading', { level: 1, name: 'Past Sales' })).toBeVisible();
  await expect(page.getByText('Synthetic Airtime').first()).toBeVisible();
  await expect(
    page.getByRole('list', { name: 'Sales, newest first' }).getByRole('listitem'),
  ).toHaveCount(2);
  expect(recorded.has(firstOperationId!)).toBe(true);
});

test('Worker records an eligible offline cash sale and starts a clean next sale', async ({
  page,
}) => {
  const authority = await bootOfflineWorker(page);
  await page.getByRole('button', { name: /Add E2E test item/ }).click();
  await expect(page.getByRole('button', { name: 'Credit', exact: true })).toBeDisabled();
  await expect(
    page.getByText('Credit needs an internet connection. Cash and card are still available.'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Cash' }).click();
  await expect(page.getByText('Amount due')).toBeVisible();
  await expect(page.getByText('R1.00').first()).toBeVisible();
  await page.getByRole('button', { name: 'Record cash sale' }).click();

  await expect(page.getByRole('heading', { name: 'Sale saved on this tablet' })).toBeVisible();
  await expect(
    page.getByText('AVYL will sync automatically when the connection is ready.'),
  ).toBeVisible();
  // The header reports device-side work only: it is waiting to sync, not recorded by the server.
  await expect(page.getByRole('link', { name: /waiting to sync/i })).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/outbox|operation id|local sequence/i);
  const outbox = await bridgeCall<
    Array<{
      actorId: string;
      operationType: string;
      payload: { payments: Array<{ method: string }> };
    }>
  >(page, 'readOutbox');
  expect(outbox).toHaveLength(1);
  expect(outbox[0]).toMatchObject({ actorId: authority.userId, operationType: 'sale.create' });
  expect(outbox[0]?.payload.payments[0]).toMatchObject({ method: 'cash', amountCents: '100' });

  const homeData = await bridgeCall<{
    cash: { projectedCurrentCashCents: string };
    stock: { tracked: number; outOfStock: number };
  }>(page, 'readWorkerHomeData');
  expect(homeData.cash.projectedCurrentCashCents).toBe('100');
  expect(homeData.stock).toMatchObject({ tracked: 1, outOfStock: 1 });

  await page.getByRole('button', { name: 'New sale' }).click();
  await expect(page.getByText('Choose a product to start.')).toBeVisible();
});

test('Worker verifies the customer and records one online full-credit sale', async ({
  page,
  context,
}) => {
  const { authority, customerId, readSale } = await bootOnlineCreditWorker(page, context);
  await page.getByRole('button', { name: /Add E2E test item/ }).click();
  await page.getByRole('button', { name: 'Credit', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search customers by name or phone' }).fill('Amina');
  await page.getByRole('button', { name: /Select Amina Dube/ }).click();
  await expect(page.getByText('Available credit')).toBeVisible();
  await page.getByRole('button', { name: 'Review credit sale' }).click();
  await page.getByRole('button', { name: "Record R1.00 on Amina's credit" }).click();
  await expect(page.getByRole('heading', { name: 'Credit sale recorded' })).toBeVisible();
  const outbox = await bridgeCall<unknown[]>(page, 'readOutbox');
  expect(outbox).toHaveLength(0);
  expect(readSale()).toMatchObject({
    actorId: authority.userId,
    shopId: authority.shopId,
    shopSessionId: authority.sessionId,
    payloadVersion: 3,
    payload: {
      customerId,
      payments: [{ method: 'credit', amountCents: '100' }],
    },
  });
  await expect(page.locator('body')).not.toContainText(/national id|identity number/i);
  await expect(page.locator('body')).not.toContainText(/operation id|local sequence|outbox/i);
});

test('Worker records mixed cash and credit using exact cents and cash-only change', async ({
  page,
  context,
}) => {
  const { readSale } = await bootOnlineCreditWorker(page, context, '50');
  await page.getByRole('button', { name: /Add E2E test item/ }).click();
  await page.getByRole('button', { name: 'Credit', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search customers by name or phone' }).fill('Amina');
  await page.getByRole('button', { name: /Select Amina Dube/ }).click();
  const creditAmount = page.getByRole('textbox', { name: 'Use credit' });
  await expect(creditAmount).toHaveValue('0.50');
  await page.getByRole('textbox', { name: 'Customer gives for cash' }).fill('1.00');
  await expect(page.locator('.worker-cash-change').getByText('R0.50')).toBeVisible();
  await page.getByRole('button', { name: 'Review credit sale' }).click();
  await page.getByRole('button', { name: "Record R0.50 on Amina's credit" }).click();
  await expect(page.getByRole('heading', { name: 'Credit sale recorded' })).toBeVisible();
  expect(readSale()).toMatchObject({
    payload: {
      payments: [
        { method: 'cash', amountCents: '50' },
        { method: 'credit', amountCents: '50' },
      ],
    },
  });
  const payments = (readSale()?.payload as { payments: Array<{ amountCents: string }> }).payments;
  expect(payments.reduce((sum, payment) => sum + BigInt(payment.amountCents), 0n)).toBe(100n);
});

test('credit customer, position, split, and confirmation remain usable in portrait and landscape', async ({
  page,
  context,
}) => {
  const assertNoHorizontalOverflow = async () =>
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  const assertConfirmationReachable = async () => {
    const confirm = page.getByRole('button', { name: "Record R1.00 on Amina's credit" });
    await expect(confirm).toBeVisible();
    await confirm.scrollIntoViewIfNeeded();
    const box = await confirm.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth));
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(await page.evaluate(() => window.innerHeight));
  };

  await page.setViewportSize({ width: 390, height: 844 });
  await bootOnlineCreditWorker(page, context);
  await page.getByRole('button', { name: /Add E2E test item/ }).click();
  await page.getByRole('button', { name: 'Credit', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Search customers by name or phone' });
  await expect(search).toBeVisible();
  await search.fill('Amina');
  await page.getByRole('button', { name: /Select Amina Dube/ }).click();
  await expect(page.getByText('Available credit')).toBeVisible();
  await expect(page.getByText('R200.00')).toBeVisible();
  const creditAmount = page.getByRole('textbox', { name: 'Use credit' });
  await expect(creditAmount).toBeEnabled();
  await creditAmount.fill('0.50');
  await expect(page.getByText('Cash due')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Customer gives for cash' })).toBeEnabled();
  await creditAmount.fill('1.00');
  await expect(page.getByRole('textbox', { name: 'Customer gives for cash' })).toHaveCount(0);
  const review = page.getByRole('button', { name: 'Review credit sale' });
  await expect(review).toBeEnabled();
  await assertNoHorizontalOverflow();
  await review.click();
  await assertConfirmationReachable();
  await assertNoHorizontalOverflow();

  await page.getByRole('button', { name: 'Back to cart' }).click();
  await page.setViewportSize({ width: 844, height: 390 });
  await page.getByRole('button', { name: 'Credit', exact: true }).click();
  const landscapeSearch = page.getByRole('searchbox', {
    name: 'Search customers by name or phone',
  });
  await expect(landscapeSearch).toBeVisible();
  await landscapeSearch.fill('Amina');
  await page.getByRole('button', { name: /Select Amina Dube/ }).click();
  await expect(page.getByText('Available credit')).toBeVisible();
  await expect(page.getByText('R200.00')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Use credit' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Review credit sale' })).toBeEnabled();
  await assertNoHorizontalOverflow();
  await page.getByRole('button', { name: 'Review credit sale' }).click();
  await assertConfirmationReachable();
  await assertNoHorizontalOverflow();
});

test('credit ineligibility remains readable in landscape', async ({ page, context }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await bootOnlineCreditWorker(page, context, '20000', false);
  await page.getByRole('button', { name: /Add E2E test item/ }).click();
  await page.getByRole('button', { name: 'Credit', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search customers by name or phone' }).fill('Amina');
  await page.getByRole('button', { name: /Select Amina Dube/ }).click();
  const eligibility = page.locator('.worker-credit-ineligible');
  await expect(eligibility).toBeVisible();
  await expect(eligibility).toContainText('Credit is temporarily unavailable for this customer.');
  await expect(eligibility).toContainText('1 Nov');
  const box = await eligibility.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await expect(page.getByRole('button', { name: 'Review credit sale' })).toHaveCount(0);
});

test('a terminal credit review releases the active pointer for a new sale', async ({
  page,
  context,
}) => {
  const { authority } = await bootOnlineCreditWorker(page, context);
  await context.route('**/rest/v1/rpc/create_sale', async (route) => {
    const envelope = route.request().postDataJSON().p_envelope;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        kind: 'result',
        operationId: envelope.operationId,
        state: 'needs_attention',
        code: 'inventory_invariant_failed',
        metadata: {},
        payloadHash: 'a'.repeat(64),
        receivedAt: new Date().toISOString(),
        processedAt: new Date().toISOString(),
        replayed: false,
      }),
    });
  });
  await page.getByRole('button', { name: /Add E2E test item/ }).click();
  await page.getByRole('button', { name: 'Credit', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search customers by name or phone' }).fill('Amina');
  await page.getByRole('button', { name: /Select Amina Dube/ }).click();
  await page.getByRole('button', { name: 'Review credit sale' }).click();
  await page.getByRole('button', { name: "Record R1.00 on Amina's credit" }).click();

  await expect(page.getByRole('heading', { name: 'Needs Owner review' })).toBeVisible();
  await expect(
    page.getByText('This credit sale needs Owner review. Do not enter it again.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry this same credit sale' })).toHaveCount(0);
  expect(await readCreditRecoveryClaim(page, `${authority.shopId}:${authority.userId}`)).toBeNull();
  await page.getByRole('button', { name: 'New sale' }).click();
  await page.getByRole('button', { name: /Add E2E test item/ }).click();
  await expect(page.getByRole('button', { name: 'Cash' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Card' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Credit', exact: true })).toBeEnabled();
});

test('Resolve preserves a reloaded unknown operation that remains the primary claim', async ({
  page,
  context,
}) => {
  const { authority } = await bootOnlineCreditWorker(page, context);
  const operationId = '90000000-0000-4000-8000-000000000042';
  await page.evaluate(
    (value) => localStorage.setItem('avyl-e2e-reload-authority', JSON.stringify(value)),
    authority,
  );
  await page.evaluate(
    async ({ shopId, actorId, pointerId }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('avyl-remote-shop-control');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction('creditRecoveryClaims', 'readwrite');
        transaction.objectStore('creditRecoveryClaims').put({
          id: `${shopId}:${actorId}`,
          shopId,
          actorId,
          pointerKind: 'operation',
          pointerId,
          updatedAt: new Date().toISOString(),
        });
        transaction.oncomplete = () => resolve();
        transaction.onerror = transaction.onabort = () => reject(transaction.error);
      });
      db.close();
    },
    { shopId: authority.shopId, actorId: authority.userId, pointerId: operationId },
  );
  await context.route('**/rest/v1/operations**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: 'null' });
  });
  let resolveCalls = 0;
  await context.route('**/rest/v1/rpc/resolve_credit_sale', async (route) => {
    resolveCalls += 1;
    expect(route.request().postDataJSON()).toEqual({
      p_shop_id: authority.shopId,
      p_operation_id: operationId,
    });
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        kind: 'result',
        operationId,
        state: 'rejected',
        code: 'client_abandoned',
        metadata: {},
        payloadHash: 'a'.repeat(64),
        receivedAt: new Date().toISOString(),
        processedAt: new Date().toISOString(),
        replayed: false,
      }),
    });
  });
  await page.reload();
  await restoreOnlineWorkerAfterReload(page, authority);
  const recoveredAuth = await bridgeCall<{ kind: string; context?: Record<string, unknown> }>(
    page,
    'readAuthContext',
  );
  expect(recoveredAuth).toMatchObject({
    kind: 'valid',
    context: {
      userId: authority.userId,
      generation: authority.authGeneration,
      operationalState: 'ready',
      status: 'authenticated',
    },
  });

  await expect(
    page.getByText(
      "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
    ),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Resolve sale' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Cash' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Card' })).toHaveCount(0);
  expect(
    await page.evaluate(async (scopeId) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('avyl-remote-shop-control');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const value = await new Promise<unknown>((resolve, reject) => {
        const transaction = db.transaction('creditRecoveryClaims', 'readonly');
        const request = transaction.objectStore('creditRecoveryClaims').get(scopeId);
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () => reject(request.error);
        transaction.oncomplete = () => db.close();
      });
      return value;
    }, `${authority.shopId}:${authority.userId}`),
  ).toMatchObject({
    pointerKind: 'operation',
    pointerId: operationId,
  });

  // An operation pointer resolves from the exact durable claim alone, without a network call, so
  // the loading label can last less than a frame and is deliberately not asserted. Instead, record
  // the Resolve button's busy cycle (disabled set, then cleared) with a MutationObserver that cannot
  // miss a short-lived state, and wait for the cycle to finish before any downstream assertion.
  const resolveButton = page.getByRole('button', { name: 'Resolve sale' });
  await resolveButton.evaluate((button) => {
    const cycle = { busy: false, done: false };
    (window as unknown as { __resolveCycle: typeof cycle }).__resolveCycle = cycle;
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.oldValue === null) cycle.busy = true;
        else if (cycle.busy) cycle.done = true;
      }
    }).observe(button, {
      attributes: true,
      attributeFilter: ['disabled'],
      attributeOldValue: true,
    });
  });
  await resolveButton.click();
  await page.waitForFunction(
    () => (window as unknown as { __resolveCycle?: { done: boolean } }).__resolveCycle?.done,
  );
  await expect(resolveButton).toBeEnabled();
  expect(resolveCalls).toBe(0);
  await expect(
    page.getByText(
      "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
    ),
  ).toBeVisible();
  expect(
    await page.evaluate(
      async ({ scopeId, operationId }) => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open('avyl-remote-shop-control');
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const value = await new Promise<{
          claim: unknown;
          pendingFences: readonly { operationId: string }[];
        }>((resolve, reject) => {
          const transaction = db.transaction(
            ['creditRecoveryClaims', 'pendingCreditFences'],
            'readonly',
          );
          const claimRequest = transaction.objectStore('creditRecoveryClaims').get(scopeId);
          const pendingStore = transaction.objectStore('pendingCreditFences');
          const fenceRequest = pendingStore.getAll();
          transaction.oncomplete = () => {
            db.close();
            resolve({
              claim: claimRequest.result ?? null,
              pendingFences: (fenceRequest.result ?? []).filter(
                (entry) =>
                  entry.shopId === shopId &&
                  entry.actorId === actorId &&
                  entry.operationId === operationId,
              ),
            });
          };
          transaction.onerror = transaction.onabort = () => reject(transaction.error);
        });
        return value;
      },
      {
        scopeId: `${authority.shopId}:${authority.userId}`,
        operationId,
        shopId: authority.shopId,
        actorId: authority.userId,
      },
    ),
  ).toMatchObject({
    claim: { pointerKind: 'operation', pointerId: operationId },
    pendingFences: [],
  });
  await expect(page.getByRole('heading', { name: 'Credit sale not recorded' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cash' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Card' })).toHaveCount(0);
});

test('card decline creates no sale and explicit terminal approval saves one offline card sale', async ({
  page,
}) => {
  const authority = await bootOfflineWorker(page);
  await page.getByRole('button', { name: /Add E2E test item/ }).click();
  await page.getByRole('button', { name: 'Card' }).click();
  await expect(page.getByText(/AVYL does not contact the card machine/)).toBeVisible();
  await page.getByRole('button', { name: 'Payment declined' }).click();
  await expect(page.getByText(/The card machine declined the payment/)).toBeVisible();
  expect(await bridgeCall<unknown[]>(page, 'readOutbox')).toHaveLength(0);

  await page.getByRole('button', { name: 'Card' }).click();
  await page.getByRole('button', { name: 'Payment approved' }).click();
  await expect(
    page.getByRole('heading', { name: 'Confirm the card machine showed Approved' }),
  ).toBeVisible();
  expect(await bridgeCall<unknown[]>(page, 'readOutbox')).toHaveLength(0);
  await page.getByRole('checkbox', { name: /I saw Approved on the card machine/ }).check();
  await page.getByRole('button', { name: 'Record card sale' }).click();
  await expect(page.getByRole('heading', { name: 'Sale saved on this tablet' })).toBeVisible();

  const outbox = await bridgeCall<
    Array<{
      actorId: string;
      operationType: string;
      payload: {
        payments: Array<{ method: string; amountCents: string; terminalApproved: boolean }>;
      };
    }>
  >(page, 'readOutbox');
  expect(outbox).toHaveLength(1);
  expect(outbox[0]).toMatchObject({ actorId: authority.userId, operationType: 'sale.create' });
  expect(outbox[0]?.payload.payments[0]).toMatchObject({
    method: 'card',
    amountCents: '100',
    terminalApproved: true,
  });
  const homeData = await bridgeCall<{
    cash: { projectedCurrentCashCents: string };
    stock: { tracked: number; outOfStock: number };
  }>(page, 'readWorkerHomeData');
  expect(homeData.cash.projectedCurrentCashCents).toBe('0');
  expect(homeData.stock).toMatchObject({ tracked: 1, outOfStock: 1 });
  await expect(page.locator('body')).not.toContainText(
    /LOCAL_RECOVERY|NEEDS_ATTENTION|deliveryState/i,
  );
});

test('product browsing and cart stay usable in tablet portrait and landscape', async ({ page }) => {
  await bootOfflineWorker(page);
  await page.setViewportSize({ width: 800, height: 1280 });
  await page.getByRole('button', { name: /Add E2E test item/ }).click();
  const layout = page.locator('.worker-sale-layout');
  await expect(page.locator('.worker-sale-mobile-total')).toBeVisible();
  await expect(page.locator('.worker-sale-mobile-total')).toContainText('R1.00');
  const portraitTracks = await layout.evaluate(
    (element) => getComputedStyle(element).gridTemplateColumns.split(' ').length,
  );
  expect(portraitTracks).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );

  await page.setViewportSize({ width: 1280, height: 800 });
  const landscapeTracks = await layout.evaluate(
    (element) => getComputedStyle(element).gridTemplateColumns.split(' ').length,
  );
  expect(landscapeTracks).toBe(2);
  await expect(page.getByRole('button', { name: 'Cash' })).toBeVisible();
  await expect(page.getByText('Total')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test('a rapid cash confirmation creates exactly one durable sale operation', async ({ page }) => {
  await bootOfflineWorker(page);
  await page.getByRole('button', { name: /Add E2E test item/ }).click();
  await page.getByRole('button', { name: 'Cash' }).click();
  await page.getByRole('button', { name: 'Record cash sale' }).dblclick();
  await expect(page.getByRole('heading', { name: 'Sale saved on this tablet' })).toBeVisible();
  const outbox = await bridgeCall<unknown[]>(page, 'readOutbox');
  expect(outbox).toHaveLength(1);
  expect(outbox[0]).toMatchObject({ operationType: 'sale.create' });
});
