import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Session } from '@supabase/supabase-js';
import type { MembershipRecord } from '@avyl/domain';
import { startupCapabilities } from '@avyl/sync';
import { getSupabaseClient } from '../data/remote/client';
import { localDatabase, openLocalDatabase } from '../data/local/database';
import {
  noteLiveAuthIdentity,
  readAuthContext,
  setCurrentAuthContext,
} from '../data/local/auth-context';
import { coordinateStartup, type StartupResult } from '../startup/startup-coordinator';
import { AccessContext, type AccessState } from './access-context';
import { classifySignInError } from './error-classification';
import {
  createCoalescedRequest,
  createCoordinationChannel,
  getBrowserCapabilities,
  setAppUpdateActivationPending,
} from '../offline/browser-coordination';
import { createSupabaseOperationTransport } from '../data/remote/operation-transport';
import { createSupabaseWorkerPullSource } from '../data/remote/sync-pull';
import { syncUntilBlocked } from '../offline/sync-coordinator';
import { refreshAndRebase, RefreshRebaseError } from '../offline/projection-coordinator';
import { classifyLocalStorageError } from '../data/local/storage-errors';

type StartupUiState = Pick<StartupResult, 'state' | 'capabilities' | 'account'> &
  Partial<Pick<StartupResult, 'diagnostic' | 'pullResult'>>;
let storagePersistAttempted = false;

function manualE2EStartup(): boolean {
  return (
    import.meta.env.VITE_AVYL_E2E === 'true' &&
    typeof window !== 'undefined' &&
    (window as Window & { __avylE2E_MANUAL_STARTUP__?: unknown }).__avylE2E_MANUAL_STARTUP__ ===
      true
  );
}

function accessFromStartup(startup: StartupUiState, configurationError?: string): AccessState {
  if (configurationError) return { kind: 'configuration_error', message: configurationError };
  if (
    startup.diagnostic === 'unsupported_browser' ||
    startup.diagnostic === 'browser_coordination_unavailable' ||
    startup.diagnostic === 'indexeddb_unavailable' ||
    startup.diagnostic === 'web_locks_unavailable' ||
    startup.diagnostic === 'broadcast_channel_unavailable'
  )
    return { kind: 'unsupported_browser', diagnostic: startup.diagnostic };
  if (startup.diagnostic === 'app_update_required') return { kind: 'app_update_required' };
  if (startup.diagnostic === 'storage_unavailable') return { kind: 'storage_unavailable' };
  const account = startup.account;
  switch (startup.state) {
    case 'BOOTING':
    case 'AUTH_UNKNOWN':
    case 'AUTHENTICATED':
    case 'MEMBERSHIP_LOADING':
      return { kind: 'loading' };
    case 'SIGNED_OUT':
      return { kind: 'unauthenticated' };
    case 'ONLINE_READY':
      if (!account) return { kind: 'fatal_startup_error' };
      return {
        kind: account.role === 'owner' ? 'owner_ready' : 'worker_ready',
        membership: {
          id: account.membershipId,
          shopId: account.shopId,
          shopName: account.shopName,
          role: account.role,
          revokedAt: null,
        } satisfies MembershipRecord,
      };
    case 'OFFLINE_READY':
      if (!account) return { kind: 'needs_verification' };
      return {
        kind: 'offline_unverified',
        role: account.role,
        shopId: account.shopId,
        verifiedAt: account.verifiedAt,
      };
    case 'ACCOUNT_CHANGED':
      return { kind: 'account_changed' };
    case 'NEEDS_VERIFICATION':
      return { kind: 'needs_verification' };
    case 'AUTH_EXPIRED':
      return { kind: 'auth_failure' };
    case 'MEMBERSHIP_REVOKED':
      return { kind: 'revoked' };
    case 'LOCAL_STATE_INCOMPATIBLE':
      return { kind: 'local_state_incompatible' };
    case 'FATAL_STARTUP_ERROR':
      return { kind: 'fatal_startup_error' };
  }
}

