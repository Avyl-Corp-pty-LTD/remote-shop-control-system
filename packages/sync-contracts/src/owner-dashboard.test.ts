import { describe, expect, it } from 'vitest';
import {
  attentionEnvelopeSchema,
  EFFECT_RISK,
  ownerSalesSummarySchema,
  ownerSessionWindowsSchema,
  ownerCashSummarySchema,
  ownerStockSummarySchema,
  ownerCreditSummarySchema,
  ownerHomeSummarySchema,
  ownerCashVarianceSubjectSchema,
  ownerCashVarianceReviewStateSchema,
  ownerCashVarianceReviewCommandResultSchema,
} from './owner-dashboard';

const validAttention = {
  attentionId: 'cash_variance:2b000000-0000-4000-8000-000000000001',
  type: 'A4',
  severity: 'ACTION_REQUIRED',
  effectRisk: null,
  status: 'OPEN',
  openedAt: '2026-10-15T10:00:00.000Z',
  canonicalRef: {
    kind: 'cash_count',
    id: '2b000000-0000-4000-8000-000000000001',
    sessionId: '2c000000-0000-4000-8000-000000000001',
    attemptSeq: 1,
  },
  titleCode: 'A4',
  params: { amountCents: '-5000' },
  childReasons: [
    {
      reasonCode: 'cash_variance_unreviewed',
      canonicalRef: { kind: 'cash_count', id: '2b000000-0000-4000-8000-000000000001' },
      severity: 'ACTION_REQUIRED',
    },
  ],
  actionRoute: 'cash',
  quality: 'GOOD',
  sourceLatestAt: '2026-10-15T10:00:00.000Z',
} as const;

describe('Sprint 12 attention contract', () => {
  it('keeps the frozen effect-risk vocabulary exact', () => {
    expect(EFFECT_RISK).toEqual([
      'NO_EXTERNAL_EFFECT',
      'POSSIBLE_CASH_CUSTODY',
      'POSSIBLE_EXTERNAL_PAYMENT',
      'POSSIBLE_PHYSICAL_GOODS',
      'POSSIBLE_COMBINED',
      'UNKNOWN_EFFECT',
    ]);
  });

  it('accepts the bounded typed envelope', () => {
    expect(attentionEnvelopeSchema.parse(validAttention)).toEqual(validAttention);
  });

  it('rejects arbitrary payloads, too many child reasons and identity-like text', () => {
    expect(() =>
      attentionEnvelopeSchema.parse({ ...validAttention, rawOperation: { payload: {} } }),
    ).toThrow();
    const childReason = {
      reasonCode: 'low_stock',
      canonicalRef: validAttention.canonicalRef,
      severity: 'WARNING',
    } as const;
    expect(() =>
      attentionEnvelopeSchema.parse({
        ...validAttention,
        childReasons: Array.from({ length: 10 }, () => childReason),
      }),
    ).not.toThrow();
    expect(() =>
      attentionEnvelopeSchema.parse({
        ...validAttention,
        childReasons: Array.from({ length: 11 }, () => childReason),
      }),
    ).toThrow();
    expect(() =>
      attentionEnvelopeSchema.parse({
        ...validAttention,
        params: { customerName: '8001015009087' },
      }),
    ).toThrow();
    expect(() => attentionEnvelopeSchema.parse({ ...validAttention, status: 'CLOSED' })).toThrow();
  });

  it('keeps typed parameters closed and text free of control and format characters', () => {
    expect(() =>
      attentionEnvelopeSchema.parse({
        ...validAttention,
        params: { customerName: 'Nomsa', rawPayload: { operation: {} } },
      }),
    ).toThrow();
    expect(() =>
      attentionEnvelopeSchema.parse({
        ...validAttention,
        params: { productName: 'Paraffin\u0007' },
      }),
    ).toThrow();
    for (const character of ['\u202e', '\u200b'])
      expect(() =>
        attentionEnvelopeSchema.parse({
          ...validAttention,
          params: { productName: `safe${character} text` },
        }),
      ).toThrow();
    expect(() =>
      attentionEnvelopeSchema.parse({ ...validAttention, attentionId: 'Cash Variance 1' }),
    ).toThrow();
  });
});

