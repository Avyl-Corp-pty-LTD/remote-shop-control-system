import type { OwnerResolutionSubject } from '../../data/remote/operation-resolution';

// Pure presentation for the canonical resolution subject (design §8.2, §8.6, §8.7, §7.5).
// Nothing here derives proof or a financial fact; it maps exact backend names to copy.

export type ResolutionPresentationState =
  | 'INELIGIBLE'
  | 'UNRESOLVED'
  | 'CLASSIFIED'
  | 'ACKNOWLEDGED'
  | 'CLOSED_VERIFIED';

export interface DerivedResolutionState {
  readonly state: ResolutionPresentationState;
  /** CLASSIFIED after a withdrawal: "Acknowledgement withdrawn — still open". */
  readonly acknowledgementWithdrawn: boolean;
}

/** design §8.2 `deriveResolutionState`. */
export function deriveResolutionState(
  subject: OwnerResolutionSubject | null,
): DerivedResolutionState {
  if (subject === null) return { state: 'INELIGIBLE', acknowledgementWithdrawn: false };
  if (subject.resolutionSeq === 0) return { state: 'UNRESOLVED', acknowledgementWithdrawn: false };
  if (subject.closesSubject) return { state: 'CLOSED_VERIFIED', acknowledgementWithdrawn: false };
  if (subject.ackActive) return { state: 'ACKNOWLEDGED', acknowledgementWithdrawn: false };
  return { state: 'CLASSIFIED', acknowledgementWithdrawn: subject.recordKind === 'withdraw' };
}

export const resolutionStateCopy = {
  INELIGIBLE: {
    label: 'No longer eligible for review',
    copy: 'This item has no reviewable record in this shop.',
  },
  UNRESOLVED: {
    label: 'Not yet checked',
    copy: 'Record a canonical check to see what shop records can prove.',
  },
  CLASSIFIED: { label: 'Checked — still open', copy: '{u} effects have no proof in shop records.' },
  WITHDRAWN: {
    label: 'Acknowledgement withdrawn — still open',
    copy: 'Your earlier acknowledgement remains in history.',
  },
  ACKNOWLEDGED: {
    label: 'Owner acknowledged — not verified',
    copy: 'You recorded a statement. Effects stay open until shop records prove them.',
  },
  CLOSED_VERIFIED: {
    label: 'Closed — verified by shop records',
    copy: 'Every effect is proven by shop records.',
  },
} as const;

export function resolutionStateText(derived: DerivedResolutionState, openCount: number) {
  const key = derived.acknowledgementWithdrawn ? 'WITHDRAWN' : derived.state;
  const entry = resolutionStateCopy[key];
  return { label: entry.label, copy: entry.copy.replace('{u}', String(openCount)) };
}

type Domain = OwnerResolutionSubject['dispositions'][number]['domain'];
export const domainCopy: Record<
  Domain,
  { readonly label: string; readonly unresolved: string | null }
> = {
  none: { label: 'No goods, money or service (by type)', unresolved: null },
  cash: {
    label: 'Cash',
    unresolved: 'Shop records cannot prove cash for a single entry. Stays open.',
  },
  external_payment: {
    label: 'Card or external payment',
    unresolved: 'Shop records cannot prove an outside payment. Stays open.',
  },
  credit_receivable: {
    label: 'Customer credit (debt)',
    unresolved: 'Shop records cannot prove unrecorded credit. Stays open.',
  },
  goods: { label: 'Stock: {product}', unresolved: null },
  service: {
    label: 'Service: {product}',
    unresolved: 'Shop records cannot prove a service was provided. Stays open.',
  },
  unknown: {
    label: 'Effect unknown',
    unresolved: 'AVYL could not work out what this entry did. Stays open.',
  },
  integrity: {
    label: 'Record integrity problem',
    unresolved: 'Shop records are inconsistent for this entry. Contact support. Stays open.',
  },
};

