import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { randomUUID } from 'node:crypto';
import { ownerHomeSummarySchema } from '../../packages/sync-contracts/src/owner-dashboard.ts';
import { requireDisposableE2ETarget } from './support/disposable-target';
import {
  bridgeCall,
  bootSignedIn,
  navigateInApp,
  stubRpc,
  CORS,
  type RecordedCall,
} from './support/inventory-browser';

const asOf = '2026-10-16T10:00:00.000Z';
const zeroCounts = {
  physical: 0,
  active: 0,
  inactive: 0,
  negative: 0,
  notInitialized: 0,
  sellable: 0,
  inStockWithThreshold: 0,
  outOfStock: 0,
  lowStock: 0,
  missingThreshold: 0,
};
const attentionTotals = {
  openParents: 0,
  critical: 0,
  actionRequired: 0,
  warning: 0,
  informational: 0,
  actionable: 0,
  categories: {
    cashIntegrity: 0,
    stockIntegrity: 0,
    unresolvedOperations: 0,
    credit: 0,
    stockLevel: 0,
    freshness: 0,
  },
  effectRisk: {
    NO_EXTERNAL_EFFECT: 0,
    POSSIBLE_CASH_CUSTODY: 0,
    POSSIBLE_EXTERNAL_PAYMENT: 0,
    POSSIBLE_PHYSICAL_GOODS: 0,
    POSSIBLE_COMBINED: 0,
    UNKNOWN_EFFECT: 0,
  },
};

function ownerReads() {
  return {
    owner_home_summary: () => ({
      asOf,
      quality: 'GOOD',
      currentSession: { status: 'NO_CURRENT_BUSINESS_SESSION', session: null },
      sales: {
        status: 'NO_CURRENT_BUSINESS_SESSION',
        quality: 'GOOD',
        grossSalesCents: '0',
        transactionCount: 0,
      },
      cash: {
        status: 'NO_CURRENT_BUSINESS_SESSION',
        quality: 'GOOD',
        basisState: null,
        expectedCents: null,
        countState: null,
        varianceCents: null,
        possibleUnsynced: false,
      },
      stock: {
        status: 'AVAILABLE',
        quality: 'GOOD',
        counts: { ...zeroCounts, notInitialized: 1, physical: 1, active: 1 },
        countState: 'NO_CLOSING_IN_PROGRESS',
        possibleUnsynced: false,
      },
      credit: {
        status: 'AVAILABLE',
        quality: 'GOOD',
        outstandingCents: '0',
        overdueCents: '0',
        bannedCustomers: 0,
      },
      attention: { status: 'AVAILABLE', actionableCount: 0, hasMore: false },
      freshness: { status: 'AVAILABLE', quality: 'GOOD', devices: [] },
    }),
    owner_session_windows: () => ({
      asOf,
      status: 'NO_CURRENT_BUSINESS_SESSION',
      currentSession: null,
      windows: { TODAY: null, '7_TRADING_SESSIONS': null, '30_TRADING_SESSIONS': null },
      sessionCount: 0,
    }),
    owner_sales_summary: (body: unknown) => {
      const window = (body as { p_window: string }).p_window;
      return {
        asOf,
        status: 'NO_CURRENT_BUSINESS_SESSION',
        quality: 'GOOD',
        window,
        grossSalesCents: '0',
        transactionCount: 0,
        cashCents: '0',
        cardCents: '0',
        creditCents: '0',
        unallocatedTenderCents: '0',
        averageBasketNumeratorCents: '0',
        averageBasketDenominator: 0,
        sessions: [],
        topProductsByQuantity: [],
        topProductsByRevenue: [],
        recentSales: [],
      };
    },
    digital_sale_policy: () => ({
      ok: true,
      enabled: false,
      ceilingCents: null,
      version: 0,
    }),
    owner_freshness_summary: () => ({
      asOf,
      status: 'AVAILABLE',
      quality: 'GOOD',
      lastOperationAt: null,
      devices: [],
    }),
    owner_attention_page: () => ({
      asOf,
      status: 'AVAILABLE',
      items: [],
      count: 0,
      totals: attentionTotals,
      hasMore: false,
      nextCursor: null,
    }),
    owner_activity_page: () => ({
      asOf,
      status: 'AVAILABLE',
      items: [],
      limit: 5,
      hasMore: false,
      nextCursor: null,
    }),
    owner_cash_summary_v2: () => ({ asOf, status: 'NO_CURRENT_BUSINESS_SESSION', quality: 'GOOD' }),
    owner_stock_summary: () => ({
      asOf,
      sourceAsOf: asOf,
      status: 'AVAILABLE',
      quality: 'GOOD',
      countState: 'NO_CLOSING_IN_PROGRESS',
      countSessionId: null,
      closingAttemptSeq: null,
      counts: zeroCounts,
      unresolvedDiscrepancyCount: 0,
      reconciliationRequiredCount: 0,
      receivingExceptionCount: 0,
      inTransitThousandths: '0',
      possibleUnsynced: false,
    }),
    owner_credit_summary: () => ({
      asOf,
      asOfDate: '2026-10-16',
      status: 'AVAILABLE',
      quality: 'GOOD',
      outstandingCents: '0',
      customerCount: 0,
      overdueCents: '0',
      overdueCustomers: 0,
      bannedCustomers: 0,
      repaymentsCurrentSessionCents: '0',
      customersWithHeadroom: 0,
      recentCreditSales: [],
      customers: [],
    }),
    owner_credit_customers_page_v1: () => ({
      contractVersion: 1,
      asOf,
      status: 'AVAILABLE',
      items: [],
      hasMore: false,
      nextCursor: null,
    }),
    get_session_close_prerequisites: () => ({ state: 'closed', missingItems: [] }),
    list_stock_products: () => [],
    list_excess_delivery_attention: () => ({
      items: [],
      hasMore: false,
      nextCursor: null,
      totalCount: '0',
    }),
    list_emergency_cost_attention: () => [],
    list_stock_reconciliation: () => [],
    get_stock_reconciliation_status: () => ({ status: 'AVAILABLE' }),
  };
}

/** Shop Attention shows its server totals as a headline and four severity cards. */
async function expectAttentionCounts(page: Page, summary: string) {
  const match =
    /^(\d+) items? needs? action · (\d+) critical · (\d+) action required · (\d+) warnings? · (\d+) informational$/u.exec(
      summary,
    );
  if (!match) throw new Error(`Unrecognised Attention summary: ${summary}`);
  const [, actionable, critical, actionRequired, warning, informational] = match;
  await expect(page.locator('.luna-attn-headline .owner-attention-headline')).toHaveText(
    `${actionable} ${actionable === '1' ? 'item needs' : 'items need'} action`,
  );
  for (const [label, value] of [
    ['Critical', critical],
    ['Action required', actionRequired],
    ['Warnings', warning],
    ['Information', informational],
  ] as const)
    await expect(page.getByRole('article', { name: label }).locator('.luna-fp-value')).toHaveText(
      value!,
    );
}

function attentionItem(index: number, overrides: Record<string, unknown> = {}) {
  const id = String(index).padStart(3, '0');
  return {
    attentionId: `a-${id}`,
    type: 'W2',
    severity: 'WARNING',
    effectRisk: 'NO_EXTERNAL_EFFECT',
    status: 'OPEN',
    openedAt: `2026-10-16T10:${String(index % 60).padStart(2, '0')}:00.000Z`,
    canonicalRef: { kind: 'product', id: `00000000-0000-4000-8000-${id.padStart(12, '0')}` },
    titleCode: 'W2',
    params: { productName: `Product ${id}`, reasonCode: 'low_stock' },
    childReasons: [],
    actionRoute: 'stock',
    quality: 'GOOD',
    sourceLatestAt: null,
    ...overrides,
  };
}

function attentionPage(
  items: ReturnType<typeof attentionItem>[],
  options: {
    asOf?: string;
    hasMore?: boolean;
    cursor?: unknown;
    totals?: typeof attentionTotals;
  } = {},
) {
  return {
    asOf: options.asOf ?? asOf,
    status: 'AVAILABLE',
    items,
    count: options.totals?.openParents ?? items.length,
    totals: options.totals ?? attentionTotals,
    hasMore: options.hasMore ?? false,
    nextCursor: options.cursor ?? null,
  };
}

function cashVarianceAttention(countId: string, sessionId: string, attemptSeq: number) {
  return attentionItem(1, {
    attentionId: `cash_variance:${countId}`,
    type: 'A4',
    severity: 'ACTION_REQUIRED',
    effectRisk: null,
    canonicalRef: { kind: 'cash_count', id: countId, sessionId, attemptSeq },
    titleCode: 'A4',
    params: { amountCents: '-5000', reasonCode: 'cash_variance_unreviewed' },
    actionRoute: 'cash',
    quality: 'NEEDS_ATTENTION',
    sourceLatestAt: '2026-10-15T18:00:00.000Z',
  });
}

async function stubOwnerRpc(
  page: import('@playwright/test').Page,
  handlers: Record<string, (body: unknown) => unknown | Promise<unknown>>,
  calls: RecordedCall[],
  failures: Record<string, number> = {},
) {
  await page.route('**/rest/v1/rpc/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const name = new URL(request.url()).pathname.split('/').pop() ?? '';
    const body = request.postDataJSON() as unknown;
    calls.push({ name, body });
    if (failures[name])
      return route.fulfill({
        status: failures[name],
        headers: CORS,
        contentType: 'application/json',
        body: JSON.stringify({
          ...(failures[name] < 500 ? { code: 'P0001' } : {}),
          message: 'E2E module failure',
        }),
      });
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
      body: JSON.stringify(await handler(body)),
    });
  });
}

