import { z } from 'zod';
import {
  attentionEnvelopeSchema,
  ownerActivityPageSchema,
  REFUND_ACTIVITY_EVENT_TYPES,
  REFUND_ACTIVITY_SUMMARY_CODES,
  REFUND_ATTENTION_CANONICAL_REF_KINDS,
  REFUND_ATTENTION_CHILD_REASON_CODES,
  REFUND_ATTENTION_EFFECT_RISKS,
  REFUND_ATTENTION_PARENT_REASON_CODES,
} from './owner-dashboard.ts';

// The canonical refund allow-lists, the isolated refundLifecycle schema and the fail-visible
// page envelope live in the shared owner-dashboard contract (F-1 merge, Sprint 13.4 Phase 0).
// This module keeps only the stricter refund-specific item schemas and re-exports the rest so
// existing imports keep working.
export {
  ownerAttentionPageEnvelopeSchema,
  REFUND_ACTIVITY_CANONICAL_REF_KINDS,
  REFUND_ACTIVITY_EVENT_TYPES,
  REFUND_ACTIVITY_SUMMARY_CODES,
  REFUND_ATTEMPT_OUTCOMES,
  REFUND_ATTEMPT_REPORT_OUTCOMES,
  REFUND_ATTENTION_ACTION_ROUTES,
  REFUND_ATTENTION_CANONICAL_REF_KINDS,
  REFUND_ATTENTION_CHILD_REASON_CODES,
  REFUND_ATTENTION_EFFECT_RISKS,
  REFUND_ATTENTION_PARENT_REASON_CODES,
  REFUND_ATTENTION_REASON_CODES,
  REFUND_AUTHORIZATION_STATES,
  REFUND_LIFECYCLE_KEYS,
  refundLifecycleSchema,
  type RefundLifecycle,
} from './owner-dashboard.ts';

export const POSTGRES_BIGINT_MAX = '9223372036854775807';
const postgresBigintPositiveText = z
  .string()
  .regex(/^[1-9][0-9]{0,18}$/)
  .refine(
    (value) => BigInt(value) <= BigInt(POSTGRES_BIGINT_MAX),
    'Amount exceeds PostgreSQL bigint.',
  );

const refundParentRefSchema = z
  .object({
    kind: z.enum(REFUND_ATTENTION_CANONICAL_REF_KINDS).extract(['refund_authorization']),
    id: z.string().uuid(),
    saleId: z.string().uuid(),
  })
  .strict();

const refundChildRefSchema = z
  .object({
    kind: z.enum(REFUND_ATTENTION_CANONICAL_REF_KINDS).extract(['refund_attempt']),
    id: z.string().uuid(),
    sessionId: z.string().uuid(),
  })
  .strict();

export const refundAttentionSchema = attentionEnvelopeSchema
  .extend({
    type: z.literal('A1'),
    severity: z.literal('ACTION_REQUIRED'),
    status: z.literal('OPEN'),
    titleCode: z.literal('A1'),
    effectRisk: z.enum(REFUND_ATTENTION_EFFECT_RISKS),
    canonicalRef: refundParentRefSchema,
    params: attentionEnvelopeSchema.shape.params.extend({
      amountCents: postgresBigintPositiveText,
      reasonCode: z.enum(REFUND_ATTENTION_PARENT_REASON_CODES),
    }),
    childReasons: z
      .array(
        z
          .object({
            reasonCode: z.enum(REFUND_ATTENTION_CHILD_REASON_CODES),
            canonicalRef: refundChildRefSchema,
            severity: z.literal('ACTION_REQUIRED'),
          })
          .strict(),
      )
      .max(10),
    actionRoute: z.literal('refund'),
  })
  .strict()
  .superRefine((item, ctx) => {
    const childCodes = item.childReasons.map((child) => child.reasonCode);
    const parentReason = item.params.reasonCode;
    if (
      parentReason === 'refund_attempt_unresolved' &&
      !childCodes.includes('refund_attempt_unresolved')
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['childReasons'],
        message: 'Unresolved refund Attention requires an unresolved attempt child.',
      });
    }
    if (parentReason === 'refund_financial_finalization_pending') {
      if (childCodes.includes('refund_attempt_unresolved')) {
        ctx.addIssue({
          code: 'custom',
          path: ['childReasons'],
          message: 'Finalisation-pending Attention cannot contain an unresolved attempt.',
        });
      }
      if (!childCodes.includes('refund_attempt_executed')) {
        ctx.addIssue({
          code: 'custom',
          path: ['childReasons'],
          message: 'Finalisation-pending Attention requires a reported executed attempt child.',
        });
      }
    }
    if (parentReason === 'refund_authorizer_revoked' && item.childReasons.length !== 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['childReasons'],
        message: 'Revoked-authorizer Attention is emitted only when no attempt exists.',
      });
    }
  });

/** Strict schema for a refund item, layered over the shared Attention contract. */
export type RefundAttention = z.infer<typeof refundAttentionSchema>;

export const refundActivitySchema = ownerActivityPageSchema.shape.items.element
  .extend({
    eventType: z.enum(REFUND_ACTIVITY_EVENT_TYPES),
    canonicalRef: z
      .object({ kind: z.literal('refund_authorization'), id: z.string().uuid() })
      .strict(),
    summaryCode: z.enum(REFUND_ACTIVITY_SUMMARY_CODES),
    actorRole: z.enum(['owner', 'worker']),
  })
  .strict()
  .superRefine((item, ctx) => {
    const expected =
      item.eventType === 'sale.refund.attempt_started'
        ? ['refund_attempt_started']
        : item.eventType === 'sale.refund.attempt_reported'
          ? ['refund_attempt_executed', 'refund_attempt_not_executed', 'refund_attempt_uncertain']
          : ['refund_state_changed'];
    if (!expected.includes(item.summaryCode)) {
      ctx.addIssue({
        code: 'custom',
        path: ['summaryCode'],
        message: 'Summary code does not match the refund event type.',
      });
    }
    // Only cancellation is Owner-only for every emission. `sale.refund.authorized` is also emitted
    // when a Worker's `not_executed` report returns an executing refund to `authorized`
    // (13.2B transition trigger: only from_state='none' requires the Owner), as DRIFT-T1 shows.
    const ownerOnly = item.eventType === 'sale.refund.cancelled';
    if (ownerOnly && item.actorRole !== 'owner') {
      ctx.addIssue({
        code: 'custom',
        path: ['actorRole'],
        message: 'This refund Activity event is Owner-only in the server contract.',
      });
    }
  });
export type RefundActivity = z.infer<typeof refundActivitySchema>;
