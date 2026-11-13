import { describe, expect, it } from 'vitest';
import {
  ownerActivityFeedV2Schema,
  ownerAttentionQualityTotalsV1Schema,
  ownerCashReportV1Schema,
  ownerCreditReportV1Schema,
  ownerProcurementReportV1Schema,
  ownerSalesReportV1Schema,
  ownerStockReportV1Schema,
  ownerRefundSettlementReportV1Schema,
  ownerSaleDetailV2Schema,
  ownerProfitabilityReportV1Schema,
} from './owner-reports';

const report = {
  definitionVersion: 1,
  report: 'sales',
  period: {
    kind: 'WEEK',
    from: '2026-10-19',
    toExclusive: '2026-10-26',
    status: 'CLOSED',
    sessionCount: 0,
    sessions: [],
  },
  asOf: '2026-10-23T12:00:00Z',
  status: 'NO_SESSIONS_IN_PERIOD',
  quality: 'UNKNOWN',
  assumptions: ['SESSION_OPENING_BUSINESS_DATE'],
  metrics: null,
  reconciliation: null,
};

describe('Owner sales report v1 contract', () => {
  it('accepts an explicit no-session state without inventing zero totals', () => {
    expect(ownerSalesReportV1Schema.parse(report).metrics).toBeNull();
  });

  it('rejects unversioned or unapproved fields instead of silently coercing them', () => {
    expect(() => ownerSalesReportV1Schema.parse({ ...report, profitCents: '0' })).toThrow();
  });

  it('accepts a canonical available report with exact integer cents', () => {
    expect(
      ownerSalesReportV1Schema.parse({
        ...report,
        status: 'AVAILABLE',
        quality: 'GOOD',
        metrics: {
          originalGrossCents: '1200',
          signedCorrectionEffectsCents: '0',
          completedRefundPrincipalCents: '0',
          netCompletedSalesCents: '1200',
          originalSaleTransactions: 1,
          refundedTransactions: 0,
          netBasketNumeratorCents: '1200',
          netBasketDenominator: 1,
          cashTenderEffectCents: '1200',
          cardTenderEffectCents: '0',
          creditTenderEffectCents: '0',
          legacyUnallocatedCents: '0',
          productsByQuantity: [],
          productsByValue: [],
          productsTruncated: false,
          possibleEffects: { count: 0, byCategoryRisk: [], operations: [], truncated: false },
        },
        reconciliation: {
          R1: 'PASS',
          R7: 'PASS',
          lineOriginalGrossCents: '1200',
          lineCorrectionEffectsCents: '0',
          originalTenderCents: '1200',
          signedAmendmentTenderEffectsCents: '0',
          legacyRemainderCents: '0',
          R7CompletedRefundPrincipalCents: '0',
          R7PayoutEvidenceCents: '0',
          R7CreditReductionCents: '0',
        },
      }).metrics?.netCompletedSalesCents,
    ).toBe('1200');
  });

  it('requires Activity v2 source identity, tenant, server ordering, and effect meaning', () => {
    const page = {
      definitionVersion: 2,
      asOf: '2026-10-23T12:00:00Z',
      status: 'AVAILABLE',
      quality: 'COMPLETE',
      eventClassFilter: 'ALL',
      sessionFilter: null,
      from: null,
      toExclusive: null,
      items: [
        {
          definitionVersion: 2,
          shopId: '10000000-0000-4000-8000-000000000001',
          eventId: 'sale:20000000-0000-4000-8000-000000000001',
          eventClass: 'BUSINESS_EVENT',
          sourceClass: 'sale',
          eventType: 'sale.recorded',
          summaryCode: 'sale_recorded',
          serverTime: '2026-10-23T11:00:00Z',
          recordedAt: '2026-10-23T11:00:00Z',
          eventSessionId: '30000000-0000-4000-8000-000000000001',
          sessionId: '30000000-0000-4000-8000-000000000001',
          operationId: '40000000-0000-4000-8000-000000000001',
          clientCreatedAt: '2026-10-23T10:59:00Z',
          actorRole: 'worker',
          actorRef: '50000000-0000-4000-8000-000000000001',
          effectStatus: 'BUSINESS_EFFECT_RECORDED',
          amountCents: null,
          actorUserId: null,
          source: { table: 'sales', id: '20000000-0000-4000-8000-000000000001' },
          sourceId: '20000000-0000-4000-8000-000000000001',
          canonicalRef: { kind: 'sale', id: '20000000-0000-4000-8000-000000000001' },
          detailRoute: '/owner/sales',
        },
      ],
      count: 1,
      hasMore: false,
      nextCursor: null,
    };
    expect(ownerActivityFeedV2Schema.parse(page).items[0]?.effectStatus).toBe(
      'BUSINESS_EFFECT_RECORDED',
    );
    const custody = ownerActivityFeedV2Schema.parse({
      ...page,
      items: [
        {
          ...page.items[0],
          eventId: 'deposit:20000000-0000-4000-8000-000000000002',
          eventType: 'cash.custody_handed_over',
          summaryCode: 'cash_custody_handed_over',
          sourceClass: 'cash',
          source: { table: 'bank_deposits', id: '20000000-0000-4000-8000-000000000002' },
          sourceId: '20000000-0000-4000-8000-000000000002',
          canonicalRef: { kind: 'deposit', id: '20000000-0000-4000-8000-000000000002' },
          amountCents: '12500',
          actorUserId: '60000000-0000-4000-8000-000000000001',
        },
      ],
    });
    expect(custody.items[0]).toMatchObject({
      eventType: 'cash.custody_handed_over',
      amountCents: '12500',
      actorUserId: '60000000-0000-4000-8000-000000000001',
    });
    expect(() =>
      ownerActivityFeedV2Schema.parse({
        ...page,
        items: [{ ...page.items[0], effectStatus: 'BUSINESS_EFFECT_FINALISED' }],
      }),
    ).toThrow();

    // Customer credit-access decisions link to the Customers page (owner_customer_credit_control).
    const decision = {
      ...page.items[0],
      eventId: 'credit_access:30000000-0000-4000-8000-000000000001:2',
      eventClass: 'OWNER_DECISION',
      sourceClass: 'customer',
      eventType: 'customer.credit_limit_changed',
      summaryCode: 'customer_credit_limit_changed',
      effectStatus: 'CUSTOMER_CREDIT_POLICY_RECORDED',
      source: {
        table: 'customer_credit_access_decisions',
        id: '30000000-0000-4000-8000-000000000001:2',
      },
      sourceId: '30000000-0000-4000-8000-000000000001:2',
      canonicalRef: { kind: 'customer', id: '30000000-0000-4000-8000-000000000001' },
      detailRoute: '/owner/customers',
    };
    expect(
      ownerActivityFeedV2Schema.parse({ ...page, items: [decision] }).items[0]?.detailRoute,
    ).toBe('/owner/customers');
    expect(() =>
      ownerActivityFeedV2Schema.parse({
        ...page,
        items: [{ ...decision, detailRoute: '/owner/somewhere-else' }],
      }),
    ).toThrow();
  });
});

