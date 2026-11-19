import { z } from 'zod';
import { ownerCashReportV1Schema } from './owner-reports';

const uuid = z.string().uuid();
const instant = z.string().datetime({ offset: true });
const localDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const cents = z.string().regex(/^-?\d+$/u);
const pageMeta = {
  contractVersion: z.literal(1),
  asOf: instant,
  status: z.literal('AVAILABLE'),
};

const ownerExpenseRowV1 = z
  .object({
    expenseId: uuid,
    sessionId: uuid,
    businessDate: localDate,
    recordedAt: instant,
    category: z.string().min(1).max(64),
    categoryLabel: z.string().min(1).max(80),
    isOperatingExpense: z.boolean(),
    paymentSource: z.enum(['till_cash', 'non_till']),
    amountCents: cents,
    description: z.string().min(1).max(200),
    actorRole: z.enum(['owner', 'worker']),
  })
  .strict();

export const ownerExpenseRegisterV1Schema = z
  .object({
    ...pageMeta,
    filters: z
      .object({
        fromDate: localDate.nullable(),
        toDateExclusive: localDate.nullable(),
        category: z.string().min(1).max(64).nullable(),
        paymentSource: z.enum(['till_cash', 'non_till']).nullable(),
      })
      .strict(),
    definition: z.literal(
      'Recorded immutable expenses only; no corrections or reversals are inferred.',
    ),
    items: z.array(ownerExpenseRowV1).max(100),
    hasMore: z.boolean(),
    nextCursor: z.object({ recordedAt: instant, expenseId: uuid }).strict().nullable(),
  })
  .strict();
export type OwnerExpenseRegisterV1 = z.infer<typeof ownerExpenseRegisterV1Schema>;

const ownerExpenseRowV2 = z
  .object({
    expenseId: uuid,
    sessionId: uuid.nullable(),
    provenance: z.enum(['SESSION', 'OFF_SESSION_OWNER']),
    businessDate: localDate,
    recordedAt: instant,
    category: z.string().min(1).max(64),
    categoryLabel: z.string().min(1).max(80),
    isOperatingExpense: z.boolean(),
    paymentSource: z.enum(['till_cash', 'non_till']),
    amountCents: cents,
    description: z.string().min(1).max(200),
    actorRole: z.enum(['owner', 'worker']),
  })
  .strict();

export const ownerExpenseRegisterV2Schema = z
  .object({
    contractVersion: z.literal(2),
    asOf: instant,
    status: z.literal('AVAILABLE'),
    filters: z
      .object({
        fromDate: localDate.nullable(),
        toDateExclusive: localDate.nullable(),
        category: z.string().min(1).max(64).nullable(),
        paymentSource: z.enum(['till_cash', 'non_till']).nullable(),
      })
      .strict(),
    definition: z.literal(
      'Recorded immutable expenses only; no corrections or reversals are inferred.',
    ),
    items: z.array(ownerExpenseRowV2).max(100),
    hasMore: z.boolean(),
    nextCursor: z.object({ recordedAt: instant, expenseId: uuid }).strict().nullable(),
  })
  .strict();
export type OwnerExpenseRegisterV2 = z.infer<typeof ownerExpenseRegisterV2Schema>;

const ownerExpenseCorrectionDisclosureV1 = z
  .object({
    correctionId: uuid,
    correctionOperationId: uuid,
    correctionType: z.enum([
      'erroneous_reversal',
      'duplicate_reversal',
      'category_correction',
      'amount_correction',
    ]),
    reason: z.string().min(1).max(200),
    originalAmountCents: cents,
    originalCategory: z.string().min(1).max(64),
    originalBusinessDate: localDate,
    correctedAmountCents: cents.nullable(),
    correctedCategory: z.string().min(1).max(64).nullable(),
    amountDeltaCents: cents,
    accountingDate: localDate,
    recordedAt: instant,
    actorUserId: uuid,
    effectiveAmountCents: cents,
    effectiveCategory: z.string().min(1).max(64),
  })
  .strict();