test('Owner dashboard uses responsive navigation and keeps direct Sales windows addressable', async ({
  page,
}, testInfo) => {
  const calls: RecordedCall[] = [];
  const handlers = ownerReads();
  handlers.owner_attention_page = () =>
    attentionPage([attentionItem(1)], {
      totals: { ...attentionTotals, actionable: 1, openParents: 1 },
    });
  handlers.owner_credit_summary = () => ({
    asOf,
    asOfDate: '2026-10-16',
    status: 'AVAILABLE',
    quality: 'GOOD',
    outstandingCents: '25',
    customerCount: 1,
    overdueCents: '0',
    overdueCustomers: 0,
    bannedCustomers: 0,
    repaymentsCurrentSessionCents: '0',
    customersWithHeadroom: 1,
    recentCreditSales: [],
    customers: [
      {
        customerRef: 'abcdef123456',
        name: 'Tablet',
        surname: 'Customer',
        outstandingCents: '25',
        overdueCents: '0',
        oldestOpenDueOn: null,
        banActive: false,
        banUntilExclusive: null,
        availableHeadroomCents: '1',
        eligibilityReason: 'eligible',
      },
    ],
  });
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, calls));
  await navigateInApp(page, '/owner');
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible();
  await expect(page.getByText('No current business session').first()).toBeVisible();
  const homeHeadings = await page.locator('.owner-page h2').allTextContents();
  // The original LUNA Overview composition (left column, then right column, then support row).
  const order = [
    'Shop pulse',
    'Cash',
    'Stock',
    'Credit',
    'Sales Data',
    'Attention',
    'Decisions and closing support',
    'System',
    'Performance',
    'Recent activity',
  ];
  for (const heading of order)
    expect(homeHeadings, `missing Home heading: ${heading}`).toContain(heading);
  for (let index = 1; index < order.length; index += 1)
    expect(homeHeadings.indexOf(order[index - 1]!)).toBeLessThan(
      homeHeadings.indexOf(order[index]!),
    );
  const homeAxe = await new AxeBuilder({ page }).analyze();
  expect(homeAxe.violations, JSON.stringify(homeAxe.violations)).toEqual([]);
  const width =
    testInfo.project.name === 'tablet-chromium'
      ? 900
      : testInfo.project.name === 'tablet-768-chromium'
        ? 768
        : testInfo.project.name === 'android-chrome'
          ? 320
          : 1280;
  if (!testInfo.project.name.startsWith('tablet-') && width !== 1280)
    await page.setViewportSize({ width, height: 850 });
  if (width < 900) {
    const menu = page.getByRole('button', { name: 'Menu' });
    await expect(menu).toBeVisible();
    await expect(page.locator('.owner-rail')).toBeHidden();
    await menu.click();
    const drawer = page.getByRole('dialog', { name: 'Owner navigation' });
    await expect(drawer).toBeVisible();
    await expect(drawer.getByRole('link', { name: 'Catalogue' })).toBeVisible();
    await expect(drawer.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await expect(menu).toBeFocused();
    await navigateInApp(page, '/owner/sales');
    await menu.click();
    await expect(drawer.getByRole('link', { name: 'Sales' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await drawer.getByRole('link', { name: 'Credit' }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'Credit Customers', exact: true }),
    ).toBeVisible();
  } else {
    await expect(page.locator('.owner-rail')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Menu' })).toBeHidden();
    await expect(
      page
        .getByRole('navigation', { name: 'Owner' })
        .first()
        .getByRole('link', { name: 'Catalogue' }),
    ).toBeVisible();
  }
  await navigateInApp(page, '/owner/sales?window=30');
  await expect(page.getByRole('heading', { name: 'Shop Sales', exact: true })).toBeVisible();
  await expect
    .poll(
      () =>
        calls.find(
          (call) =>
            call.name === 'owner_sales_summary' &&
            (call.body as { p_window?: string }).p_window === '30_TRADING_SESSIONS',
        )?.body,
    )
    .toMatchObject({ p_window: '30_TRADING_SESSIONS' });
  const salesAxe = await new AxeBuilder({ page }).analyze();
  expect(salesAxe.violations, JSON.stringify(salesAxe.violations)).toEqual([]);
  for (const [path, heading] of [
    ['/owner/attention', 'Shop Attention'],
    ['/owner/cash', 'Shop Cash'],
    ['/owner/credit', 'Credit Customers'],
  ] as const) {
    await navigateInApp(page, path);
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    const result = await new AxeBuilder({ page }).analyze();
    expect(result.violations, `${heading}: ${JSON.stringify(result.violations)}`).toEqual([]);
    if (heading === 'Attention' && width < 1024) {
      await expect(page.getByRole('heading', { name: 'Open attention items' })).toBeVisible();
      await expect(page.locator('.owner-attention-inline details')).toHaveCount(0);
    }
  }
  if (width === 320) {
    for (const [path, heading] of [
      ['/owner', 'Shop Overview'],
      ['/owner/attention', 'Shop Attention'],
      ['/owner/cash', 'Shop Cash'],
      ['/owner/stock', 'Shop Stock'],
    ] as const) {
      await navigateInApp(page, path);
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true);
    }
    await navigateInApp(page, '/owner');
  }
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  );
  expect(overflow).toBe(false);
});

test('desktop Attention selects a loaded row into an accessible detail pane without changing order', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Desktop master-detail behavior');
  const handlers = ownerReads();
  handlers.owner_attention_page = () =>
    attentionPage([attentionItem(1), attentionItem(2), attentionItem(3)]);
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  await navigateInApp(page, '/owner/attention');
  const rows = page.locator('.owner-attention-master-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('Product 001');
  await expect(rows.nth(1)).toContainText('Product 002');
  await expect(rows.nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('region', { name: 'Stock is low' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Stock is low' })).toContainText('Product 001');

  await rows.nth(1).focus();
  await page.keyboard.press('Enter');
  await expect(rows.nth(1)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('region', { name: 'Stock is low' })).toContainText('Product 002');
  await expect(rows.nth(0)).toHaveAttribute('aria-pressed', 'false');
  await expect(rows.nth(1)).toBeFocused();
  await expect(page.getByRole('button', { name: /Resolve|Dismiss|Snooze|Hide/i })).toHaveCount(0);
  const result = await new AxeBuilder({ page }).analyze();
  expect(result.violations, JSON.stringify(result.violations)).toEqual([]);
});

test('Home keeps successful module facts and separate Owner reads visible during partial failure', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Focused Home failure behavior');
  const handlers = ownerReads();
  const home = handlers.owner_home_summary({}) as Record<string, unknown>;
  home.sales = {
    status: 'AVAILABLE',
    quality: 'GOOD',
    grossSalesCents: '123456',
    transactionCount: 3,
  };
  home.cash = {
    status: 'UNAVAILABLE',
    quality: 'UNKNOWN',
    basisState: null,
    expectedCents: null,
    countState: null,
    varianceCents: null,
    possibleUnsynced: null,
  };
  home.credit = {
    status: 'UNAVAILABLE',
    quality: 'UNKNOWN',
    outstandingCents: null,
    overdueCents: null,
    bannedCustomers: null,
  };
  const stock = home.stock as Record<string, unknown>;
  stock.counts = { ...zeroCounts, outOfStock: 7, physical: 8, active: 8 };
  handlers.owner_home_summary = () => home;
  // Sales and Stock cards read their dedicated readers; they must survive Home's Cash/Credit failure.
  const salesSummary = handlers.owner_sales_summary;
  handlers.owner_sales_summary = (body) => ({
    ...(salesSummary(body) as Record<string, unknown>),
    status: 'AVAILABLE',
    grossSalesCents: '123456',
    transactionCount: 3,
    cashCents: '123456',
    averageBasketNumeratorCents: '123456',
    averageBasketDenominator: 3,
  });
  const stockSummary = handlers.owner_stock_summary;
  handlers.owner_stock_summary = () => ({
    ...(stockSummary({}) as Record<string, unknown>),
    counts: { ...zeroCounts, outOfStock: 7, physical: 8, active: 8 },
  });
  handlers.owner_attention_page = () => attentionPage([attentionItem(4)]);
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  await navigateInApp(page, '/owner');
  const sales = page.getByRole('region', { name: 'Sales Data' });
  await expect(sales.locator('.luna-ov-headline-value')).toHaveText('R1,234.56');
  const stockCard = page.getByRole('region', { name: 'Stock' });
  await expect(stockCard.locator('[data-tone="alert"] .luna-ov-headline-value')).toHaveText('7');
  await expect(page.getByText('Cash information is unavailable right now.')).toBeVisible();
  await expect(page.getByText('Credit information is unavailable.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Attention' })).toBeVisible();
  await expect(page.getByText('Stock is low').first()).toBeVisible();
  await expect(page.getByText('Submitted expenses not recorded')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'System' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recent activity' })).toBeVisible();
  // Failed modules never turn into zeros; known zeros from an available reader are facts.
  for (const card of ['Cash', 'Credit'])
    await expect(page.getByRole('region', { name: card })).not.toContainText('R0.00');
});

test('Home keeps canonical Cash, Sales, and Stock secondary facts visible', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Home secondary facts run once');
  const handlers = ownerReads();
  const home = handlers.owner_home_summary({}) as Record<string, unknown>;
  home.currentSession = {
    status: 'AVAILABLE',
    session: {
      sessionId: '11111111-1111-4111-8111-111111111111',
      state: 'ACTIVE',
      businessDate: '2026-10-16',
      inProgress: true,
    },
  };
  home.cash = {
    status: 'AVAILABLE',
    quality: 'GOOD',
    basisState: 'ESTABLISHED',
    expectedCents: '4210',
    countState: 'SUBMITTED',
    varianceCents: '-1200',
    possibleUnsynced: false,
  };
  home.sales = {
    status: 'AVAILABLE',
    quality: 'GOOD',
    grossSalesCents: '5000',
    transactionCount: 2,
  };
  home.stock = {
    status: 'AVAILABLE',
    quality: 'GOOD',
    counts: { ...zeroCounts, active: 4, physical: 4, missingThreshold: 3, notInitialized: 1 },
    countState: 'RECONCILIATION_REQUIRED',
    possibleUnsynced: false,
  };
  handlers.owner_home_summary = () => home;
  handlers.owner_session_windows = () => cashSession('ACTIVE');
  handlers.owner_cash_summary_v2 = () => ({
    ...cashFixture({ varianceCents: '-1200', review: { status: 'OPEN', disposition: 'REOPENED' } }),
    sessionId: '11111111-1111-4111-8111-111111111111',
  });
  handlers.owner_sales_summary = (body) => ({
    ...(ownerReads().owner_sales_summary(body) as Record<string, unknown>),
    status: 'AVAILABLE',
    grossSalesCents: '5000',
    transactionCount: 2,
    cashCents: '2000',
    cardCents: '3000',
    creditCents: '0',
    unallocatedTenderCents: '0',
    averageBasketNumeratorCents: '5000',
    averageBasketDenominator: 2,
  });
  handlers.owner_stock_summary = () => ({
    asOf,
    sourceAsOf: asOf,
    status: 'AVAILABLE',
    quality: 'GOOD',
    countState: 'RECONCILIATION_REQUIRED',
    countSessionId: null,
    closingAttemptSeq: null,
    counts: { ...zeroCounts, active: 4, physical: 4, missingThreshold: 3, notInitialized: 1 },
    unresolvedDiscrepancyCount: 2,
    reconciliationRequiredCount: 1,
    receivingExceptionCount: 0,
    inTransitThousandths: '0',
    possibleUnsynced: false,
  });
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  await navigateInApp(page, '/owner');
  const modules = page.locator('.owner-module-grid');
  await expect(modules).toContainText('R12.00 short');
  await expect(modules).toContainText('Average saleR25.00');
  const salesSummary = page.getByRole('region', { name: 'Sales Data' });
  await expect(salesSummary).toContainText('Cash');
  await expect(salesSummary).toContainText('R20.00');
  await expect(salesSummary).toContainText('Card');
  await expect(salesSummary).toContainText('R30.00');
  await expect(salesSummary).toContainText('Credit (owed)');
  await expect(modules).toContainText('No low-stock level set3');
  await expect(modules).toContainText('Reconciliation required1');
  await expect(modules).toContainText('Pending stock decisions2');
});

test('Home Attention headline uses the same canonical page as its preview', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Attention source consistency runs once');
  const handlers = ownerReads();
  const home = handlers.owner_home_summary({}) as Record<string, unknown>;
  (home.attention as Record<string, unknown>).actionableCount = 99;
  handlers.owner_home_summary = () => home;
  handlers.owner_attention_page = () =>
    attentionPage([attentionItem(4)], {
      totals: { ...attentionTotals, actionable: 2, openParents: 3, warning: 1 },
    });
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  await navigateInApp(page, '/owner');
  await expect(page.getByText('2 items need action', { exact: true })).toBeVisible();
  await expect(
    page.locator('.owner-rail a[href="/owner/attention"] .owner-nav-badge [aria-hidden="true"]'),
  ).toHaveText('2');
  await expect(page.locator('.owner-rail a[href="/owner/attention"]')).toHaveAccessibleName(
    /Attention 2 attention items/,
  );
  await expect(page.getByText('Stock is low').first()).toBeVisible();
  await expect(page.getByText('Submitted expenses not recorded')).toHaveCount(0);
  await expect(page.getByText('99 items need action', { exact: true })).toHaveCount(0);
});