describe('Owner profitability report v1 contract', () => {
  const base = {
    definitionVersion: 1,
    report: 'profitability',
    period: {
      kind: 'DAY',
      from: '2026-10-31',
      toExclusive: '2026-11-01',
      status: 'CLOSED',
      sessionCount: 1,
      sessions: [
        {
          sessionId: '30000000-0000-4000-8000-000000000001',
          businessDate: '2026-10-31',
          state: 'CLOSED',
          openedAt: '2026-10-31T07:00:00Z',
          closedAt: '2026-10-31T16:00:00Z',
        },
      ],
    },
    asOf: '2026-10-31T16:00:00Z',
    status: 'AVAILABLE',
    quality: 'PASS',
    revenue: {
      physicalNetSalesCents: '1000',
      digitalNetSalesCents: '200',
      netCompletedSalesCents: '1200',
    },
    cost: {
      availability: 'AVAILABLE',
      physicalCogsCents: '500',
      exactSubminor: '500000000',
      exactMinusRoundedSubminor: '0',
      requiredEventCount: 1,
      coveredEventCount: 1,
      missingEventCount: 0,
      missingReasons: [],
      noCogsReversalPostedCount: 0,
    },
    grossProfit: {
      availability: 'AVAILABLE',
      physicalProductGrossProfitCents: '500',
      physicalGrossMarginPercent: '50.00',
      disclosure: 'Excludes digital services',
    },
    inventoryLosses: {
      status: 'AVAILABLE',
      writeOffCents: '0',
      negativeAdjustmentCents: '0',
      conversionLossCents: '0',
      unknownLossCount: 0,
    },
    reconciliation: {
      'R-P1': 'PASS',
      'R-P2': 'PASS',
      'R-P3': 'PASS',
      'R-P4': 'PASS',
      'R-P5': 'PASS',
      'R-P6': 'PASS',
      'R-P7': 'PASS',
    },
    limitations: [],
  };

  it('accepts the strict versioned response using exact decimal strings', () => {
    expect(ownerProfitabilityReportV1Schema.parse(base).cost?.physicalCogsCents).toBe('500');
  });

  it('rejects extra fields and refuses to turn UNKNOWN into a zero cost', () => {
    expect(() => ownerProfitabilityReportV1Schema.parse({ ...base, cogsCents: '0' })).toThrow();
    expect(() =>
      ownerProfitabilityReportV1Schema.parse({
        ...base,
        cost: { ...base.cost, availability: 'PARTIAL_COST_COVERAGE', physicalCogsCents: '0' },
      }),
    ).toThrow();
    expect(
      ownerProfitabilityReportV1Schema.parse({
        ...base,
        cost: { ...base.cost, availability: 'PARTIAL_COST_COVERAGE', physicalCogsCents: null },
        grossProfit: {
          ...base.grossProfit,
          availability: 'PARTIAL_COST_COVERAGE',
          physicalProductGrossProfitCents: null,
          physicalGrossMarginPercent: null,
        },
      }).cost?.physicalCogsCents,
    ).toBeNull();
  });
});

