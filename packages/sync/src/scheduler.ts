export interface LaneCandidate {
  readonly localSequence: number;
  readonly actorId: string;
  readonly deliveryState:
    | 'QUEUED'
    | 'LEASED'
    | 'AWAITING_DEPENDENCIES'
    | 'DELIVERED'
    | 'LOCAL_RECOVERY';
  readonly businessOutcome: 'NONE' | 'ACCEPTED' | 'REJECTED' | 'NEEDS_ATTENTION';
  readonly leaseExpiresAt: string | null;
  readonly nextRetryAt: string | null;
  readonly supported: boolean;
  readonly localAttention?: boolean;
}

export type LaneDecision =
  | { readonly kind: 'empty' }
  | { readonly kind: 'terminal'; readonly throughSequence: number }
  | { readonly kind: 'blocked_other_actor'; readonly localSequence: number }
  | { readonly kind: 'leased'; readonly localSequence: number }
  | { readonly kind: 'retry_wait'; readonly localSequence: number; readonly retryAt: string }
  | { readonly kind: 'local_attention'; readonly localSequence: number }
  | { readonly kind: 'unsupported'; readonly localSequence: number }
  | { readonly kind: 'dispatch'; readonly localSequence: number };

/** Selects only the lowest nonterminal lane operation. Index/ID order is irrelevant. */
export function selectLaneHead(
  candidates: readonly LaneCandidate[],
  actorId: string,
  nowMs: number,
): LaneDecision {
  const ordered = [...candidates].sort((a, b) => a.localSequence - b.localSequence);
  const head = ordered.find(
    (row) => row.deliveryState !== 'DELIVERED' && row.deliveryState !== 'LOCAL_RECOVERY',
  );
  if (!head)
    return ordered.length
      ? { kind: 'terminal', throughSequence: ordered.at(-1)!.localSequence }
      : { kind: 'empty' };
  if (head.actorId !== actorId)
    return { kind: 'blocked_other_actor', localSequence: head.localSequence };
  if (head.localAttention) return { kind: 'local_attention', localSequence: head.localSequence };
  if (!head.supported) return { kind: 'unsupported', localSequence: head.localSequence };
  if (
    head.deliveryState === 'LEASED' &&
    head.leaseExpiresAt &&
    Date.parse(head.leaseExpiresAt) > nowMs
  )
    return { kind: 'leased', localSequence: head.localSequence };
  if (head.nextRetryAt && Date.parse(head.nextRetryAt) > nowMs)
    return { kind: 'retry_wait', localSequence: head.localSequence, retryAt: head.nextRetryAt };
  return { kind: 'dispatch', localSequence: head.localSequence };
}
