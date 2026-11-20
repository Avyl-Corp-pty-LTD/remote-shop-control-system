import { expect, test, type Page } from '@playwright/test';
import {
  bootSignedIn,
  navigateInApp,
  stubRpc,
  type RecordedCall,
} from './support/inventory-browser';

const TEA = '7c3f0000-0000-4000-8000-000000000001';
const SUGAR = '7c3f0000-0000-4000-8000-000000000002';
const UNPRICED = '7c3f0000-0000-4000-8000-000000000003';

const product = (over: Record<string, unknown>) => ({
  productId: TEA,
  name: 'Tea',
  unitCode: 'each',
  unitMaxDecimals: 0,
  stockQuantity: '5',
  costCoverage: 'COMPLETE',
  costedQuantity: '5',
  knownCostShareNumeratorMilli: '1',
  knownCostShareDenominatorMilli: '1',
  unknownQuantity: '0',
  knownCostSubminor: '0',
  knownCostCents: '1000',
  averageKnownCostCents: '200',
  averageKnownCostSubminorNumerator: '1',
  averageKnownCostSubminorDenominator: '1',
  sellingPriceCents: '300',
  retailValueMilliCents: '1',
  retailValueCents: '1500',
  retailExclusionReason: null,
  integrityState: 'PASS',
  ...over,
});

const activeValuation = {
  asOf: '2026-11-10T10:00:00Z',
  definitionVersion: 1,
  report: 'inventory_valuation',
  costingActivated: true,
  calculationContractVersion: 'luna.wac.bounded.v1',
  costValuationState: 'PARTIAL',
  knownCostValueCents: '1190',
  costCoverage: {
    completeProducts: 1,
    partialProducts: 1,
    unknownProducts: 0,
    stockedProductsWithPartialOrUnknownCost: 1,
  },
  costProducts: [
    product({}),
    product({
      productId: SUGAR,
      name: 'A very long product name that must wrap inside its table cell without pushing the page sideways',
      costCoverage: 'PARTIAL',
      stockQuantity: '5',
      costedQuantity: '3',
      unknownQuantity: '2',
      knownCostCents: '190',
      retailValueCents: '2500',
      sellingPriceCents: '500',
    }),
    product({
      productId: UNPRICED,
      name: 'Unpriced item',
      sellingPriceCents: null,
      retailValueCents: null,
      retailExclusionReason: 'MISSING_PRICE',
    }),
  ],
  retailValuationState: 'PARTIAL',
  retailValueCents: '4000',
  retailExclusions: {
    totalExcludedProducts: 1,
    negativeStockProducts: 0,
    inactiveProducts: 0,
    notForSaleProducts: 0,
    unsupportedPricingProducts: 0,
    missingPriceProducts: 1,
  },
  retailProducts: [],
  integrity: { cost: 'PASS', retail: 'PASS' },
  rounding: {
    method: 'HALF_EVEN',
    costExactMinusRoundedSubminor: '0',
    retailExactMinusRoundedMilliCents: '0',
  },
};

const baseStatus = {
  state: 'ACTIVE',
  globalRelease: true,
  shopAuthorizationAvailable: true,
  positionCount: 3,
  missingDeclarations: 0,
  negativePositions: 0,
  unresolvedOperations: 0,
  reconciliationPending: false,
  sessionConflict: false,
  lastRefusalCode: null,
};

const stockRow = (productId: string, name: string) => ({
  productId,
  name,
  unitCode: 'each',
  unitMaxDecimals: 0,
  isActive: true,
  isSellable: true,
  isInitialized: true,
  expectedQuantityThousandths: '5000',
  lowStockThresholdThousandths: null,
  thresholdVersion: null,
  inTransitThousandths: '0',
  lastReceiptAt: null,
});

type Server = { status: Record<string, unknown>; valuation: Record<string, unknown> | 'error' };

async function boot(page: Page, server: Server) {
  const calls: RecordedCall[] = [];
  await bootSignedIn(page, 'owner');
  await stubRpc(
    page,
    {
      owner_inventory_valuation_v1: () => {
        if (server.valuation === 'error') return { malformed: true };
        return server.valuation;
      },
      inventory_costing_status_v1: () => server.status,
      inventory_costing_declarations_v1: () => [],
      list_stock_products: () => [stockRow(TEA, 'Tea'), stockRow(SUGAR, 'Sugar')],
      list_emergency_cost_attention: () => [],
      list_excess_delivery_attention: () => ({
        items: [],
        hasMore: false,
        nextCursor: null,
        totalCount: '0',
      }),
      list_stock_reconciliation: () => [],
      owner_stock_summary: () => ({ status: 'UNAVAILABLE' }),
    },
    calls,
  );
  return calls;
}

const rect = async (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((el) => {
      const r = el.getBoundingClientRect();
      return {
        x: Math.round(r.x),
        y: Math.round(r.y + window.scrollY),
        w: Math.round(r.width),
        h: Math.round(r.height),
      };
    });

/** The header may be sticky, so only its horizontal position and size are compared. */
const sizeOf = async (page: Page, selector: string) => {
  const { x, w, h } = await rect(page, selector);
  return { x, w, h };
};

const noHorizontalScroll = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);

const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'mobile', width: 390, height: 844 },
];

