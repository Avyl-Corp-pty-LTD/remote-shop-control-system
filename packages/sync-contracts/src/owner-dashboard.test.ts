import { describe, expect, it } from 'vitest';
import {
  attentionEnvelopeSchema,
  EFFECT_RISK,
  ownerSalesSummarySchema,
  ownerSessionWindowsSchema,
  ownerCashSummarySchema,
  ownerStockSummarySchema,
  ownerInventoryValuationV1Schema,
  ownerCreditSummarySchema,
  ownerHomeSummarySchema,
  ownerCashVarianceSubjectSchema,
  ownerCashVarianceReviewStateSchema,
  ownerCashVarianceReviewCommandResultSchema,
  ownerActivityPageSchema,
  ownerAttentionPageEnvelopeSchema,
  ownerAttentionPageSchema,
  REFUND_ATTENTION_CHILD_REASON_CODES,
  REFUND_ATTENTION_PARENT_REASON_CODES,
  REFUND_ATTENTION_REASON_CODES,
  attentionReasonCodeSchema,
  ownerHomeSummaryEnvelopeSchema,
  parseOwnerActivityItemsPage,
  parseOwnerAttentionItem,
  parseOwnerAttentionItemsPage,
  refundExecutionTasksSchema,
} from './owner-dashboard';

declare const process: { env: Record<string, string | undefined> };
const sprint1dSqlResult = process.env.RCSS_SPRINT1D_SQL_RESULT;