const ownerExpenseRowV3 = ownerExpenseRowV2
  .extend({
    ownerOperatingExpense: z.boolean(),
    effectiveAmountCents: cents,
    effectiveCategory: z.string().min(1).max(64),
    correction: ownerExpenseCorrectionDisclosureV1.nullable(),
  })
  .strict();

export const ownerExpenseRegisterV3Schema = ownerExpenseRegisterV2Schema
  .extend({
    contractVersion: z.literal(3),
    definition: z.literal(
      'Original immutable expenses with separately disclosed Owner bookkeeping corrections.',
    ),
    items: z.array(ownerExpenseRowV3).max(100),
  })
  .strict();
export type OwnerExpenseRegisterV3 = z.infer<typeof ownerExpenseRegisterV3Schema>;

const ownerSessionHistoryRowV1 = z
  .object({
    sessionId: uuid,
    businessDate: localDate,
    state: z.enum(['OPEN', 'ACTIVE', 'CLOSING', 'CLOSED']),
    openedAt: instant,
    closedAt: instant.nullable(),
    closeMode: z.enum(['normal', 'exception']).nullable(),
    cashCloseStatus: z.enum(['satisfied', 'missing_excepted']).nullable(),
    stockCloseStatus: z.enum(['satisfied', 'grandfathered_exempt', 'missing_excepted']).nullable(),
    basisSource: z.enum(['opening_float', 'prior_count', 'carried_uncounted', 'none']).nullable(),
    expectedCashCents: cents.nullable(),
    countedCashCents: cents.nullable(),
    varianceCents: cents.nullable(),
    countedAt: instant.nullable(),
    reviewState: z.enum(['NOT_COUNTED', 'NOT_APPLICABLE', 'OPEN', 'CLOSED']),
    missingCount: z.boolean(),
  })
  .strict();

export const ownerSessionHistoryV1Schema = z
  .object({
    ...pageMeta,
    items: z.array(ownerSessionHistoryRowV1).max(100),
    hasMore: z.boolean(),
    nextCursor: z
      .object({ businessDate: localDate, openedAt: instant, sessionId: uuid })
      .strict()
      .nullable(),
  })
  .strict();
export type OwnerSessionHistoryV1 = z.infer<typeof ownerSessionHistoryV1Schema>;

export const ownerLastVerifiedCashV1Schema = z.discriminatedUnion('availability', [
  z
    .object({
      ...pageMeta,
      availability: z.literal('AVAILABLE'),
      sessionId: uuid,
      businessDate: localDate,
      sessionClosedAt: instant,
      countedAt: instant,
      countId: uuid,
      countedCashCents: cents,
      expectedCashCents: cents.nullable(),
      varianceCents: cents.nullable(),
      basisSource: z.enum(['opening_float', 'prior_count', 'carried_uncounted', 'none']),
    })
    .strict(),
  z
    .object({
      ...pageMeta,
      availability: z.literal('NO_VERIFIED_CASH'),
      sessionId: z.null(),
      businessDate: z.null(),
      sessionClosedAt: z.null(),
      countedAt: z.null(),
      countId: z.null(),
      countedCashCents: z.null(),
      expectedCashCents: z.null(),
      varianceCents: z.null(),
      basisSource: z.null(),
    })
    .strict(),
]);
export type OwnerLastVerifiedCashV1 = z.infer<typeof ownerLastVerifiedCashV1Schema>;

/**
 * Provenance of the cash basis carried across the closing-regime cutover. It points at an existing count; the
 * reader never carries a computed balance and the evidence class names only what the record is.
 */