test('Attention nav badge reports unavailable instead of zero when its canonical read fails', async ({
  page,
}, testInfo) => {
  test.skip(
    !['desktop-chromium', 'android-chrome'].includes(testInfo.project.name),
    'Attention badge failure runs on rail and phone',
  );
  await bootSignedIn(page, 'owner', () =>
    stubOwnerRpc(page, ownerReads(), [], { owner_attention_page: 500 }),
  );
  await navigateInApp(page, '/owner');
  const nav = page.locator(
    `${testInfo.project.name === 'android-chrome' ? '.luna-header' : '.owner-rail'} a[href="/owner/attention"]`,
  );
  const badge = nav.locator('.owner-nav-badge');
  await expect(badge.locator('[aria-hidden="true"]')).toHaveText('?');
  await expect(nav).toHaveAccessibleName(/Attention count unavailable/);
  await expect(nav).not.toContainText('0');
  const viewport = page.viewportSize();
  if (viewport)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      viewport.width,
    );
});

test('Attention badge becomes unavailable after a failed refetch while cached preview remains', async ({
  page,
}, testInfo) => {
  test.skip(
    !['desktop-chromium', 'android-chrome'].includes(testInfo.project.name),
    'shared Attention badge behavior on rail and phone',
  );
  const handlers = ownerReads();
  handlers.owner_attention_page = () =>
    attentionPage([attentionItem(4)], {
      totals: { ...attentionTotals, actionable: 3, openParents: 3 },
    });
  let attentionRequests = 0;
  let failRefetch = false;
  await bootSignedIn(page, 'owner', async () => {
    await stubOwnerRpc(page, handlers, []);
    await page.route('**/rest/v1/rpc/owner_attention_page', async (route) => {
      attentionRequests += 1;
      if (failRefetch) {
        return route.fulfill({
          status: 503,
          headers: CORS,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Attention refetch failed' }),
        });
      }
      return route.fulfill({
        status: 200,
        headers: CORS,
        contentType: 'application/json',
        body: JSON.stringify(handlers.owner_attention_page({})),
      });
    });
  });
  await navigateInApp(page, '/owner');
  const selector = testInfo.project.name === 'android-chrome' ? '.luna-header' : '.owner-rail';
  const nav = page.locator(`${selector} a[href="/owner/attention"]`);
  await expect(nav.locator('.owner-nav-badge [aria-hidden="true"]')).toHaveText('3');
  await expect(page.getByText('Stock is low').first()).toBeVisible();
  await expect.poll(() => attentionRequests).toBeGreaterThan(0);

  const requestsBeforeRefresh = attentionRequests;
  failRefetch = true;
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect.poll(() => attentionRequests).toBeGreaterThan(requestsBeforeRefresh);
  await expect(nav.locator('.owner-nav-badge [aria-hidden="true"]')).toHaveText('?');
  await expect(nav).toHaveAccessibleName(/Attention count unavailable/);
  await expect(nav).not.toContainText('3');
  await expect(nav).not.toContainText('0');
  await expect(page.getByText('Stock is low').first()).toBeVisible();
});

test('phone Attention badge shows the canonical count with an accessible singular label', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'android-chrome', 'phone navigation behavior');
  const handlers = ownerReads();
  handlers.owner_attention_page = () =>
    attentionPage([attentionItem(4)], {
      totals: { ...attentionTotals, actionable: 1, openParents: 1 },
    });
  await bootSignedIn(page, 'owner', () => stubOwnerRpc(page, handlers, []));
  await navigateInApp(page, '/owner');
  const nav = page.locator('.luna-header a[href="/owner/attention"]');
  await expect(nav.locator('.owner-nav-badge [aria-hidden="true"]')).toHaveText('1');
  await expect(nav).toHaveAccessibleName(/Notifications 1 attention item$/);
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    viewport!.width,
  );
});

test('Home labels Today Sales separately from Last 7 trading sessions', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Home Sales window composition');
  const handlers = ownerReads();
  const home = handlers.owner_home_summary({}) as Record<string, unknown>;
  home.sales = {
    status: 'AVAILABLE',
    quality: 'GOOD',
    grossSalesCents: '1234',
    transactionCount: 2,
  };
  handlers.owner_home_summary = () => home;
  // The server answers each window separately; the headline must use the current-session window.
  handlers.owner_sales_summary = (body) => {
    const today = (body as { p_window: string }).p_window === 'TODAY';
    return {
      asOf,
      status: 'AVAILABLE',
      quality: 'GOOD',
      window: (body as { p_window: string }).p_window,
      grossSalesCents: today ? '1234' : '98765',
      transactionCount: today ? 2 : 9,
      cashCents: today ? '1234' : '4000',
      cardCents: today ? '0' : '5000',
      creditCents: today ? '0' : '6000',
      unallocatedTenderCents: today ? '0' : '7000',
      averageBasketNumeratorCents: today ? '1234' : '5000',
      averageBasketDenominator: today ? 2 : 1,
      sessions: [],
      topProductsByQuantity: [],
      topProductsByRevenue: [],
      recentSales: [],
    };
  };
  await bootSignedIn(page, 'owner', () => stubOwnerRpc(page, handlers, []));
  await navigateInApp(page, '/owner');
  const sales = page.getByRole('region', { name: 'Sales Data' });
  await expect(sales.locator('.luna-ov-headline-value')).toHaveText('R12.34');
  await expect(sales).toContainText('Transactions2');
  await expect(sales).toContainText('Average saleR6.17');
  await expect(sales).toContainText('CashR12.34');
  await expect(sales.getByRole('link', { name: "View today's Sales" })).toHaveAttribute(
    'href',
    '/owner/sales?window=TODAY',
  );
  await expect(sales.getByRole('link', { name: 'Last 7 sessions' })).toHaveAttribute(
    'href',
    '/owner/sales?window=7',
  );
  await expect(sales).not.toContainText('R987.65');
});

test('Sales non-available statuses never present zero-like payload fields as facts', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Sales status behavior runs once');
  const handlers = ownerReads();
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  for (const [status, copy] of [
    ['NO_CURRENT_BUSINESS_SESSION', 'No current business session.'],
    ['NO_TRADING_SESSIONS', 'No trading sessions in this window'],
    ['UNAVAILABLE', 'Sales information unavailable'],
  ] as const) {
    handlers.owner_sales_summary = (body) => ({
      ...(ownerReads().owner_sales_summary(body) as Record<string, unknown>),
      status,
      grossSalesCents: '0',
      transactionCount: 0,
      cashCents: '0',
      cardCents: '0',
      creditCents: '0',
      unallocatedTenderCents: '0',
      averageBasketNumeratorCents: '0',
      averageBasketDenominator: 0,
    });
    await navigateInApp(page, '/owner/sales');
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(page.getByText(copy)).toBeVisible();
    await expect(page.locator('.owner-page')).not.toContainText('R0.00');
  }
  handlers.owner_sales_summary = (body) => ({
    ...(ownerReads().owner_sales_summary(body) as Record<string, unknown>),
    status: 'AVAILABLE',
    grossSalesCents: '0',
    transactionCount: 0,
    cashCents: '0',
    cardCents: '0',
    creditCents: '0',
    unallocatedTenderCents: '0',
    averageBasketNumeratorCents: '0',
    averageBasketDenominator: 0,
  });
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await navigateInApp(page, '/owner/sales');
  await expect(page.getByRole('article', { name: 'Gross sales' })).toContainText('R0.00');
  await expect(
    page.getByText(/Open Reports for canonical corrections and completed-refund adjustments\./),
  ).toBeVisible();
});

test('an older Home response completing after a newer one cannot replace the displayed facts', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'asOf ordering runs once');
  let response = 0;
  const calls: RecordedCall[] = [];
  const handlers = ownerReads();
  // The Sales headline reads the server's TODAY window; an older answer must not replace a newer one.
  const base = handlers.owner_sales_summary;
  handlers.owner_sales_summary = (body) => {
    const result = base(body) as Record<string, unknown>;
    if ((body as { p_window: string }).p_window !== 'TODAY') return result;
    response += 1;
    return {
      ...result,
      asOf: response === 1 ? '2026-10-16T10:02:00.000Z' : '2026-10-16T10:01:00.000Z',
      status: 'AVAILABLE',
      grossSalesCents: response === 1 ? '123' : '987',
      transactionCount: 1,
      cashCents: response === 1 ? '123' : '987',
      averageBasketNumeratorCents: response === 1 ? '123' : '987',
      averageBasketDenominator: 1,
    };
  };
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, calls));
  await navigateInApp(page, '/owner');
  const headline = page
    .getByRole('region', { name: 'Sales Data' })
    .locator('.luna-ov-headline-value');
  await expect(headline).toHaveText('R1.23');
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect
    .poll(
      () =>
        calls.filter(
          (call) =>
            call.name === 'owner_sales_summary' &&
            (call.body as { p_window: string }).p_window === 'TODAY',
        ).length,
    )
    .toBe(2);
  await expect(headline).toHaveText('R1.23');
  await expect(page.getByText('R9.87')).toHaveCount(0);
});

