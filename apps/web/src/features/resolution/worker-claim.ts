import type { ShopLocalDatabase } from '../../data/local/database';
import {
  getResolutionAttempt,
  prepareResolutionAttempt,
  reconcileUnrecordedSends,
  ResolutionJournalRefusedError,
  runResolutionSend,
  type FrozenTransport,
  type ResolutionAttemptKey,
  type ResolutionCommandAttemptRecord,
} from '../../data/local/resolution-journal';
import {
  recordLocalRecoveryClaimConflict,
  recordLocalRecoveryClaimRegistration,
} from '../../data/local/resolution-observation';
import {
  CLAIM_REGISTERING_CODES,
  CLAIM_SOURCE_PREFIX,
  readOwnWorkerSavedItemStatuses,
  storedOperationEnvelope,
} from '../../routes/worker/saved-item-data';
import { deriveTabletReference } from './tablet-reference';

// Worker recovery-claim adapter (design §11.5, W-WF4). Every send goes through the durable
// journal; "Sent to the Owner" is shown only after a registering result AND the local
// registration write. The original outbox row, its projection effects and totals never change.

export interface WorkerClaimContext {
  readonly shopId: string;
  readonly actorId: string;
  readonly deviceId: string;
  readonly membershipId: string;
  readonly authGeneration: number;
  /** The latest active shop session; required at prepare (W-WF4 preconditions). */
  readonly shopSessionId: string;
}

export type WorkerClaimResult =
  | { readonly kind: 'registered' }
  | { readonly kind: 'conflict' }
  | { readonly kind: 'unconfirmed' }
  | { readonly kind: 'not_sent' }
  | { readonly kind: 'session_stale' }
  | { readonly kind: 'refused'; readonly code: string | null }
  | { readonly kind: 'unavailable' };

async function applyTerminal(
  db: ShopLocalDatabase,
  context: WorkerClaimContext,
  operationId: string,
  attempt: ResolutionCommandAttemptRecord,
): Promise<WorkerClaimResult> {
  const code = attempt.resultCode;
  if (code !== null && CLAIM_REGISTERING_CODES.has(code) && attempt.resultEntityId) {
    try {
      const registration = await recordLocalRecoveryClaimRegistration(
        db,
        context.shopId,
        context.deviceId,
        context.authGeneration,
        operationId,
        attempt.resultEntityId,
      );
      return registration.kind === 'conflict' ? { kind: 'conflict' } : { kind: 'registered' };
    } catch {
      console.warn('recovery_claim_registration_unrecorded', { code });
      return { kind: 'unconfirmed' };
    }
  }
  if (code === 'claim_key_conflict' && attempt.resultEntityId) {
    try {
      await recordLocalRecoveryClaimConflict(
        db,
        context.shopId,
        context.deviceId,
        context.authGeneration,
        operationId,
        attempt.resultEntityId,
      );
    } catch {
      console.warn('recovery_claim_conflict_unrecorded', { code });
    }
    return { kind: 'conflict' };
  }
  if (code === 'resolution_session_stale') return { kind: 'session_stale' };
  return { kind: 'refused', code };
}

function outcomeOf(attempt: ResolutionCommandAttemptRecord | undefined): WorkerClaimResult | null {
  if (!attempt) return { kind: 'unavailable' };
  if (attempt.state === 'TERMINAL') return null;
  if (attempt.state === 'PREPARED') return { kind: 'not_sent' };
  if (attempt.state === 'CANCELLED_NEVER_SENT') return { kind: 'not_sent' };
  return { kind: 'unconfirmed' };
}

/**
 * Sends (or re-sends the same stored request for) the claim of one own LOCAL_RECOVERY row.
 * The precheck reads the row under the identity fence; a malformed stored envelope makes no
 * attempt and no RPC (W-T18).
 */
export async function sendRecoveryClaim(
  db: ShopLocalDatabase,
  context: WorkerClaimContext,
  operationId: string,
  transport: FrozenTransport,
  now: () => number = Date.now,
): Promise<WorkerClaimResult> {
  const [status] = await readOwnWorkerSavedItemStatuses(
    db,
    context.shopId,
    context.actorId,
    operationId,
  );
  if (
    !status ||
    status.deliveryState !== 'LOCAL_RECOVERY' ||
    !status.envelopeReadable ||
    status.claimRegistered ||
    status.claimConflict ||
    status.fault !== null ||
    status.journalFault
  )
    return { kind: 'unavailable' };
  // A registering result already retained by the journal is re-applied locally; no RPC.
  if (status.pendingRegistration)
    return applyTerminal(db, context, operationId, status.pendingRegistration);

  let key: ResolutionAttemptKey;
  if (status.openClaimAttempt) {
    key = {
      shopId: status.openClaimAttempt.shopId,
      actorId: status.openClaimAttempt.actorId,
      attemptId: status.openClaimAttempt.attemptId,
    };
  } else {
    const row = await db.outbox.get(`${context.shopId}:${operationId}`);
    if (!row) return { kind: 'unavailable' };
    try {
      const prepared = await prepareResolutionAttempt(db, {
        shopId: context.shopId,
        actorId: context.actorId,
        attemptId: crypto.randomUUID(),
        subjectKey: `${CLAIM_SOURCE_PREFIX}${operationId}`,
        deviceId: context.deviceId,
        membershipId: context.membershipId,
        shopSessionId: context.shopSessionId,
        operationType: 'recovery.claim_submit',
        payload: {
          claimEnvelope: storedOperationEnvelope(row),
          deviceRecoveryCode: deriveTabletReference(row.deviceId, row.localSequence),
        },
      });
      key = prepared.attempt;
    } catch (error) {
      if (error instanceof ResolutionJournalRefusedError && error.openAttempt)
        key = error.openAttempt;
      else return { kind: 'unavailable' };
    }
  }
  try {
    await reconcileUnrecordedSends(db, key, now());
    const attempt = await runResolutionSend(db, key, transport, now);
    return outcomeOf(attempt) ?? applyTerminal(db, context, operationId, attempt!);
  } catch (error) {
    // A refusal before the network (lease held by another screen, closed attempt) or a local
    // write failure after it: the journal decides what is shown, never this catch.
    if (error instanceof ResolutionJournalRefusedError)
      console.warn('recovery_claim_send_refused', { code: error.reason });
    const attempt = await getResolutionAttempt(db, key).catch(() => undefined);
    if (attempt?.state === 'TERMINAL') return applyTerminal(db, context, operationId, attempt);
    return outcomeOf(attempt) ?? { kind: 'unavailable' };
  }
}
