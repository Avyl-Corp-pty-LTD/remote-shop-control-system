import { describe, expect, it } from 'vitest';
import {
  ownerFinancialPerformancePeriodInputSchema,
  ownerFinancialPerformanceV1Schema,
  ownerFinancialPerformanceV2Schema,
  COVERED_GROSS_PROFIT_DISCLOSURE,
  validateOwnerFinancialPerformancePeriod,
  type OwnerFinancialPerformanceV1,
} from './owner-financial-performance';
import { ownerFinancialPerformanceGoldenScenarios } from './owner-financial-performance-golden';

const validReport: OwnerFinancialPerformanceV1 = {
  contractVersion: 1,
  report: 'owner_financial_performance_v1',
  shopId: 'e7b87b40-4ee5-4fcb-8567-d1f0c80b8510',
  currency: 'ZAR',
  period: {
    from: '2026-11-01',
    toExclusive: '2026-11-02',
    timezone: 'Africa/Johannesburg',
    status: 'SETTLED_HISTORICAL',
    revisability: 'SETTLED',
    sessionCount: 0,
  },
  asOf: '2026-11-04T10:00:00Z',
  cutoff: '2026-11-04T10:00:00Z',
  revenue: {
    physicalOriginalGrossCents: '0',
    signedCorrectionEffectsCents: '0',
    completedRefundPrincipalCents: '0',
    physicalNetRecognizedSalesCents: '0',
    digitalOriginalGrossCents: '0',
    digitalSignedCorrectionEffectsCents: '0',
    digitalCompletedRefundPrincipalCents: '0',
    digitalTransactionValueCents: '0',
    digitalDisclosure: 'Digital transaction value is separate.',
  },
  physicalCogs: {
    availability: 'UNKNOWN',
    amountCents: null,
    grossProfitCents: null,
    grossProfitAvailability: 'UNKNOWN',
    costActivationChecked: true,
    costActivatedAt: null,
    requiredCostEventCount: 0,
    coveredCostEventCount: 0,
    missingCostEventCount: 0,
    missingCostReasons: [],
    reconciliation: 'PASS',
  },
  operatingExpenses: {
    availability: 'AVAILABLE',
    originalCents: '0',
    originalExpenseCount: 0,
    correctionDeltaCents: '0',
    correctionCount: 0,
    totalCents: '0',
    correctionReconciliation: 'PASS',
    sessionDateMismatchCount: 0,
    correctionAccountingDateAppliedOnce: true,
    purchaseTransportIsInPhysicalCogs: false,
  },
  inventoryLosses: {
    availability: 'UNKNOWN',
    writeOffCents: null,
    negativeCountAdjustmentCents: null,
    conversionLossCents: null,
    unknownCostCount: 0,
    disclosure: 'Losses are separate from COGS.',
  },
  collections: {
    availability: 'AVAILABLE',
    cashTenderEffectCents: '0',
    cardTenderEffectCents: '0',
    customerCreditTenderEffectCents: '0',
    tenderQuality: 'AVAILABLE',
    creditRepaymentsCollectedCents: '0',
    creditRepaymentAvailability: 'AVAILABLE',
    repaymentsAreRevenue: false,
    cardRepaymentsCreateCashMovement: false,
  },
  reconciliation: {
    sales: 'PASS',
    physicalSalesCrossCheck: 'PASS',
    expenseCorrections: 'PASS',
    profitability: 'PASS',
    credit: 'PASS',
    tenders: 'AVAILABLE',
    salesEvidence: {},
    profitabilityEvidence: {},
    creditEvidence: {},
  },
  completeness: {
    status: 'PARTIAL',
    physicalSales: 'AVAILABLE',
    physicalCogs: 'UNKNOWN',
    collections: 'AVAILABLE',
    creditRepayments: 'AVAILABLE',
    operatingExpenses: 'AVAILABLE',
    inventoryLosses: 'UNKNOWN',
    digitalSales: 'AVAILABLE',
  },
  provenance: [
    {
      component: 'physicalSales',
      source: 'owner_report_sales_v1',
      contractVersion: 1,
      rule: 'Canonical sources.',
    },
  ],
  limitations: ['Physical COGS is unknown.'],
};

