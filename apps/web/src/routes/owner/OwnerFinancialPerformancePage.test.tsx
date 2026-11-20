import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useSearchParams,
} from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OwnerFinancialPerformanceV2 } from '@avyl/sync-contracts';
import {
  FIXTURE_SHOP_ID,
  financialReport,
} from '../../test/support/financial-performance-fixtures';

type Period = { fromDate: string; toDateExclusive: string };
type RpcResult = { data: unknown; error: unknown; status?: number };

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
const account = vi.hoisted(() => ({
  userId: '20000000-0000-4000-8000-000000000001',
  shopId: '10000000-0000-4000-8000-000000000001',
  membershipId: '40000000-0000-4000-8000-000000000001',
  role: 'owner',
  deviceId: '50000000-0000-4000-8000-000000000001',
  shopName: 'Test Shop',
  verifiedAt: '2026-11-06T06:00:00.000Z',
  authGeneration: 41,
}));
vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({ account, capabilities: { canAccessOwnerOnlineRoutes: true } }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: { rpc: mocks.rpc } }),
}));

import OwnerFinancialPerformancePage from './OwnerFinancialPerformancePage';

const LAST_7 = { fromDate: '2026-10-30', toDateExclusive: '2026-11-06' };
const PRIOR_7 = { fromDate: '2026-10-23', toDateExclusive: '2026-10-30' };

function periodOf(args: { p_from_date: string; p_to_date_exclusive: string }): Period {
  return { fromDate: args.p_from_date, toDateExclusive: args.p_to_date_exclusive };
}

function samePeriod(a: Period, b: Period) {
  return a.fromDate === b.fromDate && a.toDateExclusive === b.toDateExclusive;
}

function ok(report: OwnerFinancialPerformanceV2): RpcResult {
  return { data: report, error: null, status: 200 };
}

/** Routes each reader call by its period. Unmatched periods get a settled default report. */
function serve(handler: (period: Period) => RpcResult | Promise<RpcResult> | undefined) {
  mocks.rpc.mockImplementation(
    async (
      name: string,
      args: { p_shop_id: string; p_from_date: string; p_to_date_exclusive: string },
    ) => {
      expect(name).toBe('owner_financial_performance_v2');
      expect(args.p_shop_id).toBe(FIXTURE_SHOP_ID);
      const period = periodOf(args);
      return (await handler(period)) ?? ok(financialReport({}, period));
    },
  );
}

function calledPeriods(): Period[] {
  return mocks.rpc.mock.calls.map(([, args]) => periodOf(args as never));
}

let queryClient: QueryClient;
let generation = 41;