test('Home request failure is local while independent Attention, freshness, and Activity reads stay usable', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Home failure behavior runs once');
  const handlers = ownerReads();
  handlers.owner_attention_page = () => attentionPage([attentionItem(4)]);
  await bootSignedIn(page, 'owner', () =>
    stubOwnerRpc(page, handlers, [], { owner_home_summary: 500 }),
  );
  await navigateInApp(page, '/owner');
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Attention' })).toBeVisible();
  await expect(page.getByText('Stock is low').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'System' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recent activity' })).toBeVisible();
  await expect(page.locator('.owner-page')).not.toContainText('R0.00');
});

test('strict Home contract failure stays local while Attention, freshness, and Activity still render', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Strict parse behavior runs once');
  const handlers = ownerReads();
  handlers.owner_home_summary = () => ({
    ...(ownerReads().owner_home_summary({}) as Record<string, unknown>),
    unexpectedField: 'strict parse must reject',
  });
  handlers.owner_attention_page = () => attentionPage([attentionItem(4)]);
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  await navigateInApp(page, '/owner');
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Attention' })).toBeVisible();
  await expect(page.getByText('Stock is low').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'System' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recent activity' })).toBeVisible();
  await expect(page.locator('.owner-page')).not.toContainText('R0.00');
});

const cashSession = (state: 'ACTIVE' | 'CLOSING') => ({
  asOf,
  status: 'AVAILABLE',
  currentSession: {
    sessionId: '11111111-1111-4111-8111-111111111111',
    state,
    businessDate: '2026-10-16',
    openedAt: asOf,
    closedAt: null,
    ordinal: 1,
    orderBasis: 'allocated',
    inProgress: true,
    continuesPastMidnight: false,
  },
  windows: {
    TODAY: {
      sessionIds: ['11111111-1111-4111-8111-111111111111'],
      count: 1,
      inProgress: true,
      orderUncertain: false,
    },
    '7_TRADING_SESSIONS': null,
    '30_TRADING_SESSIONS': null,
  },
  sessionCount: 1,
});

function cashFixture(
  options: {
    basisState?: string;
    expectedCents?: string | null;
    countState?: string;
    varianceCents?: string | null;
    review?: { status: string; disposition: string | null };
    possibleUnsynced?: boolean;
    expectedDepositCents?: string | null;
  } = {},
) {
  return {
    asOf,
    contractVersion: 2,
    status: 'AVAILABLE',
    quality: 'GOOD',
    custody: { outstandingHandoverCents: '0', items: [] },
    sessionId: '11111111-1111-4111-8111-111111111111',
    basisState: options.basisState ?? 'ESTABLISHED',
    expectedCents: options.expectedCents === undefined ? '4210' : options.expectedCents,
    countState: options.countState ?? 'SUBMITTED',
    latestCount:
      options.countState === 'NOT_APPLICABLE' || options.countState === 'NOT_SUBMITTED'
        ? null
        : {
            countId: '22222222-2222-4222-8222-222222222222',
            attemptSeq: 1,
            countedCents: '4210',
            expectedCents: options.expectedCents === undefined ? '4210' : options.expectedCents,
            varianceCents: options.varianceCents === undefined ? '0' : options.varianceCents,
            recordedAt: asOf,
            review: options.review ?? { status: 'NOT_APPLICABLE', disposition: null },
          },
    possibleUnsynced: options.possibleUnsynced ?? false,
    ...(options.expectedDepositCents === undefined
      ? {}
      : { expectedDepositCents: options.expectedDepositCents }),
  };
}

const cashStates = [
  {
    name: 'established basis shows canonical expected amount',
    cash: cashFixture(),
    expected: 'R42.10',
  },
  {
    name: 'no opening basis stays unknown instead of zero',
    cash: cashFixture({ basisState: 'NOT_ESTABLISHED', expectedCents: null, varianceCents: null }),
    expected: 'No opening basis',
  },
  {
    name: 'unknown expected amount is explicit',
    cash: cashFixture({ basisState: 'EXPECTED_UNKNOWN', expectedCents: null, varianceCents: null }),
    expected: 'Unknown',
  },
  {
    name: 'active session without a count is not closing',
    cash: cashFixture({ countState: 'NOT_SUBMITTED' }),
    session: 'ACTIVE',
    expected: 'No count yet — no closing in progress',
  },
  {
    name: 'closing session without a count is explicit',
    cash: cashFixture({ countState: 'NOT_SUBMITTED' }),
    session: 'CLOSING',
    expected: 'Cash count not submitted',
  },
  {
    name: 'zero variance matches the established expected amount',
    cash: cashFixture({ varianceCents: '0' }),
    expected: 'No difference',
  },
  {
    name: 'negative variance is short',
    cash: cashFixture({ varianceCents: '-1200' }),
    expected: 'R12.00 short',
  },
  {
    name: 'positive variance is over',
    cash: cashFixture({ varianceCents: '250' }),
    expected: 'R2.50 over',
  },
  {
    name: 'reviewed disposition preserves the cash difference',
    cash: cashFixture({ review: { status: 'CLOSED', disposition: 'REVIEWED' } }),
    expected: 'No difference',
  },
  {
    name: 'reopened disposition preserves the cash difference',
    cash: cashFixture({ review: { status: 'OPEN', disposition: 'REOPENED' } }),
    expected: 'No difference',
  },
  {
    name: 'not applicable count is explicit',
    cash: cashFixture({ countState: 'NOT_APPLICABLE' }),
    expected: 'Cash count not applicable',
  },
  {
    name: 'possible unsynced and estimated bank copy stays hedged',
    cash: cashFixture({ possibleUnsynced: true, expectedDepositCents: '2000' }),
    expected: 'A Worker device hasn’t checked in recently or has work it hasn’t sent',
  },
] as const;

for (const scenario of cashStates) {
  test(`Cash ${scenario.name}`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chromium', 'Cash state matrix runs once');
    const handlers = ownerReads();
    handlers.owner_cash_summary_v2 = () => scenario.cash;
    const latestCount = scenario.cash.latestCount;
    if (latestCount) {
      const review = latestCount.review;
      handlers.owner_cash_variance_subject = () => ({
        asOf,
        countId: latestCount.countId,
        sessionId: scenario.cash.sessionId,
        closingAttemptSeq: latestCount.attemptSeq,
        businessDate: '2026-10-15',
        sessionOrdinal: 7,
        recordedAt: latestCount.recordedAt,
        countedCents: latestCount.countedCents,
        expectedCents: latestCount.expectedCents,
        varianceCents: latestCount.varianceCents,
        effective: true,
        reviewable: review.status !== 'NOT_APPLICABLE',
        ineligibleReason: review.status === 'NOT_APPLICABLE' ? 'ZERO_VARIANCE' : null,
        attemptStatus: 'CLOSED_SESSION',
      });
      handlers.get_cash_variance_review_state = () => ({
        revision: review.disposition === 'REOPENED' ? 2 : review.disposition ? 1 : 0,
        disposition: review.disposition,
        status: review.status === 'CLOSED' ? 'CLOSED' : 'OPEN',
        recordedAt: latestCount.recordedAt,
        supersedesRevision: review.disposition === 'REOPENED' ? 1 : null,
      });
    }
    handlers.owner_session_windows = () =>
      cashSession('session' in scenario ? scenario.session : 'ACTIVE');
    await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
    await navigateInApp(page, '/owner/cash');
    await expect(page.getByRole('heading', { name: 'Shop Cash', exact: true })).toBeVisible();
    await expect(page.getByText(scenario.expected, { exact: false }).first()).toBeVisible();
    if (scenario.name.includes('no opening basis')) {
      const expectedCash = page.getByRole('article', { name: 'Expected cash' });
      await expect(expectedCash).toContainText('Unknown');
      await expect(expectedCash).not.toContainText('R0.00');
    }
    if (scenario.name.includes('estimated bank copy')) {
      await expect(page.getByText('Expected to bank (estimate)')).toBeVisible();
      await expect(page.getByText(/Does not reduce cash/)).toBeVisible();
    }
  });
}

test('Home labels a NOT_APPLICABLE cash review as not applicable', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Home review-state copy');
  const handlers = ownerReads();
  const home = handlers.owner_home_summary({}) as Record<string, unknown>;
  home.cash = {
    status: 'AVAILABLE',
    quality: 'GOOD',
    basisState: 'ESTABLISHED',
    expectedCents: '4210',
    countState: 'SUBMITTED',
    varianceCents: '0',
    possibleUnsynced: false,
  };
  handlers.owner_home_summary = () => home;
  handlers.owner_session_windows = () => cashSession('ACTIVE');
  handlers.owner_cash_summary_v2 = () =>
    cashFixture({ review: { status: 'NOT_APPLICABLE', disposition: null } });
  handlers.get_cash_variance_review_state = () => ({
    revision: 0,
    disposition: null,
    status: 'NOT_APPLICABLE',
    recordedAt: asOf,
    supersedesRevision: null,
  });
  await bootSignedIn(page, 'owner', () => stubOwnerRpc(page, handlers, []));
  await navigateInApp(page, '/owner');
  await expect(page.locator('.owner-module-grid')).toContainText('Counted, no difference');
  await expect(page.locator('.owner-module-grid')).not.toContainText('Review state:');
});

test('Attention appends canonical pages, deduplicates defensively, and preserves server order', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Pagination behavior runs once');
  const handlers = ownerReads();
  const totals = { ...attentionTotals, openParents: 101, warning: 101 };
  const firstPage = Array.from({ length: 50 }, (_, i) => attentionItem(i + 1));
  const secondPage = [
    firstPage[49]!,
    ...Array.from({ length: 50 }, (_, i) => attentionItem(i + 51)),
  ];
  handlers.owner_attention_page = (body) => {
    const cursor = (body as { p_cursor: unknown }).p_cursor;
    return cursor
      ? attentionPage(secondPage, { hasMore: false, totals })
      : attentionPage(firstPage, {
          hasMore: true,
          totals,
          cursor: { severityRank: 3, categoryRank: 5, openedAt: asOf, attentionId: 'a-050' },
        });
  };
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  await navigateInApp(page, '/owner/attention');
  const rows = page.locator('.owner-attention-master-row');
  await expect(rows).toHaveCount(50);
  await expect(rows.nth(0)).toContainText('Product 001');
  await expect(rows.nth(49)).toContainText('Product 050');
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(rows).toHaveCount(100);
  await expect(rows.nth(50)).toContainText('Product 051');
  await expect(rows.nth(99)).toContainText('Product 100');
});

