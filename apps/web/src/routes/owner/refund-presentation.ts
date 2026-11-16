import { formatCents } from '@avyl/domain';

/*
 * Presentation helpers for the Owner Refunds workspace. They only relabel what the refund readers
 * return: no refund amount, eligibility or lifecycle state is calculated here. Cents stay exact
 * integer strings and are formatted by the caller.
 */

/** Exact cents as rand, e.g. "R25.00". */
export function money(cents: string): string {
  return formatCents(BigInt(cents));
}

/** Badge states shared with Financial Performance (`.luna-fp-badge[data-state]`). */
export type BadgeState = 'CONFIRMED' | 'INCOMPLETE' | 'UNAVAILABLE' | 'NEUTRAL';

export type ApprovalState = 'pending' | 'approved' | 'declined' | 'expired' | 'used';

/** The card heading for a Worker approval request. */
export const APPROVAL_HEADING: Record<ApprovalState, string> = {
  pending: 'Owner review needed',
  approved: 'Approved — awaiting Worker resubmission',
  declined: 'Request declined',
  expired: 'Approval expired',
  used: 'Request completed through authorization',
};

/** A short status for a Worker approval request, for badges and history rows. */
export const APPROVAL_STATUS: Record<ApprovalState, { text: string; badge: BadgeState }> = {
  pending: { text: 'Waiting for your decision', badge: 'INCOMPLETE' },
  approved: { text: 'Approved', badge: 'CONFIRMED' },
  declined: { text: 'Declined', badge: 'UNAVAILABLE' },
  expired: { text: 'Expired', badge: 'NEUTRAL' },
  used: { text: 'Used by an authorization', badge: 'CONFIRMED' },
};

const ESCALATION_COPY: Record<string, string> = {
  outside_voluntary_return_window: 'Outside the voluntary return window',
  owner_approval_reason: 'This reason needs your review',
  worker_refund_limit_exceeded: 'Above the Worker refund limit in your policy',
  worker_delegated_limit_exceeded: 'Above this Worker’s delegated limit',
  worker_refund_not_delegated: 'The Worker has no delegated refund authority',
  shop_daily_refund_limit_exceeded: 'Above the shop’s daily refund limit',
  repeat_refund_threshold: 'Repeat refunds reached your review threshold',
};

/** Why a request came to the Owner, in words. Unknown codes are shown readably, never hidden. */
export function escalationLabel(code: string): string {
  return ESCALATION_COPY[code] ?? sentence(code);
}

/** "some_code" → "Some code". */
export function sentence(code: string): string {
  const words = code.replaceAll('_', ' ').trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Not provided';
}

export type AuthorizationState =
  | 'authorized'
  | 'executing'
  | 'executed'
  | 'completed'
  | 'cancelled';

export const AUTHORIZATION_STATUS: Record<AuthorizationState, { text: string; badge: BadgeState }> =
  {
    authorized: { text: 'Authorized · not paid out', badge: 'INCOMPLETE' },
    executing: { text: 'Payout in progress', badge: 'INCOMPLETE' },
    executed: { text: 'Payout reported · not completed', badge: 'INCOMPLETE' },
    completed: { text: 'Completed', badge: 'CONFIRMED' },
    cancelled: { text: 'Cancelled', badge: 'NEUTRAL' },
  };

/** True when an open authorization's expiry has passed (the server decides what happens next). */
export function isPastExpiry(expiresAt: string, now: number = Date.now()): boolean {
  const at = Date.parse(expiresAt);
  return Number.isFinite(at) && at <= now;
}

export type AttemptOutcome = 'unresolved' | 'executed' | 'not_executed';

export const ATTEMPT_OUTCOME: Record<AttemptOutcome, { text: string; badge: BadgeState }> = {
  unresolved: { text: 'Outcome uncertain (unresolved)', badge: 'UNAVAILABLE' },
  executed: { text: 'Reported paid out', badge: 'CONFIRMED' },
  not_executed: { text: 'Reported not paid out', badge: 'NEUTRAL' },
};

/**
 * The stage an authorized refund has reached, from the refund task reader. A reported payout is
 * the Worker's statement; only completion creates the refund accounting records.
 */
export type RefundTaskStage = 'START' | 'UNCERTAIN' | 'NOT_EXECUTED' | 'FINALIZE';

export function refundTaskStage(task: {
  action: 'start' | 'report' | 'finalize';
  attemptOutcome: 'unresolved' | 'not_executed' | null;
}): RefundTaskStage {
  if (task.action === 'finalize') return 'FINALIZE';
  if (task.action === 'report' && task.attemptOutcome === 'unresolved') return 'UNCERTAIN';
  if (task.action === 'report' && task.attemptOutcome === 'not_executed') return 'NOT_EXECUTED';
  return 'START';
}

export const TASK_STAGE_COPY: Record<
  RefundTaskStage,
  { status: string; next: string; badge: BadgeState }