/** design §8.7. `no_valid_approved_count_decision` is split by its detail. */
export const codeCopy: Readonly<Record<string, string>> = {
  no_external_effect_by_type: 'This kind of entry never moves goods, money or service.',
  represented_by_count_adjustment: 'A later approved stock count adjustment includes this.',
  claim_matches_accepted_operation: 'Matches an entry already recorded in the shop.',
  count_decision_pending: 'A later stock count is waiting for your decision.',
  'no_valid_approved_count_decision:rejected': 'The later count difference was not adjusted.',
  'no_valid_approved_count_decision:superseded_undecided':
    'The later count was replaced before a decision.',
  zero_difference_no_inference:
    'The later count matched expected stock. That does not prove this sale.',
  count_evidence_incomplete: 'The count approval is incomplete in shop records.',
  session_order_unknown: 'AVYL cannot tell whether the count came after this sale.',
  no_later_count: 'No later stock count covers this product yet.',
  exposure_unknown: 'Effect unknown.',
  canonical_residue_present: 'Shop records are inconsistent for this entry.',
  claim_tracked_by_operation: "Handled with the original operation's review.",
  canonical_operation_not_terminal: 'The original entry is still being processed.',
  operation_id_held_by_different_operation: 'A different entry already uses this number.',
  device_sequence_held_by_different_operation:
    'A different entry already uses this tablet position.',
  no_canonical_operation: 'The shop has no record of this entry.',
  claim_unparseable: "The tablet's report could not be read.",
  owner_acknowledged: 'Owner acknowledged — not verified.',
};
export const UNKNOWN_CODE_COPY = 'Status not recognised — still open.';

type Disposition = OwnerResolutionSubject['dispositions'][number];

/** "Why" text for one disposition row. Acknowledged rows also show the server classification. */
export function dispositionWhy(row: Disposition): {
  readonly why: string;
  readonly classification: string | null;
} {
  const explain = (code: string, detail: string | null) => {
    if (code === 'no_canonical_proof_available')
      return domainCopy[row.domain].unresolved ?? UNKNOWN_CODE_COPY;
    if (code === 'no_valid_approved_count_decision')
      return codeCopy[`${code}:${detail ?? ''}`] ?? UNKNOWN_CODE_COPY;
    return codeCopy[code] ?? UNKNOWN_CODE_COPY;
  };
  if (row.tier === 'acknowledged')
    return {
      why: codeCopy.owner_acknowledged!,
      classification: explain(row.classificationCode, row.detail),
    };
  return { why: explain(row.code ?? row.classificationCode, row.detail), classification: null };
}

export const tierCopy = {
  verified: 'Verified by shop records',
  acknowledged: 'Owner acknowledged — not verified',
  unresolved: 'Still open',
} as const;

/** design §10.2: proof is shown for verified rows only. */
export function proofLabel(
  row: Disposition,
  countLabel: (countId: string) => string | null,
): string | null {
  if (row.tier !== 'verified') return null;
  const code = row.code ?? row.classificationCode;
  if (code === 'represented_by_count_adjustment')
    return row.proofCountId
      ? (countLabel(row.proofCountId) ?? 'Stock count (details unavailable)')
      : 'Stock count (details unavailable)';
  if (code === 'claim_matches_accepted_operation') return 'Matches recorded entry';
  if (code === 'no_external_effect_by_type') return 'By entry type';
  return null;
}

export function effectLabel(row: Disposition, productName: (productId: string) => string): string {
  const template = domainCopy[row.domain].label;
  return template.includes('{product}')
    ? template.replace(
        '{product}',
        row.productId ? productName(row.productId) : 'Product (name unavailable)',
      )
    : template;
}

export const verifyReasonCopy = {
  initial_review: 'First check',
  recheck_after_count_decision: 'Re-check after a count decision',
  recheck_after_new_operation: 'Re-check after a new entry',
  recheck_other: 'Re-check',
} as const;
export const acknowledgeReasonCopy = {
  investigated_cause_unknown: 'Investigated; cause unknown',
  owner_believes_effect_occurred: 'Owner believes it happened',
  owner_believes_effect_did_not_occur: 'Owner believes it did not happen',
  corrected_by_separate_command: 'Corrected by a separate entry',
  awaiting_external_information: 'Waiting for outside information',
  other_reviewed: 'Other — reviewed',
} as const;
export const withdrawReasonCopy = {
  acknowledgement_entered_in_error: 'Entered in error',
  new_information: 'New information',
} as const;
export function reasonText(code: string | null): string | null {
  if (code === null) return null;
  return (
    (verifyReasonCopy as Record<string, string>)[code] ??
    (acknowledgeReasonCopy as Record<string, string>)[code] ??
    (withdrawReasonCopy as Record<string, string>)[code] ??
    UNKNOWN_CODE_COPY
  );
}

