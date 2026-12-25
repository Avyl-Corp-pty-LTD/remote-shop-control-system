import { expect, test, type Page } from '@playwright/test';
import {
  bootSignedIn,
  navigateInApp,
  stubRpc,
  type RecordedCall,
} from './support/inventory-browser';

const PARAFFIN = '7b2f0000-0000-4000-8000-000000000001';
const CANDLE = '7b2f0000-0000-4000-8000-000000000002';
const SOAP = '7b2f0000-0000-4000-8000-000000000003';
const REPORT_A = '7b2f0000-0000-4000-8000-000000000010';
const REPORT_B = '7b2f0000-0000-4000-8000-000000000011';
const REPORT_C = '7b2f0000-0000-4000-8000-000000000012';
const PURCHASE = '7b2f0000-0000-4000-8000-000000000020';
const PURCHASE_LINE = '7b2f0000-0000-4000-8000-000000000021';

function stockRow(overrides: Record<string, unknown>) {
  return {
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
    ...overrides,
  };
}

function report(operationId: string, productName: string, submitted: string) {
  return {
    operationId,
    purchaseId: PURCHASE,
    purchaseLineId: PURCHASE_LINE,
    productId: PARAFFIN,
    productName,
    supplierName: 'Corner Supply',
    recordedAt: '2026-10-12T09:00:00.000Z',
    remainingThousandths: '1000',
    submittedThousandths: submitted,
    possibleExcessThousandths: '1000',
    status: 'unconfirmed_delivery_report',
    recordedAsStock: false,
  };
}

/**
 * The stub holds mutable stock rows so a threshold saved in the browser is read back from the same
 * list the Owner sees. Excess reports are served in two pages keyed by the server cursor.
 */
function ownerServer() {
  const server = {
    rows: [
      stockRow({}),
      stockRow({
        productId: CANDLE,
        name: 'Candle',
        unitCode: 'each',
        unitMaxDecimals: 0,
        isInitialized: false,
        expectedQuantityThousandths: '0',
      }),
      stockRow({
        productId: SOAP,
        name: 'Soap',
        unitCode: 'each',
        unitMaxDecimals: 0,
        expectedQuantityThousandths: '-1000',
      }),
    ],
    version: 0,
    reconciliation: [] as Array<Record<string, unknown>>,
  };
  return server;
}

async function stubOwnerRpc(
  page: Page,
  server: ReturnType<typeof ownerServer>,
  calls: RecordedCall[],
) {
  await stubRpc(
    page,
    {
      list_stock_products: () => server.rows,
      list_excess_delivery_attention: (body) => {
        const cursor = (body as { p_cursor?: unknown }).p_cursor;
        if (cursor === null || cursor === undefined)
          return {
            items: [report(REPORT_A, 'Paraffin', '5000'), report(REPORT_B, 'Paraffin', '6000')],
            hasMore: true,
            nextCursor: {
              operationId: REPORT_B,
              purchaseLineId: PURCHASE_LINE,
              recordedAt: '2026-10-12T09:00:00.000Z',
            },
            totalCount: '3',
          };
        return {
          items: [report(REPORT_C, 'Paraffin', '7000')],
          hasMore: false,
          nextCursor: null,
          totalCount: '3',
        };
      },
      list_emergency_cost_attention: () => [
        {
          purchaseId: PURCHASE,
          purchaseLineId: PURCHASE_LINE,
          operationId: REPORT_A,
          supplierName: 'Corner Supply',
          productName: 'Paraffin',
          recordedAt: '2026-10-12T10:00:00.000Z',
        },
      ],
      list_stock_reconciliation: () => server.reconciliation,
      stock_reconciliation_decide: (body) => {
        const { p_envelope: envelope } = body as {
          p_envelope: {
            operationId: string;
            payload: { countId: string; lines: Array<{ countLineProductId: string }> };
          };
        };
        const productId = envelope.payload.lines[0]?.countLineProductId;
        const count = server.reconciliation.find(
          (item) => item.countId === envelope.payload.countId,
        );
        const lines = count?.lines as Array<Record<string, unknown>> | undefined;
        const line = lines?.find((item) => item.productId === productId);
        if (line) line.state = 'adjusted';
        return {
          state: 'accepted',
          code: 'reconciliation_decided',
          operationId: envelope.operationId,
        };
      },
      set_product_low_stock_threshold: (body) => {
        const { p_product_id: productId, p_threshold: threshold } = body as {
          p_product_id: string;
          p_threshold: string | null;
        };
        const row = server.rows.find((item) => item.productId === productId);
        if (!row) return { code: 'unchanged', version: 0, productId };
        server.version += 1;
        row.lowStockThresholdThousandths = threshold === null ? null : '3500';
        row.thresholdVersion = server.version;
        return {
          code: threshold === null ? 'threshold_cleared' : 'threshold_set',
          version: server.version,
          productId,
        };
      },
    },
    calls,
  );
}