export const ownerCashCutoverProvenanceV1Schema = z.discriminatedUnion('anchored', [
  z.object({ ...pageMeta, anchored: z.literal(false) }).strict(),
  z
    .object({
      ...pageMeta,
      anchored: z.literal(true),
      evidenceClass: z.literal('legacy_regime_1'),
      anchorCountId: uuid,
      anchorSessionId: uuid,
      anchorBusinessDate: localDate,
      countedCents: cents,
      selectedAt: instant,
      supersededBySessionId: uuid.nullable(),
      supersededBySessionBusinessDate: localDate.nullable(),
    })
    .strict(),
]);
export type OwnerCashCutoverProvenanceV1 = z.infer<typeof ownerCashCutoverProvenanceV1Schema>;

const ownerCreditCustomerV1 = z
  .object({
    customerRef: z.string().min(1).max(24),
    name: z.string().max(120).nullable(),
    surname: z.string().max(120).nullable(),
    outstandingCents: cents,
    overdueCents: cents,
    oldestOpenDueOn: localDate.nullable(),
    banActive: z.boolean(),
    banUntilExclusive: localDate.nullable(),
    availableHeadroomCents: cents,
    eligibilityReason: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u),
  })
  .strict();

export const ownerCreditCustomersPageV1Schema = z
  .object({
    ...pageMeta,
    items: z.array(ownerCreditCustomerV1).max(100),
    hasMore: z.boolean(),
    nextCursor: z
      .string()
      .regex(/^[0-9a-f]{32}$/u)
      .nullable(),
  })
  .strict();
export type OwnerCreditCustomersPageV1 = z.infer<typeof ownerCreditCustomersPageV1Schema>;

export const ownerCashReportV2Schema = ownerCashReportV1Schema
  .omit({ definitionVersion: true })
  .extend({
    definitionVersion: z.literal(2),
    qualityDisclosure: z
      .object({
        missingCountSessions: z.number().int().nonnegative(),
        exceptionCloses: z.number().int().nonnegative(),
        unreviewedVariances: z.number().int().nonnegative(),
        pendingCashAffectingOperations: z.number().int().nonnegative(),
        needsAttentionOperations: z.number().int().nonnegative(),
        possibleUnsyncedActivity: z.boolean(),
      })
      .strict(),
  })
  .strict();
export type OwnerCashReportV2 = z.infer<typeof ownerCashReportV2Schema>;

export const ownerCashReportV3Schema = ownerCashReportV2Schema
  .extend({
    financialActivity: z
      .object({
        status: z.enum(['NO_FINANCIAL_ACTIVITY', 'NO_SESSIONS', 'AVAILABLE']),
        offSessionOperatingExpenseCents: cents,
        offSessionExpenseCount: z.number().int().nonnegative(),
        totalOperatingExpenseCents: cents,
      })
      .strict(),
  })
  .strict();
export type OwnerCashReportV3 = z.infer<typeof ownerCashReportV3Schema>;

export const ownerCashReportV4Schema = ownerCashReportV3Schema
  .extend({
    financialActivity: ownerCashReportV3Schema.shape.financialActivity.extend({
      expenseCorrectionActivity: z
        .object({
          correctionCount: z.number().int().nonnegative(),
          originalGrossExpenseCents: cents,
          periodAdjustmentCents: cents,
          adjustedOperatingExpenseCents: cents,
          categoryDeltas: z
            .array(z.object({ category: z.string().min(1).max(64), deltaCents: cents }).strict())
            .max(64),
        })
        .strict(),
    }),
  })
  .strict();
export type OwnerCashReportV4 = z.infer<typeof ownerCashReportV4Schema>;

export const ownerCashReportV5Schema = ownerCashReportV4Schema
  .omit({ definitionVersion: true })
  .extend({
    definitionVersion: z.literal(5),
    custody: z
      .object({
        cashRemovedFromTillCents: cents,
        bankDeliveryReportedCents: cents,
        ownerReviewedCents: cents,
        settlementConfirmedCents: z.literal('0'),
      })
      .strict(),
  })
  .strict();
export type OwnerCashReportV5 = z.infer<typeof ownerCashReportV5Schema>;
