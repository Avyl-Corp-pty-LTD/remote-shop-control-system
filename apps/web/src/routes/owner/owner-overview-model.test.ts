import { describe, expect, it } from 'vitest';
import type {
  OwnerFreshnessSummary,
  OwnerSalesReportV1,
  OwnerSalesSummary,
  OwnerStockSummary,
} from '@avyl/sync-contracts';
import {
  cashControl,
  comparableNetSales,
  differenceText,
  lastConfirmedSale,
  outstandingSetupTasks,
  paymentMix,
  relativeTime,
  salesContext,
  sessionBars,
  shopStatus,
  stockHealth,
  systemHealth,
} from './owner-overview-model';

const S1 = '5e000000-0000-4000-8000-000000000001';
const S2 = '5e000000-0000-4000-8000-000000000002';
const S3 = '5e000000-0000-4000-8000-000000000003';

function sales(overrides: Partial<OwnerSalesSummary> = {}): OwnerSalesSummary {
  return {
    asOf: '2026-11-22T09:30:00.000Z',
    status: 'AVAILABLE',
    quality: 'GOOD',
    window: '7_TRADING_SESSIONS',
    grossSalesCents: '20000',
    transactionCount: 3,
    cashCents: '4500',
    cardCents: '12000',
    creditCents: '3500',
    unallocatedTenderCents: '0',
    averageBasketNumeratorCents: '20000',
    averageBasketDenominator: 3,
    sessions: [],
    topProductsByQuantity: [],
    topProductsByRevenue: [],
    recentSales: [],
    ...overrides,
  };
}

const session = (state: 'OPEN' | 'ACTIVE' | 'CLOSING' | 'CLOSED') => ({
  sessionId: S3,
  state,
  businessDate: '2026-11-20',
  openedAt: '2026-11-20T05:58:00.000Z',
  closedAt: null,
  ordinal: 3,
  orderBasis: 'allocated' as const,
  inProgress: state !== 'CLOSED',
  continuesPastMidnight: state === 'ACTIVE',
});

describe('Shop status', () => {
  it('uses the canonical session state, never the browser connection', () => {
    const windows = {
      asOf: '2026-11-22T09:30:00.000Z',
      status: 'AVAILABLE' as const,
      currentSession: session('ACTIVE'),
      windows: { TODAY: null, '7_TRADING_SESSIONS': null, '30_TRADING_SESSIONS': null },
      sessionCount: 1,
    };
    expect(shopStatus({ windows, failed: false }).label).toBe('Trading');
    expect(
      shopStatus({ windows: { ...windows, currentSession: session('OPEN') }, failed: false }).label,
    ).toBe('Opening');
    expect(
      shopStatus({ windows: { ...windows, currentSession: session('CLOSING') }, failed: false })
        .label,
    ).toBe('Closing');
    expect(
      shopStatus({ windows: { ...windows, currentSession: session('CLOSED') }, failed: false })
        .label,
    ).toBe('Closed');
    expect(shopStatus({ windows: undefined, failed: true }).label).toBe('Unavailable');
    expect(
      shopStatus({
        windows: { ...windows, status: 'NO_CURRENT_BUSINESS_SESSION', currentSession: null },
        failed: false,
      }).label,
    ).toBe('No session yet');
  });
});

describe('Last confirmed sale', () => {
  it('is the newest server-accepted sale, with honest empty and unavailable states', () => {
    const newest = {
      saleId: 'ab000000-0000-4000-8000-000000000003',
      sessionId: S3,
      recordedAt: '2026-11-22T09:22:00.000Z',
      grossCents: '4500',
      cashCents: '4500',
      cardCents: '0',
      creditCents: '0',
      unallocatedTenderCents: '0',
      actorRole: 'worker' as const,
    };
    const older = { ...newest, saleId: 'ab000000-0000-4000-8000-000000000002', grossCents: '1' };
    expect(
      lastConfirmedSale({ summary: sales({ recentSales: [newest, older] }), failed: false }),
    ).toMatchObject({ kind: 'sale', grossCents: '4500', recordedAt: newest.recordedAt });
    expect(lastConfirmedSale({ summary: sales({ recentSales: [] }), failed: false }).kind).toBe(
      'none',
    );
    expect(lastConfirmedSale({ summary: undefined, failed: true }).kind).toBe('unavailable');
    expect(
      lastConfirmedSale({ summary: sales({ status: 'UNAVAILABLE' }), failed: false }).kind,
    ).toBe('unavailable');
  });

  it('describes recency in plain words', () => {
    const now = Date.parse('2026-11-22T10:00:00.000Z');
    expect(relativeTime('2026-11-22T09:59:40.000Z', now)).toBe('Just now');
    expect(relativeTime('2026-11-22T09:15:00.000Z', now)).toBe('45 min ago');
    expect(relativeTime('2026-11-22T07:00:00.000Z', now)).toBe('3 h ago');
    expect(relativeTime('2026-11-20T10:00:00.000Z', now)).toBe('2 days ago');
    expect(relativeTime('not a time', now)).toBe('Time not recorded');
  });
});

