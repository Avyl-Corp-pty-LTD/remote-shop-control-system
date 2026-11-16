import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';

type Read = {
  data?: unknown;
  isLoading?: boolean;
  isError?: boolean;
  isFetching?: boolean;
  fetchStatus?: string;
};
const mocks = vi.hoisted(() => ({
  reads: {} as Record<string, Read>,
  calls: [] as { module: string; params: unknown }[],
  refresh: {} as Record<string, ReturnType<typeof vi.fn>>,
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: { shopId: 's1', authGeneration: 1, role: 'owner', shopName: 'Shop' },
    capabilities: { canSync: true, canAccessOwnerOnlineRoutes: true },
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: (module: string, params: unknown) => {
    mocks.calls.push({ module, params });
    mocks.refresh[module] ??= vi.fn();
    const read = mocks.reads[module] ?? {};
    return {
      data: read.data,
      isLoading: read.isLoading ?? false,
      isError: read.isError ?? false,
      isFetching: read.isFetching ?? false,
      fetchStatus: read.fetchStatus ?? 'idle',
      refresh: mocks.refresh[module],
    };
  },
}));

import { OwnerReportsWorkspace } from './OwnerReportsWorkspace';

const register = vi.fn((from: string, to: string) => (
  <p data-testid="expense-register">
    Register {from} to {to}
  </p>
));