const refundSettlementReport = {
  definitionVersion: 1,
  report: 'refund_settlement',
  period: {
    kind: 'DAY',
    from: '2026-10-23',
    toExclusive: '2026-10-24',
    status: 'CLOSED',
    sessionCount: 1,
    sessions: [
      {
        sessionId: '10000000-0000-4000-8000-000000000001',
        businessDate: '2026-10-23',
        state: 'CLOSED',
        openedAt: '2026-10-23T07:00:00Z',
        closedAt: '2026-10-23T15:00:00Z',
      },
    ],
  },
  asOf: '2026-10-23T15:00:00Z',
  status: 'AVAILABLE',
  quality: 'GOOD',
  assumptions: [
    'REFUNDS_REQUIRE_CANONICAL_COMPLETION',
    'SETTLEMENT_FROM_CANONICAL_PAYOUTS_AND_REDUCTIONS',
  ],
  metrics: {
    completedRefundCount: 1,
    completedRefundPrincipalCents: '1000',
    cashPayoutCents: '300',
    cardPayoutCents: '200',
    creditReductionCents: '500',
    totalSettlementEvidenceCents: '1000',
  },
  reconciliation: {
    R7: 'PASS',
    completedRefundPrincipalCents: '1000',
    cashPayoutEvidenceCents: '300',
    cardPayoutEvidenceCents: '200',
    creditReductionEvidenceCents: '500',
    totalSettlementEvidenceCents: '1000',
  },
};