test('cash review uses historical evidence and resets appended Attention after canonical success', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Cash review lifecycle runs once');
  const handlers = ownerReads();
  const countId = '22222222-2222-4222-8222-222222222222';
  const sessionId = '33333333-3333-4333-8333-333333333333';
  const actorId = '55555555-5555-4555-8555-555555555555';
  const firstAsOf = asOf;
  const reviewedAsOf = '2026-10-16T10:01:00.000Z';
  const beforeReviewTotals = {
    ...attentionTotals,
    openParents: 2,
    actionRequired: 1,
    warning: 1,
    actionable: 1,
  };
  const afterReviewTotals = { ...attentionTotals, openParents: 1, warning: 1 };
  let reviewed = false;
  handlers.owner_attention_page = (body) => {
    const request = body as { p_cursor: unknown };
    if (request.p_cursor)
      return attentionPage([attentionItem(100)], {
        asOf: firstAsOf,
        hasMore: false,
        totals: beforeReviewTotals,
      });
    if (reviewed)
      return attentionPage([attentionItem(2)], { asOf: reviewedAsOf, totals: afterReviewTotals });
    return attentionPage([cashVarianceAttention(countId, sessionId, 4), attentionItem(2)], {
      asOf: firstAsOf,
      hasMore: true,
      cursor: { severityRank: 2, categoryRank: 1, openedAt: asOf, attentionId: 'cash-001' },
      totals: beforeReviewTotals,
    });
  };
  handlers.owner_cash_variance_subject = () => ({
    asOf,
    countId,
    sessionId,
    closingAttemptSeq: 4,
    businessDate: '2026-10-15',
    sessionOrdinal: 7,
    recordedAt: '2026-10-15T18:00:00.000Z',
    countedCents: '35149',
    expectedCents: '40149',
    varianceCents: '-5000',
    effective: true,
    reviewable: true,
    ineligibleReason: null,
    attemptStatus: 'CLOSED_SESSION',
  });
  handlers.get_cash_variance_review_state = () => ({
    revision: reviewed ? 1 : 0,
    disposition: reviewed ? 'REVIEWED' : null,
    status: reviewed ? 'CLOSED' : 'OPEN',
    recordedAt: reviewed ? reviewedAsOf : null,
    supersedesRevision: null,
    ...(reviewed ? { actor_user_id: actorId } : {}),
  });
  handlers.review_cash_variance = () => {
    reviewed = true;
    return {
      outcome: 'ACCEPTED',
      code: 'accepted',
      revision: 1,
      current: {
        revision: 1,
        disposition: 'REVIEWED',
        status: 'CLOSED',
        recorded_at: reviewedAsOf,
        supersedes_revision: null,
        actor_user_id: actorId,
      },
    };
  };
  const calls: RecordedCall[] = [];
  await bootSignedIn(page, 'owner', () => stubOwnerRpc(page, handlers, calls));
  await navigateInApp(page, '/owner/attention');
  const visibleReview = page.locator('.cash-variance-review:visible');
  await expect(visibleReview.getByText('R401.49')).toBeVisible();
  await expect(visibleReview.getByText('R351.49')).toBeVisible();
  await expect(visibleReview.getByText('-R50.00')).toBeVisible();
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(
    page.locator('.owner-attention-master-row:visible').filter({ hasText: 'Product 100' }),
  ).toBeVisible();
  await visibleReview.getByRole('button', { name: 'Mark as reviewed' }).click();
  await expect(page.getByText('Cash difference marked reviewed.').first()).toBeVisible();
  await expect(page.locator('.owner-attention-master-row:visible')).toHaveCount(1);
  await expect(page.getByText('Product 100')).toHaveCount(0);
  await expect(page.locator('[data-attention-heading]:visible').first()).toHaveAttribute(
    'data-attention-id',
    'a-002',
  );
  await expect(page.locator('.sr-only[aria-live="polite"]')).toContainText(
    'Cash difference marked reviewed. 0 items need action.',
  );
  const reviewCall = calls.find((call) => call.name === 'review_cash_variance');
  const commandId = (reviewCall?.body as { p_review_command_id?: string } | undefined)
    ?.p_review_command_id;
  expect(commandId).toBeTruthy();
  expect(calls.find((call) => call.name === 'review_cash_variance')?.body).toMatchObject({
    p_session_id: sessionId,
    p_closing_attempt_seq: 4,
    p_cash_count_id: countId,
    p_disposition: 'REVIEWED',
  });
  const persisted = await page.evaluate(async () => {
    const values: string[] = [];
    const collect = (value: unknown) => {
      if (typeof value === 'string') values.push(value);
      else if (Array.isArray(value)) value.forEach(collect);
      else if (value && typeof value === 'object' && !(value instanceof Blob))
        Object.values(value).forEach(collect);
    };
    for (const storage of [localStorage, sessionStorage])
      for (let index = 0; index < storage.length; index++)
        values.push(storage.getItem(storage.key(index)!) ?? '');
    if (indexedDB.databases) {
      for (const { name } of await indexedDB.databases()) {
        if (!name) continue;
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(name);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        for (const storeName of Array.from(db.objectStoreNames)) {
          const rows = await new Promise<unknown[]>((resolve, reject) => {
            const request = db.transaction(storeName, 'readonly').objectStore(storeName).getAll();
            request.onsuccess = () => resolve(request.result as unknown[]);
            request.onerror = () => reject(request.error);
          });
          rows.forEach(collect);
        }
        db.close();
      }
    }
    return values.join('\n');
  });
  expect(persisted).not.toContain(commandId!);
  expect(persisted).not.toContain(actorId);
  await expect(page.getByText(actorId)).toHaveCount(0);
});

test('historical A4 keeps its stored money when current Cash values are also available', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Historical substitution runs once');
  const handlers = ownerReads();
  const historicalCountId = '22222222-2222-4222-8222-222222222222';
  const currentCountId = '44444444-4444-4444-8444-444444444444';
  const sessionId = '33333333-3333-4333-8333-333333333333';
  const currentCash = cashFixture({ expectedCents: '20000', varianceCents: '-2000' });
  currentCash.sessionId = sessionId;
  currentCash.latestCount = {
    ...currentCash.latestCount!,
    countId: currentCountId,
    attemptSeq: 6,
    countedCents: '18000',
  };
  handlers.owner_cash_summary_v2 = () => currentCash;
  handlers.owner_session_windows = () => {
    const windows = cashSession('ACTIVE');
    windows.currentSession.sessionId = sessionId;
    windows.windows.TODAY.sessionIds = [sessionId];
    return windows;
  };
  handlers.owner_attention_page = () =>
    attentionPage([cashVarianceAttention(historicalCountId, sessionId, 4)], {
      totals: { ...attentionTotals, openParents: 1, actionRequired: 1, actionable: 1 },
    });
  handlers.owner_cash_variance_subject = (body) => {
    const countId = (body as { p_cash_count_id: string }).p_cash_count_id;
    return countId === currentCountId
      ? {
          asOf,
          countId: currentCountId,
          sessionId,
          closingAttemptSeq: 6,
          businessDate: '2026-10-16',
          sessionOrdinal: 8,
          recordedAt: asOf,
          countedCents: '18000',
          expectedCents: '20000',
          varianceCents: '-2000',
          effective: true,
          reviewable: true,
          ineligibleReason: null,
          attemptStatus: 'CURRENT_ATTEMPT',
        }
      : {
          asOf,
          countId: historicalCountId,
          sessionId,
          closingAttemptSeq: 4,
          businessDate: '2026-10-15',
          sessionOrdinal: 7,
          recordedAt: '2026-10-15T18:00:00.000Z',
          countedCents: '35149',
          expectedCents: '40149',
          varianceCents: '-5000',
          effective: true,
          reviewable: true,
          ineligibleReason: null,
          attemptStatus: 'CLOSED_SESSION',
        };
  };
  handlers.get_cash_variance_review_state = () => ({
    revision: 0,
    disposition: null,
    status: 'OPEN',
    recordedAt: null,
    supersedesRevision: null,
  });
  handlers.review_cash_variance = () => ({
    outcome: 'ACCEPTED',
    code: 'accepted',
    revision: 1,
    current: { revision: 1, disposition: 'REVIEWED', status: 'CLOSED' },
  });
  const calls: RecordedCall[] = [];
  await bootSignedIn(page, 'owner', () => stubOwnerRpc(page, handlers, calls));

  await navigateInApp(page, '/owner/cash');
  await expect(page.locator('.owner-page')).toContainText('R200.00');
  await expect(page.locator('.owner-page')).toContainText('R20.00 short');

  await navigateInApp(page, '/owner/attention');
  const historicalReview = page.locator('.cash-variance-review:visible');
  await expect(historicalReview.getByText('R401.49')).toBeVisible();
  await expect(historicalReview.getByText('R351.49')).toBeVisible();
  await expect(historicalReview.getByText('-R50.00')).toBeVisible();
  await expect(historicalReview).not.toContainText('R200.00');
  await expect(historicalReview).not.toContainText('R180.00');
  await expect(historicalReview).not.toContainText('R20.00');
  await historicalReview.getByRole('button', { name: 'Mark as reviewed' }).click();
  await expect(page.getByText('Cash difference marked reviewed.').first()).toBeVisible();
  expect(calls.find((call) => call.name === 'review_cash_variance')?.body).toMatchObject({
    p_cash_count_id: historicalCountId,
    p_session_id: sessionId,
    p_closing_attempt_seq: 4,
  });
});

