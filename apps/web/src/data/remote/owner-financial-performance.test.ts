import { describe, expect, it, vi } from 'vitest';
import { ownerDashboardReads } from './owner-dashboard';

const shopId = 'e7b87b40-4ee5-4fcb-8567-d1f0c80b8510';
const period = { fromDate: '2026-11-02', toDateExclusive: '2026-11-03' };

const report = {
  contractVersion: 2 as const,
  report: 'owner_financial_performance_v2' as const,
  shopId,
  currency: 'ZAR' as const,
  period: {
    from: period.fromDate,
    toExclusive: period.toDateExclusive,
    timezone: 'Africa/Johannesburg' as const,
    status: 'SETTLED_HISTORICAL' as const,
    revisability: 'SETTLED' as const,
    sessionCount: 1,
  },
  asOf: '2026-11-04T10:00:00Z',
  cutoff: '2026-11-04T10:00:00Z',
  revenue: {
    physicalOriginalGrossCents: '1000',
    signedCorrectionEffectsCents: '0',
    completedRefundPrincipalCents: '0',
    physicalNetRecognizedSalesCents: '1000',
    digitalOriginalGrossCents: '0',
    digitalSignedCorrectionEffectsCents: '0',
    digitalCompletedRefundPrincipalCents: '0',
    digitalTransactionValueCents: '0',
    digitalDisclosure: 'Digital transaction value is separate.',
  },
  physicalCogs: {
    availability: 'AVAILABLE' as const,
    amountCents: '400',
    grossProfitCents: '600',
    grossProfitAvailability: 'AVAILABLE' as const,
    costActivationChecked: true,
    costActivatedAt: '2026-11-01T10:00:00Z',
    requiredCostEventCount: 1,
    coveredCostEventCount: 1,
    missingCostEventCount: 0,
    missingCostReasons: [],
    reconciliation: 'PASS' as const,
  },
  operatingExpenses: {
    availability: 'AVAILABLE' as const,
    originalCents: '0',
    originalExpenseCount: 0,
    correctionDeltaCents: '0',
    correctionCount: 0,
    totalCents: '0',
    correctionReconciliation: 'PASS' as const,
    sessionDateMismatchCount: 0,
    correctionAccountingDateAppliedOnce: true as const,
    purchaseTransportIsInPhysicalCogs: false as const,
  },
  inventoryLosses: {
    availability: 'AVAILABLE' as const,
    writeOffCents: '0',
    negativeCountAdjustmentCents: '0',
    conversionLossCents: '0',
    unknownCostCount: 0,
    disclosure: 'Inventory losses are separate from COGS.',
  },
  collections: {
    availability: 'AVAILABLE' as const,
    cashTenderEffectCents: '1000',
    cardTenderEffectCents: '0',
    customerCreditTenderEffectCents: '0',
    tenderQuality: 'AVAILABLE' as const,
    creditRepaymentsCollectedCents: '0',
    creditRepaymentAvailability: 'AVAILABLE' as const,
    repaymentsAreRevenue: false as const,
    cardRepaymentsCreateCashMovement: false as const,
  },
  reconciliation: {
    sales: 'PASS' as const,
    physicalSalesCrossCheck: 'PASS' as const,
    expenseCorrections: 'PASS' as const,
    profitability: 'PASS' as const,
    credit: 'PASS' as const,
    tenders: 'AVAILABLE' as const,
    salesEvidence: {},
    profitabilityEvidence: {},
    creditEvidence: {},
  },
  completeness: {
    status: 'OK' as const,
    physicalSales: 'AVAILABLE' as const,
    physicalCogs: 'AVAILABLE' as const,
    operatingExpenses: 'AVAILABLE' as const,
    collections: 'AVAILABLE' as const,
    creditRepayments: 'AVAILABLE' as const,
    inventoryLosses: 'AVAILABLE' as const,
    digitalSales: 'AVAILABLE' as const,
  },
  provenance: [
    {
      component: 'sales',
      source: 'owner_report_sales_v1',
      contractVersion: 1,
      rule: 'Accepted facts.',
    },
  ],
  limitations: [],
  coveredGrossProfit: {
    availability: 'NOT_ACTIVATED' as const,
    scope: 'fully_costed_sales_only' as const,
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
      'Gross profit on fully costed physical sales only. Excludes digital services. This is not total shop profit.' as const,
    checks: {
      'R-P8': 'NOT_APPLICABLE' as const,
      'R-P9': 'NOT_APPLICABLE' as const,
      'R-P10': 'NOT_APPLICABLE' as const,
    },
  },
};

