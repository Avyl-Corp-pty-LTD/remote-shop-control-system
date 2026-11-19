import { useEffect, useState } from 'react';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import {
  inspectCurrentActorSignOutWork,
  type SignOutWorkInspection,
} from '../../data/local/sign-out-inspection';
import { useShopSession } from '../../features/sessions/useShopSession';
import { isSyncPassInFlight } from '../../offline/sync-coordinator';

export type WorkerConnectionState = 'online' | 'offline' | 'checking';

export type WorkerSessionTone =
  | 'active'
  | 'open'
  | 'closing'
  | 'closed'
  | 'checking'
  | 'unavailable';

export interface WorkerSessionStatus {
  readonly tone: WorkerSessionTone;
  readonly label: string;
  /** Set when the label comes from the last status saved on this tablet, not a fresh read. */
  readonly lastSaved: boolean;
  readonly businessDate: string | null;
}

export type WorkerSyncTone = 'clear' | 'pending' | 'attention' | 'unknown' | 'checking';

export interface WorkerSyncStatus {
  readonly tone: WorkerSyncTone;
  readonly label: string;
  readonly syncing: boolean;
}

export function workerConnection(startupState: string): WorkerConnectionState {
  if (startupState === 'ONLINE_READY') return 'online';
  if (startupState === 'OFFLINE_READY') return 'offline';
  return 'checking';
}

export const workerConnectionLabel: Record<WorkerConnectionState, string> = {
  online: 'Online',
  offline: 'Offline ready',
  checking: 'Connecting',
};

export function workerSessionLabel(state: string | undefined): string {
  switch (state) {
    case 'active':
      return 'Shop open';
    case 'closing':
      return 'Closing in progress';
    case 'open':
      return 'Shop preparing to open';
    default:
      return 'Shop closed';
  }
}

/**
 * The shop session as the header may state it. A stale read keeps the last saved state but says
 * so; a failed read with nothing saved is "unavailable", never "closed".
 */
export function workerSessionStatus(session: {
  readonly loading: boolean;
  readonly stale: boolean;
  readonly session: { readonly state: string; readonly businessDate?: string | null } | null;
}): WorkerSessionStatus {
  if (session.loading && !session.session)
    return { tone: 'checking', label: 'Checking shop…', lastSaved: false, businessDate: null };
  if (!session.session && session.stale)
    return {
      tone: 'unavailable',
      label: 'Shop status unavailable',
      lastSaved: false,
      businessDate: null,
    };
  const state = session.session?.state;
  const tone: WorkerSessionTone =
    state === 'active' || state === 'open' || state === 'closing' ? state : 'closed';
  return {
    tone,
    label: workerSessionLabel(state),
    lastSaved: Boolean(session.session && session.stale),
    businessDate: session.session?.businessDate ?? null,
  };
}

/**
 * Device-side work only: counts what this tablet still holds for the signed-in account. It never
 * claims that anything reached or was accepted by the server.
 */
export function workerSyncStatus(
  inspection: SignOutWorkInspection | null,
  syncing: boolean,
): WorkerSyncStatus {
  if (!inspection) return { tone: 'checking', label: 'Checking saved work…', syncing };
  if (!inspection.inspectionAvailable)
    return { tone: 'unknown', label: 'Saved work not checked', syncing };
  const attention =
    (inspection.recoveryOrAttentionCount ?? 0) +
    (inspection.stockResultPendingCount ?? 0) +
    (inspection.resolutionRequestPendingCount ?? 0);
  const pending = inspection.pendingSyncCount ?? 0;
  if (attention > 0)
    return {
      tone: 'attention',
      label: `${attention} need${attention === 1 ? 's' : ''} attention`,
      syncing,
    };
  if (pending > 0) return { tone: 'pending', label: `${pending} waiting to sync`, syncing };
  return { tone: 'clear', label: 'Nothing waiting to sync', syncing };
}

/** Re-reads this tablet's own saved-work summary whenever local work or sync activity changes. */
export function useWorkerSyncInspection(): {
  readonly inspection: SignOutWorkInspection | null;
  readonly syncing: boolean;
} {
  const { account } = useAccess();
  const actorKey = `${account?.shopId ?? ''}:${account?.userId ?? ''}`;
  const [state, setState] = useState<{
    readonly key: string;
    readonly inspection: SignOutWorkInspection;
  } | null>(null);
  const [syncing, setSyncing] = useState(() => isSyncPassInFlight());

  useEffect(() => {
    let alive = true;
    let sequence = 0;
    const read = () => {
      const current = ++sequence;
      // Wrapped so even a synchronous failure to reach the local database reads as "not checked".
      void Promise.resolve()
        .then(() => inspectCurrentActorSignOutWork(localDatabase))
        .catch(
          (): SignOutWorkInspection => ({
            status: 'LOCAL_RECOVERY_OR_ATTENTION',
            inspectionAvailable: false,
            unresolvedCount: null,
            pendingSyncCount: null,
            recoveryOrAttentionCount: null,
          }),
        )
        .then((inspection) => {
          if (alive && current === sequence) setState({ key: actorKey, inspection });
        });
    };
    const onSyncActivity = () => {
      setSyncing(isSyncPassInFlight());
      read();
    };
    const initial = window.setTimeout(read, 0);
    window.addEventListener('avyl:operation-enqueued', read);
    window.addEventListener('avyl:projection-changed', read);
    window.addEventListener('avyl:sync-activity-changed', onSyncActivity);
    return () => {
      alive = false;
      window.clearTimeout(initial);
      window.removeEventListener('avyl:operation-enqueued', read);
      window.removeEventListener('avyl:projection-changed', read);
      window.removeEventListener('avyl:sync-activity-changed', onSyncActivity);
    };
  }, [actorKey]);

  return { inspection: state?.key === actorKey ? state.inspection : null, syncing };
}

/** Everything the Worker header states, from the existing authoritative readers only. */
export function useWorkerShellStatus() {
  const { account, startupState } = useAccess();
  const session = useShopSession({ includeClosed: true });
  const { inspection, syncing } = useWorkerSyncInspection();
  const connection = workerConnection(startupState);
  return {
    shopName: account?.shopName?.trim() || 'Your shop',
    roleLabel: account?.role === 'owner' ? 'Owner · offline' : 'Worker',
    connection,
    connectionLabel: workerConnectionLabel[connection],
    session: workerSessionStatus(session),
    sync: workerSyncStatus(inspection, syncing),
  };
}