function renderReports(path: string) {
  const router = createMemoryRouter(
    [
      {
        path: '/owner/reports',
        element: (
          <OwnerReportsWorkspace
            renderExpenseRegister={register}
            expenseCategoryLabel={(category) => (category === 'utilities' ? 'Utilities' : category)}
          />
        ),
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const period = (status = 'CLOSED', sessionCount = 2) => ({
  kind: 'WEEK',
  from: '2026-11-09',
  toExclusive: '2026-11-16',
  status,
  sessionCount,
  sessions: [],
});
const envelope = { asOf: '2026-11-15T10:00:00.000Z', assumptions: [], period: period() };

const sales = {
  ...envelope,
  definitionVersion: 1,
  report: 'sales',
  status: 'AVAILABLE',
  quality: 'GOOD',
  metrics: {
    originalGrossCents: '10000',
    signedCorrectionEffectsCents: '-500',
    completedRefundPrincipalCents: '1000',
    netCompletedSalesCents: '8500',
    originalSaleTransactions: 4,
    refundedTransactions: 1,
    netBasketNumeratorCents: '8500',
    netBasketDenominator: 4,
    cashTenderEffectCents: '5000',
    cardTenderEffectCents: '2000',
    creditTenderEffectCents: '1500',
    legacyUnallocatedCents: '0',
    productsByQuantity: [
      {
        productId: '10000000-0000-4000-8000-000000000001',
        unitCode: 'each',
        netQuantity: '30.000',
        netValueCents: '6000',
      },
      {
        productId: '10000000-0000-4000-8000-000000000002',
        unitCode: 'kg',
        netQuantity: '2.500',
        netValueCents: '2500',
      },
    ],
    productsByValue: [
      {
        productId: '10000000-0000-4000-8000-000000000002',
        unitCode: 'kg',
        netQuantity: '2.500',
        netValueCents: '2500',
      },
    ],
    productsTruncated: false,
    possibleEffects: { count: 0, byCategoryRisk: [], operations: [], truncated: false },
  },
  reconciliation: {
    R1: 'PASS',
    R7: 'PASS',
    lineOriginalGrossCents: '10000',
    lineCorrectionEffectsCents: '-500',
    originalTenderCents: '10000',
    signedAmendmentTenderEffectsCents: '-500',
    legacyRemainderCents: '0',
    R7CompletedRefundPrincipalCents: '1000',
    R7PayoutEvidenceCents: '1000',
    R7CreditReductionCents: '0',
  },
};

beforeEach(() => {
  mocks.reads = {
    'reports-sales-v1': { data: sales },
    'reports-product-names-v1': {
      data: { asOf: envelope.asOf, names: { '10000000-0000-4000-8000-000000000001': 'Bread' } },
    },
  };
  mocks.calls = [];
  mocks.refresh = {};
  register.mockClear();
});
afterEach(() => cleanup());

const tab = (name: string) =>
  within(screen.getByRole('navigation', { name: 'Report sections' })).getByRole('link', { name });
const reportModules = () =>
  new Set(mocks.calls.map((call) => call.module).filter((module) => module.startsWith('reports-')));

describe('Shop Reports workspace navigation', () => {
  it('opens Sales by default with seven section pills and loads only the Sales reader', () => {
    renderReports('/owner/reports');
    const nav = screen.getByRole('navigation', { name: 'Report sections' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual([
      'Sales',
      'Profitability',
      'Cash & Expenses',
      'Refunds',
      'Purchases',
      'Credit',
      'Stock',
    ]);
    expect(tab('Sales')).toHaveAttribute('aria-current', 'page');
    expect(tab('Stock')).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('heading', { name: 'Sales adjustments' })).toBeVisible();
    expect(reportModules()).toEqual(new Set(['reports-sales-v1', 'reports-product-names-v1']));
  });

  it('switches sections in the URL, keeps the period, and supports back and forward', async () => {
    const user = userEvent.setup();
    mocks.reads['reports-stock-v1'] = { isLoading: true };
    const router = renderReports('/owner/reports?period=WEEK&date=2026-11-11');
    await user.click(tab('Stock'));
    expect(router.state.location.search).toBe('?period=WEEK&date=2026-11-11&view=stock');
    expect(tab('Stock')).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('heading', { name: 'Sales adjustments' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Week' })).toBeChecked();
    await act(() => router.navigate(-1));
    expect(tab('Sales')).toHaveAttribute('aria-current', 'page');
    await act(() => router.navigate(1));
    expect(tab('Stock')).toHaveAttribute('aria-current', 'page');
  });

  it('opens a direct link to a section and keeps old in-page anchors working', async () => {
    mocks.reads['reports-credit-v1'] = { isLoading: true };
    const direct = renderReports('/owner/reports?view=credit');
    expect(tab('Credit')).toHaveAttribute('aria-current', 'page');
    expect(direct.state.location.search).toBe('?view=credit');
    cleanup();
    const legacy = renderReports('/owner/reports#cash-report');
    await screen.findByTestId('expense-register');
    expect(legacy.state.location.search).toContain('view=cash');
    expect(tab('Cash & Expenses')).toHaveAttribute('aria-current', 'page');
  });

  it('changing the period keeps the section and shows which dates are covered', async () => {
    const user = userEvent.setup();
    mocks.reads['reports-refund-settlement-v1'] = { isLoading: true };
    const router = renderReports('/owner/reports?view=refunds&period=DAY&date=2026-11-15');
    await user.click(screen.getByRole('radio', { name: 'Week' }));
    expect(router.state.location.search).toBe('?view=refunds&period=WEEK&date=2026-11-15');
    expect(screen.getByText(/Business dates 2026-11-09 to 2026-11-15/u)).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Month' }));
    expect(screen.getByText(/Business dates 2026-11-01 to 2026-11-30/u)).toBeInTheDocument();
    expect(tab('Refunds')).toHaveAttribute('aria-current', 'page');
  });
});

describe('Shop Reports states and recovery', () => {
  it('shows a failed reader as a failure with a retry for that reader, never as empty', async () => {
    const user = userEvent.setup();
    mocks.reads['reports-sales-v1'] = { isError: true };
    renderReports('/owner/reports');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Sales report couldn’t be loaded');
    expect(alert).toHaveTextContent('This does not mean there was no activity.');
    expect(screen.queryByText(/No trading sessions/u)).toBeNull();
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(mocks.refresh['reports-sales-v1']).toHaveBeenCalledOnce();
  });

  it('keeps the last report visible when a refresh fails, and marks it as possibly stale', () => {
    mocks.reads['reports-sales-v1'] = { data: sales, isError: true };
    renderReports('/owner/reports');
    expect(screen.getByRole('alert')).toHaveTextContent('The latest update did not load');
    expect(screen.getByRole('heading', { name: 'Sales adjustments' })).toBeVisible();
  });

  it('distinguishes loading, offline and no sessions', () => {
    mocks.reads['reports-sales-v1'] = { isLoading: true };
    renderReports('/owner/reports');
    expect(screen.getByText('Loading the sales report…')).toBeInTheDocument();
    cleanup();
    mocks.reads['reports-sales-v1'] = { fetchStatus: 'paused' };
    renderReports('/owner/reports');
    expect(screen.getByRole('heading', { name: 'You are offline' })).toBeVisible();
    cleanup();
    mocks.reads['reports-sales-v1'] = {
      data: {
        ...sales,
        status: 'NO_SESSIONS_IN_PERIOD',
        quality: 'UNKNOWN',
        metrics: null,
        reconciliation: null,
        period: period('NO_SESSIONS_IN_PERIOD', 0),
      },
    };
    renderReports('/owner/reports');
    expect(
      screen.getByRole('heading', { name: 'No trading sessions in this period' }),
    ).toBeVisible();
    expect(screen.queryByText('R0.00')).toBeNull();
  });

  it('shows each reader’s own as-of time and refreshes only that reader', async () => {
    const user = userEvent.setup();
    renderReports('/owner/reports');
    expect(screen.getByText(/Sales report as of/u)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(mocks.refresh['reports-sales-v1']).toHaveBeenCalledOnce();
  });

  it('gives the expense register the exact week even when the cash report failed', () => {
    mocks.reads['reports-cash-v5'] = { isError: true };
    renderReports('/owner/reports?view=cash&period=WEEK&date=2026-11-15');
    expect(screen.getByRole('alert')).toHaveTextContent('Cash report couldn’t be loaded');
    expect(register).toHaveBeenLastCalledWith('2026-11-09', '2026-11-16');
    expect(screen.getByTestId('expense-register')).toBeInTheDocument();
  });
});

describe('Shop Reports financial semantics', () => {
  it('Sales: completed refunds only, credit is a payment method, quantities keep their units', () => {
    renderReports('/owner/reports');
    expect(screen.getByRole('article', { name: 'Net completed sales' })).toHaveTextContent(
      'R85.00',
    );
    expect(
      screen.getByText('Completed refunds', { selector: 'dt' }).closest('div'),
    ).toHaveTextContent('Only completed refunds are deducted; pending refunds are not.');
    expect(screen.getByText('Credit', { selector: 'dt' }).closest('div')).toHaveTextContent(
      'Credit is a way of paying, not extra revenue.',
    );
    const products = screen.getByRole('table');
    expect(within(products).getByRole('rowheader', { name: 'Bread' })).toBeInTheDocument();
    expect(products).toHaveTextContent('30 each');
    expect(products).toHaveTextContent('2.5 kg');
    expect(products).toHaveTextContent('Product 10000000');
  });

  it('Profitability: unknown cost is withheld, never R0.00, and gross profit is not net profit', async () => {
    const user = userEvent.setup();
    mocks.reads['reports-profitability-v1'] = {
      data: {
        ...envelope,
        definitionVersion: 1,
        report: 'profitability',
        status: 'AVAILABLE',
        quality: 'PASS',
        revenue: {
          physicalNetSalesCents: '6000',
          digitalNetSalesCents: '2500',
          netCompletedSalesCents: '8500',
        },
        cost: {
          availability: 'PARTIAL_COST_COVERAGE',
          physicalCogsCents: null,
          exactSubminor: null,
          exactMinusRoundedSubminor: null,
          requiredEventCount: 5,
          coveredEventCount: 3,
          missingEventCount: 2,
          missingReasons: [{ reason: 'NO_ACQUISITION_COST', eventCount: 2 }],
          noCogsReversalPostedCount: 0,
        },
        grossProfit: {
          availability: 'PARTIAL_COST_COVERAGE',
          physicalProductGrossProfitCents: null,
          physicalGrossMarginPercent: null,
          disclosure: 'Excludes digital services',
        },
        inventoryLosses: null,
        reconciliation: null,
        limitations: [],
      },
    };
    renderReports('/owner/reports');
    await user.click(tab('Profitability'));
    expect(screen.getByRole('article', { name: 'Physical COGS' })).toHaveTextContent('Withheld');
    expect(
      screen.getByRole('article', { name: 'Physical product gross profit' }),
    ).toHaveTextContent('Gross profit, not net profit');
    expect(screen.getByText('Gross profit is withheld')).toBeVisible();
    expect(
      screen.getByText('Movement events covered', { selector: 'dt' }).closest('div'),
    ).toHaveTextContent('3 of 5');
    expect(screen.queryByText('R0.00')).toBeNull();
  });

  it('Credit: unknown balances stay unavailable and repayments are not revenue', async () => {
    const user = userEvent.setup();
    mocks.reads['reports-credit-v1'] = {
      data: {
        ...envelope,
        definitionVersion: 1,
        report: 'credit',
        status: 'PARTIAL',
        quality: 'INCOMPLETE',
        metrics: {
          creditIssuedCents: '1500',
          repaymentsCollectedCents: '700',
          repaymentAllocationsCents: '500',
          unallocatedCollectionsCents: '200',
          openingOutstandingCents: null,
          endingOutstandingCents: null,
          refundCreditReductionsCents: '0',
          aging: null,
          historicalBanState: 'NOT_RECORDED',
        },
        reconciliation: null,
      },
    };
    renderReports('/owner/reports');
    await user.click(tab('Credit'));
    expect(screen.getByRole('article', { name: 'Beginning outstanding' })).toHaveTextContent(
      'Unavailable',
    );
    expect(screen.getByRole('article', { name: 'Repayments collected' })).toHaveTextContent(
      'Not sales revenue.',
    );
    expect(
      screen.getByText('Collected but not allocated', { selector: 'dt' }).closest('div'),
    ).toHaveTextContent('R2.00');
    expect(
      screen.getByText('Historical ban state', { selector: 'dt' }).closest('div'),
    ).toHaveTextContent('Not recorded');
  });

  it('Stock: quantities only, each in its own unit, with signed movement', async () => {
    const user = userEvent.setup();
    mocks.reads['reports-stock-v1'] = {
      data: {
        ...envelope,
        definitionVersion: 1,
        report: 'stock',
        status: 'AVAILABLE',
        quality: 'GOOD',
        metrics: {
          products: [
            {
              productId: '10000000-0000-4000-8000-000000000001',
              productName: 'Bread',
              productKind: 'physical',
              unitCode: 'each',
              active: true,
              beginningQuantity: '10.000',
              inPeriodMovement: '-4.000',
              endingQuantity: '6.000',
              countVariance: '1.000',
              movementCount: 3,
            },
            {
              productId: '10000000-0000-4000-8000-000000000002',
              productName: 'Maize meal',
              productKind: 'physical',
              unitCode: 'kg',
              active: false,
              beginningQuantity: '0.000',
              inPeriodMovement: '12.500',
              endingQuantity: '12.500',
              countVariance: '0.000',
              movementCount: 1,
            },
          ],
          productCount: 2,
          movementLedgerWatermark: '42',
          nativeUnitsPreserved: true,
          lossFactsAreExplanatory: true,
          historicalBasis: 'RECORDED_LEDGER',
        },
        reconciliation: {
          R3: 'PASS',
          comparedAtLedgerWatermark: '42',
          balanceProjectionConsistent: true,
        },
      },
    };
    renderReports('/owner/reports');
    await user.click(tab('Stock'));
    const table = screen.getByRole('table');
    expect(within(table).getByRole('row', { name: /Bread/u })).toHaveTextContent(
      /10 each\s*−4 each\s*6 each\s*1 each\s*3/u,
    );
    expect(within(table).getByRole('row', { name: /Maize meal/u })).toHaveTextContent('+12.5 kg');
    expect(within(table).getByRole('row', { name: /Maize meal/u })).toHaveTextContent('Inactive');
    expect(screen.getByText(/This is a quantity report/u)).toBeInTheDocument();
    expect(screen.queryByText(/R\d/u)).toBeNull();
  });

  it('Purchases: supplier, separate payment and receipt events, in-transit only for orders', async () => {
    const user = userEvent.setup();
    mocks.reads['reports-procurement-v1'] = {
      data: {
        ...envelope,
        definitionVersion: 1,
        report: 'procurement',
        status: 'AVAILABLE',
        quality: 'INCOMPLETE',
        metrics: {
          purchases: [
            {
              purchaseId: '20000000-0000-4000-8000-000000000001',
              purchaseDate: '2026-11-10',
              purchaseSessionId: '30000000-0000-4000-8000-000000000001',
              origin: 'emergency_local',
              supplier: 'Corner wholesaler',
              lines: [
                {
                  lineId: '40000000-0000-4000-8000-000000000001',
                  productId: '10000000-0000-4000-8000-000000000001',
                  productName: 'Bread',
                  unitCode: 'each',
                  purchasedQuantity: '20.000',
                  receivedQuantity: '20.000',
                  inTransitQuantity: '0.000',
                  lineCostCents: null,
                },
              ],
              payments: [],
              receipts: [],
            },
          ],
          totals: {
            purchaseCount: 1,
            lineCount: 1,
            costedLineSubtotalCents: '0',
            costedLineCount: 0,
            missingCostLineCount: 1,
            purchasePaymentCents: '0',
            inTransitLines: [],
          },
          costedLineBasis: 'RECORDED_PURCHASE_LINE_COST_ONLY',
          purchasePaymentIsSeparateFromReceipt: true,
        },
        reconciliation: null,
      },
    };
    renderReports('/owner/reports');
    await user.click(tab('Purchases'));
    const table = screen.getByRole('table');
    expect(table).toHaveTextContent('Corner wholesaler');
    expect(table).toHaveTextContent('Emergency purchase');
    expect(within(table).getByRole('row', { name: /Bread/u })).toHaveTextContent('Not tracked');
    expect(within(table).getByRole('row', { name: /Bread/u })).toHaveTextContent('Not recorded');
    expect(table).toHaveTextContent('No payment recorded');
    expect(table).toHaveTextContent('Not received yet');
  });
});
