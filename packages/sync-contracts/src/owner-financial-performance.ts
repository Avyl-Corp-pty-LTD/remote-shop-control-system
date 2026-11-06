import { z } from 'zod';

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const instant = z.string().datetime({ offset: true });
const cents = z.string().regex(/^-?\d+$/u);

export const FINANCIAL_PERFORMANCE_CURRENCY = 'ZAR' as const;
export const FINANCIAL_PERFORMANCE_TIMEZONE = 'Africa/Johannesburg' as const;

const availability = z.enum(['AVAILABLE', 'PARTIAL', 'UNKNOWN', 'UNAVAILABLE', 'INTEGRITY_ERROR']);

export const ownerFinancialPerformancePeriodInputSchema = z
  .object({ fromDate: date, toDateExclusive: date })
  .strict()
  .superRefine((period, context) => {
    const from = Date.parse(`${period.fromDate}T00:00:00Z`);
    const to = Date.parse(`${period.toDateExclusive}T00:00:00Z`);
    const validDate = (value: string, parsed: number) =>
      Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
    if (!validDate(period.fromDate, from) || !validDate(period.toDateExclusive, to)) {
      context.addIssue({ code: 'custom', message: 'Dates must be real ISO calendar dates.' });
      return;
    }
    if (to <= from)
      context.addIssue({
        code: 'custom',
        message: 'The period must be a non-empty half-open range.',
      });
    if ((to - from) / 86_400_000 > 366)
      context.addIssue({ code: 'custom', message: 'The period cannot exceed 366 calendar days.' });
  });
export type OwnerFinancialPerformancePeriodInput = z.infer<
  typeof ownerFinancialPerformancePeriodInputSchema
>;

export function validateOwnerFinancialPerformancePeriod(
  input: OwnerFinancialPerformancePeriodInput,
  todayInJohannesburg: string,
): OwnerFinancialPerformancePeriodInput {
  const period = ownerFinancialPerformancePeriodInputSchema.parse(input);
  const today = Date.parse(`${todayInJohannesburg}T00:00:00Z`);
  const from = Date.parse(`${period.fromDate}T00:00:00Z`);
  const to = Date.parse(`${period.toDateExclusive}T00:00:00Z`);
  if (!Number.isFinite(today) || new Date(today).toISOString().slice(0, 10) !== todayInJohannesburg)
    throw new TypeError('The reporting date is unavailable.');
  if (from > today || to > today + 86_400_000)
    throw new RangeError('The reporting period cannot extend into a future business date.');
  return period;
}

const reconciliationState = z.enum(['PASS', 'MISMATCH', 'INCOMPLETE', 'UNAVAILABLE']);
const reconciliationEvidence = z.record(z.string(), z.unknown());