describe('Cash control', () => {
  const homeCash = (overrides = {}) => ({
    status: 'AVAILABLE' as const,
    quality: 'GOOD' as const,
    basisState: 'ESTABLISHED' as const,
    expectedCents: '0',
    countState: 'NOT_SUBMITTED' as const,
    varianceCents: null,
    possibleUnsynced: false,
    ...overrides,
  });

  const noCount = {
    asOf: '2026-11-22T09:30:00.000Z',
    status: 'AVAILABLE' as const,
    quality: 'GOOD' as const,
    sessionId: S3,
    latestCount: null,
  };

  it('treats a known R0.00 basis as established, not unknown', () => {
    expect(
      cashControl({ home: homeCash(), summary: noCount, sessionId: S3, failed: false }),
    ).toMatchObject({ label: 'Basis established', tone: 'ok' });
  });

  it('never claims reconciliation without a count, and flags an unknown basis', () => {
    expect(
      cashControl({
        home: homeCash({ basisState: 'EXPECTED_UNKNOWN', expectedCents: null }),
        summary: undefined,
        sessionId: S3,
        failed: false,
      }),
    ).toMatchObject({ label: 'Opening cash unknown', tone: 'alert' });
    expect(
      cashControl({ home: homeCash(), summary: noCount, sessionId: S3, failed: false }).detail,
    ).toBe('No physical count yet');
    expect(
      cashControl({ home: homeCash(), summary: undefined, sessionId: S3, failed: false }).detail,
    ).toBe('Checking count…');
  });

  it('reports a real count difference from this session only', () => {
    const summary = {
      asOf: '2026-11-22T09:30:00.000Z',
      status: 'AVAILABLE' as const,
      quality: 'GOOD' as const,
      sessionId: S3,
      latestCount: {
        countId: '6c000000-0000-4000-8000-000000000001',
        attemptSeq: 1,
        countedCents: '49500',
        expectedCents: '54500',
        varianceCents: '-5000',
        recordedAt: '2026-11-22T08:40:00.000Z',
        review: { status: 'OPEN' as const, disposition: null },
      },
    };
    expect(cashControl({ home: homeCash(), summary, sessionId: S3, failed: false })).toMatchObject({
      label: 'Count difference',
      detail: 'R50.00 short',
      tone: 'alert',
    });
    // A count from another session is not this session's count: the count is then unknown.
    expect(cashControl({ home: homeCash(), summary, sessionId: S2, failed: false })).toMatchObject({
      label: 'Basis established',
      detail: 'Count status unavailable',
    });
    expect(differenceText('2500')).toBe('R25.00 over');
    expect(differenceText('0')).toBe('No difference');
  });

  it('treats a failed or missing count reader as unknown, never as "no count"', () => {
    expect(
      cashControl({
        home: homeCash(),
        summary: undefined,
        sessionId: S3,
        failed: false,
        summaryFailed: true,
      }),
    ).toMatchObject({
      label: 'Basis established',
      detail: 'Count status unavailable',
      tone: 'unknown',
    });
    // Home's own server variance still surfaces when the summary is missing.
    expect(
      cashControl({
        home: homeCash({ countState: 'SUBMITTED', varianceCents: '-5000' }),
        summary: undefined,
        sessionId: S3,
        failed: false,
        summaryFailed: true,
      }),
    ).toMatchObject({ label: 'Count difference', detail: 'R50.00 short', tone: 'alert' });
  });

  it('is unavailable rather than zero when the reader fails', () => {
    expect(
      cashControl({ home: undefined, summary: undefined, sessionId: null, failed: true }),
    ).toMatchObject({ label: 'Unavailable', tone: 'unknown' });
  });
});

