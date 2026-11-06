import { describe, expect, it } from 'vitest';
import {
  ownerFinancialPerformancePeriodInputSchema,
  ownerFinancialPerformanceV1Schema,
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
