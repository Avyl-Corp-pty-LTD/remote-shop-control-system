import { z } from 'zod';

const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const instant = z.string().datetime({ offset: true });
const cents = z.string().regex(/^-?\d+$/u);
const classification = z.enum(['CONFIRMED', 'INCOMPLETE', 'UNAVAILABLE']);

const component = z
  .object({
    classification,
    reasons: z.array(z.string().min(1).max(300)).max(32),
    sources: z.array(z.string().min(1).max(96)).max(32),
  })
  .strict();

export const ownerFinancialPositionV1Schema = z
  .object({
    contractVersion: z.literal(1),
    report: z.literal('owner_financial_position_v1'),
    shopId: uuid,
    asOfBusinessDate: date,
    timezone: z.literal('Africa/Johannesburg'),
    currency: z.literal('ZAR'),
    snapshotAt: instant,
    completeness: z
      .object({
        classification,
        reasons: z.array(z.string().min(1).max(300)).max(64),
      })
      .strict(),
    cash: component
      .extend({
        recordedReceiptsCents: cents.nullable(),
        recordedOutflowsCents: cents.nullable(),
        recordedNetMovementCents: cents.nullable(),
        handedOverToCustodyCents: cents.nullable(),
        unreviewedCustodyCents: cents.nullable(),
        physicalCashOnHandCents: cents.nullable(),
        verifiedCountExpectedCents: cents.nullable(),
        verifiedCountVarianceCents: cents.nullable(),
        verifiedCountReviewStatus: z.enum(['NOT_COUNTED', 'NOT_APPLICABLE', 'OPEN', 'CLOSED']),
        verifiedCountAt: instant.nullable(),
      })
      .strict(),
    customerReceivables: component
      .extend({
        outstandingCents: cents.nullable(),
        openObligationCount: z.number().int().nonnegative().nullable(),
        customerCount: z.number().int().nonnegative().nullable(),
      })
      .strict(),
    inventory: component
      .extend({
        carryingValueCents: cents.nullable(),
        knownCostSubtotalCents: cents.nullable(),
        uncostedProductCount: z.number().int().nonnegative().nullable(),
        historicalValuationSupported: z.boolean(),
      })
      .strict(),
    recordedObligations: component
      .extend({
        totalCents: cents.nullable(),
        categories: z.array(z.string().min(1).max(64)).max(32),
      })
      .strict(),
    limitations: z.array(z.string().min(1).max(300)).max(64),
  })
  .strict()
  .superRefine((report, ctx) => {
    if (
      report.cash.classification === 'UNAVAILABLE' &&
      [
        report.cash.recordedReceiptsCents,
        report.cash.recordedOutflowsCents,
        report.cash.recordedNetMovementCents,
        report.cash.handedOverToCustodyCents,
        report.cash.unreviewedCustodyCents,
        report.cash.physicalCashOnHandCents,
        report.cash.verifiedCountExpectedCents,
        report.cash.verifiedCountVarianceCents,
      ].some((amount) => amount !== null)
    )
      ctx.addIssue({
        code: 'custom',
        path: ['cash'],
        message: 'Unavailable component amounts must be null.',
      });
    if (
      report.customerReceivables.classification === 'UNAVAILABLE' &&
      report.customerReceivables.outstandingCents !== null
    )
      ctx.addIssue({
        code: 'custom',
        path: ['customerReceivables'],
        message: 'Unavailable component amounts must be null.',
      });
    if (
      report.inventory.classification === 'UNAVAILABLE' &&
      [report.inventory.carryingValueCents, report.inventory.knownCostSubtotalCents].some(
        (amount) => amount !== null,
      )
    )
      ctx.addIssue({
        code: 'custom',
        path: ['inventory'],
        message: 'Unavailable component amounts must be null.',
      });
    if (
      report.recordedObligations.classification === 'UNAVAILABLE' &&
      report.recordedObligations.totalCents !== null
    )
      ctx.addIssue({
        code: 'custom',
        path: ['recordedObligations'],
        message: 'Unavailable component amounts must be null.',
      });
    if (
      report.inventory.classification !== 'CONFIRMED' &&
      report.inventory.carryingValueCents !== null
    )
      ctx.addIssue({
        code: 'custom',
        path: ['inventory', 'carryingValueCents'],
        message: 'Incomplete inventory cannot expose a total carrying value.',
      });
    const expected = [
      report.cash,
      report.customerReceivables,
      report.inventory,
      report.recordedObligations,
    ].some((item) => item.classification === 'UNAVAILABLE')
      ? 'UNAVAILABLE'
      : [
            report.cash,
            report.customerReceivables,
            report.inventory,
            report.recordedObligations,
          ].some((item) => item.classification === 'INCOMPLETE')
        ? 'INCOMPLETE'
        : 'CONFIRMED';
    if (report.completeness.classification !== expected)
      ctx.addIssue({
        code: 'custom',
        path: ['completeness', 'classification'],
        message: 'Overall classification must reflect every component.',
      });
  });

export type OwnerFinancialPositionV1 = z.infer<typeof ownerFinancialPositionV1Schema>;

export const ownerFinancialPositionExample: OwnerFinancialPositionV1 = {
  contractVersion: 1,
  report: 'owner_financial_position_v1',
  shopId: 'e7b87b40-4ee5-4fcb-8567-d1f0c80b8510',
  asOfBusinessDate: '2026-11-05',
  timezone: 'Africa/Johannesburg',
  currency: 'ZAR',
  snapshotAt: '2026-11-06T08:15:00Z',
  completeness: {
    classification: 'UNAVAILABLE',
    reasons: [
      'Inventory historical valuation and recorded shop obligations are not fully supported.',
    ],
  },
  cash: {
    classification: 'INCOMPLETE',
    reasons: [
      'Cash movements are supported; no verified closing count exists for the selected date.',
    ],
    sources: ['public.cash_movements', 'public.shop_sessions'],
    recordedReceiptsCents: '12500',
    recordedOutflowsCents: '3500',
    recordedNetMovementCents: '9000',
    handedOverToCustodyCents: '0',
    unreviewedCustodyCents: '0',
    physicalCashOnHandCents: null,
    verifiedCountExpectedCents: null,
    verifiedCountVarianceCents: null,
    verifiedCountReviewStatus: 'NOT_COUNTED',
    verifiedCountAt: null,
  },
  customerReceivables: {
    classification: 'CONFIRMED',
    reasons: [],
    sources: [
      'public.credit_obligations',
      'public.credit_repayment_allocations',
      'private.credit_obligation_reductions',
    ],
    outstandingCents: '4500',
    openObligationCount: 1,
    customerCount: 1,
  },
  inventory: {
    classification: 'UNAVAILABLE',
    reasons: [
      'No supported historical carrying-value snapshot is available for this example date.',
    ],
    sources: ['public.inventory_movements', 'private.inventory_cost_entries'],
    carryingValueCents: null,
    knownCostSubtotalCents: null,
    uncostedProductCount: null,
    historicalValuationSupported: false,
  },
  recordedObligations: {
    classification: 'UNAVAILABLE',
    reasons: ['No comprehensive authoritative shop-payable ledger is present.'],
    sources: [],
    totalCents: null,
    categories: [],
  },
  limitations: [
    'This is not a balance sheet; equity and total liabilities are not recorded comprehensively.',
  ],
};
