import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  readModules: [] as string[],
  valuationData: undefined as unknown,
  homeData: undefined as unknown,
  salesReport: undefined as unknown,
  profitabilityReport: undefined as unknown,
  creditSummary: undefined as unknown,
  creditCustomerPage: undefined as unknown,
  lastVerifiedCash: undefined as unknown,
  sessionHistory: undefined as unknown,
}));
vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      shopId: '10000000-0000-4000-8000-000000000001',
      authGeneration: 3,
      role: 'owner',
      shopName: 'Shop',
    },
    capabilities: { canSync: true, canAccessOwnerOnlineRoutes: true },
  }),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: (module: string, params?: unknown) => {
    mocks.readModules.push(module);
    return {
      data:
        module === 'stock' && params === 'valuation'
          ? mocks.valuationData
          : module === 'home'
            ? mocks.homeData
            : module === 'reports-sales-v1'
              ? mocks.salesReport
              : module === 'reports-profitability-v1'
                ? mocks.profitabilityReport
                : module === 'credit'
                  ? mocks.creditSummary
                  : module === 'credit-customers-page-v1'
                    ? mocks.creditCustomerPage
                    : module === 'last-verified-cash-v1'
                      ? mocks.lastVerifiedCash
                      : module === 'session-history-v1'
                        ? mocks.sessionHistory
                        : undefined,
      dataUpdatedAt: 0,
      isError: false,
      isLoading: false,
      refresh: vi.fn(),
    };
  },
}));
vi.mock('../../data/remote/client', () => ({ getSupabaseClient: () => ({ kind: 'unavailable' }) }));
vi.mock('./OwnerHomePage', () => ({ default: () => <p>Closing support</p> }));
vi.mock('./OwnerStockPage', () => ({ default: () => <p>Stock controls</p> }));

import OwnerHome, {
  OwnerCashPage,
  OwnerCreditPage,
  OwnerReportsPage,
  OwnerStockRoutePage,
} from './OwnerPages';

function renderAt(path: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/owner" element={<OwnerHome />} />
          <Route path="/owner/reports" element={<OwnerReportsPage />} />
          <Route path="/owner/cash" element={<OwnerCashPage />} />
          <Route path="/owner/credit" element={<OwnerCreditPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  mocks.readModules = [];
  mocks.valuationData = undefined;
  mocks.homeData = undefined;
  mocks.salesReport = undefined;
  mocks.profitabilityReport = undefined;
  mocks.creditSummary = undefined;
  mocks.creditCustomerPage = undefined;
  mocks.lastVerifiedCash = undefined;
  mocks.sessionHistory = undefined;
});