describe('Sales context and net sales', () => {
  it('labels the headline session truthfully', () => {
    expect(salesContext(session('ACTIVE'))).toEqual({ label: 'Current session', live: true });
    expect(salesContext(session('CLOSED'))?.label).toBe('Last session (closed)');
    expect(salesContext(null)).toBeNull();
  });

  function report(sessionIds: string[]): OwnerSalesReportV1 {
    return {
      definitionVersion: 1,
      report: 'sales',
      period: {
        kind: 'DAY',
        from: '2026-11-20',
        toExclusive: '2026-11-21',
        status: 'IN_PROGRESS',
        sessionCount: sessionIds.length,
        sessions: sessionIds.map((sessionId) => ({
          sessionId,
          businessDate: '2026-11-20',
          state: 'ACTIVE' as const,
          openedAt: '2026-11-20T05:58:00.000Z',
          closedAt: null,
        })),
      },
      asOf: '2026-11-22T09:30:00.000Z',
      status: 'AVAILABLE',
      quality: 'GOOD',
      assumptions: [],
      metrics: { netCompletedSalesCents: '18500' } as OwnerSalesReportV1['metrics'],
      reconciliation: null,
    };
  }

  it('shows net sales only when the report covers exactly the headline session', () => {
    expect(comparableNetSales(report([S3]), S3)).toBe('18500');
    expect(comparableNetSales(report([S2, S3]), S3)).toBeNull();
    expect(comparableNetSales(report([S2]), S3)).toBeNull();
    expect(comparableNetSales(undefined, S3)).toBeNull();
  });
});

describe('Payment mix', () => {
  it('keeps credit separate from collected cash and draws exact shares', () => {
    const mix = paymentMix(sales())!;
    expect(mix.drawable).toBe(true);
    expect(mix.parts.map((part) => [part.key, part.cents, part.share])).toEqual([
      ['cash', '4500', 22.5],
      ['card', '12000', 60],
      ['credit', '3500', 17.5],
    ]);
    expect(mix.parts.find((part) => part.key === 'credit')?.label).toBe('Credit (owed)');
  });

  it('draws no bar when a refund reversed more than was taken in one method', () => {
    const mix = paymentMix(sales({ cashCents: '-500', cardCents: '1000', creditCents: '0' }))!;
    expect(mix.drawable).toBe(false);
    expect(mix.parts.every((part) => part.share === null)).toBe(true);
  });

  it('keeps a legacy unallocated amount visible and never invents totals', () => {
    const mix = paymentMix(sales({ unallocatedTenderCents: '700' }))!;
    expect(mix.parts.map((part) => part.key)).toContain('unallocated');
    expect(paymentMix(sales({ cashCents: null }))).toBeNull();
    expect(paymentMix(sales({ status: 'NO_CURRENT_BUSINESS_SESSION' }))).toBeNull();
  });
});

describe('Session chart', () => {
  const row = (sessionId: string, businessDate: string, cents: string, inProgress = false) => ({
    sessionId,
    state: inProgress ? ('ACTIVE' as const) : ('CLOSED' as const),
    businessDate,
    grossSalesCents: cents,
    transactionCount: 1,
    inProgress,
  });

  it('orders real sessions oldest first and marks the session in progress', () => {
    const { bars, maxCents } = sessionBars(
      sales({
        sessions: [
          row(S3, '2026-11-20', '20000', true),
          row(S1, '2026-11-18', '31500'),
          row(S2, '2026-11-19', '0'),
        ],
      }),
    );
    expect(bars.map((bar) => [bar.businessDate, bar.inProgress])).toEqual([
      ['2026-11-18', false],
      ['2026-11-19', false],
      ['2026-11-20', true],
    ]);
    expect(maxCents).toBe(31500n);
    expect(bars[0]!.heightPercent).toBe(100);
    expect(bars[1]!.heightPercent).toBe(0);
    expect(bars[2]!.heightPercent).toBeCloseTo(63.4, 1);
  });

  it('supports a single session and never pads missing ones', () => {
    const { bars } = sessionBars(sales({ sessions: [row(S3, '2026-11-20', '1000', true)] }));
    expect(bars).toHaveLength(1);
    expect(sessionBars(sales({ status: 'NO_TRADING_SESSIONS' })).bars).toEqual([]);
  });

  it('keeps a session that continues past midnight on its own business date', () => {
    const { bars } = sessionBars(
      sales({ sessions: [row(S3, '2026-11-20', '100', true), row(S2, '2026-11-21', '200')] }),
    );
    expect(bars.map((bar) => bar.sessionId)).toEqual([S3, S2]);
  });
});