function emptyStartup(state: StartupResult['state']): StartupUiState {
  return {
    state,
    capabilities: startupCapabilities(state, null),
    account: null,
  };
}

const LEGACY_SNAPSHOT_PREFIX = 'avyl:access-snapshot:v1:';
function retireLegacySnapshot(userId: string | undefined): void {
  if (!userId) return;
  try {
    localStorage.removeItem(`${LEGACY_SNAPSHOT_PREFIX}${userId}`);
  } catch {
    // Legacy cache data has no authority; restricted storage does not affect startup.
  }
}

export function AccessProvider({ children }: { readonly children: ReactNode }) {
  const [clientState] = useState(getSupabaseClient);
  const queryClient = useQueryClient();
  const [startup, setStartup] = useState<StartupUiState>(() => emptyStartup('BOOTING'));
  const startupRef = useRef(startup);
  const updateStartup = useCallback(
    (next: StartupUiState | ((current: StartupUiState) => StartupUiState)) => {
      setStartup((current) => {
        const resolved = typeof next === 'function' ? next(current) : next;
        startupRef.current = resolved;
        return resolved;
      });
    },
    [],
  );
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const currentSession = useRef<Session | null>(null);
  const authEventVersion = useRef(0);
  const runId = useRef(0);
  const startupFlight = useRef<Promise<void> | null>(null);
  const startupRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runStartupRef = useRef<
    ((isActive?: () => boolean, resumeCoordinatedPull?: boolean) => Promise<void>) | null
  >(null);
  const rerunRequested = useRef(false);
  const localSignOutPending = useRef(false);
  const runtimeRefreshCount = useRef(0);
  const startupRunCount = useRef(0);
  const appUpdateRequiredObserved = useRef(false);

  const runStartup = useCallback(
    (isActive: () => boolean = () => true, resumeCoordinatedPull = false): Promise<void> => {
      startupRunCount.current++;
      if (appUpdateRequiredObserved.current) return Promise.resolve();
      if (startupRetryTimer.current !== null) {
        clearTimeout(startupRetryTimer.current);
        startupRetryTimer.current = null;
      }
      if (clientState.kind !== 'ready') {
        updateStartup(emptyStartup('FATAL_STARTUP_ERROR'));
        return Promise.resolve();
      }
      if (startupFlight.current) {
        return startupFlight.current;
      }
      const flight = (async () => {
        do {
          rerunRequested.current = false;
          const id = ++runId.current;
          updateStartup((current) => {
            const interimState =
              current.state === 'BOOTING' || current.state === 'FATAL_STARTUP_ERROR'
                ? 'BOOTING'
                : current.state === 'SIGNED_OUT' ||
                    current.state === 'AUTH_EXPIRED' ||
                    current.state === 'LOCAL_STATE_INCOMPATIBLE'
                  ? 'AUTH_UNKNOWN'
                  : 'MEMBERSHIP_LOADING';
            return {
              state: interimState,
              capabilities: startupCapabilities(interimState, null),
              account: null,
            };
          });
          const result = await coordinateStartup({
            client: clientState.client,
            isCurrentRun: () => id === runId.current && isActive(),
            resumeCoordinatedPull,
          });
          if (id === runId.current && isActive()) {
            currentSession.current = result.session;
            retireLegacySnapshot(result.session?.user.id);
            const nextStartup: StartupUiState = {
              state: result.state,
              capabilities: result.capabilities,
              account: result.account,
              ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
              ...(result.pullResult ? { pullResult: result.pullResult } : {}),
            };
            updateStartup(nextStartup);
            if (result.diagnostic === 'pull_coordinating') {
              const retryDelay = result.retryAfterMs ?? 750;
              startupRetryTimer.current = setTimeout(() => {
                startupRetryTimer.current = null;
                if (id === runId.current && isActive())
                  void runStartupRef.current?.(isActive, true);
              }, retryDelay);
            }
            if (
              result.state === 'ONLINE_READY' &&
              result.account?.role === 'worker' &&
              getBrowserCapabilities().workerOperationalSupported &&
              !storagePersistAttempted &&
              typeof navigator !== 'undefined' &&
              typeof navigator.storage?.persist === 'function'
            ) {
              storagePersistAttempted = true;
              void navigator.storage.persist().catch(() => false);
            }
          }
        } while (rerunRequested.current && isActive());
      })().finally(() => {
        if (startupFlight.current === flight) startupFlight.current = null;
      });
      startupFlight.current = flight;
      return flight;
    },
    [clientState, updateStartup],
  );

  useEffect(() => {
    runStartupRef.current = runStartup;
    return () => {
      runStartupRef.current = null;
    };
  }, [runStartup]);

  const runRuntimeRefresh = useCallback(async () => {
    runtimeRefreshCount.current++;
    // E2E exercises the production lifecycle/coalescer boundary without making
    // external network services part of the browser harness.
    if (import.meta.env.VITE_AVYL_E2E === 'true') return;
    if (clientState.kind !== 'ready') return;
    const current = startupRef.current;
    const account = current.account;
    if (
      !account ||
      account.role !== 'worker' ||
      (current.state !== 'ONLINE_READY' && current.state !== 'OFFLINE_READY')
    )
      return;
    const capability = getBrowserCapabilities();
    if (!capability.workerOperationalSupported) {
      updateStartup({
        ...emptyStartup('FATAL_STARTUP_ERROR'),
        diagnostic: capability.reasonCode ?? 'browser_coordination_unavailable',
      });
      return;
    }
    const auth = await readAuthContext(localDatabase);
    if (
      auth.kind !== 'valid' ||
      auth.context.status !== 'authenticated' ||
      auth.context.userId !== account.userId ||
      auth.context.operationalState !== 'ready' ||
      currentSession.current?.user.id !== account.userId
    ) {
      updateStartup(emptyStartup('ACCOUNT_CHANGED'));
      queryClient.clear();
      return;
    }
    const generation = auth.context.generation;
    const isCurrent = async () => {
      const latest = await readAuthContext(localDatabase);
      return (
        latest.kind === 'valid' &&
        latest.context.status === 'authenticated' &&
        latest.context.userId === account.userId &&
        latest.context.generation === generation &&
        latest.context.operationalState === 'ready' &&
        currentSession.current?.user.id === account.userId
      );
    };
    const syncResult = await syncUntilBlocked(
      {
        db: localDatabase,
        transport: createSupabaseOperationTransport(clientState.client),
        expectedAuthGeneration: generation,
        isCurrent,
      },
      {
        shopId: account.shopId,
        actorId: account.userId,
        deviceId: account.deviceId,
        membershipId: account.membershipId,
      },
    );
    if (syncResult.blockReason === 'auth_reverification_required') {
      // The operation lease has already been persisted as retryable and released.
      // Auth-js is allowed to refresh only in this later startup run.
      void runStartup();
      return;
    }
    if (!(await isCurrent())) return;
    try {
      await refreshAndRebase(
        localDatabase,
        createSupabaseWorkerPullSource(clientState.client),
        account.shopId,
        new Date().toISOString(),
        { userId: account.userId, generation },
      );
    } catch (error) {
      if (error instanceof RefreshRebaseError && error.status === 401) {
        // The pull lease has already been released. Re-enter normal startup so
        // auth-js can reverify/refresh before any later pull acquires a lease.
        void runStartup();
        return;
      }
      if (
        !(error instanceof RefreshRebaseError) ||
        !['stale_pull_attempt', 'coordinated_elsewhere'].includes(error.code)
      )
        throw error;
    }
  }, [clientState, queryClient, runStartup, updateStartup]);

  useEffect(() => {
    if (clientState.kind !== 'ready') return;
    let alive = true;
    const { data: listener } = clientState.client.auth.onAuthStateChange((event, session) => {
      if (!alive || event === 'INITIAL_SESSION' || appUpdateRequiredObserved.current) return;
      const eventVersion = ++authEventVersion.current;
      const startupWasActive = startupFlight.current !== null;
      const priorUser = currentSession.current?.user.id;
      const nextUser = session?.user.id;
      noteLiveAuthIdentity(nextUser ?? null);
      currentSession.current = session;
      const identityChanged = (priorUser ?? null) !== (nextUser ?? null);
      if (identityChanged) {
        runId.current++;
        rerunRequested.current = true;
        updateStartup(emptyStartup('MEMBERSHIP_LOADING'));
      }
      void (async () => {
        try {
          await openLocalDatabase();
          if (!alive || eventVersion !== authEventVersion.current) return;
          await setCurrentAuthContext(localDatabase, nextUser ?? null, new Date().toISOString());
          if (!alive || eventVersion !== authEventVersion.current) return;
          if (identityChanged)
            updateStartup(emptyStartup(session ? 'ACCOUNT_CHANGED' : 'SIGNED_OUT'));
          if (localSignOutPending.current && !session) return;
          if (identityChanged && !manualE2EStartup()) await runStartup(() => alive);
          else if (!identityChanged && !startupWasActive && !manualE2EStartup())
            coalescer.request();
        } catch (error) {
          if (alive) {
            const storageCode = classifyLocalStorageError(error);
            if (storageCode === 'app_update_required') {
              setAppUpdateActivationPending(true);
              updateStartup({
                ...emptyStartup('FATAL_STARTUP_ERROR'),
                diagnostic: 'app_update_required',
              });
            } else if (storageCode === 'storage_unavailable') {
              updateStartup({ ...emptyStartup('FATAL_STARTUP_ERROR'), diagnostic: storageCode });
            } else {
              updateStartup(emptyStartup('LOCAL_STATE_INCOMPATIBLE'));
            }
          }
        }
      })();
    });
    const coalescer = createCoalescedRequest(() => runRuntimeRefresh(), 3_000);
    const onOutdated = () => {
      appUpdateRequiredObserved.current = true;
      setAppUpdateActivationPending(true);
      // Prevent an already-running startup from publishing READY after this tab
      // has learned that its database/app version is obsolete.
      runId.current++;
      rerunRequested.current = false;
      if (startupRetryTimer.current !== null) {
        clearTimeout(startupRetryTimer.current);
        startupRetryTimer.current = null;
      }
      const outdatedStartup: StartupUiState = {
        ...emptyStartup('FATAL_STARTUP_ERROR'),
        diagnostic: 'app_update_required',
      };
      updateStartup(outdatedStartup);
    };
    const channel = createCoordinationChannel((message) => {
      if (appUpdateRequiredObserved.current && message.event !== 'APP_UPDATE_REQUIRED') return;
      if (message.event === 'AUTH_CHANGED' || message.event === 'LOGGED_OUT') {
        updateStartup(emptyStartup('ACCOUNT_CHANGED'));
        queryClient.clear();
        if (message.event === 'LOGGED_OUT') {
          updateStartup(emptyStartup('SIGNED_OUT'));
          return;
        }
        void readAuthContext(localDatabase).then((persisted) => {
          if (persisted.kind === 'valid' && persisted.context.status === 'signed_out')
            updateStartup(emptyStartup('SIGNED_OUT'));
          else if (!manualE2EStartup()) void runStartup(() => alive);
        });
      } else if (message.event === 'APP_UPDATE_REQUIRED') onOutdated();
      else if (message.event === 'PROJECTION_CHANGED' || message.event === 'SYNC_COMPLETED') {
        window.dispatchEvent(new CustomEvent('avyl:projection-changed'));
        if (startupRef.current.diagnostic === 'pull_coordinating')
          void runStartup(() => alive, true);
      } else if (message.event === 'OPERATION_ENQUEUED' || message.event === 'REFRESH_REQUESTED')
        coalescer.request();
    });
    const lifecycleRetry = () => coalescer.request();
    const visibleRetry = () => {
      if (document.visibilityState === 'visible') coalescer.request();
    };
    window.addEventListener('online', lifecycleRetry);
    window.addEventListener('focus', lifecycleRetry);
    window.addEventListener('avyl:app-update-required', onOutdated);
    document.addEventListener('visibilitychange', visibleRetry);
    if (!manualE2EStartup()) void runStartup(() => alive);
    return () => {
      alive = false;
      coalescer.dispose();
      if (startupRetryTimer.current !== null) {
        clearTimeout(startupRetryTimer.current);
        startupRetryTimer.current = null;
      }
      channel.close();
      listener.subscription.unsubscribe();
      window.removeEventListener('online', lifecycleRetry);
      window.removeEventListener('focus', lifecycleRetry);
      window.removeEventListener('avyl:app-update-required', onOutdated);
      document.removeEventListener('visibilitychange', visibleRetry);
    };
  }, [clientState, queryClient, runStartup, runRuntimeRefresh, updateStartup]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      if (clientState.kind !== 'ready') return 'configuration' as const;
      try {
        const { error } = await clientState.client.auth.signInWithPassword({ email, password });
        if (!error) {
          void runStartup();
          return 'ok' as const;
        }
        return classifySignInError(error, navigator.onLine);
      } catch (error) {
        return classifySignInError(error, navigator.onLine);
      }
    },
    [clientState, runStartup],
  );

  const signOut = useCallback(async () => {
    if (clientState.kind !== 'ready') return;
    noteLiveAuthIdentity(null);
    localSignOutPending.current = true;
    runId.current++;
    rerunRequested.current = false;
    try {
      await openLocalDatabase();
      await setCurrentAuthContext(localDatabase, null, new Date().toISOString());
      currentSession.current = null;
      updateStartup(emptyStartup('SIGNED_OUT'));
      queryClient.clear();
      const { error } = await clientState.client.auth.signOut({ scope: 'local' });
      if (error) throw error;
      setSignOutError(null);
    } catch {
      setSignOutError('Could not sign out. Check your connection and try again.');
    } finally {
      localSignOutPending.current = false;
    }
  }, [clientState, queryClient, updateStartup]);

  const retry = useCallback(() => void runStartup(), [runStartup]);
  const access = useMemo(
    () =>
      accessFromStartup(
        startup,
        clientState.kind === 'configuration_error' ? clientState.message : undefined,
      ),
    [clientState, startup],
  );
  const value = useMemo(
    () => ({
      access,
      startupState: startup.state,
      capabilities: startup.capabilities,
      account: startup.account,
      signIn,
      signOut,
      signOutError,
      retry,
    }),
    [access, retry, signOut, signOutError, signIn, startup],
  );

  useEffect(() => {
    if (import.meta.env.VITE_AVYL_E2E !== 'true') return;
    let disposed = false;
    void import('../e2e/avyl-test-bridge').then(({ createAvylTestBridge }) => {
      if (disposed) return;
      const e2eWindow = window as Window & { __avylE2E?: unknown };
      e2eWindow.__avylE2E = createAvylTestBridge({
        clientState,
        startup: () => startupRef.current,
        installReady: (account, session) => {
          currentSession.current = session;
          const ready = {
            state: 'ONLINE_READY' as const,
            capabilities: startupCapabilities('ONLINE_READY', account.role),
            account,
          };
          updateStartup(ready);
        },
        signOut,
        runStartup: () => runStartup(),
        runRuntimeRefresh,
        runtimeRefreshCount: () => runtimeRefreshCount.current,
        startupRunCount: () => startupRunCount.current,
        appUpdateRequiredObserved: () => appUpdateRequiredObserved.current,
      });
    });
    return () => {
      disposed = true;
      delete (window as Window & { __avylE2E?: unknown }).__avylE2E;
    };
  }, [clientState, runRuntimeRefresh, runStartup, signOut, updateStartup]);

  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
}
