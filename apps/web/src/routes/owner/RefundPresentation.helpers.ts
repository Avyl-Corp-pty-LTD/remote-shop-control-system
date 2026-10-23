import { attentionEnvelopeSchema } from '@avyl/sync-contracts';
import { z } from 'zod';
import { formatOwnerMoney } from './owner-formatters.ts';
import {
  ownerAttentionPageEnvelopeSchema,
  refundActivitySchema,
  refundAttentionSchema,
  refundLifecycleSchema,
  type RefundActivity,
  type RefundAttention,
} from '@avyl/sync-contracts/owner-refund-compat';

type Severity = 'CRITICAL' | 'ACTION_REQUIRED' | 'WARNING' | 'INFORMATIONAL' | 'Unknown';
export type ParsedAttention =
  | {
      kind: 'refund';
      attentionId: string;
      severity: Exclude<Severity, 'Unknown'>;
      openedAt: string;
      item: RefundAttention;
      destination: null;
    }
  | {
      kind: 'known';
      attentionId: string;
      severity: Exclude<Severity, 'Unknown'>;
      openedAt: string;
      title: string;
      destination: null;
    }
  | {
      kind: 'unsupported';
      attentionId: string | null;
      severity: Severity;
      openedAt: string | null;
      title: 'Attention item requiring review';
      message: string;
      destination: null;
      mutationActions: readonly [];
    };

export type ParsedAttentionPage =
  | {
      kind: 'available';
      asOf: string;
      count: number;
      totals: NonNullable<ReturnType<typeof ownerAttentionPageEnvelopeSchema.parse>['totals']>;
      hasMore: boolean;
      items: ParsedAttention[];
    }
  | { kind: 'unavailable'; items: ParsedAttention[] };

const minimalAttentionSchema = attentionEnvelopeSchema
  .pick({ attentionId: true, severity: true, openedAt: true })
  .strip();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function severityClass(severity: Severity): string {
  return severity === 'Unknown'
    ? 'owner-severity-label'
    : `owner-severity-label owner-severity-${severity.toLowerCase()}`;
}

export function parseAttentionRecord(value: unknown): ParsedAttention {
  const refund = refundAttentionSchema.safeParse(value);
  if (refund.success) {
    return {
      kind: 'refund',
      attentionId: refund.data.attentionId,
      severity: refund.data.severity,
      openedAt: refund.data.openedAt,
      item: refund.data,
      destination: null,
    };
  }

  const ordinary = attentionEnvelopeSchema.safeParse(value);
  if (ordinary.success) {
    return {
      kind: 'known',
      attentionId: ordinary.data.attentionId,
      severity: ordinary.data.severity,
      openedAt: ordinary.data.openedAt,
      title: 'Attention item requiring review',
      destination: null,
    };
  }

  const minimal = minimalAttentionSchema.safeParse(value);
  return {
    kind: 'unsupported',
    attentionId: minimal.success ? minimal.data.attentionId : null,
    severity: minimal.success ? minimal.data.severity : 'Unknown',
    openedAt: minimal.success ? minimal.data.openedAt : null,
    title: 'Attention item requiring review',
    message:
      "Attention item this version of AVYL can't show yet. It is still open. Update AVYL or refresh.",
    destination: null,
    mutationActions: [],
  };
}

function safelyReadItems(value: unknown): ParsedAttention[] {
  if (!isRecord(value) || !Array.isArray(value.items)) return [];
  return value.items.map(parseAttentionRecord);
}

/** A non-throwing page boundary. Items may survive invalid page metadata, but totals never do. */
export function parseAttentionPage(value: unknown): ParsedAttentionPage {
  const result = ownerAttentionPageEnvelopeSchema.safeParse(value);
  if (!result.success) return { kind: 'unavailable', items: safelyReadItems(value) };
  return {
    kind: 'available',
    asOf: result.data.asOf,
    count: result.data.count,
    totals: result.data.totals,
    hasMore: result.data.hasMore,
    items: result.data.items.map(parseAttentionRecord),
  };
}

export const refundReasonRowCopy: Record<string, string> = {
  refund_attempt_unresolved: 'Refund started; outcome not reported',
  refund_financial_finalization_pending: 'Refund steps done; not yet finalised',
  refund_authorizer_revoked: 'Approving Owner no longer has access',
  refund_attempt_executed: 'A refund step was reported done',
};

export const refundReasonDetailCopy: Record<string, string> = {
  refund_attempt_unresolved:
    'A refund was started but nobody has reported whether money was handed over or the card refund went through.',
  refund_financial_finalization_pending:
    'Every refund step was reported as done. The refund still has to be finalised in AVYL.',
  refund_authorizer_revoked:
    'The Owner who approved this refund no longer has access. Cancel it or let it expire, then approve again if needed.',
  refund_attempt_executed:
    'A refund step was reported done. This report alone does not confirm payout or finalisation.',
};

export function formatRefundActivity(event: RefundActivity): string {
  switch (event.eventType) {
    case 'sale.refund.authorized':
      return 'Refund approved (not yet carried out)';
    case 'sale.refund.executing':
      return 'Refund being carried out';
    case 'sale.refund.executed':
      return 'Refund steps reported done';
    case 'sale.refund.completed':
      return 'Refund completed';
    case 'sale.refund.cancelled':
      return 'Refund cancelled';
    case 'sale.refund.attempt_started':
      return 'Refund step started';
    case 'sale.refund.attempt_reported':
      if (event.summaryCode === 'refund_attempt_executed') return 'Refund step reported: done';
      if (event.summaryCode === 'refund_attempt_not_executed')
        return 'Refund step reported: not done';
      return 'Refund step reported: unsure';
  }
}

export function parseRefundActivity(value: unknown) {
  return refundActivitySchema.safeParse(value);
}

const activityFallbackMetadataSchema = z
  .object({
    actorRole: z.enum(['owner', 'worker', 'system', 'unknown']),
    serverTime: z.string().datetime({ offset: true }),
  })
  .strip();

export function parseActivityFallbackMetadata(value: unknown) {
  return activityFallbackMetadataSchema.safeParse(value);
}

export function parseRefundLifecycle(value: unknown) {
  return refundLifecycleSchema.safeParse(value);
}

export function formatRefundAmount(cents: string): string | null {
  // Callers pass the already-validated canonical bigint-cent string.
  return formatOwnerMoney(cents);
}
