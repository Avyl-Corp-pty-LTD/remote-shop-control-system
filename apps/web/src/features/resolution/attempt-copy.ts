import type {
  AttemptPresentation,
  ResolutionCommandAttemptRecord,
} from '../../data/local/resolution-journal';

// Journal status copy for both roles (design §8.5.1, §8.5.4). `deriveAttemptPresentation` is the
// only source of the state; this module only words it. Certainty sentences are withheld while a
// journal integrity fault exists.

export type AttemptRole = 'owner' | 'worker';

const B1_CODE_COPY: Readonly<Record<string, string>> = {
  resolution_seq_stale:
    'Someone else updated this item first. Your request was refused. Review the latest state before deciding again.',
  resolution_unchanged: 'Nothing has changed since the last check.',
  resolution_closed: 'This item is already closed by verified records.',
  resolution_session_stale:
    'Refused: reviews and reports can be sent only while the shop is trading.',
  resolution_subject_not_found: 'This item is no longer eligible for review.',
  resolution_subject_ineligible: 'This item is no longer eligible for review.',
  acknowledgement_not_active: 'There is no active acknowledgement to withdraw.',
  linked_operation_invalid: 'A linked record is not an accepted shop record.',
  claim_already_registered: 'Already sent to the Owner.',
  claim_key_conflict: 'This tablet found shop records that do not agree.',
  claim_shop_mismatch: 'This entry belongs to a different shop or tablet.',
  claim_device_mismatch: 'This entry belongs to a different shop or tablet.',
  invalid_payload: 'AVYL refused this request. Contact support.',
};

const DB_REJECTED_COPY: Readonly<Record<string, string>> = {
  '42501': 'AVYL refused this request: access is required. It was not saved.',
  '22023': 'AVYL refused this request as invalid. It was not saved. Contact support.',
  '23514': 'This request was not saved because shop records do not agree. Contact support.',
};

export const ATTEMPT_AMBIGUOUS_COPY =
  'We could not confirm whether this was saved. Sending the same request again is safe: if it was already saved, AVYL shows the saved result and saves nothing twice.';
export const WORKER_CLAIM_AMBIGUOUS_COPY =
  'We could not confirm whether this reached the Owner. Sending the same request again is safe: if it already arrived, AVYL shows the saved result instead of sending a second report.';
export const ATTEMPT_ALARM_TITLE = 'Answers for this request disagree';
export const ATTEMPT_OFFLINE_COPY = 'Connect to make this change.';

function authorizationCopy(role: AttemptRole): string {
  return role === 'owner'
    ? 'Owner access is required.'
    : 'Only the person who made this entry can send it. Ask the Owner.';
}

function resultCopy(
  presentation: AttemptPresentation,
  row: ResolutionCommandAttemptRecord,
  role: AttemptRole,
): string | null {
  const code = presentation.resultCode;
  switch (presentation.key) {
    case 'prepared':
      return 'Request not sent yet';
    case 'cancelled':
      return null;
    case 'sending':
      return 'Sending…';
    case 'sending_elsewhere':
      return 'Sending on another screen…';
    case 'accepted':
      return role === 'owner' ? 'Review recorded.' : 'Sent to the Owner.';
    case 'needs_attention':
      return 'The request needs attention and was not recorded as a review.';
    case 'rejected':
      if (code === 'not_authorized' || code === 'claim_actor_not_authorized')
        return authorizationCopy(role);
      return (code && B1_CODE_COPY[code]) ?? 'AVYL recorded that this request was refused.';
    case 'conflict':
      return 'This request conflicts with an earlier one. Contact support.';
    case 'db_rejected':
      return (code && DB_REJECTED_COPY[code]) ?? 'AVYL refused this request. It was not saved.';
    case 'retryable_conflict':
      return `Shop records changed while saving. This send was not saved. Send the same request again to apply it to the latest records.${
        row.possiblyCommittedSends > 0
          ? ' An earlier send may still have been saved; sending again will show it.'
          : ''
      }`;
    case 'refused_after_uncertain_send':
      return 'The latest send was refused before AVYL could check an earlier send. That earlier send may have been saved. Send the same request again once the cause is fixed (for example after signing in again).';
    case 'ambiguous': {
      const text = role === 'worker' ? WORKER_CLAIM_AMBIGUOUS_COPY : ATTEMPT_AMBIGUOUS_COPY;
      return presentation.sessionCause ? `${text} Sign in again first.` : text;
    }
  }
}

/** Removes sentences that assert certainty ("not saved", "saves nothing twice"). */
function withoutCertainty(text: string): string {
  return text
    .split(/(?<=[.!?])\s+/u)
    .filter(
      (sentence) => !/not saved|nothing twice|not sending a second|second report/iu.test(sentence),
    )
    .join(' ');
}

export interface AttemptCopy {
  readonly alarm: boolean;
  /** The current (or, under an alarm, first recorded) result wording. */
  readonly text: string | null;
}

export function attemptCopy(
  presentation: AttemptPresentation,
  row: ResolutionCommandAttemptRecord,
  role: AttemptRole,
): AttemptCopy {
  const text = resultCopy(presentation, row, role);
  if (!presentation.alarm) return { alarm: false, text };
  return { alarm: true, text: text === null ? null : withoutCertainty(text) };
}

/** design §8.2 Owner alarm sentence around the first recorded result. */
export function ownerAttemptAlarmText(copy: AttemptCopy): string {
  return `AVYL returned answers for this request that do not agree. The first answer is kept: ${
    copy.text ?? 'Request not sent yet'
  } Contact support.`;
}
