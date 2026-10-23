import type { ShopLocalDatabase } from '../../data/local/database';
import {
  closeNeverSentResolutionAttempt,
  prepareResolutionAttempt,
  reconcileUnrecordedSends,
  runResolutionSend,
  type FrozenTransport,
  type ResolutionAttemptKey,
  type ResolutionCommandAttemptRecord,
} from '../../data/local/resolution-journal';
import type {
  ResolutionAcknowledgePayload,
  ResolutionVerifyPayload,
  ResolutionWithdrawPayload,
} from '../../data/remote/operation-resolution';

// Owner resolution commands (design §11.4) on the durable journal (§11.2). A decision becomes an
// attempt with a frozen envelope the moment the Owner commits to it; every send and resend goes
// through `runResolutionSend`, so the request is never rebuilt.

export const NOTE_LIMIT = 200;

export type OwnerDecision =
  | { readonly kind: 'verify'; readonly reasonCode: ResolutionVerifyPayload['reasonCode'] }
  | {
      readonly kind: 'acknowledge';
      readonly reasonCode: ResolutionAcknowledgePayload['reasonCode'];
      readonly note: string;
    }
  | {
      readonly kind: 'withdraw';
      readonly reasonCode: ResolutionWithdrawPayload['reasonCode'];
      readonly note: string;
    };

export interface OwnerCommandContext {
  readonly shopId: string;
  readonly actorId: string;
  readonly deviceId: string;
  readonly membershipId: string;
  /** The latest active session from the Owner session read (F-9). */
  readonly shopSessionId: string;
}

export interface ResolutionSubjectRef {
  readonly subjectKind: 'operation' | 'local_claim';
  readonly subjectId: string;
}

export function subjectKeyOf(subject: ResolutionSubjectRef): string {
  return `${subject.subjectKind}:${subject.subjectId}`;
}

/** Trimmed note, `null` when empty (§11.4); the dialog already enforces the 200 limit. */
export function normaliseNote(note: string): string | null {
  const trimmed = note.trim();
  if (trimmed.length > NOTE_LIMIT) throw new RangeError('Note is longer than 200 characters.');
  return trimmed === '' ? null : trimmed;
}

const OPERATION_TYPE = {
  verify: 'resolution.verify',
  acknowledge: 'resolution.acknowledge',
  withdraw: 'resolution.withdraw',
} as const;

export function decisionPayload(
  subject: ResolutionSubjectRef,
  expectedResolutionSeq: number,
  decision: OwnerDecision,
): Record<string, unknown> {
  const base = { ...subject, expectedResolutionSeq, reasonCode: decision.reasonCode };
  if (decision.kind === 'verify') return base;
  if (decision.kind === 'acknowledge')
    return { ...base, note: normaliseNote(decision.note), linkedOperationIds: [] };
  return { ...base, note: normaliseNote(decision.note) };
}

/** Freezes the decision as a PREPARED attempt (one open attempt per subject, §11.2). */
export async function prepareOwnerDecision(
  db: ShopLocalDatabase,
  context: OwnerCommandContext,
  subject: ResolutionSubjectRef,
  expectedResolutionSeq: number,
  decision: OwnerDecision,
  attemptId: string = crypto.randomUUID(),
): Promise<ResolutionCommandAttemptRecord> {
  const prepared = await prepareResolutionAttempt(db, {
    shopId: context.shopId,
    actorId: context.actorId,
    attemptId,
    subjectKey: subjectKeyOf(subject),
    deviceId: context.deviceId,
    membershipId: context.membershipId,
    shopSessionId: context.shopSessionId,
    operationType: OPERATION_TYPE[decision.kind],
    payload: decisionPayload(subject, expectedResolutionSeq, decision),
  });
  return prepared.attempt;
}

export function attemptKey(attempt: ResolutionCommandAttemptRecord): ResolutionAttemptKey {
  return { shopId: attempt.shopId, actorId: attempt.actorId, attemptId: attempt.attemptId };
}

/** Sends (or re-sends) the stored request exactly as frozen. */
export async function sendOwnerAttempt(
  db: ShopLocalDatabase,
  attempt: ResolutionCommandAttemptRecord,
  transport: FrozenTransport,
  now: () => number = Date.now,
): Promise<ResolutionCommandAttemptRecord | undefined> {
  const key = attemptKey(attempt);
  await reconcileUnrecordedSends(db, key, now());
  return runResolutionSend(db, key, transport, now);
}

/** "Discard — never sent": only a PREPARED attempt; its sequence stays consumed. */
export async function discardNeverSentAttempt(
  db: ShopLocalDatabase,
  attempt: ResolutionCommandAttemptRecord,
): Promise<void> {
  await closeNeverSentResolutionAttempt(db, attemptKey(attempt));
}

/** Human description of a frozen request for the pending panel and resend dialog (O-T36). */
export function frozenRequestSummary(attempt: ResolutionCommandAttemptRecord): {
  readonly kind: string;
  readonly reasonCode: string | null;
  readonly note: string | null;
} {
  const payload = (attempt.envelope.payload ?? {}) as Record<string, unknown>;
  const kind =
    attempt.operationType === 'resolution.verify'
      ? 'Record canonical check'
      : attempt.operationType === 'resolution.acknowledge'
        ? 'Record acknowledgement'
        : attempt.operationType === 'resolution.withdraw'
          ? 'Withdraw acknowledgement'
          : 'Send to Owner';
  return {
    kind,
    reasonCode: typeof payload.reasonCode === 'string' ? payload.reasonCode : null,
    note: typeof payload.note === 'string' ? payload.note : null,
  };
}