for (const vp of VIEWPORTS) {
  test(`Costing renders and the shell stays put across all Stock sections (${vp.name})`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const server: Server = { status: { ...baseStatus }, valuation: activeValuation };
    await boot(page, server);
    await navigateInApp(page, '/owner/stock?view=costing');

    await expect(page.getByRole('heading', { name: 'Stock costing' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Costing is active' })).toBeVisible();
    const cards = page.getByRole('list', { name: 'Costing summary' });
    await expect(cards).toContainText('R11.90');
    await expect(cards).toContainText('Known-cost stock only');
    await expect(cards).toContainText('R40.00');
    await expect(cards).toContainText('1 fully costed · 1 partly costed · 0 unknown cost');
    await noHorizontalScroll(page);
    await page.screenshot({ path: testInfo.outputPath(`costing-${vp.name}.png`), fullPage: true });

    // Row disclosure
    const tea = page.getByRole('button', { name: /details for Tea/i });
    await tea.click();
    await expect(tea).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('Average known unit cost').first()).toBeVisible();
    await noHorizontalScroll(page);
    await page.screenshot({
      path: testInfo.outputPath(`costing-expanded-${vp.name}.png`),
      fullPage: true,
    });

    // Shell stability across repeated section switching.
    const stockNav = page.getByRole('navigation', { name: 'Stock sections' });
    const anchors = {
      title: 'h1.luna-page-title',
      stockNav: 'nav[aria-label="Stock sections"]',
      header: 'header.luna-header',
    } as const;
    const before = {
      title: await rect(page, anchors.title),
      stockNav: await rect(page, anchors.stockNav),
      header: await sizeOf(page, anchors.header),
    };
    for (let round = 0; round < 3; round += 1) {
      for (const section of ['Overview', 'Products', 'Procurement', 'Costing', 'Stock counts']) {
        const name = section === 'Stock counts' ? 'Reconciliation' : section;
        await stockNav.getByRole('link', { name }).click();
        await expect(stockNav.getByRole('link', { name })).toHaveAttribute('aria-current', 'page');
        // Only one workspace is mounted at a time.
        await expect(page.getByRole('heading', { name: 'Stock costing' })).toHaveCount(
          name === 'Costing' ? 1 : 0,
        );
        await expect(page.getByRole('heading', { name: 'Procurement', exact: true })).toHaveCount(
          name === 'Procurement' ? 1 : 0,
        );
        expect(await rect(page, anchors.stockNav)).toEqual(before.stockNav);
        expect(await sizeOf(page, anchors.header)).toEqual(before.header);
        expect((await rect(page, anchors.title)).x).toBe(before.title.x);
        expect((await rect(page, anchors.title)).w).toBe(before.title.w);
        await noHorizontalScroll(page);
      }
    }
    // Procurement sub-tabs.
    await stockNav.getByRole('link', { name: 'Procurement' }).click();
    const sub = page.getByRole('navigation', { name: 'Procurement sections' });
    await expect(sub).toBeVisible();
    const links = await sub.getByRole('link').allInnerTexts();
    expect(links.length).toBeGreaterThan(1);
    for (const text of links) {
      await sub.getByRole('link', { name: text, exact: true }).click();
      await expect(sub.getByRole('link', { name: text, exact: true })).toHaveAttribute(
        'aria-current',
        'page',
      );
      expect(await rect(page, anchors.stockNav)).toEqual(before.stockNav);
      expect(await sizeOf(page, anchors.header)).toEqual(before.header);
      await noHorizontalScroll(page);
    }
  });
}

test('Costing banner follows each of the six server states without changing the shell', async ({
  page,
}) => {
  const server: Server = { status: { ...baseStatus }, valuation: activeValuation };
  await boot(page, server);
  const cases: [string, string, Record<string, unknown>][] = [
    ['NOT_RELEASED', 'Costing is not yet released', { globalRelease: false }],
    ['PREPARING', 'Opening cost details need attention', { missingDeclarations: 2 }],
    ['BLOCKED', 'Costing setup needs attention', { unresolvedOperations: 2 }],
    [
      'AWAITING_AUTHORIZATION',
      'Costing is on hold for this shop',
      { shopAuthorizationAvailable: false },
    ],
    ['READY', 'Ready to activate', {}],
    ['ACTIVE', 'Costing is active', {}],
  ];
  for (const [state, title, over] of cases) {
    server.status = { ...baseStatus, state, ...over };
    await navigateInApp(page, '/owner/stock?view=products');
    await navigateInApp(page, '/owner/stock?view=costing');
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    const activate = page.getByRole('button', { name: 'Activate costing', exact: true });
    // The single card always shows; its button exists only while activation is still possible.
    // There is no device count, explanation or confirmation tick in any state.
    await expect(page.getByRole('heading', { name: 'Activate costing' })).toHaveCount(1);
    await expect(page.getByRole('checkbox')).toHaveCount(0);
    await expect(page.getByLabel(/How many shop devices/u)).toHaveCount(0);
    if (state === 'NOT_RELEASED' || state === 'ACTIVE') await expect(activate).toHaveCount(0);
    else {
      await expect(page.getByText(/Costing starts when you activate it\./u)).toBeVisible();
      // Any state with an unmet server prerequisite keeps the button off; only READY can be pressed.
      if (state !== 'READY') await expect(activate).toBeDisabled();
    }
    await noHorizontalScroll(page);
  }
});

test('A reader failure hides every amount and offers a working retry', async ({ page }) => {
  const server: Server = { status: { ...baseStatus }, valuation: 'error' };
  await boot(page, server);
  await navigateInApp(page, '/owner/stock?view=costing');
  await expect(page.getByText(/no amounts are shown/)).toBeVisible();
  // The three card frames stay in place (no layout jump) but carry no amount, never R0.
  const cards = page.getByRole('list', { name: 'Costing summary' });
  await expect(cards.getByText('Unavailable')).toHaveCount(3);
  await expect(cards).not.toContainText(/R\d/);
  await expect(page.getByRole('alert')).toHaveCount(1);
  server.valuation = activeValuation;
  await page.getByRole('button', { name: 'Retry valuation' }).click();
  await expect(page.getByRole('list', { name: 'Costing summary' })).toContainText('R11.90');
});
