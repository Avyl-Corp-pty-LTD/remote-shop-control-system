import { discardActorPreparedInventoryAttempts } from '../data/local/inventory-attempts';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Session } from '@supabase/supabase-js';
import type { MembershipRecord } from '@avyl/domain';
import { startupCapabilities } from '@avyl/sync';
import { getSupabaseClient, type SupabaseClientState } from '../data/remote/client';
import { localDatabase, openLocalDatabase } from '../data/local/database';
import {
  noteLiveAuthIdentity,
  readAuthContext,
  setCurrentAuthContext,
  beginDurableLogout,
  completeDurableLogout,
  beginExplicitSignIn,
  completeExplicitSignIn,
  IdentityWriteBlockedError,
} from '../data/local/auth-context';
import { coordinateStartup, type StartupResult } from '../startup/startup-coordinator';
import { AccessContext, type AccessState } from './access-context';
import { classifySignInError } from './error-classification';
import {
  inspectCurrentActorSignOutWork,
  type SignOutWorkInspection,
} from '../data/local/sign-out-inspection';
import {
  createCoalescedRequest,
  createCoordinationChannel,
  getBrowserCapabilities,
  getRuntimeId,
  setAppUpdateActivationPending,
} from '../offline/browser-coordination';
import { createSupabaseOperationTransport } from '../data/remote/operation-transport';
import { createSupabaseWorkerPullSource } from '../data/remote/sync-pull';
import { syncUntilBlocked } from '../offline/sync-coordinator';
import { refreshAndRebase, RefreshRebaseError } from '../offline/projection-coordinator';
import { classifyLocalStorageError } from '../data/local/storage-errors';
import { revokeRuntimeOfflineCreation } from '../data/local/runtime-authority';
import { clearAllSaleDrafts } from '../features/sales/sale-draft-store';
import { clearAllExpenseDrafts } from '../features/expenses/expense-draft-store';
import { clearRegistration } from '../features/setup/registration-session';
import { accountBindingSchema } from '../data/local/account-binding';
import { observeDeviceClock } from '../data/local/device-clock';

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
      // The server confirmed this account has no shop membership and this device never
      // held one for it: a new account (the first Owner before shop setup, or an invited
      // Worker before accepting). There is nothing to re-verify; first-run handles it.
      if (startup.diagnostic === 'zero_membership_without_prior_binding')
        return { kind: 'no_active_membership' };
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

async function eraseStoredAuthSessionUnlessAnotherSignInAttemptIsLive(
  attemptId: string,
): Promise<void> {
  let anotherAttemptIsLive: boolean;
  try {
    const persisted = await readAuthContext(localDatabase);
    const attempt = persisted.kind === 'valid' ? persisted.context.signInAttempt : null;
    anotherAttemptIsLive =
      attempt !== null &&
      Date.parse(attempt.expiresAt) > Date.now() &&
      (attempt.attemptId !== attemptId || attempt.ownerRuntimeId !== getRuntimeId());
  } catch {
    // If durable ownership cannot be read, preserve shared auth-js storage. The
    // logout intent remains the authority gate and startup will fail closed.
    return;
  }
  if (anotherAttemptIsLive) return;
  try {
    localStorage.removeItem('avyl-remote-shop-auth-v1');
  } catch {
    // Auth state remains durably fenced even when storage cleanup is unavailable.
  }
}

