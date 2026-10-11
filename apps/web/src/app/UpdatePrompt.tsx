import { useCallback, useEffect, useState } from 'react';
import { localDatabase } from '../data/local/database';
import { isSyncPassInFlight } from '../offline/sync-coordinator';
import {
  createCoordinationChannel,
  isLocalMutationInFlight,
  publishCoordinationEvent,
  setAppUpdateActivationPending,
} from '../offline/browser-coordination';

async function hasPersistedLease(): Promise<boolean> {
  if (localDatabase.isOpen()) {
    const rows = await localDatabase.outbox.where('deliveryState').equals('LEASED').toArray();
    return rows.some(
      (row) =>
        typeof row.leaseExpiresAt !== 'string' ||
        !Number.isFinite(Date.parse(row.leaseExpiresAt)) ||
        Date.parse(row.leaseExpiresAt) > Date.now(),
    );
  }
  if (typeof indexedDB === 'undefined') return true;
  const databases = (
    indexedDB as IDBFactory & {
      databases?: () => Promise<Array<{ readonly name?: string }>>;
    }
  ).databases;
  if (typeof databases !== 'function') return true;
  try {
    const knownDatabases = await databases.call(indexedDB);
    if (!knownDatabases.some((database) => database.name === localDatabase.name)) return false;
  } catch {
    return true;
  }
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(localDatabase.name);
    } catch {
      resolve(true);
      return;
    }
    request.onerror = () => resolve(true);
    request.onsuccess = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains('outbox')) {
        database.close();
        resolve(true);
        return;
      }
      let leased = true;
      try {
        const transaction = database.transaction('outbox', 'readonly');
        const cursor = transaction.objectStore('outbox').openCursor();
        leased = false;
        cursor.onsuccess = () => {
          const current = cursor.result;
          if (!current) return;
          const row = current.value as { deliveryState?: unknown; leaseExpiresAt?: unknown };
          if (
            row.deliveryState === 'LEASED' &&
            (typeof row.leaseExpiresAt !== 'string' ||
              !Number.isFinite(Date.parse(row.leaseExpiresAt)) ||
              Date.parse(row.leaseExpiresAt) > Date.now())
          ) {
            leased = true;
            return;
          }
          current.continue();
        };
        transaction.oncomplete = () => {
          database.close();
          resolve(leased);
        };
        transaction.onerror = transaction.onabort = () => {
          database.close();
          resolve(true);
        };
      } catch {
        database.close();
        resolve(true);
      }
    };
  });
}

async function hasUnsafeActiveWork(): Promise<boolean> {
  if (isSyncPassInFlight() || isLocalMutationInFlight()) return true;
  return hasPersistedLease();
}

// eslint-disable-next-line react-refresh/only-export-components -- exported for focused activation tests.
export function activateWaitingWorker(
  worker: ServiceWorker,
  reload: () => void = () => window.location.reload(),
): void {
  const reloadWhenActivated = () => {
    if (worker.state === 'activated') reload();
  };
  worker.addEventListener('statechange', reloadWhenActivated);
  worker.postMessage({ type: 'SKIP_WAITING' });
  reloadWhenActivated();
}

export function UpdatePrompt() {
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);
  const [outdated, setOutdated] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onOutdated = () => {
      setOutdated(true);
      setAppUpdateActivationPending(true);
    };
    window.addEventListener('avyl:app-update-required', onOutdated);
    const channel = createCoordinationChannel((message) => {
      if (message.event === 'APP_UPDATE_REQUIRED') onOutdated();
    });
    return () => {
      window.removeEventListener('avyl:app-update-required', onOutdated);
      channel.close();
    };
  }, []);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    let disposed = false;
    void navigator.serviceWorker
      .getRegistration(window.location.href)
      .then((registration) => {
        if (disposed || !registration) return;
        const inspectRegistration = () => {
          if (registration.waiting) {
            setWaitingWorker(registration.waiting);
            return;
          }
          const installing = registration.installing;
          if (!installing) return;
          const inspectInstalling = () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller)
              setWaitingWorker(installing);
          };
          installing.addEventListener('statechange', inspectInstalling);
          inspectInstalling();
        };
        registration.addEventListener('updatefound', inspectRegistration);
        inspectRegistration();
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
    };
  }, []);

  const applyUpdate = useCallback(async () => {
    if (applying || (!waitingWorker && !outdated)) return;
    setApplying(true);
    // This is local preflight state only. Other tabs must not be told their
    // version is obsolete until this tab has passed the activation gate.
    setAppUpdateActivationPending(true);
    let unsafeActiveWork = true;
    try {
      unsafeActiveWork = await hasUnsafeActiveWork();
    } catch {
      // An unreadable lease table cannot safely prove that reload is harmless.
    }
    if (unsafeActiveWork) {
      setBlocked(true);
      setApplying(false);
      setAppUpdateActivationPending(false);
      return;
    }
    setBlocked(false);
    // From this point activation/reload is committed to proceed. Other tabs
    // should now stop operational work and refresh before continuing.
    publishCoordinationEvent({ event: 'APP_UPDATE_REQUIRED' });
    if (!waitingWorker) {
      window.location.reload();
      return;
    }
    activateWaitingWorker(waitingWorker);
  }, [applying, outdated, waitingWorker]);

  if (!waitingWorker && !outdated) return null;

  return (
    <aside className="update-prompt" aria-live="polite">
      <p>
        {outdated
          ? 'AVYL was updated. Refresh this tab before continuing.'
          : 'An app update is ready. Active sync must finish before restarting.'}
      </p>
      {blocked && <p role="status">Finish the active operation before applying the update.</p>}
      <button type="button" disabled={applying} onClick={() => void applyUpdate()}>
        {applying ? 'Applying update…' : outdated ? 'Refresh tab' : 'Restart to update'}
      </button>
    </aside>
  );
}