function renderPage(url = '/owner/financial-performance') {
  // A fresh auth generation per test keeps the module-level snapshot ordering independent.
  generation += 1;
  account.authGeneration = generation;
  queryClient = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/owner/financial-performance" element={<OwnerFinancialPerformancePage />} />
          <Route path="/sign-in" element={<p>Sign-in page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function TestOwnerHome() {
  const [search] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  return search.get('view') === 'performance' ? (
    <>
      <button onClick={() => navigate(-1)}>Browser back</button>
      <button onClick={() => navigate(1)}>Browser forward</button>
      <output data-testid="owner-url">{location.pathname + location.search}</output>
      <OwnerFinancialPerformancePage />
    </>
  ) : (
    <p>Overview test view</p>
  );
}

function renderHomePerformance(url = '/owner?view=performance') {
  generation += 1;
  account.authGeneration = generation;
  queryClient = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/owner" element={<TestOwnerHome />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function card(name: string) {
  return screen.getByRole('article', { name });
}

async function loaded() {
  await screen.findByRole('article', { name: 'Physical net sales' });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // 10:00 on Friday 6 November 2026 in Johannesburg.
  vi.setSystemTime(new Date('2026-11-06T08:00:00Z'));
  mocks.rpc.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  onlineManager.setOnline(true);
  cleanup();
  queryClient?.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Owner Financial Performance screen', () => {
  it('keeps the Performance Home section selected across presets, custom ranges, refresh and history', async () => {
    serve(() => undefined);
    renderHomePerformance('/owner?view=performance&keep=1');
    await loaded();

    for (const label of [
      'Today',
      'Previous business day',
      'Last 7 days',
      'Last 30 days',
      'This month',
      'Previous month',
    ]) {
      fireEvent.click(screen.getByRole('radio', { name: label }));
      expect(screen.getByRole('radio', { name: label })).toBeChecked();
      expect(screen.queryByText('Overview test view')).not.toBeInTheDocument();
      expect(screen.getByTestId('owner-url')).toHaveTextContent('view=performance');
      expect(
        screen.getByRole('heading', { level: 1, name: 'Financial Performance' }),
      ).toBeVisible();
    }

    fireEvent.click(screen.getByRole('radio', { name: 'Custom range' }));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('To (included)'), { target: { value: '2026-11-05' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show period' }));
    expect(screen.getByRole('heading', { level: 1, name: 'Financial Performance' })).toBeVisible();
    expect(screen.getByRole('radio', { name: 'Custom range' })).toBeChecked();
    expect(screen.getByTestId('owner-url')).toHaveTextContent('from=2026-11-01');
    expect(screen.getByTestId('owner-url')).toHaveTextContent('to=2026-11-05');

    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Financial Performance' }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Browser forward' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Financial Performance' }),
    ).toBeVisible();
  });
  it('requests the selected period, its preceding period and daily trend periods from the Sprint 4B reader', async () => {
    serve(() => undefined);
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Financial Performance' })).toBeVisible();
    expect(screen.getByRole('radio', { name: 'Last 7 days' })).toBeChecked();
    await loaded();
    expect(screen.getByText('30 Oct 2026 – 05 Nov 2026')).toBeVisible();
    expect(screen.getByText(/Compared with 23 Oct 2026 – 29 Oct 2026/u)).toBeVisible();
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(9));
    const periods = calledPeriods();
    expect(periods).toContainEqual(LAST_7);
    expect(periods).toContainEqual(PRIOR_7);
    for (let day = 30; day <= 36; day += 1) {
      const from = new Date(Date.UTC(2026, 9, day)).toISOString().slice(0, 10);
      const to = new Date(Date.UTC(2026, 9, day + 1)).toISOString().slice(0, 10);
      expect(periods).toContainEqual({ fromDate: from, toDateExclusive: to });
    }
    expect(mocks.rpc.mock.calls.every(([name]) => name === 'owner_financial_performance_v2')).toBe(
      true,
    );
  });

  it('maps every headline figure to its own reader field and keeps digital value separate', async () => {
    serve(() => undefined);
    renderPage();
    await loaded();
    expect(within(card('Physical net sales')).getByText('R100.00')).toBeVisible();
    expect(within(card('Physical cost of goods sold')).getByText('R40.00')).toBeVisible();
    expect(within(card('Physical gross profit')).getByText('R60.00')).toBeVisible();
    expect(within(card('Operating expenses')).getByText('R15.00')).toBeVisible();
    expect(within(card('Digital transaction value')).getByText('R25.00')).toBeVisible();
    expect(
      within(card('Digital transaction value')).getByText(/Not physical revenue/u),
    ).toBeVisible();

    const physical = screen.getByRole('region', { name: 'Physical sales' });
    expect(within(physical).getByText('R103.00')).toBeVisible();
    expect(within(physical).getByText('R2.00')).toBeVisible();
    expect(within(physical).getByText('R5.00')).toBeVisible();
    expect(within(physical).queryByText('R25.00')).toBeNull();
    const digital = screen.getByRole('region', { name: 'Digital transactions' });
    expect(within(digital).getByText('R26.00')).toBeVisible();
    expect(within(digital).getByText('Not recorded')).toBeVisible();
    expect(
      within(digital).getByText(/principal-versus-agent treatment are unresolved/u),
    ).toBeVisible();
    const cost = screen.getByRole('region', { name: 'Cost of goods sold and gross profit' });
    expect(within(cost).getByText('12 of 12 stock movements costed')).toBeVisible();
    // No invented result after expenses.
    expect(screen.queryByText(/net profit/iu)).toBeNull();
    expect(
      screen.getByText(/does not yet report a profit after operating expenses/u),
    ).toBeVisible();
  });

  it('separates completed refunds, pending refunds and credit repayments', async () => {
    serve(() => undefined);
    renderPage();
    await loaded();
    const physical = screen.getByRole('region', { name: 'Physical sales' });
    const completed = within(physical).getByText('Less completed refunds').closest('div')!;
    expect(within(completed).getByText('R5.00')).toBeVisible();
    const pending = within(physical).getByText('Pending refunds').closest('div')!;
    expect(within(pending).getByText('Not deducted')).toBeVisible();
    expect(within(pending).getByRole('link', { name: 'See Refunds' })).toHaveAttribute(
      'href',
      '/owner/refunds',
    );
    const payments = screen.getByRole('region', { name: 'Payments and customer credit' });
    const repayments = within(payments).getByText('Credit repayments collected').closest('div')!;
    expect(within(repayments).getByText('R7.00')).toBeVisible();
    expect(within(repayments).getByText(/Not revenue/u)).toBeVisible();
    const creditSale = within(payments).getByText('Sold on customer credit').closest('div')!;
    expect(within(creditSale).getByText('Already counted in sales when sold.')).toBeVisible();
  });

  it('withholds incomplete COGS and unavailable gross profit with visible explanations', async () => {
    serve((period) =>
      samePeriod(period, LAST_7)
        ? ok(
            financialReport(
              {
                physicalCogs: {
                  availability: 'PARTIAL',
                  amountCents: null,
                  grossProfitCents: null,
                  grossProfitAvailability: 'PARTIAL',
                  requiredCostEventCount: 5,
                  coveredCostEventCount: 3,
                  missingCostEventCount: 2,
                },
                completeness: { status: 'PARTIAL', physicalCogs: 'PARTIAL' },
              },
              period,
            ),
          )
        : undefined,
    );
    renderPage();
    await loaded();
    const cogs = card('Physical cost of goods sold');
    expect(within(cogs).getByText('Incomplete', { selector: '.luna-fp-value' })).toBeVisible();
    expect(
      within(cogs).getByText(
        'Cost is missing for 2 of 5 stock movements, so cost of goods sold is withheld rather than estimated.',
      ),
    ).toBeVisible();
    expect(within(cogs).queryByText(/R\d/u)).toBeNull();
    const gross = card('Physical gross profit');
    expect(within(gross).queryByText(/R\d/u)).toBeNull();
    expect(within(gross).getByText(/needs a complete cost of goods sold/u)).toBeVisible();
    expect(screen.getByRole('status', { name: 'Report completeness' })).toHaveTextContent(
      'Partly complete',
    );
    const comparison = screen.getByRole('region', { name: 'Compared with the previous period' });
    const row = within(comparison).getByRole('row', { name: /Physical cost of goods sold/u });
    expect(within(row).getByText('Not comparable')).toBeVisible();
    expect(within(row).queryByText(/%/u)).toBeNull();
  });

  describe('gross profit on fully costed sales', () => {
    const disclosure =
      'Gross profit on fully costed physical sales only. Excludes digital services. This is not total shop profit.' as const;
    const mixed = {
      availability: 'AVAILABLE' as const,
      scope: 'fully_costed_sales_only' as const,
      salesDataStatus: 'AVAILABLE',
      includedSaleCount: 3,
      excludedSaleCount: 5,
      coveredRevenueCents: '40000',
      coveredCogsCents: '6800',
      coveredGrossProfitCents: '33200',
      coveredMarginPercent: '83.00',
      excludedPhysicalRevenueCents: '72500',
      coverageBasisPoints: '3556',
      excludedReasons: [
        { reason: 'UNKNOWN_COST' as const, saleCount: 4 },
        { reason: 'PARTIAL_COST' as const, saleCount: 1 },
      ],
      disclosure,
      checks: { 'R-P8': 'PASS' as const, 'R-P9': 'PASS' as const, 'R-P10': 'PASS' as const },
    };
    const panel = () => screen.getByRole('region', { name: 'Gross profit on fully costed sales' });

    it('shows covered figures beside, not instead of, the withheld overall gross profit', async () => {
      serve((period) =>
        ok(
          financialReport(
            {
              physicalCogs: {
                availability: 'UNKNOWN',
                amountCents: null,
                grossProfitCents: null,
                grossProfitAvailability: 'UNKNOWN',
              },
              coveredGrossProfit: mixed,
            },
            period,
          ),
        ),
      );
      renderPage();
      await loaded();
      const covered = panel();
      expect(within(covered).getByText('3 of 8 sales')).toBeVisible();
      expect(within(covered).getByText('R332.00')).toBeVisible();
      expect(within(covered).getByText('R400.00')).toBeVisible();
      expect(within(covered).getByText('Sales left out (5)')).toBeVisible();
      expect(within(covered).getByText('R725.00')).toBeVisible();
      expect(within(covered).getByText('35.56%')).toBeVisible();
      expect(
        within(covered).getByText(/The cost of the stock was never recorded: 4 sales/u),
      ).toBeVisible();
      expect(within(covered).getByText(/not your shop’s total gross profit/u)).toBeVisible();
      // The overall physical gross profit remains unavailable and is a separate figure.
      expect(screen.getAllByText('Physical gross profit').length).toBeGreaterThan(0);
      expect(within(covered).queryByText('Physical gross profit')).toBeNull();
    });

    it('shows no figure when nothing is covered or the measure is withheld', async () => {
      serve((period) =>
        ok(
          financialReport(
            {
              coveredGrossProfit: {
                ...mixed,
                availability: 'NO_COVERED_SALES',
                includedSaleCount: 0,
                coveredRevenueCents: '0',
                coveredCogsCents: '0',
                coveredGrossProfitCents: '0',
                coveredMarginPercent: null,
                coverageBasisPoints: '0',
                excludedSaleCount: 5,
                excludedReasons: [{ reason: 'UNKNOWN_COST', saleCount: 5 }],
              },
            },
            period,
          ),
        ),
      );
      renderPage();
      await loaded();
      expect(
        within(panel()).getByText(/None of this period’s sales have a fully recorded cost/u),
      ).toBeVisible();
      expect(within(panel()).queryByText('Gross profit on these sales')).toBeNull();
    });

    it('withholds the whole measure when the cost records did not reconcile', async () => {
      serve((period) =>
        ok(
          financialReport(
            {
              coveredGrossProfit: {
                ...mixed,
                availability: 'INTEGRITY_ERROR',
                includedSaleCount: null,
                excludedSaleCount: null,
                coveredRevenueCents: null,
                coveredCogsCents: null,
                coveredGrossProfitCents: null,
                coveredMarginPercent: null,
                excludedPhysicalRevenueCents: null,
                coverageBasisPoints: null,
                excludedReasons: [],
              },
            },
            period,
          ),
        ),
      );
      renderPage();
      await loaded();
      expect(
        within(panel()).getByText(/withheld because the period’s cost records did not reconcile/u),
      ).toBeVisible();
      expect(within(panel()).queryByText(/R\d/u)).toBeNull();
    });

    it('notes that an in-progress period may change', async () => {
      serve((period) =>
        ok(
          financialReport({ coveredGrossProfit: { ...mixed, salesDataStatus: 'PARTIAL' } }, period),
        ),
      );
      renderPage();
      await loaded();
      expect(
        within(panel()).getByText(/still in progress, so these figures may change/u),
      ).toBeVisible();
    });
  });

  it('shows an empty period without presenting unknown credit repayments as R0.00', async () => {
    serve((period) =>
      samePeriod(period, LAST_7)
        ? ok(
            financialReport(
              {
                period: { sessionCount: 0 },
                revenue: {
                  physicalOriginalGrossCents: '0',
                  signedCorrectionEffectsCents: '0',
                  completedRefundPrincipalCents: '0',
                  physicalNetRecognizedSalesCents: '0',
                  digitalOriginalGrossCents: '0',
                  digitalCompletedRefundPrincipalCents: '0',
                  digitalTransactionValueCents: '0',
                },
                collections: {
                  creditRepaymentsCollectedCents: '0',
                  creditRepaymentAvailability: 'UNAVAILABLE',
                },
                completeness: { status: 'PARTIAL', creditRepayments: 'UNAVAILABLE' },
              },
              period,
            ),
          )
        : undefined,
    );
    renderPage();
    await loaded();
    expect(screen.getByText('No trading sessions in this period')).toBeVisible();
    const payments = screen.getByRole('region', { name: 'Payments and customer credit' });
    const repayments = within(payments).getByText('Credit repayments collected').closest('div')!;
    expect(
      within(repayments).getByText('Unavailable', { selector: '.luna-fp-value' }),
    ).toBeVisible();
    expect(within(repayments).queryByText('R0.00')).toBeNull();
    expect(
      within(payments).getByText(/no trading sessions in this period, so credit/u),
    ).toBeVisible();
  });

  it('shows confirmed zero activity as confirmed R0.00', async () => {
    serve((period) =>
      samePeriod(period, LAST_7)
        ? ok(
            financialReport(
              {
                revenue: {
                  physicalOriginalGrossCents: '0',
                  signedCorrectionEffectsCents: '0',
                  completedRefundPrincipalCents: '0',
                  physicalNetRecognizedSalesCents: '0',
                  digitalOriginalGrossCents: '0',
                  digitalCompletedRefundPrincipalCents: '0',
                  digitalTransactionValueCents: '0',
                },
                physicalCogs: { amountCents: '0', grossProfitCents: '0' },
                operatingExpenses: {
                  originalCents: '0',
                  correctionDeltaCents: '0',
                  totalCents: '0',
                },
              },
              period,
            ),
          )
        : undefined,
    );
    renderPage();
    await loaded();
    expect(screen.getByText('No sales or expenses recorded')).toBeVisible();
    const sales = card('Physical net sales');
    expect(within(sales).getByText('R0.00')).toBeVisible();
    expect(within(sales).getByText('Confirmed')).toBeVisible();
  });

  it('shows a partial figure with its explanation rather than hiding it in a tooltip', async () => {
    serve((period) =>
      samePeriod(period, LAST_7)
        ? ok(
            financialReport(
              {
                operatingExpenses: {
                  availability: 'PARTIAL',
                  correctionReconciliation: 'INCOMPLETE',
                  sessionDateMismatchCount: 2,
                },
                reconciliation: { expenseCorrections: 'INCOMPLETE' },
                completeness: { status: 'PARTIAL', operatingExpenses: 'PARTIAL' },
              },
              period,
            ),
          )
        : undefined,
    );
    renderPage();
    await loaded();
    const expenses = card('Operating expenses');
    expect(within(expenses).getByText('R15.00')).toBeVisible();
    expect(within(expenses).getByText('Incomplete · partial figure')).toBeVisible();
    expect(
      within(expenses).getByText(/2 expenses recorded in a session have a different/u),
    ).toBeVisible();
  });

  it('raises integrity failures as an alert and withholds the affected figures', async () => {
    serve((period) =>
      samePeriod(period, LAST_7)
        ? ok(
            financialReport(
              {
                revenue: {
                  physicalOriginalGrossCents: null,
                  signedCorrectionEffectsCents: null,
                  completedRefundPrincipalCents: null,
                  physicalNetRecognizedSalesCents: null,
                  digitalOriginalGrossCents: null,
                  digitalSignedCorrectionEffectsCents: null,
                  digitalCompletedRefundPrincipalCents: null,
                  digitalTransactionValueCents: null,
                },
                physicalCogs: {
                  grossProfitCents: null,
                  grossProfitAvailability: 'INTEGRITY_ERROR',
                },
                collections: {
                  availability: 'INTEGRITY_ERROR',
                  tenderQuality: 'INTEGRITY_ERROR',
                  cashTenderEffectCents: null,
                  cardTenderEffectCents: null,
                  customerCreditTenderEffectCents: null,
                },
                reconciliation: {
                  sales: 'MISMATCH',
                  physicalSalesCrossCheck: 'MISMATCH',
                  tenders: 'INTEGRITY_ERROR',
                },
                completeness: {
                  status: 'NEEDS_ATTENTION',
                  physicalSales: 'INTEGRITY_ERROR',
                  digitalSales: 'INTEGRITY_ERROR',
                  collections: 'INTEGRITY_ERROR',
                },
                limitations: [
                  'Sale totals do not reconcile to accepted sale and correction lines; revenue components are withheld.',
                ],
              },
              period,
            ),
          )
        : undefined,
    );
    renderPage();
    await loaded();
    const banner = screen.getByRole('alert', { name: 'Report completeness' });
    expect(banner).toHaveTextContent('Needs review');
    expect(within(banner).getByRole('link', { name: 'Review items in Attention' })).toBeVisible();
    expect(within(card('Physical net sales')).getByText('Withheld for review')).toBeVisible();
    expect(within(card('Physical gross profit')).getByText('Withheld for review')).toBeVisible();
    expect(
      screen.getByText(
        'Sale totals do not reconcile to accepted sale and correction lines; revenue components are withheld.',
      ),
    ).toBeVisible();
  });

  it('compares with the preceding period using exact amounts and no misleading percentages', async () => {
    serve((period) =>
      samePeriod(period, PRIOR_7)
        ? ok(
            financialReport(
              {
                revenue: {
                  physicalOriginalGrossCents: '8300',
                  physicalNetRecognizedSalesCents: '8000',
                },
                physicalCogs: { amountCents: '4000', grossProfitCents: '4000' },
                operatingExpenses: {
                  originalCents: '0',
                  correctionDeltaCents: '0',
                  totalCents: '0',
                },
              },
              period,
            ),
          )
        : undefined,
    );
    renderPage();
    await loaded();
    const comparison = await screen.findByRole('region', {
      name: 'Compared with the previous period',
    });
    const row = (name: RegExp) => within(comparison).getByRole('row', { name });
    await waitFor(() =>
      expect(
        within(row(/^Physical net sales/u)).getByText('Increased by R20.00 (+25.0%)'),
      ).toBeVisible(),
    );
    expect(within(row(/^Physical cost of goods sold/u)).getByText('Unchanged')).toBeVisible();
    expect(
      within(row(/^Physical gross profit/u)).getByText('Increased by R20.00 (+50.0%)'),
    ).toBeVisible();
    const expenses = row(/^Operating expenses/u);
    expect(within(expenses).getByText('Increased by R15.00')).toBeVisible();
    expect(
      within(expenses).getByText('No percentage: the previous period was zero.'),
    ).toBeVisible();
    expect(within(card('Operating expenses')).getByText('Increased by R15.00')).toBeVisible();
    expect(comparison).toHaveTextContent(/not necessarily favourable/u);
  });

  it('marks comparisons not comparable while a trading session is open', async () => {
    serve((period) =>
      period.fromDate === '2026-11-06'
        ? ok(
            financialReport(
              {
                period: { status: 'INCOMPLETE', revisability: 'LIVE_REVISABLE', sessionCount: 1 },
                completeness: { status: 'INCOMPLETE' },
              },
              period,
            ),
          )
        : undefined,
    );
    renderPage('/owner/financial-performance?period=today');
    await loaded();
    expect(screen.getByText('Trading session open · will change')).toBeVisible();
    expect(screen.getByText('Trading still open')).toBeVisible();
    const comparison = screen.getByRole('region', { name: 'Compared with the previous period' });
    await waitFor(() =>
      expect(
        within(comparison).getAllByText('Not comparable: a trading session is still open.'),
      ).toHaveLength(5),
    );
    expect(screen.getByText('Choose a period longer than one day to see a trend.')).toBeVisible();
  });

  it('refetches the newly selected period and shows the exact dates', async () => {
    serve(() => undefined);
    renderPage();
    await loaded();
    mocks.rpc.mockClear();
    fireEvent.click(screen.getByRole('radio', { name: 'Previous month' }));
    expect(screen.getByRole('radio', { name: 'Previous month' })).toBeChecked();
    await screen.findByText('01 Oct 2026 – 31 Oct 2026');
    await waitFor(() =>
      expect(calledPeriods()).toContainEqual({
        fromDate: '2026-10-01',
        toDateExclusive: '2026-11-01',
      }),
    );
    expect(calledPeriods()).toContainEqual({
      fromDate: '2026-08-31',
      toDateExclusive: '2026-10-01',
    });
    await loaded();
  });

  it('keeps the period radio group mounted so the chosen option keeps keyboard focus', async () => {
    serve(() => undefined);
    renderPage();
    await loaded();
    const previousMonth = screen.getByRole('radio', { name: 'Previous month' });
    previousMonth.focus();
    fireEvent.click(previousMonth);
    await screen.findByText('01 Oct 2026 – 31 Oct 2026');
    // Same element, still checked and focused: the group was not remounted.
    expect(screen.getByRole('radio', { name: 'Previous month' })).toBe(previousMonth);
    expect(previousMonth).toBeChecked();
    expect(previousMonth).toHaveFocus();
    await loaded();
  });

  it('refuses invalid and future custom ranges before any request', async () => {
    serve(() => undefined);
    renderPage();
    await loaded();
    mocks.rpc.mockClear();
    fireEvent.click(screen.getByRole('radio', { name: 'Custom range' }));
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-10-15' } });
    fireEvent.change(screen.getByLabelText('To (included)'), { target: { value: '2026-10-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show period' }));
    expect(
      await screen.findByText('The end date must be on or after the start date.'),
    ).toBeVisible();
    expect(screen.getByText('Choose a valid period')).toBeVisible();
    expect(screen.queryByRole('article', { name: 'Physical net sales' })).toBeNull();

    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-11-01' } });
    fireEvent.change(screen.getByLabelText('To (included)'), { target: { value: '2026-11-07' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show period' }));
    expect(
      await screen.findByText('The period cannot include a future business date.'),
    ).toBeVisible();
    expect(mocks.rpc).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('To (included)'), { target: { value: '2026-11-03' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show period' }));
    await screen.findByText('01 Nov 2026 – 03 Nov 2026');
    await loaded();
    expect(calledPeriods()).toContainEqual({
      fromDate: '2026-11-01',
      toDateExclusive: '2026-11-04',
    });
  });

  it('shows a network failure without figures and retries the same selected request', async () => {
    let online = false;
    serve((period) =>
      samePeriod(period, LAST_7) && !online
        ? { data: null, error: { code: '', message: 'TypeError: Failed to fetch' }, status: 0 }
        : undefined,
    );
    renderPage();
    const failure = await screen.findByRole('alert');
    expect(failure).toHaveTextContent('Could not reach the reporting service');
    expect(screen.queryByRole('article', { name: 'Physical net sales' })).toBeNull();
    // Transient failures are retried twice automatically before the Owner is asked.
    expect(calledPeriods().filter((period) => samePeriod(period, LAST_7))).toHaveLength(3);
    online = true;
    fireEvent.click(within(failure).getByRole('button', { name: 'Try again' }));
    await loaded();
    expect(calledPeriods().filter((period) => samePeriod(period, LAST_7))).toHaveLength(4);
    expect(console.warn).toHaveBeenCalledWith('owner_financial_performance_read_failed', {
      code: 'TRANSIENT_READ_FAILURE',
      diagnostic: 'rpc:none:0',
    });
  });

  it('shows Owner authorization denial without figures, trend calls or retries', async () => {
    serve(() => ({ data: null, error: { code: '42501', message: 'owner_required' }, status: 403 }));
    renderPage();
    const failure = await screen.findByRole('alert');
    expect(failure).toHaveTextContent('Owner access is required');
    expect(failure).not.toHaveTextContent(/owner_required|42501/u);
    expect(screen.queryByRole('article', { name: 'Physical net sales' })).toBeNull();
    await act(async () => undefined);
    // One call each for the selected and comparison periods; no retries and no trend calls.
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
  });

  it('sends the Owner to sign in again when the access token has expired', async () => {
    serve(() => ({ data: null, error: { code: 'PGRST301', message: 'JWT expired' }, status: 401 }));
    renderPage();
    const failure = await screen.findByRole('alert');
    expect(failure).toHaveTextContent('Your sign-in has expired');
    expect(failure).not.toHaveTextContent('JWT');
    fireEvent.click(within(failure).getByRole('link', { name: 'Sign in again' }));
    expect(await screen.findByText('Sign-in page')).toBeVisible();
  });

  it('rejects a response that fails contract validation and logs paths only', async () => {
    serve((period) =>
      samePeriod(period, LAST_7)
        ? { data: { ...financialReport({}, period), currency: 'USD' }, error: null, status: 200 }
        : undefined,
    );
    renderPage();
    const failure = await screen.findByRole('alert');
    expect(failure).toHaveTextContent('The figures could not be verified');
    expect(screen.queryByText('R100.00')).toBeNull();
    expect(console.warn).toHaveBeenCalledWith('owner_financial_performance_read_failed', {
      code: 'UNAVAILABLE',
      diagnostic: 'response_schema:currency',
    });
  });

  it('rejects a response for a different period than the one requested', async () => {
    serve((period) =>
      samePeriod(period, LAST_7)
        ? ok(financialReport({}, { fromDate: '2026-10-29', toDateExclusive: '2026-11-05' }))
        : undefined,
    );
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('The figures could not be verified');
    expect(screen.queryByRole('article', { name: 'Physical net sales' })).toBeNull();
  });

  it('shows a layout-matching loading state and never shows an older period’s figures', async () => {
    const pending = new Map<string, (result: RpcResult) => void>();
    serve(
      (period) =>
        new Promise<RpcResult>((resolve) =>
          pending.set(`${period.fromDate}/${period.toDateExclusive}`, resolve),
        ),
    );
    renderPage();
    const busy = screen.getByRole('region', { name: 'Loading financial performance' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(within(busy).getByText('Loading figures for 30 Oct 2026 – 05 Nov 2026…')).toBeVisible();
    await waitFor(() => expect(pending.has('2026-10-30/2026-11-06')).toBe(true));

    // Switch period while last-7 is still in flight, then answer the new period first.
    fireEvent.click(screen.getByRole('radio', { name: 'Previous business day' }));
    await waitFor(() => expect(pending.has('2026-11-05/2026-11-06')).toBe(true));
    const yesterday = { fromDate: '2026-11-05', toDateExclusive: '2026-11-06' };
    await act(async () =>
      pending.get('2026-11-05/2026-11-06')!(
        ok(
          financialReport(
            {
              revenue: {
                physicalOriginalGrossCents: '4500',
                physicalNetRecognizedSalesCents: '4200',
              },
            },
            yesterday,
          ),
        ),
      ),
    );
    await loaded();
    expect(within(card('Physical net sales')).getByText('R42.00')).toBeVisible();

    // The late last-7 response arrives afterwards and must not replace the shown period.
    await act(async () => pending.get('2026-10-30/2026-11-06')!(ok(financialReport({}, LAST_7))));
    expect(within(card('Physical net sales')).getByText('R42.00')).toBeVisible();
    expect(screen.queryByText('R100.00')).toBeNull();
    expect(screen.getByText('05 Nov 2026', { selector: 'strong' })).toBeVisible();
  });

  it('draws the daily trend from per-day reader periods and shows missing days as gaps, not zero', async () => {
    serve((period) =>
      period.fromDate === '2026-11-02' && period.toDateExclusive === '2026-11-03'
        ? ok(
            financialReport(
              {
                physicalCogs: {
                  availability: 'UNKNOWN',
                  amountCents: null,
                  grossProfitCents: null,
                  grossProfitAvailability: 'UNKNOWN',
                },
              },
              period,
            ),
          )
        : undefined,
    );
    renderPage();
    await loaded();
    const trend = screen.getByRole('region', { name: 'Daily trend' });
    await waitFor(() =>
      expect(within(trend).getByRole('img')).toHaveAccessibleName(
        'Physical net sales for 7 periods: 7 confirmed, 0 partial, 0 without a figure.',
      ),
    );
    fireEvent.click(within(trend).getByRole('radio', { name: 'Physical gross profit' }));
    expect(within(trend).getByRole('img')).toHaveAccessibleName(
      'Physical gross profit for 7 periods: 6 confirmed, 0 partial, 1 without a figure.',
    );
    const table = within(trend).getByRole('table');
    const monday = within(table).getByRole('row', { name: /Mon, 02 Nov 2026/u });
    expect(within(monday).getByText('Unknown')).toBeInTheDocument();
    expect(within(monday).queryByText('R0.00')).toBeNull();
  });

  it.each([
    [
      'revoked Owner access',
      { code: '42501', message: 'owner_required' },
      403,
      'Owner access is required',
    ],
    [
      'an expired sign-in',
      { code: 'PGRST303', message: 'JWT expired' },
      401,
      'Your sign-in has expired',
    ],
  ])(
    'withholds already-loaded figures when a later read reports %s',
    async (_case, error, status, title) => {
      serve(() => undefined);
      renderPage();
      await loaded();
      expect(within(card('Physical net sales')).getByText('R100.00')).toBeVisible();
      serve(() => ({ data: null, error, status }));
      await act(async () => {
        await queryClient.refetchQueries();
      });
      const failure = await screen.findByRole('alert');
      expect(failure).toHaveTextContent(title);
      expect(screen.queryByText('R100.00')).toBeNull();
      expect(screen.queryByRole('article', { name: 'Physical net sales' })).toBeNull();
      expect(screen.queryByRole('region', { name: 'Daily trend' })).toBeNull();
      expect(within(failure).getByRole('link', { name: 'Sign in again' })).toHaveAttribute(
        'href',
        '/sign-in',
      );
      expect(within(failure).queryByRole('button', { name: 'Try again' })).toBeNull();
    },
  );

  it('keeps same-period figures with an explicit as-of alert when a refresh fails transiently', async () => {
    serve(() => undefined);
    renderPage();
    await loaded();
    serve(() => ({
      data: null,
      error: { code: '', message: 'TypeError: Failed to fetch' },
      status: 0,
    }));
    await act(async () => {
      await queryClient.refetchQueries();
    });
    const alert = await screen.findByText(
      /The latest update did not load; figures shown are as of/u,
    );
    expect(alert.closest('[role="alert"]')).not.toBeNull();
    expect(within(card('Physical net sales')).getByText('R100.00')).toBeVisible();
  });

  it('shows an offline notice and no figures while the connection is unavailable', async () => {
    onlineManager.setOnline(false);
    serve(() => undefined);
    renderPage();
    const notice = await screen.findByRole('heading', { name: /You are offline/u });
    expect(notice).toBeVisible();
    expect(screen.queryByRole('article', { name: 'Physical net sales' })).toBeNull();
    expect(screen.queryByText(/Loading figures for/u)).toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('rejects a response for a different shop than the signed-in Owner’s', async () => {
    serve((period) =>
      samePeriod(period, LAST_7)
        ? ok(financialReport({ shopId: '90000000-0000-4000-8000-000000000009' }, period))
        : undefined,
    );
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('The figures could not be verified');
    expect(screen.queryByRole('article', { name: 'Physical net sales' })).toBeNull();
  });

  it('rejects a response whose start date differs from the request', async () => {
    serve((period) =>
      samePeriod(period, LAST_7)
        ? ok(
            financialReport(
              {},
              { fromDate: '2026-10-31', toDateExclusive: period.toDateExclusive },
            ),
          )
        : undefined,
    );
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('The figures could not be verified');
  });

  it('does not compare when only the previous period had an open trading session', async () => {
    serve((period) =>
      samePeriod(period, PRIOR_7)
        ? ok(
            financialReport(
              { period: { status: 'INCOMPLETE' }, completeness: { status: 'INCOMPLETE' } },
              period,
            ),
          )
        : undefined,
    );
    renderPage();
    await loaded();
    const comparison = screen.getByRole('region', { name: 'Compared with the previous period' });
    await waitFor(() =>
      expect(
        within(comparison).getAllByText('Not comparable: a trading session is still open.'),
      ).toHaveLength(5),
    );
  });

  it('draws confirmed zero days on the zero line when every day is zero', async () => {
    const zero = {
      revenue: {
        physicalOriginalGrossCents: '0',
        signedCorrectionEffectsCents: '0',
        completedRefundPrincipalCents: '0',
        physicalNetRecognizedSalesCents: '0',
      },
    };
    serve((period) => ok(financialReport(zero, period)));
    renderPage();
    await loaded();
    const trend = screen.getByRole('region', { name: 'Daily trend' });
    await waitFor(() =>
      expect(within(trend).getByRole('img')).toHaveAccessibleName(
        'Physical net sales for 7 periods: 7 confirmed, 0 partial, 0 without a figure.',
      ),
    );
    const bars = trend.querySelectorAll<HTMLElement>('.luna-fp-bar');
    expect(bars).toHaveLength(7);
    for (const bar of bars) {
      expect(bar.dataset.zero).toBe('true');
      expect(bar.style.top).toBe('100%');
    }
  });

  it('shows the chosen preset’s exact meaning as visible text, not only a tooltip', async () => {
    serve(() => undefined);
    renderPage();
    expect(screen.getByText('The 7 complete business days before today.')).toBeVisible();
    fireEvent.click(screen.getByRole('radio', { name: 'This month' }));
    expect(
      await screen.findByText('From the 1st of this month up to and including today.'),
    ).toBeVisible();
    await loaded();
  });

  it('withholds the selected period when only the comparison read is denied', async () => {
    serve((period) =>
      samePeriod(period, PRIOR_7)
        ? { data: null, error: { code: '42501', message: 'owner_required' }, status: 403 }
        : undefined,
    );
    renderPage();
    const failure = await screen.findByRole('alert');
    expect(failure).toHaveTextContent('Owner access is required');
    expect(screen.queryByRole('article', { name: 'Physical net sales' })).toBeNull();
    expect(screen.queryByText('R100.00')).toBeNull();
    expect(screen.queryByText(/Financial performance loaded for/u)).toBeNull();
    expect(screen.getByText(/did not load/u)).toBeInTheDocument();
  });
});