for (const [label, status] of [
  ['definitive rejection', 400],
  ['unknown transport result', 503],
] as const) {
  test(`failed ${label} keeps A4 in appended Attention state`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chromium', 'Cash failure lifecycle runs once');
    const handlers = ownerReads();
    const countId = '22222222-2222-4222-8222-222222222222';
    const sessionId = '33333333-3333-4333-8333-333333333333';
    const openA4 = cashVarianceAttention(countId, sessionId, 4);
    const firstItems = [
      openA4,
      ...Array.from({ length: 49 }, (_, index) => attentionItem(index + 2)),
    ];
    const secondItems = Array.from({ length: 50 }, (_, index) => attentionItem(index + 51));
    const totals = {
      ...attentionTotals,
      openParents: 101,
      actionRequired: 1,
      warning: 100,
      actionable: 1,
    };
    handlers.owner_attention_page = (body) => {
      const request = body as { p_cursor: unknown };
      return request.p_cursor
        ? attentionPage(secondItems, { totals })
        : attentionPage(firstItems, {
            hasMore: true,
            cursor: { severityRank: 2, categoryRank: 1, openedAt: asOf, attentionId: 'cursor-050' },
            totals,
          });
    };
    handlers.owner_cash_variance_subject = () => ({
      asOf,
      countId,
      sessionId,
      closingAttemptSeq: 4,
      businessDate: '2026-10-15',
      sessionOrdinal: 7,
      recordedAt: '2026-10-15T18:00:00.000Z',
      countedCents: '35149',
      expectedCents: '40149',
      varianceCents: '-5000',
      effective: true,
      reviewable: true,
      ineligibleReason: null,
      attemptStatus: 'CLOSED_SESSION',
    });
    handlers.get_cash_variance_review_state = () => ({
      revision: 0,
      disposition: null,
      status: 'OPEN',
      recordedAt: null,
      supersedesRevision: null,
    });
    handlers.review_cash_variance = () => ({ outcome: 'ACCEPTED', code: 'accepted', revision: 1 });
    const calls: RecordedCall[] = [];
    await bootSignedIn(page, 'owner', () =>
      stubOwnerRpc(page, handlers, calls, { review_cash_variance: status }),
    );
    await navigateInApp(page, '/owner/attention');
    await expectAttentionCounts(
      page,
      '1 item needs action · 0 critical · 1 action required · 100 warnings · 0 informational',
    );
    await page.getByRole('button', { name: 'Show more' }).click();
    await expect(
      page.locator('.owner-attention-master-row:visible').filter({ hasText: 'Product 100' }),
    ).toBeVisible();

    const historicalReview = page.locator('.cash-variance-review:visible');
    const attentionReadsBeforeFailure = calls.filter(
      (call) => call.name === 'owner_attention_page',
    ).length;
    await historicalReview.getByRole('button', { name: 'Mark as reviewed' }).click();
    await expect(
      page.getByText(
        status === 400
          ? 'That review could not be saved. Refresh the review status and try again.'
          : 'Review outcome is unknown. Refresh the review state before trying again.',
      ),
    ).toBeVisible();
    await expect(
      page.locator('.owner-attention-master-row:visible').filter({ hasText: 'Product 100' }),
    ).toBeVisible();
    await expect(page.locator('.owner-attention-master-row:visible')).toHaveCount(100);
    await expectAttentionCounts(
      page,
      '1 item needs action · 0 critical · 1 action required · 100 warnings · 0 informational',
    );
    await expect(historicalReview.getByRole('button', { name: 'Mark as reviewed' })).toBeVisible();
    await expect(page.locator('.sr-only[aria-live="polite"]')).not.toContainText(
      'Cash difference marked reviewed.',
    );
    await expect
      .poll(() => calls.filter((call) => call.name === 'owner_attention_page').length)
      .toBeGreaterThan(attentionReadsBeforeFailure);
  });
}

for (const [label, canonicalKeepsA4] of [
  ['still includes the item', true],
  ['removes the item', false],
] as const) {
  test(`authoritative stale cash rejection preserves appended Attention until canonical page ${label}`, async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop-chromium', 'Cash rejection lifecycle runs once');
    const handlers = ownerReads();
    const countId = '22222222-2222-4222-8222-222222222222';
    const sessionId = '33333333-3333-4333-8333-333333333333';
    let reviewAttempted = false;
    let canonicalReadStarted = false;
    const updatedAsOf = '2026-10-16T10:02:00.000Z';
    const openA4 = cashVarianceAttention(countId, sessionId, 4);
    const firstPageWarnings = Array.from({ length: 50 }, (_, index) => attentionItem(index + 2));
    const appendedItems = [
      openA4,
      ...Array.from({ length: 49 }, (_, index) => attentionItem(index + 52)),
    ];
    const beforeReviewTotals = {
      ...attentionTotals,
      openParents: 100,
      actionRequired: 1,
      warning: 99,
      actionable: 1,
    };
    const afterRemovalTotals = {
      ...attentionTotals,
      openParents: 99,
      actionRequired: 0,
      warning: 99,
      actionable: 0,
    };
    // Canonical page one never carries the item: it lives on the appended continuation page,
    // so only the continuation read can keep or drop it.
    let releaseCanonical!: () => void;
    const canonicalGate = new Promise<void>((resolve) => {
      releaseCanonical = resolve;
    });
    handlers.owner_attention_page = async (body) => {
      const request = body as { p_cursor: unknown };
      if (request.p_cursor) {
        if (!reviewAttempted) return attentionPage(appendedItems, { totals: beforeReviewTotals });
        return canonicalKeepsA4
          ? attentionPage(appendedItems, { asOf: updatedAsOf, totals: beforeReviewTotals })
          : attentionPage(appendedItems.slice(1), {
              asOf: updatedAsOf,
              totals: afterRemovalTotals,
            });
      }
      if (reviewAttempted) {
        canonicalReadStarted = true;
        await canonicalGate;
        return attentionPage(firstPageWarnings, {
          asOf: updatedAsOf,
          hasMore: true,
          cursor: {
            severityRank: 2,
            categoryRank: 1,
            openedAt: updatedAsOf,
            attentionId: 'cursor-new',
          },
          totals: canonicalKeepsA4 ? beforeReviewTotals : afterRemovalTotals,
        });
      }
      return attentionPage(firstPageWarnings, {
        hasMore: true,
        cursor: { severityRank: 2, categoryRank: 1, openedAt: asOf, attentionId: 'cursor-050' },
        totals: beforeReviewTotals,
      });
    };
    handlers.owner_cash_variance_subject = () => ({
      asOf,
      countId,
      sessionId,
      closingAttemptSeq: 4,
      businessDate: '2026-10-15',
      sessionOrdinal: 7,
      recordedAt: '2026-10-15T18:00:00.000Z',
      countedCents: '35149',
      expectedCents: '40149',
      varianceCents: '-5000',
      effective: true,
      reviewable: true,
      ineligibleReason: null,
      attemptStatus: 'CLOSED_SESSION',
    });
    handlers.get_cash_variance_review_state = () => ({
      revision: reviewAttempted ? 2 : 0,
      disposition: reviewAttempted ? 'REOPENED' : null,
      status: 'OPEN',
      recordedAt: reviewAttempted ? updatedAsOf : null,
      supersedesRevision: reviewAttempted ? 1 : null,
    });
    handlers.review_cash_variance = () => {
      reviewAttempted = true;
      return { outcome: 'REJECTED', code: 'disposition_stale', revision: null };
    };
    const calls: RecordedCall[] = [];
    await bootSignedIn(page, 'owner', () => stubOwnerRpc(page, handlers, calls));
    await navigateInApp(page, '/owner/attention');
    await expectAttentionCounts(
      page,
      '1 item needs action · 0 critical · 1 action required · 99 warnings · 0 informational',
    );
    await page.getByRole('button', { name: 'Show more' }).click();
    const attentionRow = page.getByRole('button', { name: /Cash count short R50\.00/u });
    await expect(attentionRow).toBeVisible();
    await attentionRow.click();
    const review = page.locator('.cash-variance-review:visible');
    const continuationReads = () =>
      calls.filter(
        (call) =>
          call.name === 'owner_attention_page' &&
          Boolean((call.body as { p_cursor?: unknown }).p_cursor),
      ).length;
    const continuationBefore = continuationReads();
    await review.getByRole('button', { name: 'Mark as reviewed' }).click();

    // Pending: the appended row, its count, and the settling marker stay until canonical truth.
    await expect.poll(() => canonicalReadStarted).toBe(true);
    await expect(attentionRow).toBeVisible();
    await expect(page.locator('p:visible', { hasText: 'Updating…' }).first()).toBeVisible();
    await expect(page.locator('.owner-attention-master-row:visible')).toHaveCount(100);
    await expectAttentionCounts(
      page,
      '1 item needs action · 0 critical · 1 action required · 99 warnings · 0 informational',
    );
    await expect(page.locator('.sr-only[aria-live="polite"]')).not.toContainText(
      'Cash difference marked reviewed.',
    );
    releaseCanonical();

    // Canonical first page arrived; the continuation read decides the appended row.
    await expect.poll(continuationReads).toBeGreaterThan(continuationBefore);
    await expect(page.getByText('Updating…')).toHaveCount(0);
    await expect(page.getByText("Couldn't refresh.")).toHaveCount(0);
    if (canonicalKeepsA4) {
      await expect(attentionRow).toBeVisible();
      await expect(page.locator('.owner-attention-master-row:visible')).toHaveCount(100);
      await expectAttentionCounts(
        page,
        '1 item needs action · 0 critical · 1 action required · 99 warnings · 0 informational',
      );
    } else {
      await expect(attentionRow).toHaveCount(0);
      await expect(page.locator('.owner-attention-master-row:visible')).toHaveCount(99);
      await expectAttentionCounts(
        page,
        '0 items need action · 0 critical · 0 action required · 99 warnings · 0 informational',
      );
    }
    await expect(page.getByText('Cash difference marked reviewed.')).toHaveCount(0);
    expect(
      calls.filter((call) => call.name === 'get_cash_variance_review_state').length,
    ).toBeGreaterThan(1);
    expect(calls.filter((call) => call.name === 'review_cash_variance')).toHaveLength(1);
  });
}

test('paged Attention keeps its snapshot and offers Updates available after a newer first page arrives', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Snapshot refresh behavior runs once');
  const handlers = ownerReads();
  let firstAsOf = asOf;
  handlers.owner_attention_page = (body) => {
    if ((body as { p_cursor: unknown }).p_cursor)
      return attentionPage([attentionItem(2)], { hasMore: false });
    return attentionPage([attentionItem(1)], {
      asOf: firstAsOf,
      hasMore: true,
      cursor: { severityRank: 3, categoryRank: 5, openedAt: asOf, attentionId: 'a-001' },
    });
  };
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  await navigateInApp(page, '/owner/attention');
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(page.locator('.owner-attention-master-row')).toHaveCount(2);
  firstAsOf = '2026-10-16T10:01:00.000Z';
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByText('Updates available —')).toBeVisible();
  await expect(page.locator('.owner-attention-master-row')).toHaveCount(2);
});

test('Attention changed totals refuse the page append and offer refresh', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Snapshot behavior runs once');
  const handlers = ownerReads();
  handlers.owner_attention_page = (body) => {
    if ((body as { p_cursor: unknown }).p_cursor)
      return attentionPage([attentionItem(51)], {
        totals: { ...attentionTotals, actionable: 1 },
      });
    return attentionPage([attentionItem(1)], {
      hasMore: true,
      cursor: { severityRank: 3, categoryRank: 5, openedAt: asOf, attentionId: 'a-001' },
    });
  };
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  await navigateInApp(page, '/owner/attention');
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(page.getByText('The list changed while loading —')).toBeVisible();
  await expect(page.locator('.owner-attention-master-row')).toHaveCount(1);
});