it.skipIf(!sprint1dSqlResult)(
  'accepts the exact report returned by the disposable database reader',
  () => {
    const databaseResult = JSON.parse(sprint1dSqlResult!) as unknown;
    expect(ownerInventoryValuationV1Schema.parse(databaseResult)).toEqual(databaseResult);
  },
);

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

  it('accepts only the explicit Sprint 13.3 resolution child and reference kinds', () => {
    const resolution = {
      ...validAttention,
      attentionId: 'operation:2b000000-0000-4000-8000-000000000009',
      type: 'C1',
      severity: 'CRITICAL',
      effectRisk: 'UNKNOWN_EFFECT',
      canonicalRef: { kind: 'operation', id: '2b000000-0000-4000-8000-000000000009' },
      childReasons: [
        {
          reasonCode: 'owner_acknowledged',
          canonicalRef: {
            kind: 'operation_resolution',
            id: '2b000000-0000-4000-8000-000000000010',
          },
          severity: 'WARNING',
        },
        {
          reasonCode: 'device_claim_registered',
          canonicalRef: {
            kind: 'local_recovery_claim',
            id: '2b000000-0000-4000-8000-000000000011',
          },
          severity: 'WARNING',
        },
      ],
    };
    expect(attentionEnvelopeSchema.parse(resolution)).toEqual(resolution);
    expect(() =>
      attentionEnvelopeSchema.parse({
        ...resolution,
        childReasons: [
          {
            reasonCode: 'owner_acknowledged',
            canonicalRef: {
              kind: 'sale_refund_attempt',
              id: '2b000000-0000-4000-8000-000000000010',
            },
            severity: 'WARNING',
          },
        ],
      }),
    ).toThrow();
  });

  it('accepts resolution and claim provenance in the bounded activity feed', () => {
    const activity = {
      asOf: '2026-10-15T10:00:00.000Z',
      status: 'AVAILABLE',
      limit: 100,
      hasMore: false,
      nextCursor: null,
      items: [
        {
          eventType: 'operation_resolution.verify',
          actorRole: 'owner',
          serverTime: '2026-10-15T09:00:00.000Z',
          canonicalRef: {
            kind: 'operation_resolution',
            id: '2b000000-0000-4000-8000-000000000010',
          },
          summaryCode: 'operation_resolution_recorded',
        },
        {
          eventType: 'local_recovery.claim_registered',
          actorRole: 'worker',
          serverTime: '2026-10-15T09:01:00.000Z',
          canonicalRef: {
            kind: 'local_recovery_claim',
            id: '2b000000-0000-4000-8000-000000000011',
          },
          summaryCode: 'local_recovery_claim_registered',
        },
      ],
    };
    expect(ownerActivityPageSchema.parse(activity)).toEqual(activity);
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
      openRefundLifecycleItems: 2,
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
      movementTotals: {
        cashSalesCents: '0',
        cashExpensesCents: '0',
        depositsCents: '0',
        repaymentsCents: '0',
        cashCorrectionsNetCents: '0',
        cashRefundsNetCents: '1200',
      },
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
      refundLifecycle: {
        unresolvedAttempts: 0,
        executedNotCompleted: 0,
        revokedAuthorizerUntouched: 0,
        nearExpiry: 0,
      },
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

describe('Sprint 13.4 Phase 0 F-1 refund contract alignment', () => {
  const authorizationId = '2d000000-0000-4000-8000-000000000001';
  const saleId = '2d000000-0000-4000-8000-000000000002';
  const attemptId = '2d000000-0000-4000-8000-000000000003';
  const sessionId = '2d000000-0000-4000-8000-000000000004';
  // Shape exactly as 13.2B owner_attention_page emits it (…070000…:2473-2497).
  const refundItem = (reasonCode: string, childReasons: unknown[] = []) => ({
    attentionId: `refund:${authorizationId}`,
    type: 'A1',
    severity: 'ACTION_REQUIRED',
    effectRisk: 'POSSIBLE_CASH_CUSTODY',
    status: 'OPEN',
    openedAt: '2026-10-22T08:00:00.123456+02:00',
    canonicalRef: { kind: 'refund_authorization', id: authorizationId, saleId },
    titleCode: 'A1',
    params: { amountCents: '4500', reasonCode },
    childReasons,
    actionRoute: 'refund',
    quality: 'NEEDS_ATTENTION',
    sourceLatestAt: '2026-10-22T08:05:00.000000+02:00',
  });
  const attemptChild = (outcome: 'unresolved' | 'executed') => ({
    reasonCode: `refund_attempt_${outcome}`,
    canonicalRef: { kind: 'refund_attempt', id: attemptId, sessionId },
    severity: 'ACTION_REQUIRED',
  });
  const page = (items: unknown[]) => ({
    asOf: '2026-10-22T08:06:00.000Z',
    status: 'AVAILABLE',
    items,
    count: items.length,
    totals: {
      openParents: items.length,
      critical: 0,
      actionRequired: items.length,
      warning: 0,
      informational: 0,
      actionable: items.length,
      categories: {
        cashIntegrity: 0,
        stockIntegrity: 0,
        unresolvedOperations: items.length,
        credit: 0,
        stockLevel: 0,
        freshness: 0,
      },
      effectRisk: {
        NO_EXTERNAL_EFFECT: 0,
        POSSIBLE_CASH_CUSTODY: items.length,
        POSSIBLE_EXTERNAL_PAYMENT: 0,
        POSSIBLE_PHYSICAL_GOODS: 0,
        POSSIBLE_COMBINED: 0,
        UNKNOWN_EFFECT: 0,
      },
    },
    hasMore: false,
    nextCursor: null,
  });

  it('accepts every emitted refund Attention item in the live strict page parser', () => {
    const items = [
      refundItem('refund_attempt_unresolved', [attemptChild('unresolved')]),
      refundItem('refund_financial_finalization_pending', [attemptChild('executed')]),
      refundItem('refund_authorizer_revoked'),
    ];
    for (const item of items) expect(attentionEnvelopeSchema.safeParse(item).success).toBe(true);
    // One refund item no longer makes the whole Attention page unavailable (F-1).
    const parsed = ownerAttentionPageSchema.parse(page([validAttention, ...items]));
    expect(parsed.items.map((item) => item.canonicalRef.kind)).toEqual([
      'cash_count',
      'refund_authorization',
      'refund_authorization',
      'refund_authorization',
    ]);
    expect(parsed.items[1]?.canonicalRef.saleId).toBe(saleId);
    expect(parsed.items[1]?.actionRoute).toBe('refund');
  });

  it('accepts the emitted refund reasons plus the attempt-outcome CHECK expansion, nothing else', () => {
    const refundCodes = attentionReasonCodeSchema.options.filter((code) =>
      code.startsWith('refund_'),
    );
    expect([...refundCodes].sort()).toEqual([...REFUND_ATTENTION_REASON_CODES].sort());
    expect([...REFUND_ATTENTION_REASON_CODES].sort()).toEqual(
      [
        ...new Set([
          ...REFUND_ATTENTION_PARENT_REASON_CODES,
          ...REFUND_ATTENTION_CHILD_REASON_CODES,
          'refund_attempt_not_executed',
        ]),
      ].sort(),
    );
    // The shared schema accepts the CHECK-domain value DRIFT-T2 discovers; an invented value is still refused.
    const withChild = (reasonCode: string) =>
      refundItem('refund_attempt_unresolved', [{ ...attemptChild('executed'), reasonCode }]);
    expect(
      attentionEnvelopeSchema.safeParse(withChild('refund_attempt_not_executed')).success,
    ).toBe(true);
    expect(attentionEnvelopeSchema.safeParse(withChild('refund_attempt_reversed')).success).toBe(
      false,
    );
  });

  it('keeps unknown values strict in the live parser and visible to the per-item boundary', () => {
    const unknownRoute = { ...refundItem('refund_authorizer_revoked'), actionRoute: 'refund_v2' };
    const unknownKind = {
      ...refundItem('refund_authorizer_revoked'),
      canonicalRef: { kind: 'refund_ledger', id: authorizationId },
    };
    const unknownField = { ...refundItem('refund_authorizer_revoked'), payoutConfirmed: true };
    for (const item of [unknownRoute, unknownKind, unknownField])
      expect(attentionEnvelopeSchema.safeParse(item).success).toBe(false);
    expect(ownerAttentionPageSchema.safeParse(page([unknownRoute])).success).toBe(false);
    const envelope = ownerAttentionPageEnvelopeSchema.parse(
      page([unknownRoute, refundItem('refund_authorizer_revoked')]),
    );
    expect(envelope.items).toHaveLength(2);
    expect(envelope.totals.openParents).toBe(2);
    expect(
      ownerAttentionPageEnvelopeSchema.safeParse({ ...page([]), totals: { openParents: 0 } })
        .success,
    ).toBe(false);
  });

  it('accepts refund Activity events with the refund_authorization reference', () => {
    const activity = {
      asOf: '2026-10-22T08:06:00.000Z',
      status: 'AVAILABLE',
      items: [
        ['sale.refund.authorized', 'owner', 'refund_state_changed'],
        ['sale.refund.attempt_started', 'worker', 'refund_attempt_started'],
        ['sale.refund.attempt_reported', 'worker', 'refund_attempt_uncertain'],
      ].map(([eventType, actorRole, summaryCode]) => ({
        eventType,
        actorRole,
        serverTime: '2026-10-22T08:00:00.000Z',
        canonicalRef: { kind: 'refund_authorization', id: authorizationId },
        summaryCode,
      })),
      limit: 50,
      hasMore: false,
      nextCursor: null,
    };
    expect(ownerActivityPageSchema.parse(activity).items).toHaveLength(3);
    expect(
      ownerActivityPageSchema.safeParse({
        ...activity,
        items: [{ ...activity.items[0], canonicalRef: { kind: 'refund_attempt', id: attemptId } }],
      }).success,
    ).toBe(false);
  });

  it('accepts custody handover Activity with exact amount and actor provenance', () => {
    const activity = {
      asOf: '2026-10-22T08:06:00.000Z',
      status: 'AVAILABLE',
      items: [
        {
          eventType: 'cash.custody_handed_over',
          actorRole: 'worker',
          serverTime: '2026-10-22T08:00:00.000Z',
          canonicalRef: { kind: 'deposit', id: authorizationId },
          summaryCode: 'cash_custody_handed_over',
          amountCents: '25000',
          actorUserId: '2e000000-0000-4000-8000-000000000002',
        },
      ],
      limit: 50,
      hasMore: false,
      nextCursor: null,
    };
    expect(ownerActivityPageSchema.parse(activity).items[0]).toMatchObject({
      eventType: 'cash.custody_handed_over',
      amountCents: '25000',
      actorUserId: '2e000000-0000-4000-8000-000000000002',
    });
  });
});

describe('DRIFT-T3 fail-visible item parsing and refund readers (design §12.1)', () => {
  const authorizationId = '2e000000-0000-4000-8000-000000000001';
  const refund = {
    attentionId: `refund:${authorizationId}`,
    type: 'A1',
    severity: 'ACTION_REQUIRED',
    effectRisk: 'POSSIBLE_COMBINED',
    status: 'OPEN',
    openedAt: '2026-10-22T08:00:00.000Z',
    canonicalRef: {
      kind: 'refund_authorization',
      id: authorizationId,
      saleId: '2e000000-0000-4000-8000-000000000002',
    },
    titleCode: 'A1',
    params: { amountCents: '100', reasonCode: 'refund_authorizer_revoked' },
    childReasons: [],
    actionRoute: 'refund',
    quality: 'NEEDS_ATTENTION',
    sourceLatestAt: null,
  };
  const page = (items: unknown[]) => ({
    asOf: '2026-10-22T08:06:00.000Z',
    status: 'AVAILABLE',
    items,
    count: items.length,
    totals: {
      openParents: 5,
      critical: 0,
      actionRequired: 5,
      warning: 0,
      informational: 0,
      actionable: 5,
      categories: {
        cashIntegrity: 0,
        stockIntegrity: 0,
        unresolvedOperations: 5,
        credit: 0,
        stockLevel: 0,
        freshness: 0,
      },
      effectRisk: {
        NO_EXTERNAL_EFFECT: 0,
        POSSIBLE_CASH_CUSTODY: 0,
        POSSIBLE_EXTERNAL_PAYMENT: 0,
        POSSIBLE_PHYSICAL_GOODS: 0,
        POSSIBLE_COMBINED: 5,
        UNKNOWN_EFFECT: 0,
      },
    },
    hasMore: true,
    nextCursor: null,
  });

  it('keeps representative refund items strict and routes unknown values to visible fallbacks', () => {
    expect(parseOwnerAttentionItem(refund)).toMatchObject({
      kind: 'envelope',
      attentionId: refund.attentionId,
    });
    expect(parseOwnerAttentionItem({ ...refund, actionRoute: 'refund_v2' })).toEqual({
      kind: 'unrecognised',
      attentionId: refund.attentionId,
      severity: 'ACTION_REQUIRED',
      openedAt: refund.openedAt,
    });
    expect(parseOwnerAttentionItem({ ...refund, attentionId: 'Not An Id' })).toEqual({
      kind: 'placeholder',
      attentionId: null,
      severity: 'UNKNOWN',
      openedAt: null,
    });
    expect(parseOwnerAttentionItem(null).kind).toBe('placeholder');
  });

  it('never drops an item and never recomputes totals from parsed items', () => {
    const parsed = parseOwnerAttentionItemsPage(
      page([
        refund,
        { ...refund, attentionId: 'refund:future', actionRoute: 'other' },
        42,
        validAttention,
      ]),
    );
    expect(parsed.items.map((item) => item.kind)).toEqual([
      'envelope',
      'unrecognised',
      'placeholder',
      'envelope',
    ]);
    expect(parsed.totals.openParents).toBe(5);
    expect(parsed.hasMore).toBe(true);
    // Page metadata and totals stay strict.
    expect(() =>
      parseOwnerAttentionItemsPage({ ...page([refund]), totals: { openParents: 1 } }),
    ).toThrow();
    expect(() => parseOwnerAttentionItemsPage({ ...page([refund]), surprise: 1 })).toThrow();
  });

  it('keeps unrecognised Activity events with their role and time when those parse', () => {
    const parsed = parseOwnerActivityItemsPage({
      asOf: '2026-10-22T08:06:00.000Z',
      status: 'AVAILABLE',
      items: [
        { eventType: 'future.thing', actorRole: 'worker', serverTime: '2026-10-22T08:00:00.000Z' },
        { eventType: 1, actorRole: 'robot', serverTime: 'yesterday' },
      ],
      limit: 50,
      hasMore: false,
      nextCursor: null,
    });
    expect(parsed.items).toEqual([
      { kind: 'unrecognised', actorRole: 'worker', serverTime: '2026-10-22T08:00:00.000Z' },
      { kind: 'unrecognised', actorRole: null, serverTime: null },
    ]);
  });

  it('parses Home with refundLifecycle isolated for the tile', () => {
    const home = {
      asOf: '2026-10-22T08:06:00.000Z',
      quality: 'GOOD',
      currentSession: { status: 'NO_TRADING_SESSIONS', session: null },
      sales: {
        status: 'NO_TRADING_SESSIONS',
        quality: 'GOOD',
        grossSalesCents: null,
        transactionCount: null,
      },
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
        status: 'UNAVAILABLE',
        quality: 'UNKNOWN',
        counts: null,
        countState: null,
        possibleUnsynced: null,
      },
      credit: {
        status: 'UNAVAILABLE',
        quality: 'UNKNOWN',
        outstandingCents: null,
        overdueCents: null,
        bannedCustomers: null,
      },
      attention: { status: 'UNAVAILABLE', actionableCount: null, hasMore: null },
      refundLifecycle: { unresolvedAttempts: 'drifted' },
      freshness: { status: 'UNAVAILABLE', quality: 'UNKNOWN', devices: [] },
    };
    expect(ownerHomeSummarySchema.safeParse(home).success).toBe(false);
    expect(ownerHomeSummaryEnvelopeSchema.parse(home).refundLifecycle).toEqual({
      unresolvedAttempts: 'drifted',
    });
    expect(
      ownerHomeSummaryEnvelopeSchema.safeParse({
        ...home,
        cash: { ...home.cash, expectedCents: '1' },
      }).success,
    ).toBe(false);
  });

  it('parses refund execution tasks strictly and drops the authoriser identity', () => {
    const task = {
      authorizationId,
      saleId: '2e000000-0000-4000-8000-000000000002',
      state: 'authorized',
      authorizedAt: '2026-10-22T07:00:00.000Z',
      expiresAt: '2026-10-23T07:00:00.000Z',
      authorizedBy: '2e000000-0000-4000-8000-000000000003',
      authorizedRole: 'owner',
      amountCents: '500',
      method: 'card',
      amountToExecuteCents: '500',
      action: 'start',
      attemptId: null,
      attemptOutcome: null,
      executionSessionId: null,
      cardLegExecuted: false,
    };
    const value = { status: 'AVAILABLE', asOf: '2026-10-22T08:00:00.000Z', tasks: [task] };
    const parsed = refundExecutionTasksSchema.parse(value);
    expect(parsed.tasks[0]).not.toHaveProperty('authorizedBy');
    expect(
      refundExecutionTasksSchema.safeParse({
        ...value,
        tasks: [{ ...task, authorizedRole: 'worker' }],
      }).success,
    ).toBe(true);
    expect(
      refundExecutionTasksSchema.safeParse({ ...value, tasks: [{ ...task, surprise: 1 }] }).success,
    ).toBe(false);
    expect(
      refundExecutionTasksSchema.safeParse({ ...value, tasks: [{ ...task, method: 'eft' }] })
        .success,
    ).toBe(false);
    expect(
      refundExecutionTasksSchema.safeParse({ ...value, tasks: [{ ...task, action: 'report' }] })
        .success,
    ).toBe(false);
    expect(
      refundExecutionTasksSchema.safeParse({ ...value, tasks: [{ ...task, state: 'completed' }] })
        .success,
    ).toBe(false);
  });
  it('strictly validates the Owner inventory valuation contract with exact decimal strings', () => {
    const valuation = {
      asOf: '2026-10-30T12:00:00+02:00',
      definitionVersion: 1,
      report: 'inventory_valuation',
      costingActivated: true,
      calculationContractVersion: 'luna.wac.bounded.v1',
      costValuationState: 'PARTIAL',
      knownCostValueCents: '9007199254740993',
      costCoverage: {
        completeProducts: 1,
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
      retailValuationState: 'COMPLETE',
      retailValueCents: '500',
      retailExclusions: {
        totalExcludedProducts: 0,
        negativeStockProducts: 0,
        inactiveProducts: 0,
        notForSaleProducts: 0,
        unsupportedPricingProducts: 0,
        missingPriceProducts: 0,
      },
      retailProducts: [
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
      integrity: {
        cost: 'PASS',
        retail: 'PASS',
        unpostedMovements: 0,
        supportedCostContract: true,
      },
      rounding: {
        method: 'HALF_EVEN',
        costExactMinusRoundedSubminor: '250000',
        retailExactMinusRoundedMilliCents: '0',
      },
    } as const;
    expect(ownerInventoryValuationV1Schema.parse(valuation)).toEqual(valuation);
    expect(() =>
      ownerInventoryValuationV1Schema.parse({
        ...valuation,
        knownCostValueCents: Number('9007199254740993'),
      }),
    ).toThrow();
    expect(() =>
      ownerInventoryValuationV1Schema.parse({ ...valuation, extraFinancialField: '1' }),
    ).toThrow();
    expect(() =>
      ownerInventoryValuationV1Schema.parse({
        ...valuation,
        costProducts: [{ ...valuation.costProducts[0], retailValueCents: 1 }],
      }),
    ).toThrow();
    expect(() =>
      ownerInventoryValuationV1Schema.parse({
        ...valuation,
        retailExclusions: { ...valuation.retailExclusions, totalExcludedProducts: 1 },
      }),
    ).toThrow();
    expect(() =>
      ownerInventoryValuationV1Schema.parse({
        ...valuation,
        costProducts: [{ ...valuation.costProducts[0], stockQuantity: '2.' }],
      }),
    ).toThrow();
  });
});