describe('Owner financial performance application reader', () => {
  it('calls one authoritative RPC and returns the validated report contract', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: report, error: null });
    const result = await ownerDashboardReads.financialPerformance({ rpc } as never, shopId, period);
    expect(rpc).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenCalledWith('owner_financial_performance_v2', {
      p_shop_id: shopId,
      p_from_date: period.fromDate,
      p_to_date_exclusive: period.toDateExclusive,
    });
    expect(result.physicalCogs.grossProfitCents).toBe('600');
  });

  it('rejects invalid ranges before making the RPC call', async () => {
    const rpc = vi.fn();
    await expect(
      ownerDashboardReads.financialPerformance({ rpc } as never, shopId, {
        fromDate: '2026-11-03',
        toDateExclusive: '2026-11-02',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PERIOD' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('classifies owner authorization and transient transport failures', async () => {
    const unauthorized = vi.fn().mockResolvedValue({ data: null, error: { code: '42501' } });
    await expect(
      ownerDashboardReads.financialPerformance({ rpc: unauthorized } as never, shopId, period),
    ).rejects.toMatchObject({ code: 'NOT_AUTHORIZED' });

    const unavailable = vi.fn().mockResolvedValue({ data: null, error: { code: '57014' } });
    await expect(
      ownerDashboardReads.financialPerformance({ rpc: unavailable } as never, shopId, period),
    ).rejects.toMatchObject({ code: 'TRANSIENT_READ_FAILURE' });

    const rejected = vi.fn().mockRejectedValue(new Error('connection interrupted'));
    await expect(
      ownerDashboardReads.financialPerformance({ rpc: rejected } as never, shopId, period),
    ).rejects.toMatchObject({ code: 'TRANSIENT_READ_FAILURE' });
  });

  it('maps invalid database periods and malformed responses to stable errors', async () => {
    const invalidPeriod = vi.fn().mockResolvedValue({ data: null, error: { code: '22023' } });
    await expect(
      ownerDashboardReads.financialPerformance({ rpc: invalidPeriod } as never, shopId, period),
    ).rejects.toMatchObject({ code: 'INVALID_PERIOD' });

    const invalidResponse = vi
      .fn()
      .mockResolvedValue({ data: { ...report, currency: 'USD' }, error: null });
    await expect(
      ownerDashboardReads.financialPerformance({ rpc: invalidResponse } as never, shopId, period),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });
});

describe('Owner financial performance reader failure classification (Sprint 4D)', () => {
  it('classifies a resolved postgrest-js network failure (status 0, empty code) as transient', async () => {
    // postgrest-js never rejects on a failed fetch; it resolves with status 0 and code ''.
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: '', message: 'TypeError: Failed to fetch', details: '', hint: '' },
      status: 0,
    });
    await expect(
      ownerDashboardReads.financialPerformance({ rpc } as never, shopId, period),
    ).rejects.toMatchObject({ code: 'TRANSIENT_READ_FAILURE', diagnostic: 'rpc:none:0' });
  });

  it('classifies an expired or rejected access token as an authentication problem', async () => {
    for (const failure of [
      { error: { code: 'PGRST301' }, status: 401 },
      { error: { code: 'PGRST303' }, status: 401 },
      { error: { code: '' }, status: 401 },
    ]) {
      const rpc = vi.fn().mockResolvedValue({ data: null, ...failure });
      await expect(
        ownerDashboardReads.financialPerformance({ rpc } as never, shopId, period),
      ).rejects.toMatchObject({ code: 'AUTHENTICATION_EXPIRED' });
    }
  });

  it('keeps an Owner authorization denial distinct from authentication expiry', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: '42501' }, status: 403 });
    await expect(
      ownerDashboardReads.financialPerformance({ rpc } as never, shopId, period),
    ).rejects.toMatchObject({ code: 'NOT_AUTHORIZED', diagnostic: 'rpc:42501:403' });
  });

  it('treats gateway unavailability as transient and other server errors as unavailable', async () => {
    const gateway = vi.fn().mockResolvedValue({ data: null, error: { code: '' }, status: 503 });
    await expect(
      ownerDashboardReads.financialPerformance({ rpc: gateway } as never, shopId, period),
    ).rejects.toMatchObject({ code: 'TRANSIENT_READ_FAILURE' });
    const server = vi.fn().mockResolvedValue({ data: null, error: { code: 'XX000' }, status: 500 });
    await expect(
      ownerDashboardReads.financialPerformance({ rpc: server } as never, shopId, period),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE', diagnostic: 'rpc:XX000:500' });
  });

  it('records schema issue paths, never values, for a response that fails validation', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        ...report,
        physicalCogs: { ...report.physicalCogs, availability: 'PARTIAL', amountCents: '400' },
      },
      error: null,
    });
    const failure = await ownerDashboardReads
      .financialPerformance({ rpc } as never, shopId, period)
      .catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'UNAVAILABLE' });
    const diagnostic = (failure as { diagnostic: string }).diagnostic;
    expect(diagnostic).toMatch(/^response_schema:/u);
    expect(diagnostic).not.toContain('400');
  });
});