describe('Sprint 12 owner read contracts', () => {
  it('keeps historical cash subject evidence allow-listed and money exact', () => {
    const subject = {
      asOf: '2026-10-15T10:00:00.000Z',
      countId: '2b000000-0000-4000-8000-000000000001',
      sessionId: '2c000000-0000-4000-8000-000000000001',
      closingAttemptSeq: 3,
      businessDate: '2026-10-15',
      sessionOrdinal: 8,
      recordedAt: '2026-10-15T09:00:00.000Z',
      countedCents: '123456789012345678901',
      expectedCents: '123456789012345678900',
      varianceCents: '1',
      effective: true,
      reviewable: true,
      ineligibleReason: null,
      attemptStatus: 'ABORTED_ATTEMPT',
    } as const;
    expect(ownerCashVarianceSubjectSchema.parse(subject)).toEqual(subject);
    expect(() =>
      ownerCashVarianceSubjectSchema.parse({
        ...subject,
        actor_user_id: '00000000-0000-0000-0000-000000000001',
      }),
    ).toThrow();
    expect(() => ownerCashVarianceSubjectSchema.parse({ ...subject, countedCents: 1 })).toThrow();
  });

  it('strips actor identity from review state and validates command results', () => {
    const state = ownerCashVarianceReviewStateSchema.parse({
      revision: 2,
      disposition: 'REVIEWED',
      status: 'CLOSED',
      actor_user_id: '00000000-0000-0000-0000-000000000001',
      recorded_at: '2026-10-15T10:00:00.000Z',
      supersedes_revision: 1,
    });
    expect(state).not.toHaveProperty('actor_user_id');
    expect(state).not.toHaveProperty('actorUserId');
    expect(state.revision).toBe(2);
    expect(
      ownerCashVarianceReviewCommandResultSchema.parse({
        outcome: 'ACCEPTED',
        code: 'accepted',
        revision: 3,
        current: state,
      }).outcome,
    ).toBe('ACCEPTED');
    expect(() =>
      ownerCashVarianceReviewCommandResultSchema.parse({
        outcome: 'ACCEPTED',
        code: 'accepted',
        revision: 3,
        actor_user_id: 'x',
      }),
    ).toThrow();
  });

  it('keeps no-session Today distinct from a canonical zero sales result', () => {
    const noSession = {
      asOf: '2026-10-15T10:00:00.000Z',
      status: 'NO_CURRENT_BUSINESS_SESSION',
      currentSession: null,
      windows: { TODAY: null, '7_TRADING_SESSIONS': null, '30_TRADING_SESSIONS': null },
      sessionCount: 0,
    } as const;
    expect(ownerSessionWindowsSchema.parse(noSession)).toEqual(noSession);
    const sales = {
      asOf: noSession.asOf,
      status: 'NO_CURRENT_BUSINESS_SESSION',
      quality: 'UNKNOWN',
      window: 'TODAY',
      grossSalesCents: null,
      transactionCount: null,
      cashCents: null,
      cardCents: null,
      creditCents: null,
      unallocatedTenderCents: null,
      averageBasketNumeratorCents: null,
      averageBasketDenominator: null,
      sessions: [],
      topProductsByQuantity: [],
      topProductsByRevenue: [],
      recentSales: [],
    } as const;
    expect(ownerSalesSummarySchema.parse(sales)).toEqual(sales);
  });

  it('rejects numeric money, extra fields and windows beyond the canonical maximum', () => {
    const base = {
      asOf: '2026-10-15T10:00:00.000Z',
      status: 'AVAILABLE',
      quality: 'GOOD',
      window: '7_TRADING_SESSIONS',
      grossSalesCents: '9007199254740993',
      transactionCount: 1,
      cashCents: '9007199254740993',
      cardCents: '0',
      creditCents: '0',
      unallocatedTenderCents: '0',
      averageBasketNumeratorCents: '9007199254740993',
      averageBasketDenominator: 1,
      sessions: [],
      topProductsByQuantity: [],
      topProductsByRevenue: [],
      recentSales: [],
    } as const;
    expect(ownerSalesSummarySchema.parse(base)).toEqual(base);
    expect(() => ownerSalesSummarySchema.parse({ ...base, profitCents: '0' })).toThrow();
    expect(() =>
      ownerSalesSummarySchema.parse({ ...base, cashCents: Number.MAX_SAFE_INTEGER + 1 }),
    ).toThrow();
    const many = Array.from({ length: 31 }, (_, i) => ({
      sessionId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      state: 'CLOSED',
      businessDate: '2026-10-15',
      grossSalesCents: '0',
      transactionCount: 0,
      inProgress: false,
    }));
    expect(() => ownerSalesSummarySchema.parse({ ...base, sessions: many })).toThrow();
  });
});