describe('ownerFinancialPerformancePeriodInputSchema', () => {
  it('accepts a valid half-open period within the 366-day cap', () => {
    expect(
      ownerFinancialPerformancePeriodInputSchema.parse({
        fromDate: '2026-01-01',
        toDateExclusive: '2027-01-01',
      }).toDateExclusive,
    ).toBe('2027-01-01');
  });

  it('rejects malformed dates, empty ranges, and periods beyond the cap', () => {
    expect(() =>
      ownerFinancialPerformancePeriodInputSchema.parse({
        fromDate: '2026-02-30',
        toDateExclusive: '2026-03-01',
      }),
    ).toThrow();
    expect(() =>
      ownerFinancialPerformancePeriodInputSchema.parse({
        fromDate: '2026-03-01',
        toDateExclusive: '2026-03-01',
      }),
    ).toThrow();
    expect(() =>
      ownerFinancialPerformancePeriodInputSchema.parse({
        fromDate: '2025-01-01',
        toDateExclusive: '2026-01-03',
      }),
    ).toThrow();
  });

  it('rejects future business dates using the caller supplied local today', () => {
    expect(() =>
      validateOwnerFinancialPerformancePeriod(
        { fromDate: '2026-11-05', toDateExclusive: '2026-11-06' },
        '2026-11-04',
      ),
    ).toThrow(/future/u);
  });
});

describe('ownerFinancialPerformanceV1Schema', () => {
  it('accepts the stable ZAR response and preserves nullable COGS', () => {
    expect(
      ownerFinancialPerformanceV1Schema.parse(validReport).physicalCogs.amountCents,
    ).toBeNull();
  });

  it('rejects a guessed zero for unknown COGS and profit based on unavailable cost', () => {
    expect(() =>
      ownerFinancialPerformanceV1Schema.parse({
        ...validReport,
        physicalCogs: { ...validReport.physicalCogs, amountCents: '0' },
      }),
    ).toThrow();
    expect(() =>
      ownerFinancialPerformanceV1Schema.parse({
        ...validReport,
        physicalCogs: { ...validReport.physicalCogs, grossProfitCents: '100' },
      }),
    ).toThrow();
    expect(() =>
      ownerFinancialPerformanceV1Schema.parse({
        ...validReport,
        physicalCogs: {
          ...validReport.physicalCogs,
          availability: 'AVAILABLE',
          grossProfitAvailability: 'PARTIAL',
          grossProfitCents: '0',
        },
      }),
    ).toThrow();
  });

  it('withholds revenue and gross profit when the physical sales cross-check fails', () => {
    const unavailable = {
      ...validReport,
      revenue: { ...validReport.revenue, physicalNetRecognizedSalesCents: null },
      physicalCogs: {
        ...validReport.physicalCogs,
        availability: 'AVAILABLE' as const,
        amountCents: '400',
        grossProfitCents: null,
        grossProfitAvailability: 'INTEGRITY_ERROR' as const,
      },
      reconciliation: {
        ...validReport.reconciliation,
        sales: 'MISMATCH' as const,
        physicalSalesCrossCheck: 'MISMATCH' as const,
      },
    };
    expect(
      ownerFinancialPerformanceV1Schema.parse(unavailable).reconciliation.physicalSalesCrossCheck,
    ).toBe('MISMATCH');
    expect(() =>
      ownerFinancialPerformanceV1Schema.parse({
        ...unavailable,
        revenue: { ...unavailable.revenue, physicalNetRecognizedSalesCents: '600' },
      }),
    ).toThrow(/failed physical sales cross-check/u);
  });

  it('rejects non-ZAR currency and any uncontracted profit field', () => {
    expect(() =>
      ownerFinancialPerformanceV1Schema.parse({ ...validReport, currency: 'USD' }),
    ).toThrow();
    expect(() =>
      ownerFinancialPerformanceV1Schema.parse({ ...validReport, netProfitCents: '0' }),
    ).toThrow();
  });
});

