import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { OwnerShopAnalyticsV1 } from '@avyl/sync-contracts';
import { OwnerShopAnalyticsReadError } from '../../data/remote/owner-shop-analytics';
import OwnerShopAnalyticsPage from './OwnerShopAnalyticsPage';

const { useShopAnalytics } = vi.hoisted(() => ({ useShopAnalytics: vi.fn() }));
vi.mock('./use-shop-analytics', () => ({ useShopAnalytics }));

const report: OwnerShopAnalyticsV1 = {
  contractVersion: 1,
  report: 'owner_shop_analytics_v1',
  shop: { id: 'e7b87b40-4ee5-4fcb-8567-d1f0c80b8510', name: 'Luna shop' },
  currency: 'ZAR',
  period: {
    from: '2026-11-01',
    toExclusive: '2026-11-02',
    timezone: 'Africa/Johannesburg',
    granularity: 'DAY',
    status: 'SETTLED_HISTORICAL',
    sessionCount: 1,
    comparableFrom: '2026-10-31',
    comparableToExclusive: '2026-11-01',
  },
  asOf: '2026-11-02T08:00:00Z',
  sales: {
    status: 'CONFIRMED',
    salesCents: '6000',
    transactionCount: '1',
    unitsSold: '2.000',
    averageTransactionCents: '6000',
    trend: [
      {
        from: '2026-11-01',
        toExclusive: '2026-11-02',
        status: 'CONFIRMED',
        salesCents: '6000',
        transactionCount: '1',
        unitsSold: '2.000',
        averageTransactionCents: '6000',
      },
    ],
  },
  products: {
    status: 'CONFIRMED',
    items: [
      {
        productId: 'e7b87b40-4ee5-4fcb-8567-d1f0c80b8511',
        name: 'Soap',
        unitCode: 'each',
        unitsSold: '2.000',
        salesCents: '6000',
        contributionBps: '10000',
        rank: 1,
        active: true,
        costCents: null,
        costStatus: 'UNAVAILABLE',
      },
    ],
    limit: 100,
    truncated: false,
    costAvailability: 'UNAVAILABLE',
  },
  comparison: {
    status: 'CONFIRMED',
    salesDeltaCents: '1000',
    salesChangeBasisPoints: '2000',
    transactionsDelta: '1',
    unitsSoldDelta: '1.000',
    priorSalesCents: '5000',
    priorTransactionCount: '0',
    priorPeriodFrom: '2026-10-31',
    priorPeriodToExclusive: '2026-11-01',
  },
  payments: {
    status: 'CONFIRMED',
    basis: 'GROSS_ORIGINAL_SALE_TENDER',
    refundsIncluded: false,
    creditRepaymentsIncluded: false,
    digitalValueIncluded: false,
    tenders: [
      { method: 'cash', amountCents: '2000' },
      { method: 'card', amountCents: '4000' },
    ],
  },
  inventory: {
    status: 'CONFIRMED',
    quantityUnit: 'PRODUCT_NATIVE_UNIT',
    financialValueAvailable: false,
    items: [
      {
        productId: 'e7b87b40-4ee5-4fcb-8567-d1f0c80b8511',
        name: 'Soap',
        unitCode: 'each',
        received: '10.000',
        sold: '2.000',
        writtenOff: '0.000',
        countAdjustment: '0.000',
        otherAdjustment: '10.000',
        remainingQuantity: '8.000',
      },
    ],
    truncated: false,
    limit: 1000,
  },
  completeness: {
    classification: 'CONFIRMED',
    reasons: [],
    sales4BStatus: 'OK',
    sales4BReconciliation: 'PASS',
    trendReconciliation: 'PASS',
  },
  limitations: ['Product margin is unavailable.'],
};

describe('Owner shop analytics screen', () => {
  afterEach(cleanup);

  beforeEach(() => {
    useShopAnalytics.mockReset();
    useShopAnalytics.mockReturnValue({
      data: report,
      error: null,
      isPending: false,
      isFetching: false,
      refetch: vi.fn(),
    });
  });

  it('shows validated backend sales, products, tender, inventory and completeness', () => {
    render(<OwnerShopAnalyticsPage />);
    expect(screen.getByRole('heading', { name: 'Shop analytics' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Selected period summary' }).textContent).toMatch(
      /60[.,]00/u,
    );
    expect(screen.getByRole('table', { name: 'Products ranked by net sales value' })).toBeVisible();
    expect(
      screen.getByRole('table', { name: 'Products ranked by net sales value' }).textContent,
    ).toMatch(/60[.,]00/u);
    const tenderSection = screen
      .getByRole('heading', { name: 'Original sale tender' })
      .closest('section');
    expect(tenderSection?.textContent).toMatch(/cash/u);
    expect(tenderSection?.textContent).toMatch(/20[.,]00/u);
    expect(tenderSection?.textContent).toMatch(/40[.,]00/u);
    expect(
      screen.getByRole('table', {
        name: 'Inventory movements and ledger-derived remaining quantity',
      }),
    ).toBeVisible();
    expect(screen.getByText(/product cost and margin are not available/i)).toBeVisible();
  });

  it('presents a retry action without exposing API diagnostics', () => {
    const retry = vi.fn();
    useShopAnalytics.mockReturnValue({
      data: undefined,
      error: new OwnerShopAnalyticsReadError('TRANSIENT_READ_FAILURE', 'rpc:secret-detail'),
      isPending: false,
      isFetching: false,
      refetch: retry,
    });
    render(<OwnerShopAnalyticsPage />);
    expect(screen.getByRole('heading', { name: 'Analytics could not load' })).toBeVisible();
    expect(screen.queryByText(/secret-detail/u)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('labels current trading and closed same-day periods as revisable', () => {
    useShopAnalytics.mockReturnValue({
      data: {
        ...report,
        period: { ...report.period, status: 'LIVE_REVISABLE' },
        sales: { ...report.sales, status: 'INCOMPLETE' },
        completeness: {
          ...report.completeness,
          classification: 'INCOMPLETE',
          reasons: ['The selected reporting window remains revisable.'],
        },
      },
      error: null,
      isPending: false,
      isFetching: false,
      refetch: vi.fn(),
    });
    render(<OwnerShopAnalyticsPage />);
    expect(screen.getByText(/still trading or remains revisable/u)).toBeVisible();
    expect(screen.getAllByText('Incomplete').length).toBeGreaterThan(1);
  });

  it('shows the invalid-period explanation without a disabled-query spinner', () => {
    useShopAnalytics.mockImplementation((period) =>
      period
        ? { data: report, error: null, isPending: false, isFetching: false, refetch: vi.fn() }
        : { data: undefined, error: null, isPending: true, isFetching: false, refetch: vi.fn() },
    );
    render(<OwnerShopAnalyticsPage />);
    fireEvent.change(screen.getByLabelText('From business date'), {
      target: { value: '2030-01-01' },
    });
    expect(screen.getByRole('alert')).toHaveTextContent(
      /Choose valid Johannesburg business dates/u,
    );
    expect(screen.queryByText(/loading shop analytics/i)).not.toBeInTheDocument();
  });
});