describe('strict dashboard module contracts', () => {
  const asOf = '2026-10-15T10:00:00.000Z';
  it('preserves Cash unknowns, exact cents, review state, and deposit variance', () => {
    const cash = {
      asOf,
      status: 'AVAILABLE',
      quality: 'UNKNOWN',
      sessionId: '2c000000-0000-4000-8000-000000000001',
      basisState: 'EXPECTED_UNKNOWN',
      expectedCents: null,
      countState: 'SUBMITTED',
      latestCount: {
        countId: '2b000000-0000-4000-8000-000000000001',
        attemptSeq: 1,
        countedCents: '9007199254740993',
        expectedCents: null,
        varianceCents: null,
        recordedAt: asOf,
        review: { status: 'CLOSED', disposition: 'REVIEWED' },
      },
      deposits: [
        {
          depositId: '2d000000-0000-4000-8000-000000000001',
          recordedAt: asOf,
          bankedOn: '2026-10-15',
          expectedCents: '9007199254740993',
          actualCents: '9007199254740992',
          varianceCents: '-1',
        },
      ],
    } as const;
    expect(ownerCashSummarySchema.parse(cash)).toEqual(cash);
    expect(() => ownerCashSummarySchema.parse({ ...cash, expectedCents: 0 })).toThrow();
    expect(() => ownerCashSummarySchema.parse({ ...cash, rawLedger: [] })).toThrow();
  });

  it('keeps Stock summary fixed-size and quantities signed exact text', () => {
    const stock = {
      asOf,
      sourceAsOf: asOf,
      status: 'AVAILABLE',
      quality: 'NEEDS_ATTENTION',
      countState: 'RECONCILIATION_REQUIRED',
      countSessionId: null,
      closingAttemptSeq: null,
      counts: {
        physical: 250,
        active: 245,
        inactive: 5,
        negative: 1,
        outOfStock: 2,
        lowStock: 3,
        missingThreshold: 4,
        notInitialized: 2,
        sellable: 200,
        inStockWithThreshold: 100,
      },
      unresolvedDiscrepancyCount: 7,
      reconciliationRequiredCount: 1,
      receivingExceptionCount: 2,
      inTransitThousandths: '12005',
      possibleUnsynced: false,
    } as const;
    expect(ownerStockSummarySchema.parse(stock)).toEqual(stock);
    expect(() =>
      ownerStockSummarySchema.parse({
        ...stock,
        products: Array.from({ length: 250 }, () => ({})),
      }),
    ).toThrow();
    expect(() =>
      ownerStockSummarySchema.parse({ ...stock, inTransitThousandths: 12.005 }),
    ).toThrow();
    const unavailable = {
      asOf,
      sourceAsOf: null,
      status: 'UNAVAILABLE',
      quality: 'UNKNOWN',
      countState: null,
      countSessionId: null,
      closingAttemptSeq: null,
      counts: null,
      unresolvedDiscrepancyCount: null,
      reconciliationRequiredCount: null,
      receivingExceptionCount: null,
      inTransitThousandths: null,
      possibleUnsynced: null,
    } as const;
    expect(ownerStockSummarySchema.parse(unavailable)).toEqual(unavailable);
    expect(() =>
      ownerStockSummarySchema.parse({ ...unavailable, counts: { ...stock.counts } }),
    ).toThrow();
  });

  it('keeps Credit exact, bounded, and free of sensitive identity fields', () => {
    const credit = {
      asOf,
      asOfDate: '2026-10-15',
      status: 'AVAILABLE',
      quality: 'GOOD',
      outstandingCents: '9007199254740993',
      customerCount: 1,
      overdueCents: '0',
      overdueCustomers: 0,
      bannedCustomers: 0,
      repaymentsCurrentSessionCents: null,
      customersWithHeadroom: 1,
      recentCreditSales: [],
      customers: [
        {
          customerRef: '012345abcdef',
          name: 'Ada',
          surname: 'Example',
          outstandingCents: '9007199254740993',
          overdueCents: '0',
          oldestOpenDueOn: null,
          banActive: false,
          banUntilExclusive: null,
          availableHeadroomCents: '100',
          eligibilityReason: 'eligible',
        },
      ],
    } as const;
    expect(ownerCreditSummarySchema.parse(credit)).toEqual(credit);
    expect(() =>
      ownerCreditSummarySchema.parse({
        ...credit,
        customers: [{ ...credit.customers[0], phone: '0821234567' }],
      }),
    ).toThrow();
    expect(() =>
      ownerCreditSummarySchema.parse({
        ...credit,
        customers: Array.from({ length: 51 }, () => credit.customers[0]),
      }),
    ).toThrow();
    expect(() => ownerCreditSummarySchema.parse({ ...credit, outstandingCents: 5 })).toThrow();
    const unavailable = {
      asOf,
      asOfDate: null,
      status: 'UNAVAILABLE',
      quality: 'UNKNOWN',
      outstandingCents: null,
      customerCount: null,
      overdueCents: null,
      overdueCustomers: null,
      bannedCustomers: null,
      repaymentsCurrentSessionCents: null,
      customersWithHeadroom: null,
      recentCreditSales: null,
      customers: null,
    } as const;
    expect(ownerCreditSummarySchema.parse(unavailable)).toEqual(unavailable);
    expect(() =>
      ownerCreditSummarySchema.parse({ ...unavailable, outstandingCents: '0' }),
    ).toThrow();
  });

  it('keeps Home to headline facts and preserves constituent failures as unavailable', () => {
    const home = {
      asOf,
      quality: 'INCOMPLETE',
      currentSession: {
        status: 'AVAILABLE',
        session: {
          sessionId: '2c000000-0000-4000-8000-000000000001',
          state: 'ACTIVE',
          businessDate: '2026-10-15',
          inProgress: true,
        },
      },
      sales: { status: 'AVAILABLE', quality: 'GOOD', grossSalesCents: '0', transactionCount: 0 },
      cash: {
        status: 'UNAVAILABLE',
        quality: 'UNKNOWN',
        basisState: null,
        expectedCents: null,
        countState: null,
        varianceCents: null,
        possibleUnsynced: null,
      },
      stock: {
        status: 'AVAILABLE',
        quality: 'GOOD',
        counts: {
          physical: 0,
          active: 0,
          inactive: 0,
          negative: 0,
          outOfStock: 0,
          lowStock: 0,
          missingThreshold: 0,
          notInitialized: 0,
          sellable: 0,
          inStockWithThreshold: 0,
        },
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
      attention: { status: 'UNAVAILABLE', actionableCount: null, hasMore: null },
      freshness: { status: 'AVAILABLE', quality: 'UNKNOWN', devices: [] },
    } as const;
    expect(ownerHomeSummarySchema.parse(home)).toEqual(home);
    expect(() =>
      ownerHomeSummarySchema.parse({ ...home, sales: { ...home.sales, customerRows: [] } }),
    ).toThrow();
    expect(() =>
      ownerHomeSummarySchema.parse({ ...home, attention: { ...home.attention, count: 0 } }),
    ).toThrow();
  });
});