// ---------------------------------------------------------------------------------------------
// Owner action availability (design §7.5)
// ---------------------------------------------------------------------------------------------

export type ActionAvailability =
  | { readonly kind: 'enabled'; readonly label?: string }
  | { readonly kind: 'disabled'; readonly reason: string }
  | { readonly kind: 'hidden'; readonly reason?: string };

export interface OwnerActionInput {
  readonly online: boolean;
  readonly canSync: boolean;
  readonly reader: 'loading' | 'failed' | 'null' | 'ready';
  readonly subject: OwnerResolutionSubject | null;
  readonly latestSessionActive: boolean;
  readonly openAttempt: 'PREPARED' | 'SUBMITTED' | null;
  readonly sendInFlight: boolean;
}

export interface OwnerActions {
  readonly check: ActionAvailability;
  readonly acknowledge: ActionAvailability;
  readonly withdraw: ActionAvailability;
  readonly resend: ActionAvailability;
  readonly discard: ActionAvailability;
  /** Panel-level message when the decision actions are disabled or hidden. */
  readonly message: string | null;
}

const enabled: ActionAvailability = { kind: 'enabled' };
const hidden: ActionAvailability = { kind: 'hidden' };

export function ownerActionAvailability(input: OwnerActionInput): OwnerActions {
  // An open attempt replaces every new decision: the same request must be confirmed first.
  const resendForOpen: ActionAvailability =
    input.openAttempt === 'SUBMITTED'
      ? input.sendInFlight
        ? { kind: 'disabled', reason: 'Sending…' }
        : !input.online || !input.canSync
          ? { kind: 'disabled', reason: 'Connect to make this change.' }
          : enabled
      : hidden;
  const discard: ActionAvailability = input.openAttempt === 'PREPARED' ? enabled : hidden;
  if (input.openAttempt !== null)
    return {
      check: hidden,
      acknowledge: hidden,
      withdraw: hidden,
      resend:
        input.openAttempt === 'PREPARED'
          ? !input.online || !input.canSync
            ? { kind: 'disabled', reason: 'Connect to make this change.' }
            : { kind: 'enabled', label: 'Send' }
          : resendForOpen,
      discard,
      message: null,
    };
  const blocked = (reason: string, mode: 'disabled' | 'hidden'): OwnerActions => ({
    check: mode === 'hidden' ? { kind: 'hidden', reason } : { kind: 'disabled', reason },
    acknowledge: mode === 'hidden' ? { kind: 'hidden', reason } : { kind: 'disabled', reason },
    withdraw: mode === 'hidden' ? { kind: 'hidden', reason } : { kind: 'disabled', reason },
    resend: hidden,
    discard: hidden,
    message: reason,
  });
  if (!input.online || !input.canSync) return blocked('Connect to make this change.', 'disabled');
  if (input.reader === 'loading' || input.reader === 'failed')
    return blocked('Review details are unavailable.', 'disabled');
  if (input.reader === 'null' || input.subject === null)
    return blocked('This item is no longer eligible for review.', 'hidden');
  if (input.subject.closesSubject) return blocked('Closed by verified records.', 'hidden');
  if (!input.latestSessionActive)
    return blocked('Reviews can be recorded only while the shop is trading.', 'disabled');
  const ackActive = input.subject.ackActive;
  return {
    check: enabled,
    acknowledge: ackActive ? { kind: 'enabled', label: 'Replace acknowledgement…' } : enabled,
    withdraw: ackActive ? enabled : hidden,
    resend: hidden,
    discard: hidden,
    message: null,
  };
}