describe('financial performance golden scenarios', () => {
  it('documents provenance, execution class, and numeric contracts for every required case', () => {
    expect(ownerFinancialPerformanceGoldenScenarios.length).toBeGreaterThanOrEqual(40);
    expect(
      new Set(ownerFinancialPerformanceGoldenScenarios.map((scenario) => scenario.id)).size,
    ).toBe(ownerFinancialPerformanceGoldenScenarios.length);
    for (const scenario of ownerFinancialPerformanceGoldenScenarios) {
      expect(scenario.sourceProvenance.length, scenario.id).toBeGreaterThan(0);
      expect(['CANONICAL_FIXTURE', 'SEPARATELY_GATED', 'SOURCE_ONLY']).toContain(
        scenario.executionClass,
      );
      if (scenario.executionClass === 'CANONICAL_FIXTURE') {
        expect(scenario.fixtureId, scenario.id).toBeTruthy();
        expect(scenario.expected, scenario.id).not.toBeNull();
        expect(scenario.canonicalOperations.length, scenario.id).toBeGreaterThan(0);
        for (const [key, value] of Object.entries(scenario.expected ?? {}))
          if (key.endsWith('Cents') && typeof value === 'string')
            expect(value, `${scenario.id}.${key}`).toMatch(/^-?\d+$/u);
      } else {
        expect(scenario.expected, scenario.id).toBeNull();
        expect(scenario.limitation, scenario.id).toBeTruthy();
      }
    }
  });

  it('keeps refund settlement legs out of revenue and digital sales out of profit', () => {
    const completedRefund = ownerFinancialPerformanceGoldenScenarios.find(
      (item) => item.id === 'completed-refund',
    );
    const digital = ownerFinancialPerformanceGoldenScenarios.find(
      (item) => item.id === 'digital-service-sale',
    );
    expect(completedRefund?.executionClass).toBe('SEPARATELY_GATED');
    expect(completedRefund?.sourceProvenance).toContain('private.sale_refund_completions');
    expect(digital?.expected?.digitalTransactionValueCents).toBe('800');
    expect(digital?.expected?.physicalGrossProfitCents).toBeNull();
  });
});

describe('expense integrity refinements', () => {
  it('accepts available zero expenses and eligible off-session expenses', () => {
    expect(ownerFinancialPerformanceV1Schema.safeParse(validReport).success).toBe(true);
    const offSession = {
      ...validReport,
      operatingExpenses: {
        ...validReport.operatingExpenses,
        originalCents: '175',
        totalCents: '175',
        originalExpenseCount: 1,
      },
    };
    expect(ownerFinancialPerformanceV1Schema.safeParse(offSession).success).toBe(true);
  });

  it('rejects integrity errors whose amounts or overall status look clean', () => {
    const invalid = {
      ...validReport,
      completeness: {
        ...validReport.completeness,
        status: 'OK',
        operatingExpenses: 'INTEGRITY_ERROR' as const,
      },
      operatingExpenses: {
        ...validReport.operatingExpenses,
        availability: 'INTEGRITY_ERROR' as const,
        correctionReconciliation: 'MISMATCH' as const,
        originalCents: '0',
        correctionDeltaCents: '0',
        totalCents: '0',
      },
      reconciliation: { ...validReport.reconciliation, expenseCorrections: 'MISMATCH' as const },
    };
    expect(ownerFinancialPerformanceV1Schema.safeParse(invalid).success).toBe(false);
  });

  it('requires date-mismatch disclosure and partial quality while preserving supported totals', () => {
    const mismatch = {
      ...validReport,
      operatingExpenses: {
        ...validReport.operatingExpenses,
        availability: 'PARTIAL' as const,
        originalCents: '175',
        correctionDeltaCents: '0',
        totalCents: '175',
        originalExpenseCount: 1,
        sessionDateMismatchCount: 1,
        correctionReconciliation: 'INCOMPLETE' as const,
      },
      reconciliation: { ...validReport.reconciliation, expenseCorrections: 'INCOMPLETE' as const },
      completeness: {
        ...validReport.completeness,
        status: 'PARTIAL' as const,
        operatingExpenses: 'PARTIAL' as const,
      },
    };
    expect(ownerFinancialPerformanceV1Schema.safeParse(mismatch).success).toBe(true);
    expect(
      ownerFinancialPerformanceV1Schema.safeParse({
        ...mismatch,
        completeness: { ...mismatch.completeness, status: 'OK' as const },
      }).success,
    ).toBe(false);
  });

  it('rejects missing expense sources reported as zero and conflicting correction states', () => {
    const unavailable = {
      ...validReport,
      operatingExpenses: {
        ...validReport.operatingExpenses,
        availability: 'UNAVAILABLE' as const,
        originalCents: '0',
        correctionDeltaCents: '0',
        totalCents: '0',
      },
    };
    expect(ownerFinancialPerformanceV1Schema.safeParse(unavailable).success).toBe(false);
    expect(
      ownerFinancialPerformanceV1Schema.safeParse({
        ...validReport,
        reconciliation: { ...validReport.reconciliation, expenseCorrections: 'MISMATCH' as const },
      }).success,
    ).toBe(false);
  });
});