describe('LUNA dashboard views', () => {
  it('shows paged credit customers beyond the old 50-row summary cap', () => {
    mocks.creditSummary = {
      status: 'AVAILABLE',
      quality: 'GOOD',
      asOf: '2026-11-01T10:00:00Z',
      outstandingCents: '5100',
      customerCount: 51,
      overdueCents: '0',
      overdueCustomers: 0,
      bannedCustomers: 0,
      repaymentsCurrentSessionCents: null,
      customersWithHeadroom: 0,
      customers: [],
      recentCreditSales: [],
    };
    mocks.creditCustomerPage = {
      contractVersion: 1,
      status: 'AVAILABLE',
      asOf: '2026-11-01T10:00:00Z',
      hasMore: false,
      nextCursor: null,
      items: Array.from({ length: 51 }, (_, index) => ({
        customerRef: `customer-${index + 1}`,
        name: `Customer ${index + 1}`,
        surname: 'Test',
        outstandingCents: '100',
        overdueCents: '0',
        oldestOpenDueOn: null,
        banActive: false,
        banUntilExclusive: null,
        availableHeadroomCents: '0',
        eligibilityReason: 'limit_reached',
      })),
    };
    renderAt('/owner/credit');
    expect(screen.getByText(/Customer 51 Test/u)).toBeInTheDocument();
    expect(screen.queryByText(/limited to the 50/u)).not.toBeInTheDocument();
  });

  it('shows missing session cash as unavailable and a real zero count as zero', () => {
    mocks.lastVerifiedCash = {
      contractVersion: 1,
      status: 'AVAILABLE',
      asOf: '2026-11-01T10:00:00Z',
      availability: 'NO_VERIFIED_CASH',
      sessionId: null,
      businessDate: null,
      sessionClosedAt: null,
      countedAt: null,
      countId: null,
      countedCashCents: null,
      expectedCashCents: null,
      varianceCents: null,
      basisSource: null,
    };
    mocks.sessionHistory = {
      contractVersion: 1,
      status: 'AVAILABLE',
      asOf: '2026-11-01T10:00:00Z',
      hasMore: false,
      nextCursor: null,
      items: [
        {
          sessionId: '00000000-0000-4000-8000-000000000001',
          businessDate: '2026-10-30',
          state: 'CLOSED',
          openedAt: '2026-10-30T08:00:00Z',
          closedAt: '2026-10-30T17:00:00Z',
          closeMode: 'exception',
          cashCloseStatus: 'missing_excepted',
          stockCloseStatus: 'satisfied',
          basisSource: 'none',
          expectedCashCents: null,
          countedCashCents: null,
          varianceCents: null,
          countedAt: null,
          reviewState: 'NOT_COUNTED',
          missingCount: true,
        },
        {
          sessionId: '00000000-0000-4000-8000-000000000002',
          businessDate: '2026-10-29',
          state: 'CLOSED',
          openedAt: '2026-10-29T08:00:00Z',
          closedAt: '2026-10-29T17:00:00Z',
          closeMode: 'normal',
          cashCloseStatus: 'satisfied',
          stockCloseStatus: 'satisfied',
          basisSource: 'opening_float',
          expectedCashCents: '0',
          countedCashCents: '0',
          varianceCents: '0',
          countedAt: '2026-10-29T17:00:00Z',
          reviewState: 'NOT_APPLICABLE',
          missingCount: false,
        },
      ],
    };
    renderAt('/owner/cash');
    expect(screen.getByText(/count missing/u)).toBeInTheDocument();
    expect(screen.getByText('Not counted')).toBeInTheDocument();
    expect(screen.getAllByLabelText('R0.00, South African rand')).toHaveLength(2);
    expect(screen.getByText(/exception closes are excluded/u)).toBeInTheDocument();
  });

  it.each([
    ['analytics', 'Analytics'],
    ['operations', 'Operations'],
    ['performance', 'Performance'],
  ])('%s says it is in development, reads nothing and shows no shop data', (view, label) => {
    renderAt(`/owner?view=${view}`);
    // The same single-line title system as Overview.
    expect(screen.getByRole('heading', { level: 1, name: `Shop ${label}` })).toHaveClass(
      'luna-page-title',
    );
    expect(
      screen.getByRole('heading', { name: 'This view is being developed.' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/does not show shop data yet/u)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Return to Overview' })).toHaveAttribute(
      'href',
      '/owner',
    );
    expect(mocks.readModules).toEqual([]);
    expect(screen.queryByRole('heading', { name: 'Shop pulse' })).not.toBeInTheDocument();
  });

  it('renders the approved Overview dashboard for /owner and unknown views', () => {
    mocks.homeData = {
      asOf: '2026-10-31T12:00:00Z',
      quality: 'COMPLETE',
      cash: { status: 'NO_CURRENT_BUSINESS_SESSION', countState: null },
      stock: { status: 'UNAVAILABLE', counts: null, countState: null },
      credit: { status: 'UNAVAILABLE' },
      sales: { status: 'AVAILABLE', grossSalesCents: '1500', transactionCount: 1, quality: 'GOOD' },
      refundLifecycle: {
        unresolvedAttempts: 0,
        executedNotCompleted: 0,
        revokedAuthorizerUntouched: 0,
        nearExpiry: 0,
      },
    };
    mocks.salesReport = { status: 'AVAILABLE', metrics: { netCompletedSalesCents: '1200' } };
    mocks.profitabilityReport = {
      status: 'AVAILABLE',
      quality: 'PASS',
      period: { status: 'CLOSED' },
      revenue: { physicalNetSalesCents: '1000', digitalNetSalesCents: '200' },
      cost: {
        availability: 'PARTIAL_COST_COVERAGE',
        physicalCogsCents: null,
        coveredEventCount: 1,
        requiredEventCount: 2,
        missingEventCount: 1,
      },
      grossProfit: {
        availability: 'PARTIAL_COST_COVERAGE',
        physicalProductGrossProfitCents: null,
        physicalGrossMarginPercent: null,
      },
    };
    for (const path of ['/owner', '/owner?view=unknown']) {
      const view = renderAt(path);
      expect(screen.getByRole('heading', { level: 1, name: 'Shop Overview' })).toHaveClass(
        'luna-page-title',
      );
      expect(screen.queryByText('This view is being developed.')).not.toBeInTheDocument();
      expect(
        screen.getByText(
          (_, element) =>
            element?.tagName === 'P' && element.textContent?.includes('Gross sales:') === true,
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          (_, element) =>
            element?.tagName === 'P' && element.textContent?.includes('Net sales:') === true,
        ),
      ).toBeInTheDocument();
      expect(screen.getByLabelText('R15.00, South African rand')).toBeInTheDocument();
      expect(screen.getByLabelText('R12.00, South African rand')).toBeInTheDocument();
      expect(screen.getAllByText(/Cost coverage: PARTIAL_COST_COVERAGE/u)).toHaveLength(2);
      expect(screen.getAllByText(/1\/2 required events covered/u)).toHaveLength(2);
      expect(screen.getAllByText(/Physical gross margin: Unavailable/u)).toHaveLength(2);
      expect(
        screen.getByText('Physical product gross profit · Excludes digital services'),
      ).toBeInTheDocument();
      expect(screen.getByText(/Current period/u)).toBeInTheDocument();
      expect(screen.getByText(/Comparison period/u)).toBeInTheDocument();
      view.unmount();
    }
    expect(mocks.readModules).toContain('home');
    expect(mocks.readModules).toContain('reports-profitability-v1');
    expect(mocks.readModules).toContain('reports-sales-v1');
  });
  it('distinguishes an undefined margin from a margin withheld for cost coverage', () => {
    mocks.profitabilityReport = {
      status: 'AVAILABLE',
      period: { status: 'CLOSED' },
      revenue: { physicalNetSalesCents: '0', digitalNetSalesCents: '0' },
      cost: { availability: 'AVAILABLE', physicalCogsCents: '0' },
      grossProfit: {
        availability: 'MARGIN_UNDEFINED_ZERO_SALES',
        physicalProductGrossProfitCents: '0',
        physicalGrossMarginPercent: null,
      },
    };
    renderAt('/owner');
    expect(
      screen.getAllByText(/Physical gross margin: Undefined: physical net sales are zero/u),
    ).toHaveLength(2);
  });
  it('adds Profitability to Shop Reports using the existing date and period controls', () => {
    renderAt('/owner/reports?period=WEEK&date=2026-10-31');
    expect(screen.getByRole('heading', { level: 1, name: 'Shop Reports' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Profitability' })).toBeInTheDocument();
    expect(screen.getByLabelText('Period')).toHaveValue('WEEK');
    expect(screen.getByLabelText('Date in period')).toHaveValue('2026-10-31');
    expect(screen.getByRole('link', { name: 'Profitability' })).toHaveAttribute(
      'href',
      '#profitability-report',
    );
  });
  it('shows Owner Stock valuation with exact money, partial coverage and exclusions', () => {
    mocks.valuationData = {
      asOf: '2026-10-30T12:00:00+02:00',
      definitionVersion: 1,
      report: 'inventory_valuation',
      costingActivated: true,
      calculationContractVersion: 'luna.wac.bounded.v1',
      costValuationState: 'PARTIAL',
      knownCostValueCents: '9007199254740993',
      costCoverage: {
        completeProducts: 0,
        partialProducts: 1,
        unknownProducts: 0,
        stockedProductsWithPartialOrUnknownCost: 1,
      },
      costProducts: [
        {
          productId: '10000000-0000-4000-8000-000000000001',
          name: 'Tea',
          unitCode: 'litre',
          unitMaxDecimals: 3,
          stockQuantity: '2.5',
          costCoverage: 'PARTIAL',
          costedQuantity: '1.5',
          knownCostShareNumeratorMilli: '1500',
          knownCostShareDenominatorMilli: '2500',
          unknownQuantity: '1',
          knownCostSubminor: '1250000',
          knownCostCents: '1',
          averageKnownCostCents: '1',
          averageKnownCostSubminorNumerator: '1250000000',
          averageKnownCostSubminorDenominator: '1500',
          sellingPriceCents: '200',
          retailValueMilliCents: '500000',
          retailValueCents: '500',
          retailExclusionReason: null,
          integrityState: 'PASS',
        },
      ],
      retailValuationState: 'PARTIAL',
      retailValueCents: '500',
      retailExclusions: {
        totalExcludedProducts: 2,
        negativeStockProducts: 0,
        inactiveProducts: 1,
        notForSaleProducts: 1,
        unsupportedPricingProducts: 0,
        missingPriceProducts: 0,
      },
      retailProducts: [],
      integrity: {
        cost: 'PASS',
        retail: 'PASS',
        unpostedMovements: 0,
        supportedCostContract: true,
      },
      rounding: {
        method: 'HALF_EVEN',
        costExactMinusRoundedSubminor: '0',
        retailExactMinusRoundedMilliCents: '0',
      },
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/owner/stock']}>
          <Routes>
            <Route path="/owner/stock" element={<OwnerStockRoutePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Stock Valuation' })).toBeInTheDocument();
    expect(
      screen.getByText(/Known cost value covers only the costed portion/u),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Unknown acquisition cost remains unknown until that stock is depleted/u),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/New known-cost receipts do not retroactively resolve it/u),
    ).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Known cost value' })).toBeInTheDocument();
    expect(screen.getByText('R90,071,992,547,409.93')).toBeInTheDocument();
    expect(screen.getByText('2.5 litre')).toBeInTheDocument();
    expect(screen.getByText(/Excluded products/u)).toHaveTextContent(
      'Excluded products (2): 0 negative stock, 1 inactive, 1 not for sale, 0 without fixed pricing, and 0 without a current price.',
    );
    expect(screen.getByRole('table')).toBeInTheDocument();
  });
});