describe('Stock health', () => {
  const stock = (missingThreshold: number): OwnerStockSummary => ({
    asOf: '2026-11-22T09:30:00.000Z',
    sourceAsOf: '2026-11-22T09:30:00.000Z',
    status: 'AVAILABLE',
    quality: 'GOOD',
    countState: 'NO_CLOSING_IN_PROGRESS',
    countSessionId: null,
    closingAttemptSeq: null,
    counts: {
      physical: 5,
      active: 5,
      inactive: 0,
      negative: 0,
      notInitialized: 0,
      sellable: 5,
      inStockWithThreshold: 5 - missingThreshold,
      outOfStock: 0,
      lowStock: 0,
      missingThreshold,
    },
    unresolvedDiscrepancyCount: 0,
    reconciliationRequiredCount: 1,
    receivingExceptionCount: 0,
    inTransitThousandths: '0',
    possibleUnsynced: false,
  });

  it('does not treat zero low stock as healthy when thresholds are missing', () => {
    expect(stockHealth(stock(3))!.lowStockComplete).toBe(false);
    expect(stockHealth(stock(0))!.lowStockComplete).toBe(true);
  });

  it('keeps reconciliation urgent and setup gaps secondary', () => {
    const health = stockHealth(stock(3))!;
    expect(health.secondary.find((item) => item.key === 'reconciliation')).toMatchObject({
      value: 1,
      urgent: true,
    });
    expect(health.secondary.find((item) => item.key === 'thresholds')).toMatchObject({
      value: 3,
      urgent: false,
    });
  });
});

describe('Setup tasks', () => {
  it('returns only what is still outstanding, required first by definition', () => {
    const tasks = outstandingSetupTasks({
      products: 4,
      missingPrices: 0,
      openingStock: 4,
      openingFloat: false,
      workers: 1,
    });
    expect(tasks).toEqual([
      expect.objectContaining({ key: 'opening-cash', required: true, to: '/owner/cash/movements' }),
    ]);
  });
});

describe('System health', () => {
  const device = (freshness: 'CURRENT' | 'STALE', pending: string | null, enrolled = true) => ({
    deviceId: `de000000-0000-4000-8000-00000000000${freshness === 'CURRENT' ? 1 : 2}`,
    observedAt: '2026-11-22T09:00:00.000Z',
    deviceLabel: null,
    appVersion: null,
    reportedPendingCount: pending,
    enrolled,
    freshness,
  });
  const summary = (devices: OwnerFreshnessSummary['devices']): OwnerFreshnessSummary => ({
    asOf: '2026-11-22T09:30:00.000Z',
    status: 'AVAILABLE',
    quality: 'GOOD',
    lastOperationAt: null,
    devices,
  });

  it('reports what tablets last said, and warns about silent ones and reported waiting work', () => {
    const health = systemHealth(summary([device('CURRENT', '2'), device('STALE', null)]))!;
    expect(health).toMatchObject({ enrolled: 2, reporting: 1, silent: 1, reportedWaiting: 2 });
    expect(health.tone).toBe('warn');
  });

  it('ignores devices that are not enrolled when counting', () => {
    const health = systemHealth(summary([device('CURRENT', '0'), device('STALE', null, false)]))!;
    expect(health.enrolled).toBe(1);
    expect(health.silent).toBe(0);
  });

  it('is neutral, never a green all-clear, when no tablet has reported', () => {
    expect(systemHealth(summary([]))!.tone).toBe('neutral');
  });
});
