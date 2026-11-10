import { z } from 'zod';
import { containsControlOrFormatCharacter } from './expense-policy.ts';
import { containsIdLikeDigitSequence } from './privacy.ts';

export const EFFECT_RISK = [
  'NO_EXTERNAL_EFFECT',
  'POSSIBLE_CASH_CUSTODY',
  'POSSIBLE_EXTERNAL_PAYMENT',
  'POSSIBLE_PHYSICAL_GOODS',
  'POSSIBLE_COMBINED',
  'UNKNOWN_EFFECT',
] as const;
export type EffectRisk = (typeof EFFECT_RISK)[number];

const safeText = z
  .string()
  .min(1)
  .max(80)
  .refine((value) => !containsControlOrFormatCharacter(value))
  .refine((value) => !containsIdLikeDigitSequence(value));

// Sprint 13.2B refund values emitted by owner_attention_page, owner_activity_page and
// owner_home_summary (F-1). These are the canonical client allow-lists; the static drift test
// compares them with the 13.2B SQL source.

/** Exact parent reasons emitted by the 13.2B owner_attention_page projection. */
export const REFUND_ATTENTION_PARENT_REASON_CODES = [
  'refund_attempt_unresolved',
  'refund_financial_finalization_pending',
  'refund_authorizer_revoked',
] as const;

/** Exact child reasons emitted by the filtered attempt child query. */
export const REFUND_ATTENTION_CHILD_REASON_CODES = [
  'refund_attempt_unresolved',
  'refund_attempt_executed',
] as const;

/**
 * Refund reasons accepted by the shared Attention contract: every parent reason plus
 * `refund_attempt_<outcome>` for each value of the attempt-outcome CHECK domain (design §12.1, as
 * discovered by DRIFT-T2). The strict refund item schema keeps the exactly emitted child set.
 */
export const REFUND_ATTENTION_REASON_CODES = [
  'refund_attempt_unresolved',
  'refund_financial_finalization_pending',
  'refund_authorizer_revoked',
  'refund_attempt_executed',
  'refund_attempt_not_executed',
] as const;

export const REFUND_ATTENTION_EFFECT_RISKS = [
  'POSSIBLE_COMBINED',
  'POSSIBLE_CASH_CUSTODY',
  'POSSIBLE_EXTERNAL_PAYMENT',
] as const;

export const REFUND_ATTENTION_ACTION_ROUTES = ['refund'] as const;
export const REFUND_ATTENTION_CANONICAL_REF_KINDS = [
  'refund_authorization',
  'refund_attempt',
] as const;

export const REFUND_AUTHORIZATION_STATES = [
  'authorized',
  'executing',
  'executed',
  'completed',
  'cancelled',
] as const;
export const REFUND_ATTEMPT_OUTCOMES = ['unresolved', 'executed', 'not_executed'] as const;
export const REFUND_ATTEMPT_REPORT_OUTCOMES = ['executed', 'not_executed', 'uncertain'] as const;

export const REFUND_ACTIVITY_CANONICAL_REF_KINDS = ['refund_authorization'] as const;
export const REFUND_ACTIVITY_EVENT_TYPES = [
  'sale.refund.authorized',
  'sale.refund.executing',
  'sale.refund.executed',
  'sale.refund.completed',
  'sale.refund.cancelled',
  'sale.refund.attempt_started',
  'sale.refund.attempt_reported',
] as const;

export const REFUND_ACTIVITY_SUMMARY_CODES = [
  'refund_state_changed',
  'refund_attempt_started',
  'refund_attempt_executed',
  'refund_attempt_not_executed',
  'refund_attempt_uncertain',
] as const;

export const REFUND_LIFECYCLE_KEYS = [
  'unresolvedAttempts',
  'executedNotCompleted',
  'revokedAuthorizerUntouched',
  'nearExpiry',
] as const;

/** Home refund lifecycle counts; parsed in isolation by the Home tile (design §12.1). */
export const refundLifecycleSchema = z
  .object({
    unresolvedAttempts: z.number().int().nonnegative(),
    executedNotCompleted: z.number().int().nonnegative(),
    revokedAuthorizerUntouched: z.number().int().nonnegative(),
    nearExpiry: z.number().int().nonnegative(),
  })
  .strict();
export type RefundLifecycle = z.infer<typeof refundLifecycleSchema>;

export const attentionTypeSchema = z.enum([
  'C1',
  'A1',
  'A2',
  'W7',
  'A3',
  'A4',
  'W1',
  'A6',
  'A7',
  'A8',
  'A9',
  'W4',
  'W2',
  'W3',
  'I1',
  'W5',
  'W6',
  'W8',
]);
export const attentionSeveritySchema = z.enum([
  'CRITICAL',
  'ACTION_REQUIRED',
  'WARNING',
  'INFORMATIONAL',
]);
export const attentionReasonCodeSchema = z.enum([
  'operation_needs_attention',
  'awaiting_dependencies',
  'closing_blocked_by_operation',
  'cash_count_missing',
  'stock_count_missing',
  'cash_variance_unreviewed',
  'cash_variance_reopened',
  'deposit_variance',
  'custody_outstanding',
  'stock_discrepancy_unresolved',
  'stock_discrepancy_blocked',
  'negative_expected_stock',
  'excess_delivery',
  'overdue_obligation',
  'credit_ban_active',
  'low_stock',
  'out_of_stock',
  'unthresholded_product',
  'worker_checkin_stale',
  'worker_pending_work',
  'device_not_enrolled',
  'worker_checkin_unknown',
  'basis_unverified',
  'owner_acknowledged',
  'partially_verified',
  'device_claim_registered',
  ...REFUND_ATTENTION_REASON_CODES,
]);
export const attentionCanonicalRefSchema = z
  .object({
    kind: z.enum([
      'operation',
      'shop_session',
      'cash_count',
      'deposit',
      'cash_deposit_request',
      'stock_count',
      'product',
      'shop',
      'customer',
      'device',
      'receipt_report',
      'inventory_movement',
      'operation_resolution',
      'local_recovery_claim',
      ...REFUND_ATTENTION_CANONICAL_REF_KINDS,
    ]),
    id: z.string().uuid(),
    sessionId: z.string().uuid().optional(),
    attemptSeq: z.number().int().min(1).max(2_147_483_647).optional(),
    saleId: z.string().uuid().optional(),
  })
  .strict();