describe('M-15 refund settlement report and sale detail v2 contracts', () => {
  it('keeps completed cash, card, credit and total evidence separately typed', () => {
    const parsed = ownerRefundSettlementReportV1Schema.parse(refundSettlementReport);
    expect(parsed.metrics).toMatchObject({
      cashPayoutCents: '300',
      cardPayoutCents: '200',
      creditReductionCents: '500',
      totalSettlementEvidenceCents: '1000',
    });
  });

  it('rejects settlement rows whose independent evidence total differs', () => {
    expect(() =>
      ownerRefundSettlementReportV1Schema.parse({
        ...refundSettlementReport,
        metrics: {
          ...refundSettlementReport.metrics,
          totalSettlementEvidenceCents: '999',
        },
      }),
    ).toThrow();
  });

  it('accepts a strict detail-v2 refund amendment with multiple payout rows and one reduction source', () => {
    const detail = {
      definitionVersion: 2,
      asOf: '2026-10-23T15:00:00Z',
      saleId: '20000000-0000-4000-8000-000000000001',
      shopId: '80000000-0000-4000-8000-000000000001',
      originalSessionId: '10000000-0000-4000-8000-000000000001',
      recordedAt: '2026-10-23T10:00:00Z',
      originalGrossCents: '3000',
      actorRole: 'worker',
      lines: [],
      tenders: [],
      amendments: [
        {
          amendmentId: '30000000-0000-4000-8000-000000000001',
          kind: 'refund',
          eventSessionId: '10000000-0000-4000-8000-000000000001',
          recordedAt: '2026-10-23T14:00:00Z',
          actorRole: 'worker',
          lines: [],
          stockEffectAck: 'none',
          refundCompleted: true,
          refundSettlement: {
            settlementState: 'RECONCILED',
            authorizationId: '40000000-0000-4000-8000-000000000001',
            completionOperationId: '50000000-0000-4000-8000-000000000001',
            completedAt: '2026-10-23T14:00:00Z',
            principalCents: '1000',
            cashPayoutCents: '300',
            cardPayoutCents: '200',
            creditReductionCents: '500',
            totalSettlementEvidenceCents: '1000',
            payoutRows: [
              {
                payoutId: '60000000-0000-4000-8000-000000000001',
                sourceTable: 'sale_refund_payouts',
                method: 'cash',
                amountCents: '300',
                eventSessionId: '10000000-0000-4000-8000-000000000001',
                recordedAt: '2026-10-23T14:00:00Z',
              },
              {
                payoutId: '60000000-0000-4000-8000-000000000002',
                sourceTable: 'sale_refund_payouts',
                method: 'card',
                amountCents: '200',
                eventSessionId: '10000000-0000-4000-8000-000000000001',
                recordedAt: '2026-10-23T14:00:00Z',
              },
            ],
            creditReductionRows: [
              {
                reductionId: '70000000-0000-4000-8000-000000000001',
                sourceTable: 'credit_obligation_reductions',
                amountCents: '500',
                recordedAt: '2026-10-23T14:00:00Z',
              },
            ],
          },
        },
      ],
    };
    expect(
      ownerSaleDetailV2Schema.parse(detail).amendments[0]?.refundSettlement?.payoutRows,
    ).toHaveLength(2);
  });
});