async function openOwnerStock(
  page: Page,
  view: 'products' | 'procurement' | 'reconciliation' | 'costing' = 'products',
  procurementSection?: 'deliveries' | 'emergency',
) {
  const procurementQuery = procurementSection ? `&procurement=${procurementSection}` : '';
  await navigateInApp(page, `/owner/stock?view=${view}${procurementQuery}`);
  await expect(page.getByRole('heading', { name: 'Shop Stock', exact: true })).toBeVisible();
}

/** A product's row in the Products list (not its entry in the Set opening stock section). */
function rowFor(page: Page, name: string) {
  return page
    .getByRole('region', { name: 'Product inventory' })
    .getByRole('listitem')
    .filter({ hasText: name })
    .first();
}

test('Owner stock renders expected-stock terminology, initialization and threshold state', async ({
  page,
}) => {
  const calls: RecordedCall[] = [];
  const server = ownerServer();
  await bootSignedIn(page, 'owner', () => stubOwnerRpc(page, server, calls));
  await openOwnerStock(page, 'products');

  await expect(page.getByText('Expected stock (system record, not counted)').first()).toBeVisible();
  await expect(page.getByText(/actual stock/i)).toHaveCount(0);
  await expect(rowFor(page, 'Paraffin')).toContainText('In stock');
  await expect(rowFor(page, 'Paraffin')).toContainText('4.000 litre');
  await expect(rowFor(page, 'Paraffin')).toContainText('No threshold configured');
  await expect(rowFor(page, 'Candle')).toContainText('Not initialized');
  await expect(rowFor(page, 'Candle')).toContainText('Opening stock needed');
  await expect(rowFor(page, 'Soap')).toContainText('Negative expected');
  // Batch 1: only active, uninitialised products are offered an opening quantity.
  const opening = page.getByRole('region', { name: 'Set opening stock' });
  const openingRows = opening
    .getByRole('table', { name: 'Opening quantities' })
    .locator('tbody tr');
  await expect(openingRows).toHaveCount(1);
  await expect(openingRows).toContainText('Candle');
  // Always visible: no disclosure to open and no checkbox to tick before typing.
  await expect(opening.getByRole('textbox', { name: 'Opening quantity for Candle' })).toBeVisible();
  await expect(opening.getByRole('checkbox')).toHaveCount(0);
  await expect(opening.getByRole('button', { name: 'Record opening stock' })).toBeVisible();
  if (process.env.LUNA_OPENING_STOCK_SCREENSHOT_DIR)
    await opening.screenshot({
      path: `${process.env.LUNA_OPENING_STOCK_SCREENSHOT_DIR}/opening-stock-${page.viewportSize()?.width ?? 0}.png`,
    });
  expect(calls.map((call) => call.name)).toEqual(expect.arrayContaining(['list_stock_products']));
});

test('Owner reviews neutral variance and approves an adjustment through the online decision operation', async ({
  page,
}) => {
  const calls: RecordedCall[] = [];
  const server = ownerServer();
  const countId = '7b2f0000-0000-4000-8000-000000000030';
  const sessionId = '7b2f0000-0000-4000-8000-000000000031';
  server.reconciliation = [
    {
      countId,
      sessionId,
      closingAttemptSeq: 3,
      countOrdinal: 1,
      recordedAt: '2026-10-12T12:00:00Z',
      lines: [
        {
          productId: PARAFFIN,
          productName: 'Paraffin',
          unitCode: 'litre',
          unitMaxDecimals: 3,
          expectedThousandths: '4000',
          countedThousandths: '5000',
          differenceThousandths: '1000',
          state: 'pending',
          decisionReason: null,
          unresolvedOperations: [],
        },
        {
          productId: '7b2f0000-0000-4000-8000-000000000032',
          productName: 'Unknown operation product',
          unitCode: 'each',
          unitMaxDecimals: 0,
          expectedThousandths: '0',
          countedThousandths: '1000',
          differenceThousandths: '1000',
          state: 'pending_investigation',
          decisionReason: null,
          unresolvedOperations: [
            {
              operationId: '7b2f0000-0000-4000-8000-000000000033',
              operationType: 'sale.create',
              productId: '7b2f0000-0000-4000-8000-000000000032',
              derivedPhysicalQuantityThousandths: null,
              quantityProvenanceStatus: 'unparseable',
              originalSessionId: sessionId,
              observedState: 'rejected',
              observedResultCode: 'invalid_payload',
              currentState: 'rejected',
              currentResultCode: 'invalid_payload',
            },
          ],
        },
      ],
    },
  ];
  await bootSignedIn(page, 'owner', () => stubOwnerRpc(page, server, calls));
  await openOwnerStock(page, 'reconciliation');
  const reconciliation = page.getByRole('region', { name: 'Stock count reconciliation' });
  await expect(reconciliation.getByText('Counted more than expected · 25.0%')).toBeVisible();
  await expect(reconciliation.getByText('Quantity: unknown')).toBeVisible();
  await expect(
    reconciliation.getByText('Related unsynced or rejected Sale operation'),
  ).toBeVisible();
  await reconciliation.getByRole('button', { name: 'Approve adjustment' }).click();
  await expect(
    reconciliation.getByRole('status').filter({ hasText: 'Adjustment recorded.' }),
  ).toHaveText('Adjustment recorded.');
  await expect(reconciliation.getByText('Adjusted')).toBeVisible();
  const operation = calls.find((call) => call.name === 'stock_reconciliation_decide');
  expect(operation?.body).toMatchObject({
    p_envelope: {
      payload: {
        countId,
        lines: [
          { decision: 'approve', seenDifferenceThousandths: '1000', reasonCode: 'count_confirmed' },
        ],
      },
    },
  });
  const serializedPayload = JSON.stringify(operation?.body);
  expect(serializedPayload).not.toMatch(
    /expectedQuantity|countedQuantity|approved_delta|movement_quantity/i,
  );
});

