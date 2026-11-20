import {
  ownerFinancialPerformanceV2Schema,
  type OwnerFinancialPerformanceV2,
} from '@avyl/sync-contracts';

export const FIXTURE_SHOP_ID = '10000000-0000-4000-8000-000000000001';

type Sections = {
  [K in keyof OwnerFinancialPerformanceV2]?: OwnerFinancialPerformanceV2[K] extends object
    ? OwnerFinancialPerformanceV2[K] extends unknown[]
      ? OwnerFinancialPerformanceV2[K]
      : Partial<OwnerFinancialPerformanceV2[K]>
    : OwnerFinancialPerformanceV2[K];
};

/** Placeholder replaced after merging, so the covered block always agrees with the report's own revenue and COGS. */
function coveredDefault(): OwnerFinancialPerformanceV2['coveredGrossProfit'] {
  return {
    availability: 'NOT_ACTIVATED',
    scope: 'fully_costed_sales_only',
    salesDataStatus: 'AVAILABLE',
    includedSaleCount: null,
    excludedSaleCount: null,
    coveredRevenueCents: null,
    coveredCogsCents: null,
    coveredGrossProfitCents: null,
    coveredMarginPercent: null,
    excludedPhysicalRevenueCents: null,
    coverageBasisPoints: null,
    excludedReasons: [],
    disclosure:
      'Gross profit on fully costed physical sales only. Excludes digital services. This is not total shop profit.',
    checks: { 'R-P8': 'NOT_APPLICABLE', 'R-P9': 'NOT_APPLICABLE', 'R-P10': 'NOT_APPLICABLE' },
  };
}

/** Everything fully costed: the covered figures equal the report's own physical net sales and COGS. */
function coveredFrom(
  report: OwnerFinancialPerformanceV2,
): OwnerFinancialPerformanceV2['coveredGrossProfit'] {
  const net = report.revenue.physicalNetRecognizedSalesCents;
  const cogs = report.physicalCogs.amountCents;
  if (net === null || cogs === null) return coveredDefault();
  return {
    ...coveredDefault(),
    availability: 'AVAILABLE',
    includedSaleCount: 1,
    excludedSaleCount: 0,
    coveredRevenueCents: net,
    coveredCogsCents: cogs,
    coveredGrossProfitCents: String(BigInt(net) - BigInt(cogs)),
    excludedPhysicalRevenueCents: '0',
    coverageBasisPoints: BigInt(net) > 0n ? '10000' : null,
    checks: { 'R-P8': 'PASS', 'R-P9': 'PASS', 'R-P10': 'PASS' },
  };
}

/**
 * A complete, settled `owner_financial_performance_v2` response. Overrides merge per section and
 * the result is parsed by the accepted Sprint 4B schema, so a fixture can never drift from the
 * contract the screen consumes.
 */
export function financialReport(
  overrides: Sections = {},
  period: { fromDate: string; toDateExclusive: string } = {
    fromDate: '2026-10-30',
    toDateExclusive: '2026-11-06',
  },
): OwnerFinancialPerformanceV2 {
  const base: OwnerFinancialPerformanceV2 = {
    contractVersion: 2,
    report: 'owner_financial_performance_v2',
    shopId: FIXTURE_SHOP_ID,
    currency: 'ZAR',
    period: {
      from: period.fromDate,
      toExclusive: period.toDateExclusive,
      timezone: 'Africa/Johannesburg',
      status: 'SETTLED_HISTORICAL',
      revisability: 'SETTLED',
      sessionCount: 7,
    },
    asOf: '2026-11-06T08:00:00Z',
    cutoff: '2026-11-06T08:00:00Z',
    revenue: {
      physicalOriginalGrossCents: '10300',
      signedCorrectionEffectsCents: '200',
      completedRefundPrincipalCents: '500',
      physicalNetRecognizedSalesCents: '10000',
      digitalOriginalGrossCents: '2600',
      digitalSignedCorrectionEffectsCents: '0',
      digitalCompletedRefundPrincipalCents: '100',
      digitalTransactionValueCents: '2500',
      digitalDisclosure:
        'Digital transaction value is original gross plus signed corrections less completed refund principal. It is shown separately; cost, commission, and principal-versus-agent treatment are unresolved.',
    },
    physicalCogs: {
      availability: 'AVAILABLE',
      amountCents: '4000',
      grossProfitCents: '6000',
      grossProfitAvailability: 'AVAILABLE',
      costActivationChecked: true,
      costActivatedAt: '2026-10-01T06:00:00Z',
      requiredCostEventCount: 12,
      coveredCostEventCount: 12,
      missingCostEventCount: 0,
      missingCostReasons: [],
      reconciliation: 'PASS',
    },
    operatingExpenses: {
      availability: 'AVAILABLE',
      originalCents: '1600',
      originalExpenseCount: 3,
      correctionDeltaCents: '-100',
      correctionCount: 1,
      totalCents: '1500',
      correctionReconciliation: 'PASS',
      sessionDateMismatchCount: 0,
      correctionAccountingDateAppliedOnce: true,
      purchaseTransportIsInPhysicalCogs: false,
    },
    inventoryLosses: {
      availability: 'AVAILABLE',
      writeOffCents: '300',
      negativeCountAdjustmentCents: '0',
      conversionLossCents: '0',
      unknownCostCount: 0,
      disclosure: 'Inventory losses are separate from COGS and do not duplicate movement costs.',
    },
    collections: {
      availability: 'AVAILABLE',
      cashTenderEffectCents: '9000',
      cardTenderEffectCents: '2500',
      customerCreditTenderEffectCents: '1000',
      tenderQuality: 'AVAILABLE',
      creditRepaymentsCollectedCents: '700',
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
      status: 'OK',
      physicalSales: 'AVAILABLE',
      physicalCogs: 'AVAILABLE',
      collections: 'AVAILABLE',
      creditRepayments: 'AVAILABLE',
      operatingExpenses: 'AVAILABLE',
      inventoryLosses: 'AVAILABLE',
      digitalSales: 'AVAILABLE',
    },
    provenance: [
      {
        component: 'physicalSales',
        source: 'owner_report_sales_v1',
        contractVersion: 1,
        rule: 'Accepted sale facts + signed correction effects - canonical completed refund principal',
      },
    ],
    limitations: [
      'Every result reflects the single database snapshot at asOf/cutoff. A later-committing transaction may change a subsequent read, including a closed historical business-date period.',
    ],

    coveredGrossProfit: coveredDefault(),
  };
  const merged = { ...base } as Record<string, unknown>;
  for (const [key, value] of Object.entries(overrides)) {
    const current = (base as Record<string, unknown>)[key];
    merged[key] =
      value && typeof value === 'object' && !Array.isArray(value) && current
        ? { ...(current as object), ...value }
        : value;
  }
  const withCovered = overrides.coveredGrossProfit
    ? merged
    : {
        ...merged,
        coveredGrossProfit: coveredFrom(merged as unknown as OwnerFinancialPerformanceV2),
      };
  return ownerFinancialPerformanceV2Schema.parse(withCovered);
}