describe('ownerFinancialPerformanceV2Schema (covered gross profit)', () => {
  const covered = {
    availability: 'AVAILABLE',
    scope: 'fully_costed_sales_only',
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
      { reason: 'UNKNOWN_COST', saleCount: 4 },
      { reason: 'PARTIAL_COST', saleCount: 1 },
    ],
    disclosure: COVERED_GROSS_PROFIT_DISCLOSURE,
    checks: { 'R-P8': 'PASS', 'R-P9': 'PASS', 'R-P10': 'PASS' },
  };
  const v2 = (overrides: Record<string, unknown> = {}) => ({
    ...validReport,
    contractVersion: 2,
    report: 'owner_financial_performance_v2',
    coveredGrossProfit: covered,
    ...overrides,
  });

  it('accepts v1 content unchanged plus the covered block, and returns both', () => {
    const parsed = ownerFinancialPerformanceV2Schema.parse(v2());
    expect(parsed.contractVersion).toBe(2);
    expect(parsed.coveredGrossProfit.coveredGrossProfitCents).toBe('33200');
    expect(parsed.physicalCogs.amountCents).toBe(validReport.physicalCogs.amountCents);
  });

  it('keeps every v1 rule: an invalid v1 part is rejected through the v1 schema', () => {
    expect(ownerFinancialPerformanceV2Schema.safeParse(v2({ currency: 'USD' })).success).toBe(
      false,
    );
    expect(ownerFinancialPerformanceV2Schema.safeParse(v2({ netProfitCents: '0' })).success).toBe(
      false,
    );
  });

  it('requires the version, the report name and the covered block', () => {
    expect(ownerFinancialPerformanceV2Schema.safeParse(validReport).success).toBe(false);
    expect(ownerFinancialPerformanceV2Schema.safeParse(v2({ contractVersion: 1 })).success).toBe(
      false,
    );
    expect(
      ownerFinancialPerformanceV2Schema.safeParse(v2({ coveredGrossProfit: undefined })).success,
    ).toBe(false);
    expect(ownerFinancialPerformanceV1Schema.safeParse(v2()).success).toBe(false);
  });

  it('rejects a covered block that could mislead', () => {
    const bad = (patch: Record<string, unknown>) =>
      ownerFinancialPerformanceV2Schema.safeParse(
        v2({ coveredGrossProfit: { ...covered, ...patch } }),
      ).success;
    expect(bad({})).toBe(true);
    expect(bad({ scope: 'all_sales' })).toBe(false);
    expect(bad({ disclosure: 'Total shop profit' })).toBe(false);
    expect(bad({ coveredGrossProfitCents: '33201' })).toBe(false); // revenue minus COGS must hold
    expect(bad({ excludedReasons: [{ reason: 'UNKNOWN_COST', saleCount: 4 }] })).toBe(false); // must sum to 5
    expect(bad({ checks: { 'R-P8': 'MISMATCH', 'R-P9': 'PASS', 'R-P10': 'PASS' } })).toBe(false);
    expect(bad({ includedSaleCount: 0 })).toBe(false); // AVAILABLE needs a covered sale
    expect(bad({ estimatedTotalProfitCents: '1' })).toBe(false); // no estimated total, ever
    expect(bad({ coveredRevenueCents: null })).toBe(false);
  });

  it('requires a withheld measure to carry no figure', () => {
    const withheld = {
      ...covered,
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
    };
    expect(
      ownerFinancialPerformanceV2Schema.safeParse(v2({ coveredGrossProfit: withheld })).success,
    ).toBe(true);
    expect(
      ownerFinancialPerformanceV2Schema.safeParse(
        v2({ coveredGrossProfit: { ...withheld, coveredRevenueCents: '1' } }),
      ).success,
    ).toBe(false);
  });
});
