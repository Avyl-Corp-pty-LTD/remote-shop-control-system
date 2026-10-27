import type { ShopLocalDatabase } from './database';
import { authContextSchema, liveAuthIdentityMatches } from './auth-context';
import { summarizeActorUnresolvedOperations } from './outbox-repository';
import { countPreparedExpenseAttempts } from './expense-attempts';
import { inspectInventoryAttemptsForActor } from './inventory-attempts';
import { inspectResolutionAttemptsForActor } from './resolution-journal';
import { countUnresolvedApprovedCardRecoveries } from '../../features/sales/sale-draft-store';

export type SignOutWorkStatus =
  | 'CLEAR'
  | 'UNSAVED_DRAFT'
  | 'PENDING_SYNC'
  | 'LOCAL_RECOVERY_OR_ATTENTION';

export interface SignOutWorkInspection {
  readonly status: SignOutWorkStatus;
  readonly inspectionAvailable: boolean;
  readonly unresolvedCount: number | null;
  readonly pendingSyncCount: number | null;
  readonly recoveryOrAttentionCount: number | null;
  /** Prepared expense drafts that are not saved yet (zero cash may have moved). */
  readonly unsavedDraftCount?: number | null;
  /** Stock actions whose result is still being confirmed (transport may have happened). */
  readonly stockResultPendingCount?: number | null;
  /** Stock entries prepared on this device but never sent; they can be discarded. */
  readonly stockDraftCount?: number | null;
  /** Resolution requests or recovery claims whose result is still being confirmed. */
  readonly resolutionRequestPendingCount?: number | null;
  /** Resolution requests prepared on this device but never sent; they can be discarded. */
  readonly resolutionDraftCount?: number | null;
  /** Approved external card payments whose canonical sale is not known to be recorded. */
  readonly unrecordedApprovedCardSaleCount?: number | null;
}

const inspectionUnavailable: SignOutWorkInspection = {
  status: 'LOCAL_RECOVERY_OR_ATTENTION',
  inspectionAvailable: false,
  unresolvedCount: null,
  pendingSyncCount: null,
  recoveryOrAttentionCount: null,
  unsavedDraftCount: null,
  unrecordedApprovedCardSaleCount: null,
};

/** Reads durable local auth and outbox state only; it never returns operation payloads. */
export async function inspectCurrentActorSignOutWork(
  db: ShopLocalDatabase,
): Promise<SignOutWorkInspection> {
  try {
    const auth = authContextSchema.safeParse(await db.authContexts.get('current'));
    if (!auth.success) return inspectionUnavailable;
    // A signed-out device has no current actor to inspect. Keep this non-CLEAR and
    // do not scan rows that may belong to a prior account.
    if (auth.data.status === 'signed_out') return inspectionUnavailable;
    const actorId = auth.data.userId;
    if (!actorId || !liveAuthIdentityMatches(actorId)) return inspectionUnavailable;
    const summary = await summarizeActorUnresolvedOperations(db, actorId);
    const unsavedDraftCount = await countPreparedExpenseAttempts(db, actorId);
    // Online stock actions: PREPARED was never sent and is discardable; SUBMITTED may have reached the server,
    // so its result is still being confirmed and sign-out must warn or block by default.
    const stock = await inspectInventoryAttemptsForActor(db, actorId);
    // Resolution requests and recovery claims (design §11.3): SUBMITTED may have reached the server
    // and is unresolved; a journal integrity fault needs attention; PREPARED is discardable.
    const resolution = await inspectResolutionAttemptsForActor(db, actorId);
    const unrecordedApprovedCardSaleCount = await countUnresolvedApprovedCardRecoveries(
      db,
      actorId,
    );
    const recoveryOrAttentionCount =
      summary.recoveryOrAttentionCount + resolution.faulted + unrecordedApprovedCardSaleCount;
    const unresolvedCount =
      summary.pendingSyncCount +
      recoveryOrAttentionCount +
      stock.unresolved +
      resolution.unresolved;
    return {
      status:
        recoveryOrAttentionCount > 0 || stock.unresolved > 0 || resolution.unresolved > 0
          ? 'LOCAL_RECOVERY_OR_ATTENTION'
          : summary.pendingSyncCount > 0
            ? 'PENDING_SYNC'
            : unsavedDraftCount > 0 || stock.prepared > 0 || resolution.prepared > 0
              ? 'UNSAVED_DRAFT'
              : 'CLEAR',
      inspectionAvailable: true,
      unresolvedCount,
      pendingSyncCount: summary.pendingSyncCount,
      recoveryOrAttentionCount,
      unsavedDraftCount,
      stockResultPendingCount: stock.unresolved,
      stockDraftCount: stock.prepared,
      resolutionRequestPendingCount: resolution.unresolved,
      resolutionDraftCount: resolution.prepared,
      unrecordedApprovedCardSaleCount,
    };
  } catch {
    return inspectionUnavailable;
  }
}