test('Credit displays only bounded allowed summary fields and rejects hidden identity extras', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Credit privacy behavior runs once');
  const handlers = ownerReads();
  handlers.owner_credit_summary = () => ({
    asOf,
    asOfDate: '2026-10-16',
    status: 'AVAILABLE',
    quality: 'GOOD',
    outstandingCents: '12500',
    customerCount: 1,
    overdueCents: '300',
    overdueCustomers: 1,
    bannedCustomers: 0,
    repaymentsCurrentSessionCents: '500',
    customersWithHeadroom: 1,
    recentCreditSales: [],
    customers: [
      {
        customerRef: 'abcdef123456',
        name: 'Lindiwe',
        surname: 'Mokoena',
        outstandingCents: '12500',
        overdueCents: '300',
        oldestOpenDueOn: '2026-10-01',
        banActive: false,
        banUntilExclusive: null,
        availableHeadroomCents: '5000',
        eligibilityReason: 'eligible',
      },
    ],
  });
  handlers.owner_credit_customers_page_v1 = () => ({
    contractVersion: 1,
    asOf,
    status: 'AVAILABLE',
    items: [
      {
        customerRef: 'abcdef123456',
        name: 'Lindiwe',
        surname: 'Mokoena',
        outstandingCents: '12500',
        overdueCents: '300',
        oldestOpenDueOn: '2026-10-01',
        banActive: false,
        banUntilExclusive: null,
        availableHeadroomCents: '5000',
        eligibilityReason: 'eligible',
      },
    ],
    hasMore: false,
    nextCursor: null,
  });
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  await navigateInApp(page, '/owner/credit');
  await expect(page.getByText('Lindiwe Mokoena')).toBeVisible();
  const customer = page.getByRole('listitem').filter({ has: page.getByText('Lindiwe Mokoena') });
  await expect(customer).toContainText('Outstanding');
  await expect(customer).toContainText('R125.00');
  await expect(customer).toContainText('Overdue');
  await expect(customer).toContainText('R3.00');
  await expect(customer).toContainText('Oldest open due date');
  await expect(customer).toContainText('2026-10-01');
  await expect(customer).toContainText('Available credit');
  await expect(customer).toContainText('R50.00');
  await expect(page.getByText('Eligible for credit')).toBeVisible();
  const creditAxe = await new AxeBuilder({ page }).analyze();
  expect(creditAxe.violations, JSON.stringify(creditAxe.violations)).toEqual([]);
  // The Owner navigation's Customers page link is not a Credit customer link.
  await expect(customer.getByRole('link')).toHaveCount(0);
  for (const forbidden of [
    '+27820000000',
    '9001015800088',
    'PREDICTIVE_SCORE_SENTINEL',
    'ID_IMAGE_SENTINEL',
  ])
    await expect(page.locator('.owner-page')).not.toContainText(forbidden);
});

test('Cash UNAVAILABLE renders a local error without a fabricated amount', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Cash unavailable state runs once');
  const handlers = ownerReads();
  handlers.owner_cash_summary_v2 = () => ({ asOf, status: 'UNAVAILABLE', quality: 'UNKNOWN' });
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  await navigateInApp(page, '/owner/cash');
  await expect(page.getByRole('alert')).toContainText('Cash information couldn’t be loaded');
  await expect(page.locator('.owner-page')).not.toContainText('R0.00');
});

test('Stock selling risk and inventory integrity remain distinct with inactive products present', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Stock summary behavior runs once');
  const handlers = ownerReads();
  handlers.owner_stock_summary = () => ({
    asOf,
    sourceAsOf: asOf,
    status: 'AVAILABLE',
    quality: 'GOOD',
    countState: 'BLOCKED',
    countSessionId: null,
    closingAttemptSeq: null,
    counts: {
      ...zeroCounts,
      physical: 9,
      active: 2,
      inactive: 7,
      notInitialized: 2,
      missingThreshold: 3,
    },
    unresolvedDiscrepancyCount: 2,
    reconciliationRequiredCount: 4,
    receivingExceptionCount: 1,
    inTransitThousandths: '0',
    possibleUnsynced: false,
  });
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  await navigateInApp(page, '/owner/stock');
  await expect(page.getByRole('article', { name: 'Opening stock needed' })).toContainText('2');
  await expect(page.getByRole('article', { name: 'Out of stock' })).toContainText('0');
  await expect(page.getByRole('article', { name: 'Low stock' })).toContainText('0');
  const exceptions = page.getByRole('region', { name: 'Stock exceptions' });
  await expect(exceptions).toContainText('Count decisions waiting4');
  await expect(exceptions).toContainText('Unresolved differences2');
  await expect(exceptions).toContainText('Receiving exceptions1');
  const health = page.getByRole('region', { name: 'Operational health' });
  await expect(health).toContainText('IntegrityGood');
  await expect(health).toContainText('Count stateBlocked');
});

test('Credit strict contract rejection does not expose forbidden identity fields', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Credit parse behavior runs once');
  const invalid = ownerReads();
  const valid = ownerReads().owner_credit_customers_page_v1({}) as Record<string, unknown>;
  invalid.owner_credit_customers_page_v1 = () => ({
    ...valid,
    items: [
      {
        customerRef: 'abcdef123456',
        name: 'Allowed',
        surname: 'Name',
        outstandingCents: '1',
        overdueCents: '0',
        oldestOpenDueOn: null,
        banActive: false,
        banUntilExclusive: null,
        availableHeadroomCents: '0',
        eligibilityReason: 'eligible',
        phone: '+27820000000',
        idNumber: '9001015800088',
        idImage: 'ID_IMAGE_SENTINEL',
        predictiveScore: 'PREDICTIVE_SCORE_SENTINEL',
      },
    ],
  });
  await bootSignedIn(page, 'owner', () => stubRpc(page, invalid, []));
  await navigateInApp(page, '/owner/credit');
  await expect(page.getByRole('alert')).toContainText('could not be loaded');
  await expect(page.locator('.owner-page')).not.toContainText('+27820000000');
  await expect(page.locator('.owner-page')).not.toContainText('9001015800088');
  await expect(page.locator('.owner-page')).not.toContainText('ID_IMAGE_SENTINEL');
  await expect(page.locator('.owner-page')).not.toContainText('PREDICTIVE_SCORE_SENTINEL');
});

test('768px tablet uses the drawer navigation and inline Attention disclosure without overflow', async ({
  page,
}, testInfo) => {
  test.skip(
    testInfo.project.name !== 'tablet-768-chromium',
    'Representative 600–899px tablet width',
  );
  const handlers = ownerReads();
  handlers.owner_attention_page = () =>
    attentionPage([
      attentionItem(1, {
        childReasons: [
          {
            reasonCode: 'low_stock',
            canonicalRef: { kind: 'product', id: '00000000-0000-4000-8000-000000000001' },
            severity: 'WARNING',
          },
        ],
      }),
    ]);
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  await navigateInApp(page, '/owner');
  await expect(page.getByRole('button', { name: 'Menu' })).toBeVisible();
  await expect(page.locator('.owner-rail')).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible();
  await navigateInApp(page, '/owner/attention');
  await expect(page.locator('.owner-attention-inline')).toBeVisible();
  await expect(page.locator('.owner-attention-workspace')).toBeHidden();
  await expect(
    page.locator('.owner-attention-inline').getByText('Product 001').first(),
  ).toBeVisible();
  const narrowAxe = await new AxeBuilder({ page }).analyze();
  expect(narrowAxe.violations, JSON.stringify(narrowAxe.violations)).toEqual([]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
});

test('Owner pages reflow at effective 200% zoom width without clipping primary controls', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Zoom behavior runs once');
  await page.setViewportSize({ width: 1280, height: 900 });
  const handlers = ownerReads();
  handlers.owner_attention_page = () =>
    attentionPage([
      attentionItem(1, {
        childReasons: [
          {
            reasonCode: 'low_stock',
            canonicalRef: { kind: 'product', id: '00000000-0000-4000-8000-000000000001' },
            severity: 'WARNING',
          },
        ],
      }),
    ]);
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  await page.setViewportSize({ width: 640, height: 900 }); // Effective-width / 200% reflow simulation.
  for (const [path, title] of [
    ['/owner', 'Shop Overview'],
    ['/owner/attention', 'Shop Attention'],
    ['/owner/cash', 'Shop Cash'],
    ['/owner/credit', 'Credit Customers'],
  ] as const) {
    await navigateInApp(page, path);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Menu' })).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true);
  }
  await navigateInApp(page, '/owner/attention');
  await expect(page.getByText('Stock is low').first()).toBeVisible();
});

test('Owner Home, Cash, Credit, and Attention values remain in memory instead of browser storage', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Persistent storage privacy runs once');
  const handlers = ownerReads();
  handlers.owner_attention_page = () =>
    attentionPage([
      attentionItem(1, {
        params: { productName: 'OWNER_ATTENTION_PRIVATE_SENTINEL', reasonCode: 'low_stock' },
      }),
    ]);
  handlers.owner_cash_summary_v2 = () => cashFixture({ expectedCents: '765432' });
  handlers.owner_credit_summary = () => ({
    asOf,
    asOfDate: '2026-10-16',
    status: 'AVAILABLE',
    quality: 'GOOD',
    outstandingCents: '765432',
    customerCount: 1,
    overdueCents: '0',
    overdueCustomers: 0,
    bannedCustomers: 0,
    repaymentsCurrentSessionCents: '0',
    customersWithHeadroom: 1,
    recentCreditSales: [],
    customers: [
      {
        customerRef: 'abcdef123456',
        name: 'OWNER_CREDIT_PRIVATE_SENTINEL',
        surname: 'Customer',
        outstandingCents: '765432',
        overdueCents: '0',
        oldestOpenDueOn: null,
        banActive: false,
        banUntilExclusive: null,
        availableHeadroomCents: '1',
        eligibilityReason: 'eligible',
      },
    ],
  });
  handlers.owner_credit_customers_page_v1 = () => ({
    contractVersion: 1,
    asOf,
    status: 'AVAILABLE',
    items: [
      {
        customerRef: 'abcdef123456',
        name: 'OWNER_CREDIT_PRIVATE_SENTINEL',
        surname: 'Customer',
        outstandingCents: '765432',
        overdueCents: '0',
        oldestOpenDueOn: null,
        banActive: false,
        banUntilExclusive: null,
        availableHeadroomCents: '1',
        eligibilityReason: 'eligible',
      },
    ],
    hasMore: false,
    nextCursor: null,
  });
  await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  for (const path of ['/owner', '/owner/cash', '/owner/credit', '/owner/attention']) {
    await navigateInApp(page, path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  }
  const persisted = await page.evaluate(async () => {
    const strings: string[] = [];
    const collect = (value: unknown) => {
      if (typeof value === 'string') strings.push(value);
      else if (Array.isArray(value)) value.forEach(collect);
      else if (value && typeof value === 'object' && !(value instanceof Blob))
        Object.values(value).forEach(collect);
    };
    for (const storage of [localStorage, sessionStorage])
      for (let i = 0; i < storage.length; i++) strings.push(storage.getItem(storage.key(i)!) ?? '');
    if (indexedDB.databases) {
      for (const { name } of await indexedDB.databases()) {
        if (!name) continue;
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open(name);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        for (const storeName of Array.from(db.objectStoreNames)) {
          const rows = await new Promise<unknown[]>((resolve, reject) => {
            const request = db.transaction(storeName, 'readonly').objectStore(storeName).getAll();
            request.onsuccess = () => resolve(request.result as unknown[]);
            request.onerror = () => reject(request.error);
          });
          rows.forEach(collect);
        }
        db.close();
      }
    }
    return strings;
  });
  for (const sentinel of [
    'OWNER_ATTENTION_PRIVATE_SENTINEL',
    'OWNER_CREDIT_PRIVATE_SENTINEL',
    '765432',
  ])
    expect(persisted.join('\n')).not.toContain(sentinel);
});