describe('Sprint 13.5 historical and attention contracts', () => {
  const period = {
    kind: 'DAY',
    from: '2026-10-23',
    toExclusive: '2026-10-24',
    status: 'IN_PROGRESS',
    sessionCount: 1,
    sessions: [],
  };

  it('keeps historical credit balances unavailable when their opening basis is unknown', () => {
    const parsed = ownerCreditReportV1Schema.parse({
      definitionVersion: 1,
      report: 'credit',
      period,
      asOf: '2026-10-23T12:00:00Z',
      status: 'PARTIAL',
      quality: 'UNKNOWN',
      assumptions: ['BALANCE_AS_OF_EVENT_TIME_BOUNDARY'],
      metrics: {
        creditIssuedCents: '0',
        repaymentsCollectedCents: '0',
        repaymentAllocationsCents: '0',
        unallocatedCollectionsCents: '0',
        openingOutstandingCents: null,
        endingOutstandingCents: null,
        refundCreditReductionsCents: '0',
        aging: null,
        historicalBanState: 'NOT_RECORDED',
      },
      reconciliation: null,
    });
    expect(parsed.metrics?.endingOutstandingCents).toBeNull();
  });

  it('keeps stock quantities unit-scoped and reconciliation explicit', () => {
    const parsed = ownerStockReportV1Schema.parse({
      definitionVersion: 1,
      report: 'stock',
      period,
      asOf: '2026-10-23T12:00:00Z',
      status: 'AVAILABLE',
      quality: 'GOOD',
      assumptions: ['QUANTITY_BY_PRODUCT_AND_UNIT'],
      metrics: {
        products: [
          {
            productId: '10000000-0000-4000-8000-000000000001',
            productName: 'Water',
            productKind: 'physical',
            unitCode: 'litre',
            active: true,
            beginningQuantity: '2.000',
            inPeriodMovement: '1.000',
            endingQuantity: '3.000',
            countVariance: '0.000',
            movementCount: 1,
          },
        ],
        productCount: 1,
        movementLedgerWatermark: '12',
        nativeUnitsPreserved: true,
        lossFactsAreExplanatory: true,
        historicalBasis: 'RECORDED_LEDGER',
      },
      reconciliation: {
        R3: 'PASS',
        comparedAtLedgerWatermark: '12',
        balanceProjectionConsistent: true,
      },
    });
    expect(parsed.metrics?.products[0]?.unitCode).toBe('litre');
    expect(() =>
      ownerStockReportV1Schema.parse({
        ...parsed,
        metrics: { ...parsed.metrics, valuationCents: '0' },
      }),
    ).toThrow();
  });

  it('requires assumptions metadata on every versioned report family', () => {
    const emptyCash = {
      definitionVersion: 1,
      report: 'cash',
      period: { ...period, status: 'NO_SESSIONS_IN_PERIOD', sessionCount: 0 },
      asOf: '2026-10-23T12:00:00Z',
      assumptions: ['MISSING_OPENING_BASIS_REMAINS_UNKNOWN'],
      status: 'NO_SESSIONS_IN_PERIOD',
      quality: 'UNKNOWN',
      metrics: null,
      reconciliation: null,
    };
    const emptyProcurement = {
      definitionVersion: 1,
      report: 'procurement',
      period: { ...period, status: 'NO_SESSIONS_IN_PERIOD', sessionCount: 0 },
      asOf: '2026-10-23T12:00:00Z',
      assumptions: ['PURCHASE_VALUE_IS_NOT_PAYMENT'],
      status: 'NO_SESSIONS_IN_PERIOD',
      quality: 'UNKNOWN',
      metrics: null,
    };
    expect(ownerCashReportV1Schema.parse(emptyCash).assumptions).toHaveLength(1);
    expect(ownerProcurementReportV1Schema.parse(emptyProcurement).assumptions).toHaveLength(1);
    expect(() => ownerCashReportV1Schema.parse({ ...emptyCash, assumptions: undefined })).toThrow();
  });

  it('requires quality counts to expose unassessed items and blocks false all-clear claims', () => {
    const base = {
      definitionVersion: 1,
      asOf: '2026-10-23T12:00:00Z',
      status: 'PARTIAL',
      freshness: 'STALE',
      openParents: 1,
      assessedCount: 0,
      couldNotBeFullyAssessed: 1,
      qualityCounts: { GOOD: 0, INCOMPLETE: 0, NEEDS_ATTENTION: 0, UNKNOWN: 0 },
      severityCounts: {
        critical: 0,
        actionRequired: 0,
        warning: 0,
        informational: 0,
        actionable: 0,
      },
      categoryCounts: {
        cashIntegrity: 0,
        stockIntegrity: 0,
        unresolvedOperations: 0,
        credit: 0,
        stockLevel: 0,
        freshness: 0,
      },
      allClear: false,
      itemsTruncated: false,
    };
    expect(ownerAttentionQualityTotalsV1Schema.parse(base).allClear).toBe(false);
    expect(() => ownerAttentionQualityTotalsV1Schema.parse({ ...base, allClear: true })).toThrow();
  });
});