export const ownerFinancialPerformanceV1Schema = z
  .object({
    contractVersion: z.literal(1),
    report: z.literal('owner_financial_performance_v1'),
    shopId: uuid,
    currency: z.literal(FINANCIAL_PERFORMANCE_CURRENCY),
    period: z
      .object({
        from: date,
        toExclusive: date,
        timezone: z.literal(FINANCIAL_PERFORMANCE_TIMEZONE),
        status: z.enum(['SETTLED_HISTORICAL', 'LIVE_REVISABLE', 'INCOMPLETE']),
        revisability: z.enum(['SETTLED', 'LIVE_REVISABLE']),
        sessionCount: z.number().int().nonnegative().max(400),
      })
      .strict(),
    asOf: instant,
    cutoff: instant,
    revenue: z
      .object({
        physicalOriginalGrossCents: cents.nullable(),
        signedCorrectionEffectsCents: cents.nullable(),
        completedRefundPrincipalCents: cents.nullable(),
        physicalNetRecognizedSalesCents: cents.nullable(),
        digitalOriginalGrossCents: cents.nullable(),
        digitalSignedCorrectionEffectsCents: cents.nullable(),
        digitalCompletedRefundPrincipalCents: cents.nullable(),
        digitalTransactionValueCents: cents.nullable(),
        digitalDisclosure: z.string().min(1),
      })
      .strict(),
    physicalCogs: z
      .object({
        availability,
        amountCents: cents.nullable(),
        grossProfitCents: cents.nullable(),
        grossProfitAvailability: availability,
        costActivationChecked: z.boolean(),
        costActivatedAt: instant.nullable(),
        requiredCostEventCount: z.number().int().nonnegative(),
        coveredCostEventCount: z.number().int().nonnegative(),
        missingCostEventCount: z.number().int().nonnegative(),
        missingCostReasons: z.array(z.unknown()),
        reconciliation: reconciliationState,
      })
      .strict(),
    operatingExpenses: z
      .object({
        availability,
        originalCents: cents.nullable(),
        originalExpenseCount: z.number().int().nonnegative(),
        correctionDeltaCents: cents.nullable(),
        correctionCount: z.number().int().nonnegative(),
        totalCents: cents.nullable(),
        correctionReconciliation: reconciliationState,
        sessionDateMismatchCount: z.number().int().nonnegative(),
        correctionAccountingDateAppliedOnce: z.literal(true),
        purchaseTransportIsInPhysicalCogs: z.literal(false),
      })
      .strict(),
    inventoryLosses: z
      .object({
        availability,
        writeOffCents: cents.nullable(),
        negativeCountAdjustmentCents: cents.nullable(),
        conversionLossCents: cents.nullable(),
        unknownCostCount: z.number().int().nonnegative().nullable(),
        disclosure: z.string().min(1),
      })
      .strict(),
    collections: z
      .object({
        availability,
        cashTenderEffectCents: cents.nullable(),
        cardTenderEffectCents: cents.nullable(),
        customerCreditTenderEffectCents: cents.nullable(),
        tenderQuality: availability,
        creditRepaymentsCollectedCents: cents.nullable(),
        creditRepaymentAvailability: availability,
        repaymentsAreRevenue: z.literal(false),
        cardRepaymentsCreateCashMovement: z.literal(false),
      })
      .strict(),
    reconciliation: z
      .object({
        sales: reconciliationState,
        physicalSalesCrossCheck: reconciliationState,
        expenseCorrections: reconciliationState,
        profitability: reconciliationState,
        credit: reconciliationState,
        tenders: availability,
        salesEvidence: reconciliationEvidence,
        profitabilityEvidence: reconciliationEvidence,
        creditEvidence: reconciliationEvidence,
      })
      .strict(),
    completeness: z
      .object({
        status: z.enum(['OK', 'PARTIAL', 'INCOMPLETE', 'NEEDS_ATTENTION', 'UNAVAILABLE']),
        physicalSales: availability,
        physicalCogs: availability,
        collections: availability,
        creditRepayments: availability,
        operatingExpenses: availability,
        inventoryLosses: availability,
        digitalSales: availability,
      })
      .strict(),
    provenance: z
      .array(
        z
          .object({
            component: z.string().min(1),
            source: z.string().min(1),
            contractVersion: z.number().int().positive(),
            rule: z.string().min(1),
          })
          .strict(),
      )
      .min(1),
    limitations: z.array(z.string().min(1)),
  })
  .strict()
  .superRefine((report, context) => {
    if (report.period.toExclusive <= report.period.from)
      context.addIssue({ code: 'custom', message: 'The report range must be non-empty.' });
    if (
      report.physicalCogs.availability !== 'AVAILABLE' &&
      report.physicalCogs.grossProfitCents !== null
    )
      context.addIssue({
        code: 'custom',
        message: 'Gross profit requires complete physical COGS.',
      });
    if (
      report.physicalCogs.availability !== 'AVAILABLE' &&
      report.physicalCogs.amountCents !== null
    )
      context.addIssue({ code: 'custom', message: 'Incomplete COGS must remain unavailable.' });
    if (
      report.physicalCogs.grossProfitAvailability !== 'AVAILABLE' &&
      report.physicalCogs.grossProfitCents !== null
    )
      context.addIssue({
        code: 'custom',
        message:
          'Gross profit must remain unavailable when its completeness is partial or unknown.',
      });
    if (
      report.reconciliation.physicalSalesCrossCheck === 'MISMATCH' &&
      (report.revenue.physicalNetRecognizedSalesCents !== null ||
        report.physicalCogs.grossProfitCents !== null)
    )
      context.addIssue({
        code: 'custom',
        message:
          'A failed physical sales cross-check must withhold dependent sales and gross profit.',
      });
    if (
      report.operatingExpenses.availability === 'INTEGRITY_ERROR' &&
      report.operatingExpenses.totalCents !== null
    )
      context.addIssue({
        code: 'custom',
        message: 'Expense totals must be withheld when expense source integrity fails.',
      });
    if (
      report.operatingExpenses.availability === 'INTEGRITY_ERROR' &&
      (report.operatingExpenses.originalCents !== null ||
        report.operatingExpenses.correctionDeltaCents !== null ||
        report.operatingExpenses.totalCents !== null)
    )
      context.addIssue({
        code: 'custom',
        message: 'All dependent expense amounts must be withheld when expense integrity fails.',
      });
    if (
      report.operatingExpenses.correctionReconciliation === 'MISMATCH' &&
      report.reconciliation.expenseCorrections !== 'MISMATCH'
    )
      context.addIssue({
        code: 'custom',
        message: 'Expense correction mismatch must be reconciled.',
      });
    if (
      report.operatingExpenses.sessionDateMismatchCount > 0 &&
      report.operatingExpenses.correctionReconciliation === 'PASS'
    )
      context.addIssue({
        code: 'custom',
        message: 'Expense date attribution mismatch must be disclosed.',
      });
    if (
      report.completeness.status === 'OK' &&
      (report.operatingExpenses.availability !== 'AVAILABLE' ||
        report.operatingExpenses.correctionReconciliation !== 'PASS' ||
        report.operatingExpenses.sessionDateMismatchCount > 0 ||
        ['MISMATCH', 'INCOMPLETE', 'UNAVAILABLE'].includes(
          report.reconciliation.expenseCorrections,
        ))
    )
      context.addIssue({ code: 'custom', message: 'Overall OK conflicts with expense quality.' });
    if (
      ['UNAVAILABLE', 'INTEGRITY_ERROR'].includes(report.operatingExpenses.availability) &&
      (report.operatingExpenses.originalCents !== null ||
        report.operatingExpenses.correctionDeltaCents !== null ||
        report.operatingExpenses.totalCents !== null)
    )
      context.addIssue({
        code: 'custom',
        message: 'Unavailable or compromised expense totals must be null.',
      });
    if (
      report.operatingExpenses.correctionReconciliation !== report.reconciliation.expenseCorrections
    )
      context.addIssue({ code: 'custom', message: 'Expense reconciliation fields must agree.' });
    if (
      report.operatingExpenses.sessionDateMismatchCount > 0 &&
      report.operatingExpenses.availability === 'AVAILABLE'
    )
      context.addIssue({
        code: 'custom',
        message: 'Date-attributed expense coverage cannot be complete.',
      });
  });
export type OwnerFinancialPerformanceV1 = z.infer<typeof ownerFinancialPerformanceV1Schema>;