> = {
  START: {
    status: 'Authorized; no payout has been reported',
    next: 'A Worker starts the cash payout attempt.',
    badge: 'INCOMPLETE',
  },
  UNCERTAIN: {
    status: 'Outcome uncertain or unresolved',
    next: 'The Worker reports what actually happened for the same attempt. No second payout.',
    badge: 'UNAVAILABLE',
  },
  NOT_EXECUTED: {
    status: 'Attempt reported not executed',
    next: 'A new attempt can start only if no money was handed over.',
    badge: 'NEUTRAL',
  },
  FINALIZE: {
    status: 'Payout reported; refund not yet completed',
    next: 'Completing the refund creates its accounting records once.',
    badge: 'INCOMPLETE',
  },
};

/** The four stages a refund moves through, in order. */
export const REFUND_STAGES = [
  { id: 'authorized', label: 'Authorized' },
  { id: 'started', label: 'Payout started' },
  { id: 'reported', label: 'Payout reported' },
  { id: 'completed', label: 'Completed' },
] as const;
export type RefundStageId = (typeof REFUND_STAGES)[number]['id'];

/**
 * How far an open authorization has progressed, from the states its readers return. `reached` is
 * the last stage that is recorded; nothing beyond it is implied.
 */
export function reachedStage(input: {
  state: 'authorized' | 'executing' | 'executed' | 'completed';
  hasAttempt: boolean;
}): RefundStageId {
  if (input.state === 'completed') return 'completed';
  if (input.state === 'executed') return 'reported';
  if (input.state === 'executing' || input.hasAttempt) return 'started';
  return 'authorized';
}

export const REFUND_REASON_LABELS: Record<string, string> = {
  customer_return: 'Customer return',
  faulty_product: 'Faulty or damaged item',
  wrong_item: 'Wrong item supplied',
  duplicate_payment: 'Duplicate payment',
  service_not_provided: 'Service not provided',
  consumer_rights: 'Possible consumer rights issue',
  fraud: 'Suspected fraud',
};

export const RETURN_CONDITION_LABELS: Record<string, string> = {
  returned_sellable: 'Returned and suitable to sell',
  returned_damaged: 'Returned and damaged',
  returned_expired: 'Returned and expired',
  not_returned: 'Item not returned',
  digital: 'Digital or service item',
};

export function codeLabel(code: string, labels: Record<string, string>): string {
  return labels[code] ?? code.replaceAll('_', ' ');
}

/** What happened to stock for a refunded line, as the sale detail reader records it. */
export const INVENTORY_EFFECT_COPY: Record<string, string> = {
  restore_posted: 'Returned to sellable stock',
  absorbed_by_count: 'Settled by a stock count',
  deferred_to_count: 'Waiting for a stock count',
  not_restored: 'Not returned to stock',
  not_applicable: 'No stock effect',
  replacement_posted: 'Replacement recorded',
};

export function inventoryEffectLabel(state: string): string {
  return INVENTORY_EFFECT_COPY[state] ?? sentence(state);
}

export const SETTLEMENT_STATE_COPY: Record<
  'NOT_COMPLETED' | 'RECONCILED' | 'MISMATCH' | 'UNKNOWN',
  { text: string; badge: BadgeState }
> = {
  NOT_COMPLETED: { text: 'Not completed', badge: 'INCOMPLETE' },
  RECONCILED: { text: 'Completed · records agree', badge: 'CONFIRMED' },
  MISMATCH: { text: 'Completed · records conflict', badge: 'UNAVAILABLE' },
  UNKNOWN: { text: 'Settlement unavailable', badge: 'UNAVAILABLE' },
};

const DECISION_CODE_COPY: Record<string, string> = {
  invalid_decision: 'The decision wasn’t saved. A decision note can be at most 500 characters.',
  request_not_found: 'This request no longer exists. Refresh to see the current list.',
  refund_approval_expired: 'This request expired before your decision was saved.',
  request_already_resolved: 'This request was already decided. Refresh to see its current state.',
};

export function decisionFailureMessage(code: string | undefined): string {
  return (
    (code && DECISION_CODE_COPY[code]) ??
    'The exception decision failed. Refresh and confirm its current state before retrying.'
  );
}

const AUTHORITY_CODE_COPY: Record<string, string> = {
  worker_unavailable: 'This person is no longer a current Worker in this shop.',
  invalid_authority_amount: 'Enter the limits in rand, for example 150.00.',
  invalid_authority_limits: 'The daily limit must be at least the per-refund limit.',
  refund_policy_not_configured: 'Save a shop refund policy before delegating refunds.',
  not_authorized: 'Only the shop Owner can change Worker refund authority.',
};

export function authorityFailureMessage(code: string | undefined): string {
  return (
    (code && AUTHORITY_CODE_COPY[code]) ??
    'Worker authority was not changed. Check the active Worker reference and limits.'
  );
}

/** The last characters of a reference, for display only. */
export function shortRef(id: string): string {
  return `…${id.slice(-6)}`;
}

/** Merge a newer activity page under the loaded one without repeating an event. */
export function mergeActivityItems<T extends { eventId: string }>(
  loaded: readonly T[],
  older: readonly T[],
): T[] {
  const seen = new Set(loaded.map((item) => item.eventId));
  const merged = [...loaded];
  for (const item of older) {
    if (seen.has(item.eventId)) continue;
    seen.add(item.eventId);
    merged.push(item);
  }
  return merged;
}

export const DECISION_NOTE_MAX = 500;
export const EXTERNAL_REFERENCE_MAX = 120;