const attentionParamsSchema = z
  .object({
    amountCents: z
      .string()
      .regex(/^-?(0|[1-9][0-9]{0,37})$/)
      .optional(),
    quantityThousandths: z
      .string()
      .regex(/^-?(0|[1-9][0-9]{0,37})$/)
      .optional(),
    productName: safeText.optional(),
    customerName: safeText.optional(),
    businessDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    reasonCode: attentionReasonCodeSchema.optional(),
    payloadVersion: z.number().int().min(1).max(2_147_483_647).optional(),
    productCount: z.number().int().nonnegative().optional(),
    smallInteger: z.number().int().min(0).max(10_000).nullable().optional(),
  })
  .strict();

const attentionChildReasonSchema = z
  .object({
    reasonCode: attentionReasonCodeSchema,
    canonicalRef: attentionCanonicalRefSchema,
    severity: attentionSeveritySchema,
  })
  .strict();

export const attentionEnvelopeSchema = z
  .object({
    attentionId: z.string().regex(/^[a-z][a-z0-9:_-]{0,127}$/),
    type: attentionTypeSchema,
    severity: attentionSeveritySchema,
    effectRisk: z.enum(EFFECT_RISK).nullable(),
    status: z.literal('OPEN'),
    openedAt: z.string().datetime({ offset: true }),
    canonicalRef: attentionCanonicalRefSchema,
    titleCode: attentionTypeSchema,
    params: attentionParamsSchema,
    childReasons: z.array(attentionChildReasonSchema).max(10),
    actionRoute: z.enum([
      'attention',
      'cash',
      'stock',
      'credit',
      'sales',
      'system',
      ...REFUND_ATTENTION_ACTION_ROUTES,
    ]),
    quality: z.enum(['GOOD', 'INCOMPLETE', 'UNKNOWN', 'NEEDS_ATTENTION']),
    sourceLatestAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();

export type AttentionEnvelope = z.infer<typeof attentionEnvelopeSchema>;

const decimalText = z.string().regex(/^-?(0|[1-9][0-9]{0,37})$/);
const instant = z.string().datetime({ offset: true });
const sessionWindowSchema = z
  .object({
    sessionIds: z.array(z.string().uuid()).max(30),
    count: z.number().int().min(0).max(30),
    inProgress: z.boolean(),
    orderUncertain: z.boolean(),
  })
  .strict();

/** Canonical session order and server-owned TODAY/7/30 window membership. */
export const ownerSessionWindowsSchema = z
  .object({
    asOf: instant,
    status: z.enum(['AVAILABLE', 'NO_CURRENT_BUSINESS_SESSION']),
    currentSession: z
      .object({
        sessionId: z.string().uuid(),
        state: z.enum(['OPEN', 'ACTIVE', 'CLOSING', 'CLOSED']),
        businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        openedAt: instant,
        closedAt: instant.nullable(),
        ordinal: z.number().int().positive().nullable(),
        orderBasis: z.enum(['allocated', 'backfilled_proven', 'unknown']),
        inProgress: z.boolean(),
        continuesPastMidnight: z.boolean(),
      })
      .strict()
      .nullable(),
    windows: z
      .object({
        TODAY: sessionWindowSchema.nullable(),
        '7_TRADING_SESSIONS': sessionWindowSchema.nullable(),
        '30_TRADING_SESSIONS': sessionWindowSchema.nullable(),
      })
      .strict(),
    sessionCount: z.number().int().min(0),
  })
  .strict();
export type OwnerSessionWindows = z.infer<typeof ownerSessionWindowsSchema>;

/** Exact cents and average numerator/denominator from accepted canonical Sales. */
export const ownerSalesSummarySchema = z
  .object({
    asOf: instant,
    status: z.enum([
      'AVAILABLE',
      'NO_CURRENT_BUSINESS_SESSION',
      'NO_TRADING_SESSIONS',
      'UNAVAILABLE',
    ]),
    quality: z.enum(['GOOD', 'INCOMPLETE', 'UNKNOWN', 'NEEDS_ATTENTION']),
    window: z.enum(['TODAY', '7_TRADING_SESSIONS', '30_TRADING_SESSIONS']),
    grossSalesCents: decimalText.nullable(),
    transactionCount: z.number().int().min(0).nullable(),
    cashCents: decimalText.nullable(),
    cardCents: decimalText.nullable(),
    creditCents: decimalText.nullable(),
    unallocatedTenderCents: decimalText.nullable(),
    averageBasketNumeratorCents: decimalText.nullable(),
    averageBasketDenominator: z.number().int().min(0).nullable(),
    sessions: z
      .array(
        z
          .object({
            sessionId: z.string().uuid(),
            state: z.enum(['OPEN', 'ACTIVE', 'CLOSING', 'CLOSED']),
            businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
            grossSalesCents: decimalText,
            transactionCount: z.number().int().min(0),
            inProgress: z.boolean(),
          })
          .strict(),
      )
      .max(30),
    topProductsByQuantity: z
      .array(
        z
          .object({
            productId: z.string().uuid(),
            productName: safeText,
            unitCode: z.string().min(1).max(32),
            quantityThousandths: decimalText,
            grossSalesCents: decimalText,
          })
          .strict(),
      )
      .max(20),
    topProductsByRevenue: z
      .array(
        z
          .object({
            productId: z.string().uuid(),
            productName: safeText,
            unitCode: z.string().min(1).max(32),
            quantityThousandths: decimalText,
            grossSalesCents: decimalText,
          })
          .strict(),
      )
      .max(20),
    recentSales: z
      .array(
        z
          .object({
            saleId: z.string().uuid(),
            sessionId: z.string().uuid(),
            recordedAt: instant,
            grossCents: decimalText,
            cashCents: decimalText,
            cardCents: decimalText,
            creditCents: decimalText,
            unallocatedTenderCents: decimalText,
            actorRole: z.enum(['owner', 'worker']),
          })
          .strict(),
      )
      .max(20),
  })
  .strict();
export type OwnerSalesSummary = z.infer<typeof ownerSalesSummarySchema>;

export const ownerFreshnessSummarySchema = z
  .object({
    asOf: instant,
    status: z.literal('AVAILABLE'),
    quality: z.enum(['GOOD', 'INCOMPLETE', 'UNKNOWN', 'NEEDS_ATTENTION']),
    lastOperationAt: instant.nullable(),
    devices: z
      .array(
        z
          .object({
            deviceId: z.string().uuid(),
            observedAt: instant.nullable(),
            deviceLabel: safeText.nullable(),
            appVersion: z.string().max(32).nullable(),
            reportedPendingCount: z
              .string()
              .regex(/^(0|[1-9][0-9]{0,4})$/)
              .nullable(),
            enrolled: z.boolean(),
            freshness: z.enum(['CURRENT', 'RECENT', 'STALE', 'UNKNOWN']),
          })
          .strict(),
      )
      .max(20),
  })
  .strict();
export type OwnerFreshnessSummary = z.infer<typeof ownerFreshnessSummarySchema>;

/** Shop-scoped Worker freshness facts. Sign-in, sessions and activity never imply presence. */
export const ownerOperationsWorkforceV1Schema = z
  .object({
    asOf: instant,
    status: z.literal('AVAILABLE'),
    shopId: z.string().uuid(),
    workers: z
      .array(
        z
          .object({
            workerUserId: z.string().uuid(),
            displayName: z.string().min(1).max(80),
            lastSignedInAt: instant.nullable(),
            latestSession: z
              .object({
                sessionId: z.string().uuid(),
                state: z.enum(['OPEN', 'ACTIVE', 'CLOSING', 'CLOSED']),
                openedAt: instant,
              })
              .strict()
              .nullable(),
            lastActivityAt: instant.nullable(),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();
export type OwnerOperationsWorkforceV1 = z.infer<typeof ownerOperationsWorkforceV1Schema>;

export const ownerAttentionPageSchema = z
  .object({
    asOf: instant,
    status: z.literal('AVAILABLE'),
    items: z.array(attentionEnvelopeSchema).max(100),
    count: z.number().int().min(0),
    totals: z
      .object({
        openParents: z.number().int().nonnegative(),
        critical: z.number().int().nonnegative(),
        actionRequired: z.number().int().nonnegative(),
        warning: z.number().int().nonnegative(),
        informational: z.number().int().nonnegative(),
        actionable: z.number().int().nonnegative(),
        categories: z
          .object({
            cashIntegrity: z.number().int().nonnegative(),
            stockIntegrity: z.number().int().nonnegative(),
            unresolvedOperations: z.number().int().nonnegative(),
            credit: z.number().int().nonnegative(),
            stockLevel: z.number().int().nonnegative(),
            freshness: z.number().int().nonnegative(),
          })
          .strict(),
        effectRisk: z
          .object({
            NO_EXTERNAL_EFFECT: z.number().int().nonnegative(),
            POSSIBLE_CASH_CUSTODY: z.number().int().nonnegative(),
            POSSIBLE_EXTERNAL_PAYMENT: z.number().int().nonnegative(),
            POSSIBLE_PHYSICAL_GOODS: z.number().int().nonnegative(),
            POSSIBLE_COMBINED: z.number().int().nonnegative(),
            UNKNOWN_EFFECT: z.number().int().nonnegative(),
          })
          .strict(),
      })
      .strict(),
    hasMore: z.boolean(),
    nextCursor: z
      .object({
        severityRank: z.number().int().min(1).max(4),
        categoryRank: z.number().int().min(1).max(6),
        openedAt: instant,
        attentionId: z.string().min(1).max(128),
      })
      .strict()
      .nullable(),
  })
  .strict();
export type OwnerAttentionPage = z.infer<typeof ownerAttentionPageSchema>;

/**
 * Strict Attention page metadata with items left for per-item parsing, so one unrecognised item
 * cannot hide the rest of the page (fail-visible parsing, design §12.1).
 */
export const ownerAttentionPageEnvelopeSchema = ownerAttentionPageSchema
  .extend({ items: z.array(z.unknown()).max(100) })
  .strict();

const exactMoneyText = z.string().regex(/^-?(0|[1-9][0-9]{0,37})$/);
export const ownerCashVarianceSubjectSchema = z
  .object({
    asOf: z.string().datetime({ offset: true }),
    countId: z.string().uuid(),
    sessionId: z.string().uuid(),
    closingAttemptSeq: z.number().int().min(1).max(2_147_483_647),
    businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    sessionOrdinal: z.number().int().positive().nullable(),
    recordedAt: z.string().datetime({ offset: true }),
    countedCents: exactMoneyText,
    expectedCents: exactMoneyText.nullable(),
    varianceCents: exactMoneyText.nullable(),
    effective: z.boolean(),
    reviewable: z.boolean(),
    ineligibleReason: z.enum(['SUPERSEDED', 'NO_EXPECTED_BASIS', 'ZERO_VARIANCE']).nullable(),
    attemptStatus: z.enum(['CLOSED_SESSION', 'CURRENT_ATTEMPT', 'ABORTED_ATTEMPT']),
  })
  .strict();
export type OwnerCashVarianceSubject = z.infer<typeof ownerCashVarianceSubjectSchema>;

const cashReviewStateFields = z.object({
  revision: z.number().int().nonnegative(),
  disposition: z.enum(['REVIEWED', 'REOPENED']).nullable(),
  status: z.enum(['OPEN', 'CLOSED']),
  recordedAt: z.string().datetime({ offset: true }).nullable(),
  supersedesRevision: z.number().int().positive().nullable(),
});
// actor_user_id exists in the trusted server response for audit purposes. Strip
// it at the parsing boundary so it never enters query data or component props.
export const ownerCashVarianceReviewStateSchema = z.preprocess((value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const safe = { ...(value as Record<string, unknown>) };
  const recordedAt = safe.recorded_at;
  const supersedesRevision = safe.supersedes_revision;
  delete safe.actor_user_id;
  delete safe.actorUserId;
  delete safe.recorded_at;
  delete safe.supersedes_revision;
  return {
    ...safe,
    disposition: safe.disposition ?? null,
    recordedAt: safe.recordedAt ?? recordedAt ?? null,
    supersedesRevision: safe.supersedesRevision ?? supersedesRevision ?? null,
  };
}, cashReviewStateFields.strict());
export type OwnerCashVarianceReviewState = z.infer<typeof ownerCashVarianceReviewStateSchema>;

export const ownerCashVarianceReviewCommandResultSchema = z
  .object({
    outcome: z.enum(['ACCEPTED', 'REJECTED', 'CONFLICT']),
    code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    revision: z.number().int().positive().nullable(),
    current: ownerCashVarianceReviewStateSchema.optional(),
  })
  .strict();
export type OwnerCashVarianceReviewCommandResult = z.infer<
  typeof ownerCashVarianceReviewCommandResultSchema
>;

export const ownerActivityPageSchema = z
  .object({
    asOf: instant,
    status: z.literal('AVAILABLE'),
    items: z
      .array(
        z
          .object({
            eventType: z.string().regex(/^[a-z][a-z0-9_.]{0,63}$/),
            actorRole: z.enum(['owner', 'worker', 'system', 'unknown']),
            serverTime: instant,
            canonicalRef: z
              .object({
                kind: z.enum([
                  'shop_session',
                  'sale',
                  'operation',
                  'deposit',
                  'cash_count',
                  'stock_count',
                  'customer',
                  'product',
                  'operation_resolution',
                  'local_recovery_claim',
                  ...REFUND_ACTIVITY_CANONICAL_REF_KINDS,
                ]),
                id: z.string().uuid(),
              })
              .strict(),
            summaryCode: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
            amountCents: z
              .string()
              .regex(/^-?(0|[1-9][0-9]{0,37})$/)
              .nullable()
              .optional(),
            actorUserId: z.string().uuid().nullable().optional(),
          })
          .strict(),
      )
      .max(100),
    limit: z.number().int().min(1).max(100),
    hasMore: z.boolean(),
    nextCursor: z
      .object({ serverTime: instant, eventId: z.string().min(1).max(80) })
      .strict()
      .nullable(),
  })
  .strict();
export type OwnerActivityPage = z.infer<typeof ownerActivityPageSchema>;

const exactCents = z.string().regex(/^-?(0|[1-9][0-9]{0,37})$/);
const exactThousandths = z.string().regex(/^-?(0|[1-9][0-9]{0,37})$/);
const dataQuality = z.enum(['GOOD', 'INCOMPLETE', 'UNKNOWN', 'NEEDS_ATTENTION']);

export const ownerCashSummarySchema = z
  .object({
    asOf: instant,
    status: z.enum(['AVAILABLE', 'NO_CURRENT_BUSINESS_SESSION', 'UNAVAILABLE']),
    quality: dataQuality,
    sessionId: z.string().uuid().nullable().optional(),
    basisState: z.enum(['NOT_ESTABLISHED', 'EXPECTED_UNKNOWN', 'ESTABLISHED']).optional(),
    basisSource: z.string().max(64).nullable().optional(),
    expectedCents: exactCents.nullable().optional(),
    retainedTargetCents: exactCents.nullable().optional(),
    expectedDepositCents: exactCents.nullable().optional(),
    movementNetCents: exactCents.nullable().optional(),
    countState: z.enum(['NOT_SUBMITTED', 'SUBMITTED', 'NOT_APPLICABLE']).optional(),
    possibleUnsynced: z.boolean().optional(),
    latestCount: z
      .object({
        countId: z.string().uuid(),
        attemptSeq: z.number().int().positive(),
        countedCents: exactCents,
        expectedCents: exactCents.nullable(),
        varianceCents: exactCents.nullable(),
        recordedAt: instant,
        review: z
          .object({
            status: z.enum(['OPEN', 'CLOSED', 'NOT_APPLICABLE']),
            disposition: z.enum(['REVIEWED', 'REOPENED']).nullable(),
          })
          .strict(),
      })
      .strict()
      .nullable()
      .optional(),
    deposits: z
      .array(
        z
          .object({
            depositId: z.string().uuid(),
            recordedAt: instant,
            bankedOn: z.string().date(),
            expectedCents: exactCents,
            actualCents: exactCents,
            varianceCents: exactCents,
          })
          .strict(),
      )
      .max(20)
      .optional(),
    movementTotals: z
      .object({
        cashSalesCents: exactCents,
        cashExpensesCents: exactCents,
        depositsCents: exactCents,
        repaymentsCents: exactCents,
        cashCorrectionsNetCents: exactCents,
        cashRefundsNetCents: exactCents.optional(),
      })
      .strict()
      .optional(),
    openRefundLifecycleItems: z.number().int().min(0).optional(),
    awaitingCashOperations: z.number().int().min(0).optional(),
    sourceAsOf: instant.optional(),
  })
  .strict();
export type OwnerCashSummary = z.infer<typeof ownerCashSummarySchema>;

export const cashDepositCustodyEventV1Schema = z
  .object({
    eventId: z.string().uuid(),
    eventSeq: z.number().int().positive(),
    type: z.enum([
      'REQUESTED',
      'APPROVED',
      'REJECTED',
      'CANCELLED',
      'HANDED_OVER',
      'DELIVERY_REPORTED',
      'OWNER_REVIEWED',
    ]),
    actorUserId: z.string().uuid(),
    actorRole: z.enum(['owner', 'worker']),
    amountCents: exactCents.nullable(),
    custodianUserId: z.string().uuid().nullable(),
    giverUserId: z.string().uuid().nullable(),
    bankReference: z.string().nullable(),
    evidenceMetadata: z.string().nullable(),
    reviewOutcome: z.enum(['ACCEPTED', 'INSUFFICIENT']).nullable(),
    note: z.string().nullable(),
    recordedAt: instant,
  })
  .strict();
export const cashDepositCustodyItemV1Schema = z
  .object({
    requestId: z.string().uuid(),
    sessionId: z.string().uuid(),
    requesterUserId: z.string().uuid(),
    custodianUserId: z.string().uuid().nullable(),
    amountCents: exactCents,
    state: z.enum([
      'REQUESTED',
      'APPROVED',
      'REJECTED',
      'CANCELLED',
      'HANDED_OVER',
      'DELIVERY_REPORTED',
      'OWNER_REVIEWED',
    ]),
    selfReported: z.boolean(),
    handoverAt: instant.nullable(),
    timeline: z.array(cashDepositCustodyEventV1Schema),
  })
  .strict();
export const cashDepositCustodyReaderV1Schema = z
  .object({
    contractVersion: z.literal(1),
    asOf: instant,
    items: z.array(cashDepositCustodyItemV1Schema),
  })
  .strict();
export const cashDepositEligibleCustodiansV1Schema = z
  .object({
    contractVersion: z.literal(1),
    asOf: instant,
    items: z.array(
      z.object({ userId: z.string().uuid(), role: z.enum(['owner', 'worker']) }).strict(),
    ),
  })
  .strict();
export const ownerCashSummaryV2Schema = ownerCashSummarySchema.extend({
  contractVersion: z.literal(2),
  custody: z
    .object({
      outstandingHandoverCents: exactCents,
      items: z.array(cashDepositCustodyItemV1Schema),
    })
    .strict(),
});

export const ownerStockSummarySchema = z
  .object({
    asOf: instant,
    sourceAsOf: instant.nullable(),
    status: z.enum(['AVAILABLE', 'UNAVAILABLE']),
    quality: dataQuality,
    countState: z
      .enum([
        'NO_CLOSING_IN_PROGRESS',
        'NOT_SUBMITTED',
        'SUBMITTED',
        'DISCREPANCY',
        'BLOCKED',
        'RECONCILIATION_REQUIRED',
        'RECONCILED',
      ])
      .nullable(),
    countSessionId: z.string().uuid().nullable(),
    closingAttemptSeq: z.number().int().positive().nullable(),
    counts: z
      .object({
        physical: z.number().int().nonnegative(),
        active: z.number().int().nonnegative(),
        inactive: z.number().int().nonnegative(),
        negative: z.number().int().nonnegative(),
        notInitialized: z.number().int().nonnegative(),
        sellable: z.number().int().nonnegative(),
        inStockWithThreshold: z.number().int().nonnegative(),
        outOfStock: z.number().int().nonnegative(),
        lowStock: z.number().int().nonnegative(),
        missingThreshold: z.number().int().nonnegative(),
      })
      .strict()
      .nullable(),
    unresolvedDiscrepancyCount: z.number().int().nonnegative().nullable(),
    reconciliationRequiredCount: z.number().int().nonnegative().nullable(),
    receivingExceptionCount: z.number().int().nonnegative().nullable(),
    inTransitThousandths: exactThousandths.nullable(),
    possibleUnsynced: z.boolean().nullable(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.status === 'AVAILABLE') {
      if (
        value.sourceAsOf === null ||
        value.countState === null ||
        value.counts === null ||
        value.unresolvedDiscrepancyCount === null ||
        value.reconciliationRequiredCount === null ||
        value.receivingExceptionCount === null ||
        value.inTransitThousandths === null
      )
        ctx.addIssue({ code: 'custom', message: 'Available Stock requires headline facts.' });
    } else if (
      value.sourceAsOf !== null ||
      value.countState !== null ||
      value.counts !== null ||
      value.unresolvedDiscrepancyCount !== null ||
      value.reconciliationRequiredCount !== null ||
      value.receivingExceptionCount !== null ||
      value.inTransitThousandths !== null
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'Unavailable Stock cannot contain zero-like facts.',
      });
    }
  });
export type OwnerStockSummary = z.infer<typeof ownerStockSummarySchema>;

export const ownerCreditSummarySchema = z
  .object({
    asOf: instant,
    asOfDate: z.string().date().nullable(),
    status: z.enum(['AVAILABLE', 'UNAVAILABLE']),
    quality: dataQuality,
    outstandingCents: exactCents.nullable(),
    customerCount: z.number().int().nonnegative().nullable(),
    overdueCents: exactCents.nullable(),
    overdueCustomers: z.number().int().nonnegative().nullable(),
    bannedCustomers: z.number().int().nonnegative().nullable(),
    repaymentsCurrentSessionCents: exactCents.nullable(),
    customersWithHeadroom: z.number().int().nonnegative().nullable(),
    recentCreditSales: z
      .array(
        z
          .object({
            saleId: z.string().uuid(),
            sessionId: z.string().uuid(),
            recordedAt: instant,
            grossCents: exactCents,
            creditCents: exactCents,
          })
          .strict(),
      )
      .max(20)
      .nullable(),
    customers: z
      .array(
        z
          .object({
            customerRef: z.string().regex(/^[a-f0-9]{12}$/),
            name: safeText.nullable(),
            surname: safeText.nullable(),
            outstandingCents: exactCents,
            overdueCents: exactCents,
            oldestOpenDueOn: z.string().date().nullable(),
            banActive: z.boolean(),
            banUntilExclusive: z.string().date().nullable(),
            availableHeadroomCents: exactCents.nullable(),
            eligibilityReason: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
          })
          .strict(),
      )
      .max(50)
      .nullable(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const facts = [
      value.asOfDate,
      value.outstandingCents,
      value.customerCount,
      value.overdueCents,
      value.overdueCustomers,
      value.bannedCustomers,
      value.customers,
    ];
    if (value.status === 'AVAILABLE' && facts.some((fact) => fact === null))
      ctx.addIssue({ code: 'custom', message: 'Available Credit requires headline facts.' });
    if (value.status === 'UNAVAILABLE' && facts.some((fact) => fact !== null))
      ctx.addIssue({
        code: 'custom',
        message: 'Unavailable Credit cannot contain zero-like facts.',
      });
  });
export type OwnerCreditSummary = z.infer<typeof ownerCreditSummarySchema>;

const ownerHomeSummaryObject = z
  .object({
    asOf: instant,
    quality: dataQuality,
    currentSession: z
      .object({
        status: z.enum([
          'AVAILABLE',
          'NO_CURRENT_BUSINESS_SESSION',
          'NO_TRADING_SESSIONS',
          'UNAVAILABLE',
        ]),
        session: z
          .object({
            sessionId: z.string().uuid(),
            state: z.enum(['OPEN', 'ACTIVE', 'CLOSING', 'CLOSED']),
            businessDate: z.string().date(),
            inProgress: z.boolean(),
          })
          .strict()
          .nullable()
          .optional(),
      })
      .strict(),
    sales: z
      .object({
        status: z.enum([
          'AVAILABLE',
          'NO_CURRENT_BUSINESS_SESSION',
          'NO_TRADING_SESSIONS',
          'UNAVAILABLE',
        ]),
        quality: dataQuality,
        grossSalesCents: exactCents.nullable(),
        transactionCount: z.number().int().nonnegative().nullable(),
      })
      .strict(),
    cash: z
      .object({
        status: z.enum(['AVAILABLE', 'NO_CURRENT_BUSINESS_SESSION', 'UNAVAILABLE']),
        quality: dataQuality,
        basisState: z.enum(['NOT_ESTABLISHED', 'EXPECTED_UNKNOWN', 'ESTABLISHED']).nullable(),
        expectedCents: exactCents.nullable(),
        countState: z
          .enum([
            'NOT_SUBMITTED',
            'SUBMITTED',
            'DISCREPANCY',
            'NO_CLOSING_IN_PROGRESS',
            'BLOCKED',
            'RECONCILIATION_REQUIRED',
            'RECONCILED',
          ])
          .nullable(),
        varianceCents: exactCents.nullable(),
        possibleUnsynced: z.boolean().nullable(),
      })
      .strict(),
    stock: z
      .object({
        status: z.enum(['AVAILABLE', 'UNAVAILABLE']),
        quality: dataQuality,
        counts: z
          .object({
            physical: z.number().int().nonnegative(),
            active: z.number().int().nonnegative(),
            inactive: z.number().int().nonnegative(),
            negative: z.number().int().nonnegative(),
            outOfStock: z.number().int().nonnegative(),
            lowStock: z.number().int().nonnegative(),
            missingThreshold: z.number().int().nonnegative(),
            notInitialized: z.number().int().nonnegative(),
            sellable: z.number().int().nonnegative(),
            inStockWithThreshold: z.number().int().nonnegative(),
          })
          .strict()
          .nullable(),
        countState: z.string().max(32).nullable(),
        possibleUnsynced: z.boolean().nullable(),
      })
      .strict(),
    credit: z
      .object({
        status: z.enum(['AVAILABLE', 'UNAVAILABLE']),
        quality: dataQuality,
        outstandingCents: exactCents.nullable(),
        overdueCents: exactCents.nullable(),
        bannedCustomers: z.number().int().nonnegative().nullable(),
      })
      .strict(),
    attention: z
      .object({
        status: z.enum(['AVAILABLE', 'UNAVAILABLE']),
        actionableCount: z.number().int().nonnegative().nullable(),
        hasMore: z.boolean().nullable(),
      })
      .strict(),
    refundLifecycle: refundLifecycleSchema,
    freshness: z
      .object({
        status: z.enum(['AVAILABLE', 'UNAVAILABLE']),
        quality: dataQuality,
        devices: z
          .array(
            z.object({ freshness: z.enum(['CURRENT', 'RECENT', 'STALE', 'UNKNOWN']) }).strict(),
          )
          .max(20),
      })
      .strict(),
  })
  .strict();
type OwnerHomeRefinable = Pick<
  z.infer<typeof ownerHomeSummaryObject>,
  'attention' | 'cash' | 'sales'
>;
function refineOwnerHome(value: OwnerHomeRefinable, ctx: z.RefinementCtx) {
  if (value.attention.status === 'UNAVAILABLE' && value.attention.actionableCount !== null)
    ctx.addIssue({
      code: 'custom',
      path: ['attention', 'actionableCount'],
      message: 'Unavailable attention cannot carry a count.',
    });
  if (value.cash.status === 'UNAVAILABLE' && value.cash.expectedCents !== null)
    ctx.addIssue({
      code: 'custom',
      path: ['cash', 'expectedCents'],
      message: 'Unavailable Cash cannot carry an expected value.',
    });
  if (
    value.sales.status === 'UNAVAILABLE' &&
    (value.sales.grossSalesCents !== null || value.sales.transactionCount !== null)
  )
    ctx.addIssue({
      code: 'custom',
      path: ['sales'],
      message: 'Unavailable Sales cannot carry totals.',
    });
}
export const ownerHomeSummarySchema = ownerHomeSummaryObject.superRefine(refineOwnerHome);
export type OwnerHomeSummary = z.infer<typeof ownerHomeSummarySchema>;

/**
 * Live Home read: every section stays strict except `refundLifecycle`, which the Home tile parses
 * in isolation so a drifted refund summary shows "Refund status unavailable." without hiding Home
 * (design §12.1).
 */
export const ownerHomeSummaryEnvelopeSchema = ownerHomeSummaryObject
  .extend({ refundLifecycle: z.unknown() })
  .superRefine(refineOwnerHome);
export type OwnerHomeSummaryEnvelope = z.infer<typeof ownerHomeSummaryEnvelopeSchema>;

// ---------------------------------------------------------------------------------------------
// Fail-visible item parsing (design §12.1, DD-13). Page metadata and server totals stay strict;
// every item is parsed on its own. An item that fails the strict schema is kept: a minimally
// parsed item (valid attentionId) stays selectable, anything else becomes a static placeholder.
// Unknown values are never dropped and never crash a page.
// ---------------------------------------------------------------------------------------------

const attentionItemMinimalSchema = z
  .object({
    attentionId: z.string().regex(/^[a-z][a-z0-9:_-]{0,127}$/),
    severity: attentionSeveritySchema,
    openedAt: z.string().datetime({ offset: true }),
  })
  .strip();

export type OwnerAttentionItem =
  | {
      readonly kind: 'envelope';
      readonly attentionId: string;
      readonly severity: AttentionEnvelope['severity'];
      readonly value: AttentionEnvelope;
    }
  | {
      readonly kind: 'unrecognised';
      readonly attentionId: string;
      readonly severity: z.infer<typeof attentionSeveritySchema>;
      readonly openedAt: string;
    }
  | {
      readonly kind: 'placeholder';
      readonly attentionId: null;
      readonly severity: 'UNKNOWN';
      readonly openedAt: null;
    };

export function parseOwnerAttentionItem(value: unknown): OwnerAttentionItem {
  const strict = attentionEnvelopeSchema.safeParse(value);
  if (strict.success)
    return {
      kind: 'envelope',
      attentionId: strict.data.attentionId,
      severity: strict.data.severity,
      value: strict.data,
    };
  const minimal = attentionItemMinimalSchema.safeParse(value);
  if (minimal.success) return { kind: 'unrecognised', ...minimal.data };
  return { kind: 'placeholder', attentionId: null, severity: 'UNKNOWN', openedAt: null };
}

export type OwnerAttentionItemsPage = Omit<OwnerAttentionPage, 'items'> & {
  readonly items: readonly OwnerAttentionItem[];
};

/** Strict page envelope (throws on invalid metadata or totals) with fail-visible items. */
export function parseOwnerAttentionItemsPage(value: unknown): OwnerAttentionItemsPage {
  const envelope = ownerAttentionPageEnvelopeSchema.parse(value);
  return { ...envelope, items: envelope.items.map(parseOwnerAttentionItem) };
}

export type OwnerActivityEvent = OwnerActivityPage['items'][number];
export type OwnerActivityItem =
  | { readonly kind: 'event'; readonly value: OwnerActivityEvent }
  | {
      readonly kind: 'unrecognised';
      readonly actorRole: OwnerActivityEvent['actorRole'] | null;
      readonly serverTime: string | null;
    };

const activityItemMinimalSchema = z
  .object({
    actorRole: z.enum(['owner', 'worker', 'system', 'unknown']).optional().catch(undefined),
    serverTime: z.string().datetime({ offset: true }).optional().catch(undefined),
  })
  .strip();

export function parseOwnerActivityItem(value: unknown): OwnerActivityItem {
  const strict = ownerActivityPageSchema.shape.items.element.safeParse(value);
  if (strict.success) return { kind: 'event', value: strict.data };
  const minimal = activityItemMinimalSchema.safeParse(value);
  return {
    kind: 'unrecognised',
    actorRole: minimal.success ? (minimal.data.actorRole ?? null) : null,
    serverTime: minimal.success ? (minimal.data.serverTime ?? null) : null,
  };
}

export const ownerActivityPageEnvelopeSchema = ownerActivityPageSchema
  .extend({ items: z.array(z.unknown()).max(100) })
  .strict();
export type OwnerActivityItemsPage = Omit<OwnerActivityPage, 'items'> & {
  readonly items: readonly OwnerActivityItem[];
};

export function parseOwnerActivityItemsPage(value: unknown): OwnerActivityItemsPage {
  const envelope = ownerActivityPageEnvelopeSchema.parse(value);
  return { ...envelope, items: envelope.items.map(parseOwnerActivityItem) };
}

// ---------------------------------------------------------------------------------------------
// Refund execution task reader (13.2B `refund_execution_tasks`, design §7.6). Read-only: it shows
// what remains to be done. It never states that money moved. The authoriser's user id is checked
// and then dropped, so no actor identity reaches query data or the UI.
// ---------------------------------------------------------------------------------------------

const refundTaskObject = z
  .object({
    authorizationId: z.string().uuid(),
    saleId: z.string().uuid(),
    state: z.enum(['authorized', 'executing', 'executed']),
    authorizedAt: instant,
    expiresAt: instant,
    authorizedBy: z.string().uuid(),
    authorizedRole: z.enum(['owner', 'worker']),
    amountCents: z.string().regex(/^[1-9][0-9]{0,18}$/),
    method: z.enum(['cash', 'card']),
    amountToExecuteCents: z.string().regex(/^(0|[1-9][0-9]{0,18})$/),
    action: z.enum(['start', 'report', 'finalize']),
    attemptId: z.string().uuid().nullable(),
    attemptOutcome: z.enum(['unresolved', 'not_executed']).nullable(),
    executionSessionId: z.string().uuid().nullable(),
    cardLegExecuted: z.boolean(),
  })
  .strict()
  .superRefine((task, ctx) => {
    if (
      (task.action === 'start' && (task.attemptId !== null || task.attemptOutcome !== null)) ||
      (task.action === 'report' && (task.attemptId === null || task.attemptOutcome === null)) ||
      (task.action === 'finalize' &&
        (task.attemptId !== null ||
          task.attemptOutcome !== null ||
          task.amountToExecuteCents !== '0'))
    )
      ctx.addIssue({
        code: 'custom',
        path: ['action'],
        message: 'Task action must match its attempt.',
      });
  })
  // `authorizedBy` is validated above but never handed to the UI (design §7.6: no actor identity).
  .transform((task) => {
    const visible: Omit<typeof task, 'authorizedBy'> & { authorizedBy?: string } = { ...task };
    delete visible.authorizedBy;
    return visible as Omit<typeof task, 'authorizedBy'>;
  });

export const refundExecutionTasksSchema = z
  .object({
    status: z.literal('AVAILABLE'),
    asOf: instant,
    tasks: z.array(refundTaskObject).max(500),
  })
  .strict();
export type RefundExecutionTasks = z.infer<typeof refundExecutionTasksSchema>;
export type RefundExecutionTask = RefundExecutionTasks['tasks'][number];

const refundCentsString = z.string().regex(/^(0|[1-9][0-9]*)$/);
const refundQuantityString = z.string().regex(/^(0|[1-9][0-9]*)$/);
const refundPreviewLineSchema = z
  .object({
    sourceType: z.enum(['sale_line', 'replacement_line']),
    sourceLineId: z.string().uuid(),
    productName: z.string().min(1).max(160),
    productKind: z.enum(['physical', 'digital_service']),
    unitCode: z.string().min(1).max(32),
    unitPriceCents: refundCentsString,
    originalQuantityThousandths: refundQuantityString,
    refundedQuantityThousandths: refundQuantityString,
    reservedQuantityThousandths: refundQuantityString,
    remainingEligibleQuantityThousandths: refundQuantityString,
    maximumRefundCents: refundCentsString,
    returnDispositions: z
      .array(
        z.enum([
          'returned_sellable',
          'returned_damaged',
          'returned_expired',
          'not_returned',
          'digital',
        ]),
      )
      .min(1)
      .max(4),
  })
  .strict();
const refundPreviewAttemptSchema = z
  .object({
    attemptId: z.string().uuid(),
    method: z.enum(['cash', 'card']),
    outcome: z.enum(['unresolved', 'executed', 'not_executed']),
    executionSessionId: z.string().uuid(),
    startedAt: instant,
  })
  .strict();
export const ownerSaleRefundPreviewV1Schema = z
  .object({
    contractVersion: z.literal(1),
    asOf: instant,
    saleId: z.string().uuid().nullable(),
    saleReference: z.string().min(1).max(64).nullable(),
    revision: refundQuantityString,
    eligible: z.boolean(),
    denialReasonCode: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/)
      .nullable(),
    maximumRefundCents: refundCentsString,
    potentialAfterReservationReleaseCents: refundCentsString,
    lines: z.array(refundPreviewLineSchema).max(400),
    tenders: z
      .object({
        cashCents: refundCentsString,
        cardCents: refundCentsString,
        creditCents: refundCentsString,
      })
      .strict(),
    creditConstraints: z
      .object({
        obligationExists: z.boolean(),
        remainingAfterRefundReservationsCents: refundCentsString,
        reservedReductionCents: refundCentsString,
        cardReimbursementCapacityCents: refundCentsString,
        policyCode: z.literal('debt_first_remainder_reimbursement'),
      })
      .strict(),
    authorizationHistory: z
      .array(
        z
          .object({
            authorizationId: z.string().uuid(),
            operationId: z.string().uuid(),
            state: z.enum(['authorized', 'executing', 'executed', 'completed', 'cancelled']),
            authorizedAt: instant,
            expiresAt: instant,
            refundAmountCents: refundCentsString,
          })
          .strict(),
      )
      .max(100),
    existingAuthorization: z
      .object({
        authorizationId: z.string().uuid(),
        state: z.enum(['authorized', 'executing', 'executed']),
        expiresAt: instant,
        refundAmountCents: refundCentsString,
        cashAmountCents: refundCentsString,
        cardAmountCents: refundCentsString,
        creditAmountCents: refundCentsString,
        cancelPermitted: z.boolean(),
        finalizePermitted: z.boolean(),
        legs: z
          .array(
            z
              .object({
                method: z.enum(['cash', 'card']),
                amountCents: refundCentsString,
                tenderCents: refundCentsString,
                reimbursementCents: refundCentsString,
              })
              .strict(),
          )
          .max(2),
        attempts: z.array(refundPreviewAttemptSchema).max(20),
        reservedLines: z
          .array(
            z
              .object({
                sourceType: z.enum(['sale_line', 'replacement_line']),
                sourceLineId: z.string().uuid(),
                quantityThousandths: refundQuantityString,
                amountCents: refundCentsString,
              })
              .strict(),
          )
          .max(200),
      })
      .strict()
      .nullable(),
    planPreview: z
      .object({
        eligible: z.boolean(),
        denialReasonCode: z
          .string()
          .regex(/^[a-z][a-z0-9_]{0,63}$/)
          .nullable(),
        refundAmountCents: refundCentsString,
        expectedRevision: refundQuantityString.nullable(),
      })
      .strict()
      .nullable(),
  })
  .strict()
  .superRefine((preview, ctx) => {
    if (preview.eligible !== (preview.denialReasonCode === null))
      ctx.addIssue({
        code: 'custom',
        path: ['eligible'],
        message: 'Eligibility and denial code must agree.',
      });
    if (
      preview.planPreview &&
      preview.planPreview.eligible !== (preview.planPreview.denialReasonCode === null)
    )
      ctx.addIssue({
        code: 'custom',
        path: ['planPreview'],
        message: 'Plan eligibility and denial code must agree.',
      });
  });
export type OwnerSaleRefundPreviewV1 = z.infer<typeof ownerSaleRefundPreviewV1Schema>;

const inventoryQuantity = z.string().regex(/^-?\d+(?:\.\d{1,3})?$/);
const signedIntegerString = z.string().regex(/^-?\d+$/);
const inventoryValuationProductSchema = z
  .object({
    productId: z.string().uuid(),
    name: z.string().min(1).max(120),
    unitCode: z.string().min(1).max(32),
    unitMaxDecimals: z.number().int().min(0).max(3),
    stockQuantity: inventoryQuantity,
    costCoverage: z.enum(['NO_STOCK', 'COMPLETE', 'PARTIAL', 'UNKNOWN', 'INTEGRITY_ERROR']),
    costedQuantity: inventoryQuantity,
    knownCostShareNumeratorMilli: signedIntegerString,
    knownCostShareDenominatorMilli: signedIntegerString,
    unknownQuantity: inventoryQuantity,
    knownCostSubminor: signedIntegerString.nullable(),
    knownCostCents: signedIntegerString.nullable(),
    averageKnownCostCents: signedIntegerString.nullable(),
    averageKnownCostSubminorNumerator: signedIntegerString.nullable(),
    averageKnownCostSubminorDenominator: signedIntegerString.nullable(),
    sellingPriceCents: signedIntegerString.nullable(),
    retailValueMilliCents: signedIntegerString.nullable(),
    retailValueCents: signedIntegerString.nullable(),
    retailExclusionReason: z
      .enum(['NEGATIVE_STOCK', 'INACTIVE', 'NOT_FOR_SALE', 'NOT_FIXED_PRICE', 'MISSING_PRICE'])
      .nullable(),
    integrityState: z.enum(['PASS', 'INTEGRITY_ERROR']),
  })
  .strict();

export const ownerInventoryValuationV1Schema = z
  .object({
    asOf: instant,
    definitionVersion: z.literal(1),
    report: z.literal('inventory_valuation'),
    costingActivated: z.boolean().nullable(),
    calculationContractVersion: z.string().min(1).max(64).nullable(),
    costValuationState: z.enum([
      'NOT_ACTIVATED',
      'NO_STOCK',
      'COMPLETE',
      'PARTIAL',
      'UNKNOWN',
      'INTEGRITY_ERROR',
      'UNAVAILABLE',
    ]),
    knownCostValueCents: signedIntegerString.nullable(),
    costCoverage: z
      .object({
        completeProducts: z.number().int().nonnegative(),
        partialProducts: z.number().int().nonnegative(),
        unknownProducts: z.number().int().nonnegative(),
        stockedProductsWithPartialOrUnknownCost: z.number().int().nonnegative(),
      })
      .strict(),
    costProducts: z.array(inventoryValuationProductSchema).max(10000),
    retailValuationState: z.enum([
      'NO_STOCK',
      'COMPLETE',
      'PARTIAL',
      'INTEGRITY_ERROR',
      'UNAVAILABLE',
    ]),
    retailValueCents: signedIntegerString.nullable(),
    retailExclusions: z
      .object({
        totalExcludedProducts: z.number().int().nonnegative(),
        negativeStockProducts: z.number().int().nonnegative(),
        inactiveProducts: z.number().int().nonnegative(),
        notForSaleProducts: z.number().int().nonnegative(),
        unsupportedPricingProducts: z.number().int().nonnegative(),
        missingPriceProducts: z.number().int().nonnegative(),
      })
      .strict(),
    retailProducts: z.array(inventoryValuationProductSchema).max(10000),
    integrity: z
      .object({
        cost: z.enum(['PASS', 'INTEGRITY_ERROR', 'UNAVAILABLE']),
        retail: z.enum(['PASS', 'INTEGRITY_ERROR', 'UNAVAILABLE']),
        unpostedMovements: z.number().int().nonnegative().optional(),
        supportedCostContract: z.boolean().nullable().optional(),
      })
      .strict(),
    rounding: z
      .object({
        method: z.literal('HALF_EVEN'),
        costExactMinusRoundedSubminor: signedIntegerString.nullable(),
        retailExactMinusRoundedMilliCents: signedIntegerString.nullable(),
      })
      .strict(),
  })
  .strict()
  .superRefine((report, ctx) => {
    const countedExclusions =
      report.retailExclusions.negativeStockProducts +
      report.retailExclusions.inactiveProducts +
      report.retailExclusions.notForSaleProducts +
      report.retailExclusions.unsupportedPricingProducts +
      report.retailExclusions.missingPriceProducts;
    if (countedExclusions !== report.retailExclusions.totalExcludedProducts)
      ctx.addIssue({
        code: 'custom',
        path: ['retailExclusions', 'totalExcludedProducts'],
        message: 'Retail exclusion total must equal the mutually exclusive reason counts.',
      });
  });
export type OwnerInventoryValuationV1 = z.infer<typeof ownerInventoryValuationV1Schema>;