test('Owner sets a threshold exactly, the list reflects it, and clearing sends an explicit null', async ({
  page,
}) => {
  const calls: RecordedCall[] = [];
  const server = ownerServer();
  await bootSignedIn(page, 'owner', () => stubOwnerRpc(page, server, calls));
  await openOwnerStock(page, 'products');

  const row = rowFor(page, 'Paraffin');
  await row.getByRole('button', { name: 'Edit low-stock alert' }).click();
  await row.getByLabel(/Low-stock alert quantity/u).fill('3.5');
  await row.getByRole('button', { name: 'Save alert' }).click();
  // Saving reloads the list, which briefly announces its own loading status alongside this one.
  await expect(
    page.getByRole('status').filter({ hasText: /^Paraffin: threshold saved\.$/u }),
  ).toBeVisible();
  await expect(rowFor(page, 'Paraffin')).toContainText('3.500 litre');
  const saved = calls.find((call) => call.name === 'set_product_low_stock_threshold');
  expect(saved?.body).toMatchObject({ p_product_id: PARAFFIN, p_threshold: '3.5' });

  await rowFor(page, 'Paraffin').getByRole('button', { name: 'Edit low-stock alert' }).click();
  await rowFor(page, 'Paraffin').getByRole('button', { name: 'Clear alert' }).click();
  await expect(rowFor(page, 'Paraffin')).toContainText('No threshold configured');
  const cleared = calls.filter((call) => call.name === 'set_product_low_stock_threshold')[1];
  expect(cleared?.body).toEqual({
    p_shop_id: expect.any(String),
    p_product_id: PARAFFIN,
    p_threshold: null,
  });
});

test('Excess reports are labelled not recorded as stock, offer no stock action, and page in server order', async ({
  page,
}) => {
  const calls: RecordedCall[] = [];
  await bootSignedIn(page, 'owner', () => stubOwnerRpc(page, ownerServer(), calls));
  await openOwnerStock(page, 'procurement', 'deliveries');

  const section = page.getByRole('region', { name: 'Deliveries' });
  await expect(section.getByText(/Not recorded as stock/).first()).toBeVisible();
  await expect(
    section.getByRole('button', { name: /approve|accept|add to stock|record as stock/i }),
  ).toHaveCount(0);

  const reports = section.locator('.inventory-item-attention');
  await expect(reports).toHaveCount(2);
  await expect(reports.nth(0)).toContainText('Submitted 5000');
  await expect(reports.nth(1)).toContainText('Submitted 6000');

  await section.getByRole('button', { name: 'Load more reports' }).click();
  await expect(reports).toHaveCount(3);
  await expect(reports.nth(2)).toContainText('Submitted 7000');
  await expect(section.getByRole('button', { name: 'Load more reports' })).toHaveCount(0);

  const pageCalls = calls.filter((call) => call.name === 'list_excess_delivery_attention');
  expect(pageCalls).toHaveLength(2);
  expect(pageCalls[1]?.body).toMatchObject({
    p_cursor: {
      operationId: REPORT_B,
      purchaseLineId: PURCHASE_LINE,
      recordedAt: '2026-10-12T09:00:00.000Z',
    },
  });
});

test('Emergency purchases with unknown cost show as cost attention while the stock stays recorded', async ({
  page,
}) => {
  const calls: RecordedCall[] = [];
  await bootSignedIn(page, 'owner', () => stubOwnerRpc(page, ownerServer(), calls));
  await openOwnerStock(page, 'costing');

  const section = page.getByRole('heading', {
    name: 'Emergency purchases recorded without a cost',
  });
  await expect(section).toBeVisible();
  await expect(page.getByText(/Paraffin — from Corner Supply/)).toBeVisible();
  await expect(page.getByText(/No acquisition cost was recorded/)).toBeVisible();
  // Cost attention never changes the stock state of the same product.
  await openOwnerStock(page, 'products');
  await expect(rowFor(page, 'Paraffin')).toContainText('In stock');
  await expect(page.getByText(/unconfirmed stock/i)).toHaveCount(0);
});