test('Owner content is concealed after an Owner-to-Worker identity change', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Identity concealment runs once');
  const handlers = ownerReads();
  const home = handlers.owner_home_summary({}) as Record<string, unknown>;
  const sales = home.sales as Record<string, unknown>;
  sales.status = 'AVAILABLE';
  sales.transactionCount = 1;
  sales.grossSalesCents = '765432';
  home.currentSession = {
    status: 'AVAILABLE',
    session: {
      sessionId: '11111111-1111-4111-8111-111111111111',
      state: 'ACTIVE',
      businessDate: '2026-10-16',
      inProgress: true,
    },
  };
  handlers.owner_home_summary = () => home;
  handlers.owner_session_windows = () => cashSession('ACTIVE');
  handlers.owner_sales_summary = (body) => ({
    ...(ownerReads().owner_sales_summary(body) as Record<string, unknown>),
    status: 'AVAILABLE',
    grossSalesCents: '765432',
    transactionCount: 1,
  });
  handlers.owner_credit_summary = () => ({
    asOf,
    asOfDate: '2026-10-16',
    status: 'AVAILABLE',
    quality: 'GOOD',
    outstandingCents: '765432',
    customerCount: 1,
    overdueCents: '0',
    overdueCustomers: 0,
    bannedCustomers: 0,
    repaymentsCurrentSessionCents: '0',
    customersWithHeadroom: 1,
    recentCreditSales: [],
    customers: [
      {
        customerRef: 'abcdef123456',
        name: 'OWNER_SWITCH_PRIVATE_SENTINEL',
        surname: 'Customer',
        outstandingCents: '765432',
        overdueCents: '0',
        oldestOpenDueOn: null,
        banActive: false,
        banUntilExclusive: null,
        availableHeadroomCents: '1',
        eligibilityReason: 'eligible',
      },
    ],
  });
  handlers.owner_credit_customers_page_v1 = () => ({
    contractVersion: 1,
    asOf,
    status: 'AVAILABLE',
    items: [
      {
        customerRef: 'aaaaaaaaaaaa',
        name: 'OWNER_SWITCH_PRIVATE_SENTINEL',
        surname: 'Customer',
        outstandingCents: '765432',
        overdueCents: '0',
        oldestOpenDueOn: null,
        banActive: false,
        banUntilExclusive: null,
        availableHeadroomCents: '1',
        eligibilityReason: 'eligible',
      },
    ],
    hasMore: false,
    nextCursor: null,
  });
  const authority = await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  await navigateInApp(page, '/owner');
  await expect(page.getByText('R7,654.32').first()).toBeVisible();
  await navigateInApp(page, '/owner/credit');
  await expect(page.getByText('OWNER_SWITCH_PRIVATE_SENTINEL')).toBeVisible();
  await bridgeCall(page, 'seedWorkerAuthority', true, true, {
    userId: randomUUID(),
    shopId: authority.shopId,
    deviceId: authority.deviceId,
  });
  await expect(page.locator('body')).not.toContainText('OWNER_SWITCH_PRIVATE_SENTINEL');
  await expect(page.locator('body')).not.toContainText('R7,654.32');
  await navigateInApp(page, '/owner/credit');
  await expect(page.locator('body')).not.toContainText('OWNER_SWITCH_PRIVATE_SENTINEL');
  await expect(page.locator('.owner-shell')).toHaveCount(0);
});

test('same-shop Owner account switch cannot reuse prior-generation Credit or Cash data', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Owner cache isolation runs once');
  let switched = false;
  const handlers = ownerReads();
  handlers.owner_home_summary = () => {
    const home = ownerReads().owner_home_summary({}) as Record<string, unknown>;
    const sales = home.sales as Record<string, unknown>;
    sales.status = 'AVAILABLE';
    sales.grossSalesCents = switched ? '111' : '765432';
    home.currentSession = {
      status: 'AVAILABLE',
      session: {
        sessionId: '11111111-1111-4111-8111-111111111111',
        state: 'ACTIVE',
        businessDate: '2026-10-16',
        inProgress: true,
      },
    };
    return home;
  };
  handlers.owner_session_windows = () => cashSession('ACTIVE');
  handlers.owner_sales_summary = (body) => ({
    ...(ownerReads().owner_sales_summary(body) as Record<string, unknown>),
    status: 'AVAILABLE',
    grossSalesCents: switched ? '111' : '765432',
    transactionCount: 1,
  });
  handlers.owner_credit_summary = () => ({
    asOf,
    asOfDate: '2026-10-16',
    status: 'AVAILABLE',
    quality: 'GOOD',
    outstandingCents: switched ? '111' : '765432',
    customerCount: 1,
    overdueCents: '0',
    overdueCustomers: 0,
    bannedCustomers: 0,
    repaymentsCurrentSessionCents: '0',
    customersWithHeadroom: 1,
    recentCreditSales: [],
    customers: [
      {
        customerRef: switched ? 'bbbbbbbbbbbb' : 'aaaaaaaaaaaa',
        name: switched ? 'NEW_OWNER_PRIVATE_SENTINEL' : 'OLD_OWNER_PRIVATE_SENTINEL',
        surname: 'Customer',
        outstandingCents: switched ? '111' : '765432',
        overdueCents: '0',
        oldestOpenDueOn: null,
        banActive: false,
        banUntilExclusive: null,
        availableHeadroomCents: '1',
        eligibilityReason: 'eligible',
      },
    ],
  });
  handlers.owner_credit_customers_page_v1 = () => ({
    contractVersion: 1,
    asOf,
    status: 'AVAILABLE',
    items: [
      {
        customerRef: switched ? 'bbbbbbbbbbbb' : 'aaaaaaaaaaaa',
        name: switched ? 'NEW_OWNER_PRIVATE_SENTINEL' : 'OLD_OWNER_PRIVATE_SENTINEL',
        surname: 'Customer',
        outstandingCents: switched ? '111' : '765432',
        overdueCents: '0',
        oldestOpenDueOn: null,
        banActive: false,
        banUntilExclusive: null,
        availableHeadroomCents: '1',
        eligibilityReason: 'eligible',
      },
    ],
    hasMore: false,
    nextCursor: null,
  });
  const authority = await bootSignedIn(page, 'owner', () => stubRpc(page, handlers, []));
  await navigateInApp(page, '/owner');
  await expect(page.getByRole('region', { name: 'Sales Data' })).toContainText('R7,654.32');
  await navigateInApp(page, '/owner/credit');
  await expect(page.getByText('OLD_OWNER_PRIVATE_SENTINEL')).toBeVisible();

  switched = true;
  await bridgeCall(page, 'seedOwnerAuthority', {
    shopId: authority.shopId,
    deviceId: authority.deviceId,
  });
  await expect(page.getByText('OLD_OWNER_PRIVATE_SENTINEL')).toHaveCount(0);
  await expect(page.getByText('NEW_OWNER_PRIVATE_SENTINEL')).toBeVisible();
  const newCustomer = page
    .getByRole('listitem')
    .filter({ has: page.getByText('NEW_OWNER_PRIVATE_SENTINEL') });
  await expect(newCustomer).toContainText('R1.11');
  await navigateInApp(page, '/owner');
  await expect(page.getByRole('region', { name: 'Sales Data' })).toContainText('R1.11');
  await expect(page.locator('body')).not.toContainText('R7,654.32');
});

test('real local Supabase Owner Home smoke uses real authentication, membership, and canonical RPCs', async ({
  page,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Local Supabase smoke runs once');
  test.setTimeout(120_000);
  // INC-13.4-1: this smoke writes an auth user, a shop and a membership. It previously read
  // `supabase status` without the approved workdir, i.e. the preserved working RCSS stack. The
  // target is now resolved and live-verified only through the disposable isolation guard.
  const target = requireDisposableE2ETarget();
  const apiUrl = target.apiUrl;
  const serviceKey = target.serviceRoleKey;
  const email = `owner-ui-${randomUUID()}@example.test`;
  const password = `Owner-${randomUUID()}-Aa9!`;
  const adminRequest = (path: string, method: string, body: unknown) =>
    fetch(`${apiUrl}${path}`, {
      method,
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  const created = await adminRequest('/auth/v1/admin/users', 'POST', {
    email,
    password,
    email_confirm: true,
  });
  const createdUser = (await created.json()) as { id: string };
  expect(created.status).toBe(200);
  const shopId = randomUUID();
  const shop = await adminRequest('/rest/v1/shops', 'POST', {
    id: shopId,
    name: 'Owner UI Smoke Shop',
  });
  expect(shop.status).toBe(201);
  const membership = await adminRequest('/rest/v1/shop_memberships', 'POST', {
    shop_id: shopId,
    user_id: createdUser.id,
    role: 'owner',
  });
  expect(membership.status).toBe(201);

  const homeResponse = page.waitForResponse(
    (response) =>
      response.url().includes('/rest/v1/rpc/owner_home_summary') &&
      response.request().method() === 'POST',
  );
  await page.goto('/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Shop Overview' })).toBeVisible({
    timeout: 60_000,
  });
  const response = await homeResponse;
  expect(response.status()).toBe(200);
  ownerHomeSummarySchema.parse(await response.json());
  await expect(page.getByText('No current business session').first()).toBeVisible();
  await expect(page.locator('.owner-page')).not.toContainText('This information is unavailable');
});