export function AccessProvider({ children }: { readonly children: ReactNode }) {
  const [clientState, setClientState] = useState<SupabaseClientState | null>(null);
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
  const [identityRevalidationPending, setIdentityRevalidationPending] = useState(false);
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

  // Durable logout recovery runs before Supabase Auth is constructed, so auth-js
  // cannot restore or refresh a session while a logout intent is outstanding.
  useLayoutEffect(() => {
    const root = document.getElementById('root');
    if (identityRevalidationPending) {
      document.documentElement.dataset.identityRevalidation = 'pending';
      root?.setAttribute('aria-busy', 'true');
      root?.setAttribute('aria-hidden', 'true');
    } else {
      delete document.documentElement.dataset.identityRevalidation;
      root?.removeAttribute('aria-busy');
      root?.removeAttribute('aria-hidden');
    }
    return () => {
      delete document.documentElement.dataset.identityRevalidation;
      root?.removeAttribute('aria-busy');
      root?.removeAttribute('aria-hidden');
    };
  }, [identityRevalidationPending]);

  useEffect(() => {
    let active = true;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const bootstrap = async () => {
      try {
        await openLocalDatabase();
        const auth = await readAuthContext(localDatabase);
        if (auth.kind === 'valid' && auth.context.logoutIntent !== 'none') {
          const liveAttempt =
            auth.context.signInAttempt !== null &&
            Date.parse(auth.context.signInAttempt.expiresAt) > Date.now();
          if (liveAttempt) {
            if (active) retry = setTimeout(() => void bootstrap(), 1_000);
            return;
          }
          try {
            localStorage.removeItem('avyl-remote-shop-auth-v1');
          } catch {
            if (active) {
              updateStartup({
                ...emptyStartup('FATAL_STARTUP_ERROR'),
                diagnostic: 'storage_unavailable',
              });
              return;
            }
          }
          await completeDurableLogout(localDatabase);
        }
        if (active) setClientState(getSupabaseClient());
      } catch (error) {
        if (!active) return;
        const storageCode = classifyLocalStorageError(error);
        updateStartup({
          ...emptyStartup('FATAL_STARTUP_ERROR'),
          diagnostic: storageCode ?? 'local_state_incompatible',
        });
      }
    };
    void bootstrap();
    return () => {
      active = false;
      if (retry !== null) clearTimeout(retry);
    };
  }, [updateStartup]);

  const runStartup = useCallback(
    (isActive: () => boolean = () => true, resumeCoordinatedPull = false): Promise<void> => {
      startupRunCount.current++;
      if (appUpdateRequiredObserved.current) return Promise.resolve();
      if (startupRetryTimer.current !== null) {
        clearTimeout(startupRetryTimer.current);
        startupRetryTimer.current = null;
      }
      if (!clientState || clientState.kind !== 'ready') {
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
          const previousAccount = startupRef.current.account;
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
            const nextAccount = result.account;
            if (
              previousAccount &&
              nextAccount &&
              (previousAccount.userId !== nextAccount.userId ||
                previousAccount.shopId !== nextAccount.shopId ||
                previousAccount.membershipId !== nextAccount.membershipId ||
                previousAccount.role !== nextAccount.role ||
                previousAccount.authGeneration !== nextAccount.authGeneration)
            ) {
              queryClient.clear();
              clearAllSaleDrafts();
              clearAllExpenseDrafts();
            }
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
    [clientState, queryClient, updateStartup],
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
    if (!clientState || clientState.kind !== 'ready') return;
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
    if (!clientState || clientState.kind !== 'ready') return;
    let alive = true;
    const { data: listener } = clientState.client.auth.onAuthStateChange((event, session) => {
      if (!alive || event === 'INITIAL_SESSION' || appUpdateRequiredObserved.current) return;
      const eventVersion = ++authEventVersion.current;
      const startupWasActive = startupFlight.current !== null;
      const priorStartup = startupRef.current;
      const priorUser = currentSession.current?.user.id;
      const nextUser = session?.user.id;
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
          if (!session) {
            const [persisted, latestSession] = await Promise.all([
              readAuthContext(localDatabase),
              clientState.client.auth.getSession(),
            ]);
            if (
              persisted.kind === 'valid' &&
              persisted.context.logoutIntent === 'none' &&
              persisted.context.status === 'authenticated' &&
              latestSession.data.session?.user.id === persisted.context.userId
            ) {
              const restored = latestSession.data.session;
              noteLiveAuthIdentity(restored.user.id);
              currentSession.current = restored;
              if (priorUser !== restored.user.id) {
                revokeRuntimeOfflineCreation();
                queryClient.clear();
                clearAllSaleDrafts();
                clearAllExpenseDrafts();
                if (!manualE2EStartup()) await runStartup(() => alive);
              } else updateStartup(priorStartup);
              return;
            }
            if (
              persisted.kind === 'valid' &&
              persisted.context.logoutIntent === 'none' &&
              persisted.context.status === 'authenticated' &&
              latestSession.data.session &&
              latestSession.data.session.user.id !== persisted.context.userId
            ) {
              revokeRuntimeOfflineCreation();
              currentSession.current = null;
              queryClient.clear();
              clearAllSaleDrafts();
              clearAllExpenseDrafts();
              try {
                localStorage.removeItem('avyl-remote-shop-auth-v1');
              } catch {
                // The durable actor marker still prevents mismatched-session adoption.
              }
              updateStartup(emptyStartup('ACCOUNT_CHANGED'));
              return;
            }
            const expectedIdentity =
              persisted.kind === 'valid' &&
              persisted.context.status === 'authenticated' &&
              persisted.context.userId
                ? {
                    userId: persisted.context.userId,
                    generation: persisted.context.generation,
                  }
                : undefined;
            const logout = expectedIdentity
              ? await beginDurableLogout(localDatabase, new Date().toISOString(), expectedIdentity)
              : await beginDurableLogout(localDatabase, new Date().toISOString());
            if (!logout) return;
            revokeRuntimeOfflineCreation();
            currentSession.current = null;
            queryClient.clear();
            clearAllSaleDrafts();
            clearAllExpenseDrafts();
            await completeDurableLogout(localDatabase);
            updateStartup(emptyStartup('SIGNED_OUT'));
            return;
          }
          await setCurrentAuthContext(localDatabase, nextUser ?? null, new Date().toISOString());
          if (!alive || eventVersion !== authEventVersion.current) return;
          noteLiveAuthIdentity(nextUser ?? null);
          currentSession.current = session;
          if (identityChanged)
            updateStartup(emptyStartup(session ? 'ACCOUNT_CHANGED' : 'SIGNED_OUT'));
          if (identityChanged) {
            revokeRuntimeOfflineCreation();
            queryClient.clear();
            clearAllSaleDrafts();
            clearAllExpenseDrafts();
          }
          if (identityChanged && !manualE2EStartup()) await runStartup(() => alive);
          else if (!identityChanged && !startupWasActive && !manualE2EStartup())
            coalescer.request();
        } catch (error) {
          if (error instanceof IdentityWriteBlockedError) {
            const persisted = await readAuthContext(localDatabase).catch(() => ({
              kind: 'invalid' as const,
            }));
            const liveAttempt =
              persisted.kind === 'valid' &&
              persisted.context.logoutIntent !== 'none' &&
              persisted.context.signInAttempt !== null &&
              Date.parse(persisted.context.signInAttempt.expiresAt) > Date.now();
            const latestSession = await clientState.client.auth.getSession().catch(() => null);
            const sessionMatchesDurableIdentity =
              persisted.kind === 'valid' &&
              persisted.context.logoutIntent === 'none' &&
              persisted.context.status === 'authenticated' &&
              latestSession?.data.session?.user.id === persisted.context.userId;
            revokeRuntimeOfflineCreation();
            currentSession.current = null;
            queryClient.clear();
            clearAllSaleDrafts();
            clearAllExpenseDrafts();
            if (!liveAttempt && !sessionMatchesDurableIdentity && latestSession?.data.session) {
              try {
                localStorage.removeItem('avyl-remote-shop-auth-v1');
              } catch {
                // The durable marker still prevents this passive event from authorizing a user.
              }
            }
            updateStartup(emptyStartup('ACCOUNT_CHANGED'));
            return;
          }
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

  useEffect(() => {
    const account = startup.account;
    if (
      !account ||
      account.role !== 'worker' ||
      (startup.state !== 'ONLINE_READY' && startup.state !== 'OFFLINE_READY')
    )
      return;
    const persistClock = () => {
      if (document.visibilityState !== 'visible') return;
      void observeDeviceClock(localDatabase, account.deviceId, Date.now()).catch(() => undefined);
    };
    const heartbeat = setInterval(persistClock, 5 * 60_000);
    window.addEventListener('focus', persistClock);
    window.addEventListener('pagehide', persistClock);
    document.addEventListener('visibilitychange', persistClock);
    return () => {
      clearInterval(heartbeat);
      window.removeEventListener('focus', persistClock);
      window.removeEventListener('pagehide', persistClock);
      document.removeEventListener('visibilitychange', persistClock);
    };
  }, [startup.account, startup.state]);

  useLayoutEffect(() => {
    let active = true;
    let checking = false;
    const revalidate = async () => {
      if (!active || checking || localSignOutPending.current) return;
      const protectedStartup = startupRef.current;
      const account = protectedStartup.account;
      if (
        !account ||
        (protectedStartup.state !== 'ONLINE_READY' && protectedStartup.state !== 'OFFLINE_READY')
      )
        return;
      checking = true;
      // Remove the prior tree before awaiting IndexedDB. This prevents already-rendered
      // Owner/Worker private values from remaining visible during a slow revalidation.
      setIdentityRevalidationPending(true);
      try {
        const [auth, rawBinding] = await Promise.all([
          readAuthContext(localDatabase),
          localDatabase.accountBindings.get('current'),
        ]);
        const binding = accountBindingSchema.safeParse(rawBinding);
        const matches =
          auth.kind === 'valid' &&
          auth.context.logoutIntent === 'none' &&
          auth.context.status === 'authenticated' &&
          auth.context.userId === account.userId &&
          auth.context.generation === account.authGeneration &&
          binding.success &&
          binding.data.status === 'active' &&
          binding.data.userId === account.userId &&
          binding.data.shopId === account.shopId &&
          binding.data.membershipId === account.membershipId &&
          binding.data.role === account.role &&
          currentSession.current?.user.id === account.userId;
        if (matches) {
          if (active) setIdentityRevalidationPending(false);
        } else if (active) {
          revokeRuntimeOfflineCreation();
          queryClient.clear();
          clearAllSaleDrafts();
          clearAllExpenseDrafts();
          updateStartup(emptyStartup('ACCOUNT_CHANGED'));
          setIdentityRevalidationPending(false);
          void runStartup();
        }
      } catch {
        if (active) {
          updateStartup({
            ...emptyStartup('FATAL_STARTUP_ERROR'),
            diagnostic: 'storage_unavailable',
          });
          setIdentityRevalidationPending(false);
        }
      } finally {
        checking = false;
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void revalidate();
    };
    const backstop = setInterval(() => {
      if (document.visibilityState === 'visible') void revalidate();
    }, 15_000);
    void revalidate();
    window.addEventListener('focus', onVisible);
    window.addEventListener('pageshow', onVisible);
    window.addEventListener('avyl:sensitive-reveal', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      clearInterval(backstop);
      window.removeEventListener('focus', onVisible);
      window.removeEventListener('pageshow', onVisible);
      window.removeEventListener('avyl:sensitive-reveal', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [queryClient, runStartup, startup.account?.authGeneration, startup.state, updateStartup]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      if (!clientState || clientState.kind !== 'ready') return 'configuration' as const;
      let activeSignInAttemptId: string | null = null;
      try {
        await openLocalDatabase();
        const existing = await readAuthContext(localDatabase);
        if (existing.kind !== 'valid') return 'auth_error' as const;
        const attemptId = crypto.randomUUID();
        activeSignInAttemptId = attemptId;
        const now = new Date().toISOString();
        if (existing.context.logoutIntent === 'none') await beginDurableLogout(localDatabase, now);
        await beginExplicitSignIn(localDatabase, attemptId, now);
        revokeRuntimeOfflineCreation();
        const { data, error } = await clientState.client.auth.signInWithPassword({
          email,
          password,
        });
        if (!error && data.session) {
          const marker = await completeExplicitSignIn(
            localDatabase,
            attemptId,
            data.session.user.id,
            new Date().toISOString(),
          );
          if (!marker) return 'auth_error' as const;
          noteLiveAuthIdentity(data.session.user.id);
          currentSession.current = data.session;
          void runStartup();
          return 'ok' as const;
        }
        await completeDurableLogout(localDatabase, attemptId);
        await eraseStoredAuthSessionUnlessAnotherSignInAttemptIsLive(attemptId);
        return classifySignInError(error, navigator.onLine);
      } catch (error) {
        if (activeSignInAttemptId) {
          await completeDurableLogout(localDatabase, activeSignInAttemptId);
          await eraseStoredAuthSessionUnlessAnotherSignInAttemptIsLive(activeSignInAttemptId);
        }
        return classifySignInError(error, navigator.onLine);
      }
    },
    [clientState, runStartup],
  );

  const inspectSignOutWork = useCallback(async (): Promise<SignOutWorkInspection> => {
    try {
      await openLocalDatabase();
      return await inspectCurrentActorSignOutWork(localDatabase);
    } catch {
      return {
        status: 'LOCAL_RECOVERY_OR_ATTENTION',
        inspectionAvailable: false,
        unresolvedCount: null,
        pendingSyncCount: null,
        recoveryOrAttentionCount: null,
      };
    }
  }, []);

  const discardUnsentStockEntries = useCallback(async (): Promise<number> => {
    await openLocalDatabase();
    const auth = await readAuthContext(localDatabase);
    if (auth.kind !== 'valid' || auth.context.status !== 'authenticated' || !auth.context.userId)
      return 0;
    return discardActorPreparedInventoryAttempts(localDatabase, auth.context.userId);
  }, []);

  const signOut = useCallback(async () => {
    if (!clientState || clientState.kind !== 'ready') return;
    const expectedAccount = startupRef.current.account;
    noteLiveAuthIdentity(null);
    localSignOutPending.current = true;
    runId.current++;
    rerunRequested.current = false;
    try {
      await openLocalDatabase();
      const logout =
        expectedAccount?.authGeneration !== undefined
          ? await beginDurableLogout(localDatabase, new Date().toISOString(), {
              userId: expectedAccount.userId,
              generation: expectedAccount.authGeneration,
            })
          : await beginDurableLogout(localDatabase, new Date().toISOString());
      if (!logout) {
        noteLiveAuthIdentity(startupRef.current.account?.userId ?? null);
        updateStartup(emptyStartup('ACCOUNT_CHANGED'));
        void runStartup();
        return;
      }
      revokeRuntimeOfflineCreation();
      currentSession.current = null;
      updateStartup(emptyStartup('SIGNED_OUT'));
      queryClient.clear();
      clearAllSaleDrafts();
      clearAllExpenseDrafts();
      // An unfinished registration (email and name in this tab) never outlives a sign-out.
      clearRegistration();
      try {
        localStorage.removeItem('avyl-remote-shop-auth-v1');
      } catch {
        // The durable logout intent keeps future startup signed out.
      }
      try {
        await clientState.client.auth.signOut({ scope: 'local' });
      } catch {
        // Remote revocation is best-effort; local identity is already durably invalidated.
      }
      await completeDurableLogout(localDatabase);
      setSignOutError(null);
    } catch {
      setSignOutError('Could not sign out. Check your connection and try again.');
    } finally {
      localSignOutPending.current = false;
    }
  }, [clientState, queryClient, runStartup, updateStartup]);

  const retry = useCallback(() => void runStartup(), [runStartup]);
  const applyConfirmedShopName = useCallback(
    (shopId: string, shopName: string) =>
      updateStartup((current) =>
        current.account?.shopId === shopId && current.account.shopName !== shopName
          ? { ...current, account: { ...current.account, shopName } }
          : current,
      ),
    [updateStartup],
  );
  const access = useMemo(
    () =>
      accessFromStartup(
        startup,
        clientState?.kind === 'configuration_error' ? clientState.message : undefined,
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
      inspectSignOutWork,
      discardUnsentStockEntries,
      signOutError,
      retry,
      applyConfirmedShopName,
    }),
    [
      access,
      applyConfirmedShopName,
      retry,
      signOut,
      inspectSignOutWork,
      discardUnsentStockEntries,
      signOutError,
      signIn,
      startup,
    ],
  );

  useEffect(() => {
    if (import.meta.env.VITE_AVYL_E2E !== 'true' || !clientState) return;
    let disposed = false;
    void import('../e2e/avyl-test-bridge').then(({ createAvylTestBridge }) => {
      if (disposed) return;
      const e2eWindow = window as Window & { __avylE2E?: unknown };
      e2eWindow.__avylE2E = createAvylTestBridge({
        clientState,
        startup: () => startupRef.current,
        installReady: (account, session) => {
          noteLiveAuthIdentity(account.userId);
          currentSession.current = session;
          const ready = {
            state: 'ONLINE_READY' as const,
            capabilities: startupCapabilities('ONLINE_READY', account.role),
            account,
          };
          updateStartup(ready);
        },
        installOfflineReady: () => {
          const account = startupRef.current.account;
          if (!account || account.role !== 'worker') return;
          updateStartup({
            state: 'OFFLINE_READY',
            capabilities: startupCapabilities('OFFLINE_READY', 'worker'),
            account,
          });
        },
        installAuthExpired: () =>
          updateStartup({
            state: 'AUTH_EXPIRED',
            capabilities: startupCapabilities('AUTH_EXPIRED', null),
            account: null,
          }),
        signOut,
        runStartup: () => runStartup(),
        runRuntimeRefresh,
        runtimeRefreshCount: () => runtimeRefreshCount.current,
        startupRunCount: () => startupRunCount.current,
        appUpdateRequiredObserved: () => appUpdateRequiredObserved.current,
        seedSensitiveQueryForTest: () =>
          queryClient.setQueryData(['e2e-owner-private-sensitive'], 'OWNER_PRIVATE_SENTINEL'),
        readSensitiveQueryForTest: () =>
          queryClient.getQueryData(['e2e-owner-private-sensitive']) ?? null,
      });
    });
    return () => {
      disposed = true;
      delete (window as Window & { __avylE2E?: unknown }).__avylE2E;
    };
  }, [clientState, queryClient, runRuntimeRefresh, runStartup, signOut, updateStartup]);

  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
}
