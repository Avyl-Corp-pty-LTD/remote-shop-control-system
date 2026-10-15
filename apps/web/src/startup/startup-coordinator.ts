import {
  canonicalizeUuid,
  isOfflineLeaseValid,
  startupCapabilities,
  transitionStartupState,
} from '@avyl/sync';
import type { StartupCapabilities, StartupRole, StartupState } from '@avyl/sync';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import { resolveCurrentSession } from '../auth/auth-session-adapter';
import { localDatabase, openLocalDatabase, type ShopLocalDatabase } from '../data/local/database';
import { accountBindingSchema, type AccountBinding } from '../data/local/account-binding';
import {
  authContextSchema,
  compareAndSetCurrentAuthContext,
  noteLiveAuthIdentity,
  purgeSensitiveShopProjection,
  readAuthContext,
  setAuthOperationalState,
} from '../data/local/auth-context';
import { deviceClockSchema, observeDeviceClock, readDeviceClock } from '../data/local/device-clock';
import {
  grantRuntimeOfflineCreation,
  runtimeOfflineCreationGrantMatches,
} from '../data/local/runtime-authority';
import {
  effectiveRuntimeOfflineAuthorityTime,
  rebaseRuntimeClock,
} from '../data/local/runtime-clock';
import {
  checkLocalIntegrity,
  ensureStableDeviceIdentity,
  LocalStateIncompatibleError,
} from '../data/local/local-integrity';
import {
  loadWorkerSnapshot,
  pullLeaseRemainingMs,
  refreshAndRebase,
  RefreshRebaseError,
} from '../offline/projection-coordinator';
import {
  createSupabaseWorkerPullSource,
  parseWorkerPullSnapshotByVersion,
} from '../data/remote/sync-pull';
import { createSupabaseOperationTransport } from '../data/remote/operation-transport';
import { verifyCurrentMembership } from '../data/remote/membership-access';
import { historicalMembershipRecord } from '../data/local/historical-memberships';
import type { VerifiedMembership } from '../data/remote/membership-access';
import { registerDeviceActor } from '../data/remote/device-actor-registration';
import { authorizeRevokedLocalRecovery } from '../data/remote/revoked-local-recovery';
import {
  revokedActorDrain,
  syncUntilBlocked,
  type SyncPassResult,
} from '../offline/sync-coordinator';
import {
  classifyOwnerRevokedHead,
  getDeviceLaneRows,
  recoverExpiredLeases,
} from '../data/local/outbox-repository';
import type { Database } from '../data/remote/database.types';
import { createCoordinationChannel, getBrowserCapabilities } from '../offline/browser-coordination';
import {
  AppUpdateRequiredError,
  classifyLocalStorageError,
  LocalStateIncompatibleStorageError,
} from '../data/local/storage-errors';

export interface SafeAccountContext {
  readonly userId: string;
  readonly shopId: string;
  readonly membershipId: string;
  readonly role: 'owner' | 'worker';
  readonly deviceId: string;
  readonly shopName: string;
  readonly verifiedAt: string;
  readonly authGeneration: number;
}

export interface StartupResult {
  readonly state: StartupState;
  readonly capabilities: StartupCapabilities;
  readonly account: SafeAccountContext | null;
  readonly session: Session | null;
  readonly syncResult?: SyncPassResult;
  readonly pullResult?: 'completed' | 'retryable_failure' | 'coordinated_elsewhere';
  readonly diagnostic?: string;
  /** Internal one-shot retry delay while a first authoritative pull is coordinated. */
  readonly retryAfterMs?: number;
}

export interface StartupCoordinatorOptions {
  readonly client: SupabaseClient<Database>;
  readonly db?: ShopLocalDatabase;
  readonly now?: () => number;
  /** Same-provider run generation. A changed generation supersedes this pass. */
  readonly isCurrentRun?: () => boolean;
  /** Reuse a snapshot after a prior coordinated wait before issuing another remote pull. */
  readonly resumeCoordinatedPull?: boolean;
}

function makeResult(
  state: StartupState,
  role: StartupRole,
  session: Session | null,
  account: SafeAccountContext | null,
  extra: Pick<StartupResult, 'syncResult' | 'pullResult' | 'diagnostic' | 'retryAfterMs'> = {},
): StartupResult {
  return { state, capabilities: startupCapabilities(state, role), account, session, ...extra };
}

const COORDINATED_STARTUP_MAX_WAIT_MS = 8_000;
const COORDINATED_STARTUP_POLL_MS = 750;

/** Observe the shared snapshot briefly; BroadcastChannel only wakes durable reads sooner. */
async function waitForCoordinatedSnapshot(
  db: ShopLocalDatabase,
  shopId: string,
  options: StartupCoordinatorOptions,
): Promise<boolean> {
  const startedAt = Date.now();
  let wakeWaiter: (() => void) | null = null;
  const channel = createCoordinationChannel((message) => {
    if (
      (message.event === 'PROJECTION_CHANGED' || message.event === 'SYNC_COMPLETED') &&
      message.shopId === shopId
    )
      wakeWaiter?.();
  });
  try {
    while (Date.now() - startedAt < COORDINATED_STARTUP_MAX_WAIT_MS) {
      if (!stillCurrent(options)) return false;
      let snapshot;
      try {
        snapshot = await loadWorkerSnapshot(db, shopId);
      } catch {
        throw new RefreshRebaseError('invalid_local_projection_state');
      }
      if (snapshot) return true;
      const remaining = COORDINATED_STARTUP_MAX_WAIT_MS - (Date.now() - startedAt);
      await new Promise<void>((resolve) => {
        const timer: { id?: ReturnType<typeof setTimeout> } = {};
        const wake = () => {
          if (timer.id !== undefined) clearTimeout(timer.id);
          if (wakeWaiter === wake) wakeWaiter = null;
          resolve();
        };
        wakeWaiter = wake;
        timer.id = setTimeout(
          () => {
            if (wakeWaiter === wake) wakeWaiter = null;
            resolve();
          },
          Math.min(COORDINATED_STARTUP_POLL_MS, remaining),
        );
      });
    }
    return false;
  } finally {
    wakeWaiter = null;
    channel.close();
  }
}

function safeAccount(
  userId: string,
  membership: VerifiedMembership,
  deviceId: string,
  verifiedAt: string,
  authGeneration: number,
): SafeAccountContext {
  return {
    userId,
    shopId: membership.shopId,
    membershipId: membership.id,
    role: membership.role,
    deviceId,
    shopName: membership.shopName,
    verifiedAt,
    authGeneration,
  };
}

function offlineAccount(binding: AccountBinding, authGeneration: number): SafeAccountContext {
  return {
    userId: binding.userId,
    shopId: binding.shopId,
    membershipId: binding.membershipId,
    role: binding.role,
    deviceId: binding.deviceId,
    shopName: 'Shop',
    verifiedAt: binding.verifiedAt!,
    authGeneration,
  };
}

function retryablePull(error: unknown): boolean {
  if (error instanceof RefreshRebaseError)
    return (
      error.code === 'remote_read_failed' ||
      error.code === 'request_timeout' ||
      error.code === 'authorization_denied' ||
      error.code === 'auth_unavailable'
    );
  return (
    error instanceof TypeError ||
    (error instanceof Error && /network|fetch|timeout/i.test(error.message))
  );
}

function stillCurrent(options: StartupCoordinatorOptions): boolean {
  return options.isCurrentRun?.() ?? true;
}

async function offlineEvaluation(
  db: ShopLocalDatabase,
  userId: string,
  now: number,
): Promise<{ readonly account: SafeAccountContext; readonly role: 'owner' | 'worker' } | null> {
  const authRead = await readAuthContext(db);
  if (
    authRead.kind !== 'valid' ||
    authRead.context.status !== 'authenticated' ||
    authRead.context.userId !== userId
  )
    return null;
  const bindingResult = await (async () => {
    const raw: unknown = await db.accountBindings.get('current');
    if (raw === undefined) return { kind: 'missing' as const };
    const parsed = accountBindingSchema.safeParse(raw);
    return parsed.success
      ? { kind: 'valid' as const, binding: parsed.data }
      : { kind: 'invalid' as const };
  })();
  if (bindingResult.kind !== 'valid') return null;
  const binding = bindingResult.binding;
  if (
    binding.status !== 'active' ||
    binding.enrollment !== 'enrolled' ||
    binding.userId !== userId ||
    binding.verifiedAt === null
  )
    return null;
  const identity = await db.syncMetadata.get(`device_identity:${binding.shopId}`);
  if (identity?.value !== binding.deviceId) return null;
  const deviceState = await db.deviceStates.get(`${binding.shopId}:${binding.deviceId}`);
  if (!deviceState || deviceState.deviceId !== binding.deviceId) return null;
  const clockResult = await readDeviceClock(db, binding.deviceId);
  if (clockResult.kind !== 'valid') return null;
  const authorityNow = effectiveRuntimeOfflineAuthorityTime(clockResult.clock, now);
  if (
    authorityNow === null ||
    !isOfflineLeaseValid(binding.verifiedAt, authorityNow) ||
    !runtimeOfflineCreationGrantMatches({
      userId,
      membershipId: binding.membershipId,
      shopId: binding.shopId,
      deviceId: binding.deviceId,
      role: binding.role,
      generation: authRead.context.generation,
      verifiedAt: binding.verifiedAt,
    })
  )
    return null;
  await observeDeviceClock(db, binding.deviceId, now);
  let snapshot;
  try {
    snapshot = await loadWorkerSnapshot(db, binding.shopId);
    if (!snapshot || snapshot.shopId !== binding.shopId) return null;
    parseWorkerPullSnapshotByVersion(snapshot);
  } catch {
    return null;
  }
  return { account: offlineAccount(binding, authRead.context.generation), role: binding.role };
}

async function currentIdentityConfirmed(
  options: StartupCoordinatorOptions,
  db: ShopLocalDatabase,
  userId: string,
  generation: number,
): Promise<boolean> {
  if (!stillCurrent(options)) return false;
  const marker = await readAuthContext(db);
  if (
    marker.kind !== 'valid' ||
    marker.context.status !== 'authenticated' ||
    marker.context.logoutIntent !== 'none' ||
    marker.context.userId !== userId ||
    marker.context.generation !== generation
  )
    return false;
  const session = await resolveCurrentSession(options.client);
  if (session.kind !== 'session') return false;
  try {
    return canonicalizeUuid(session.session.user.id, 'session.user.id') === userId;
  } catch {
    return false;
  }
}

/** Local-only fence used after an operation attempt is claimed. It never calls auth-js. */
async function persistedIdentityConfirmed(
  options: StartupCoordinatorOptions,
  db: ShopLocalDatabase,
  userId: string,
  generation: number,
): Promise<boolean> {
  if (!stillCurrent(options)) return false;
  const marker = await readAuthContext(db);
  return (
    marker.kind === 'valid' &&
    marker.context.status === 'authenticated' &&
    marker.context.logoutIntent === 'none' &&
    marker.context.userId === userId &&
    marker.context.generation === generation &&
    marker.context.operationalState === 'ready'
  );
}

/** Persisted-only fence for preservation replay after confirmed revocation. */
async function persistedRevokedIdentityConfirmed(
  options: StartupCoordinatorOptions,
  db: ShopLocalDatabase,
  userId: string,
  generation: number,
): Promise<boolean> {
  if (!stillCurrent(options)) return false;
  const marker = await readAuthContext(db);
  return (
    marker.kind === 'valid' &&
    marker.context.status === 'authenticated' &&
    marker.context.userId === userId &&
    marker.context.generation === generation
  );
}

async function markRevokedIfCurrent(
  db: ShopLocalDatabase,
  userId: string,
  generation: number,
  statusAt: string,
): Promise<number | null> {
  return db.transaction(
    'rw',
    [
      db.authContexts,
      db.accountBindings,
      db.snapshots,
      db.referenceSnapshots,
      db.acknowledgements,
      db.stockProjectionState,
      db.cashProjectionState,
      db.customerReferences,
      db.syncMetadata,
    ],
    async () => {
      const marker = authContextSchema.safeParse(await db.authContexts.get('current'));
      if (
        !marker.success ||
        marker.data.logoutIntent !== 'none' ||
        marker.data.userId !== userId ||
        marker.data.status !== 'authenticated' ||
        marker.data.generation !== generation
      )
        return null;
      const binding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
      if (binding.success && binding.data.userId === userId) {
        await db.accountBindings.put(
          accountBindingSchema.parse({
            ...binding.data,
            status: 'revoked',
            verifiedAt: null,
            statusAt,
          }),
        );
        await purgeSensitiveShopProjection(db, binding.data.shopId);
      }
      const nextGeneration = marker.data.generation + 1;
      await db.authContexts.put({
        ...marker.data,
        generation: nextGeneration,
        operationalState: 'unready',
      });
      return nextGeneration;
    },
  );
}

async function persistVerifiedAuthority(
  db: ShopLocalDatabase,
  userId: string,
  generation: number,
  membership: VerifiedMembership,
  deviceId: string,
  verifiedAt: string,
  clockAtVerificationStart: string | null,
  historicalMembershipIds: readonly string[] = [],
): Promise<{ readonly binding: AccountBinding; readonly generation: number } | null> {
  return db.transaction(
    'rw',
    [
      db.authContexts,
      db.accountBindings,
      db.deviceClock,
      db.syncMetadata,
      db.snapshots,
      db.referenceSnapshots,
      db.acknowledgements,
      db.stockProjectionState,
      db.cashProjectionState,
      db.customerReferences,
    ],
    async () => {
      const marker = authContextSchema.safeParse(await db.authContexts.get('current'));
      if (
        !marker.success ||
        marker.data.logoutIntent !== 'none' ||
        marker.data.status !== 'authenticated' ||
        marker.data.userId !== userId ||
        marker.data.generation !== generation
      )
        return null;
      const rawClock: unknown = await db.deviceClock.get(deviceId);
      const existingClock = rawClock === undefined ? null : deviceClockSchema.parse(rawClock);
      const priorBinding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
      const concurrentClockAdvance =
        existingClock !== null && existingClock.lastObservedAt !== clockAtVerificationStart;
      const clockHighWater =
        concurrentClockAdvance && existingClock
          ? Date.parse(existingClock.lastObservedAt) > Date.parse(verifiedAt)
            ? existingClock.lastObservedAt
            : verifiedAt
          : verifiedAt;
      const clockRecord = deviceClockSchema.parse({
        id: deviceId,
        schemaVersion: 1,
        deviceId,
        lastObservedAt: clockHighWater,
      });
      const binding = accountBindingSchema.parse({
        id: 'current',
        schemaVersion: 1,
        userId,
        shopId: membership.shopId,
        membershipId: membership.id,
        role: membership.role,
        deviceId,
        enrollment: 'enrolled',
        verifiedAt,
        status: 'active',
        statusAt: verifiedAt,
      });
      // Online verification may rebase an older pre-request high-water, but it
      // cannot lower an observation that another tab wrote during the RPC.
      await db.deviceClock.put(clockRecord);
      await db.accountBindings.put(binding);
      await db.syncMetadata.put(
        historicalMembershipRecord(membership.shopId, userId, historicalMembershipIds, verifiedAt),
      );
      const sameAuthority =
        priorBinding.success &&
        priorBinding.data.status === 'active' &&
        priorBinding.data.enrollment === 'enrolled' &&
        priorBinding.data.userId === binding.userId &&
        priorBinding.data.shopId === binding.shopId &&
        priorBinding.data.membershipId === binding.membershipId &&
        priorBinding.data.role === binding.role &&
        priorBinding.data.deviceId === binding.deviceId;
      const authorityBoundaryChanged =
        priorBinding.success && priorBinding.data.userId === userId && !sameAuthority;
      const authorityGeneration = marker.data.generation + (authorityBoundaryChanged ? 1 : 0);
      if (authorityBoundaryChanged && priorBinding.success) {
        await purgeSensitiveShopProjection(db, priorBinding.data.shopId);
        if (membership.shopId !== priorBinding.data.shopId)
          await purgeSensitiveShopProjection(db, membership.shopId);
      }
      await db.authContexts.put({
        ...marker.data,
        generation: authorityGeneration,
        operationalState: sameAuthority ? marker.data.operationalState : 'unready',
      });
      return { binding, generation: authorityGeneration };
    },
  );
}

async function pullStartupProjection(
  db: ShopLocalDatabase,
  options: StartupCoordinatorOptions,
  source: ReturnType<typeof createSupabaseWorkerPullSource>,
  shopId: string,
  userId: string,
  generation: number,
  now: () => number,
): Promise<'completed' | 'coordinated_elsewhere'> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await refreshAndRebase(db, source, shopId, new Date(now()).toISOString(), {
        userId,
        generation,
      });
      return 'completed';
    } catch (error) {
      if (error instanceof RefreshRebaseError && error.code === 'coordinated_elsewhere')
        return 'coordinated_elsewhere';
      if (error instanceof RefreshRebaseError && error.code === 'stale_pull_attempt')
        return 'coordinated_elsewhere';
      // A pull 401 ends and releases that lease. The next bounded pull attempt
      // resolves auth again before acquiring a new lease.
      if (attempt === 0 && error instanceof RefreshRebaseError && error.status === 401) continue;
      const canRetry =
        attempt === 0 &&
        error instanceof RefreshRebaseError &&
        error.code === 'local_state_changed' &&
        (await currentIdentityConfirmed(options, db, userId, generation));
      if (!canRetry) throw error;
    }
  }
  throw new RefreshRebaseError('local_state_changed');
}

/** Owner-authorized LOCAL_RECOVERY only. The lane index contains no operation payload. */
async function recoverRevokedForeignHeads(
  db: ShopLocalDatabase,
  options: StartupCoordinatorOptions,
  shopId: string,
  ownerId: string,
  deviceId: string,
  generation: number,
  now: () => number,
): Promise<number> {
  const maxRows = 20;
  await recoverExpiredLeases(db, new Date(now()).toISOString());
  let recovered = 0;
  for (; recovered < maxRows; recovered++) {
    if (!(await currentIdentityConfirmed(options, db, ownerId, generation))) break;
    const rows = await getDeviceLaneRows(db, shopId, deviceId);
    const head = rows.find(
      (row) => row.deliveryState !== 'DELIVERED' && row.deliveryState !== 'LOCAL_RECOVERY',
    );
    if (!head || head.actorId === ownerId) break;
    if (!head.supported) break;
    if (
      head.deliveryState === 'LEASED' &&
      head.leaseExpiresAt !== null &&
      Date.parse(head.leaseExpiresAt) > now()
    )
      break;
    const authorization = await authorizeRevokedLocalRecovery(options.client, {
      shopId,
      deviceId,
      actorId: head.actorId,
      ...(head.actorMembershipId ? { membershipId: head.actorMembershipId } : {}),
    });
    if (
      authorization.kind !== 'authorized' ||
      !(await currentIdentityConfirmed(options, db, ownerId, generation))
    )
      break;
    const classified = await classifyOwnerRevokedHead(
      db,
      {
        shopId,
        deviceId,
        operationId: head.operationId,
        actorId: head.actorId,
        ...(head.actorMembershipId ? { actorMembershipId: head.actorMembershipId } : {}),
        localSequence: head.localSequence,
      },
      new Date(now()).toISOString(),
    );
    if (!classified) break;
  }
  return recovered;
}

function supersededResult(state: StartupState, session: Session | null): StartupResult {
  const next = state === 'MEMBERSHIP_LOADING' ? 'ACCOUNT_CHANGED' : 'NEEDS_VERIFICATION';
  return makeResult(next, null, session, null, { diagnostic: 'startup_run_superseded' });
}

/** One deterministic lifecycle verification. It performs no timer-based polling. */
export async function coordinateStartup(
  options: StartupCoordinatorOptions,
): Promise<StartupResult> {
  const db = options.db ?? localDatabase;
  const now = options.now ?? Date.now;
  const stateBox = { current: 'BOOTING' as StartupState };
  const move = (next: StartupState) => {
    stateBox.current = transitionStartupState(stateBox.current, next);
  };
  let session: Session | null = null;
  try {
    if (db === localDatabase) await openLocalDatabase();
    else await db.open();
    move('AUTH_UNKNOWN');
    await checkLocalIntegrity(db);
    if (!stillCurrent(options)) return supersededResult(stateBox.current, null);
    const startupIdentity = await readAuthContext(db);
    if (startupIdentity.kind === 'invalid') {
      move('LOCAL_STATE_INCOMPATIBLE');
      return makeResult(stateBox.current, null, null, null, { diagnostic: 'invalid_auth_context' });
    }
    const expectedIdentity =
      startupIdentity.kind === 'valid'
        ? { generation: startupIdentity.context.generation, userId: startupIdentity.context.userId }
        : { generation: 0, userId: null };
    const rawPriorBinding: unknown = await db.accountBindings.get('current');
    const priorBinding = accountBindingSchema.safeParse(rawPriorBinding);
    if (rawPriorBinding !== undefined && !priorBinding.success) {
      move('LOCAL_STATE_INCOMPATIBLE');
      return makeResult(stateBox.current, null, null, null, {
        diagnostic: 'invalid_account_binding',
      });
    }
    const browserCapabilities = getBrowserCapabilities();
    if (
      priorBinding.success &&
      priorBinding.data.role === 'worker' &&
      !browserCapabilities.workerOperationalSupported
    ) {
      move('FATAL_STARTUP_ERROR');
      return makeResult(stateBox.current, null, null, null, {
        diagnostic: browserCapabilities.reasonCode ?? 'browser_coordination_unavailable',
      });
    }

    const sessionResult = await resolveCurrentSession(options.client);
    // Once logout has durably invalidated the actor, even an auth-js session that
    // survived cleanup or races into this startup is inert. Explicit sign-in has
    // already cleared the intent in its controlled transaction before reaching
    // startup, so this branch cannot reject a legitimate new sign-in.
    if (
      startupIdentity.kind === 'valid' &&
      startupIdentity.context.status === 'signed_out' &&
      startupIdentity.context.logoutIntent !== 'none'
    ) {
      move('SIGNED_OUT');
      return makeResult(stateBox.current, null, null, null);
    }
    if (sessionResult.kind === 'signed_out') {
      const identity = await compareAndSetCurrentAuthContext(
        db,
        null,
        new Date(now()).toISOString(),
        expectedIdentity,
      );
      if (!identity || !stillCurrent(options)) return supersededResult(stateBox.current, null);
      move('SIGNED_OUT');
      return makeResult(stateBox.current, null, null, null);
    }
    if (sessionResult.kind === 'expired') {
      if (startupIdentity.kind === 'valid' && startupIdentity.context.status === 'signed_out') {
        move('SIGNED_OUT');
        return makeResult(stateBox.current, null, null, null);
      }
      const identity = await compareAndSetCurrentAuthContext(
        db,
        null,
        new Date(now()).toISOString(),
        expectedIdentity,
      );
      if (!identity || !stillCurrent(options)) return supersededResult(stateBox.current, null);
      move('AUTH_EXPIRED');
      return makeResult(stateBox.current, null, null, null, { diagnostic: 'auth_expired' });
    }
    if (sessionResult.kind === 'retryable_failure') {
      const marker = await readAuthContext(db);
      if (
        marker.kind !== 'valid' ||
        marker.context.status !== 'authenticated' ||
        !marker.context.userId ||
        marker.context.generation !== expectedIdentity.generation ||
        marker.context.userId !== expectedIdentity.userId
      ) {
        return supersededResult(stateBox.current, null);
      }
      const cached = await offlineEvaluation(db, marker.context.userId, now());
      if (cached && stillCurrent(options)) {
        const ready = await setAuthOperationalState(
          db,
          marker.context.userId,
          marker.context.generation,
          'ready',
        );
        if (ready) {
          move('OFFLINE_READY');
          return makeResult(stateBox.current, cached.role, null, cached.account, {
            pullResult: 'retryable_failure',
            diagnostic: 'auth_refresh_unavailable_using_valid_lease',
          });
        }
      }
      await setAuthOperationalState(
        db,
        marker.context.userId,
        marker.context.generation,
        'unready',
      );
      move('NEEDS_VERIFICATION');
      return makeResult(stateBox.current, null, null, null, {
        diagnostic: 'auth_restore_retryable',
      });
    }

    session = sessionResult.session;
    const userId = canonicalizeUuid(session.user.id, 'session.user.id');
    if (!stillCurrent(options)) return supersededResult(stateBox.current, session);
    noteLiveAuthIdentity(userId);
    const previousBinding = priorBinding;
    const accountChanged = previousBinding.success && previousBinding.data.userId !== userId;
    const resolvedIdentity = await resolveCurrentSession(options.client);
    if (
      resolvedIdentity.kind !== 'session' ||
      canonicalizeUuid(resolvedIdentity.session.user.id, 'session.user.id') !== userId
    )
      return supersededResult(stateBox.current, session);
    const marker = await compareAndSetCurrentAuthContext(
      db,
      userId,
      new Date(now()).toISOString(),
      expectedIdentity,
    );
    if (!marker) {
      const current = await readAuthContext(db);
      if (
        current.kind === 'valid' &&
        (current.context.generation !== expectedIdentity.generation ||
          current.context.userId !== expectedIdentity.userId)
      ) {
        move('ACCOUNT_CHANGED');
        return makeResult(stateBox.current, null, session, null, {
          diagnostic: 'startup_run_superseded',
        });
      }
      return supersededResult(stateBox.current, session);
    }
    if (!(await currentIdentityConfirmed(options, db, userId, marker.generation)))
      return supersededResult(stateBox.current, session);
    move('AUTHENTICATED');
    if (accountChanged) move('ACCOUNT_CHANGED');
    move('MEMBERSHIP_LOADING');

    const membershipResult = await verifyCurrentMembership(options.client, userId);
    if (!(await currentIdentityConfirmed(options, db, userId, marker.generation)))
      return supersededResult(stateBox.current, session);
    if (membershipResult.kind === 'ambiguous') {
      move('FATAL_STARTUP_ERROR');
      return makeResult(stateBox.current, null, session, null, {
        diagnostic: 'multiple_active_memberships',
      });
    }
    if (membershipResult.kind === 'auth_failure') {
      const cleared = await compareAndSetCurrentAuthContext(
        db,
        null,
        new Date(now()).toISOString(),
        { generation: marker.generation, userId },
      );
      if (!cleared || !(await currentIdentityConfirmed(options, db, userId, marker.generation)))
        return supersededResult(stateBox.current, session);
      move('AUTH_EXPIRED');
      return makeResult(stateBox.current, null, session, null, {
        diagnostic: 'membership_auth_failure',
      });
    }
    if (
      membershipResult.kind === 'none' &&
      (!previousBinding.success || previousBinding.data.userId !== userId)
    ) {
      move('NEEDS_VERIFICATION');
      return makeResult(stateBox.current, null, session, null, {
        diagnostic: 'zero_membership_without_prior_binding',
      });
    }
    if (membershipResult.kind === 'revoked' || membershipResult.kind === 'none') {
      const revokedAt = new Date(now()).toISOString();
      const revokedGeneration = await markRevokedIfCurrent(
        db,
        userId,
        marker.generation,
        revokedAt,
      );
      if (
        revokedGeneration === null ||
        !(await currentIdentityConfirmed(options, db, userId, revokedGeneration))
      )
        return supersededResult(stateBox.current, session);
      let syncResult: SyncPassResult | undefined;
      if (membershipResult.kind === 'revoked' && previousBinding.success) {
        const deviceShop = previousBinding.data.shopId;
        const deviceId = previousBinding.data.deviceId;
        const historicalMemberships = (
          membershipResult.memberships ?? [membershipResult.membership]
        ).filter((item) => item.shopId === deviceShop);
        if (historicalMemberships.length > 0) {
          const lane = await getDeviceLaneRows(db, deviceShop, deviceId);
          if (
            lane.some(
              (row) =>
                row.actorId === userId &&
                row.deliveryState !== 'DELIVERED' &&
                row.deliveryState !== 'LOCAL_RECOVERY',
            )
          ) {
            // The shared device identity is independent of whichever actor last
            // owned the account binding. Only A's current authenticated rows are
            // considered; each row is matched to its exact historical membership.
            syncResult = await revokedActorDrain(
              {
                db,
                transport: createSupabaseOperationTransport(options.client),
                now,
                expectedAuthGeneration: revokedGeneration,
                isCurrent: () =>
                  persistedRevokedIdentityConfirmed(options, db, userId, revokedGeneration),
                revokedActorDrain: true,
              },
              {
                shopId: deviceShop,
                actorId: userId,
                deviceId,
                membershipIds: historicalMemberships.map((item) => item.id),
              },
            );
          }
        }
      }
      move('MEMBERSHIP_REVOKED');
      return makeResult(stateBox.current, null, session, null, {
        ...(syncResult ? { syncResult } : {}),
        diagnostic:
          membershipResult.kind === 'revoked' ? 'membership_revoked' : 'no_active_membership',
      });
    }
    if (membershipResult.kind !== 'active') {
      if (accountChanged) {
        move('ACCOUNT_CHANGED');
        return makeResult(stateBox.current, null, session, null, {
          diagnostic: 'account_changed_requires_online_verification',
        });
      }
      const cached = await offlineEvaluation(db, userId, now());
      if (cached && stillCurrent(options)) {
        const ready = await setAuthOperationalState(db, userId, marker.generation, 'ready');
        if (ready) {
          move('OFFLINE_READY');
          return makeResult(stateBox.current, cached.role, session, cached.account, {
            pullResult: 'retryable_failure',
            diagnostic: 'membership_verification_unavailable_using_valid_lease',
          });
        }
      }
      move('NEEDS_VERIFICATION');
      return makeResult(stateBox.current, null, session, null, {
        diagnostic: 'membership_not_verified',
      });
    }

    const verified = membershipResult.membership;
    if (verified.role === 'worker' && !browserCapabilities.workerOperationalSupported) {
      move('FATAL_STARTUP_ERROR');
      return makeResult(stateBox.current, null, session, null, {
        diagnostic: browserCapabilities.reasonCode ?? 'browser_coordination_unavailable',
      });
    }
    if (!(await currentIdentityConfirmed(options, db, userId, marker.generation)))
      return supersededResult(stateBox.current, session);
    const verificationStartedAt = new Date(now()).toISOString();
    const deviceId = await ensureStableDeviceIdentity(
      db,
      verified.shopId,
      verificationStartedAt,
      true,
    );
    const clockAtVerificationStartRaw: unknown = await db.deviceClock.get(deviceId);
    const clockAtVerificationStart =
      clockAtVerificationStartRaw === undefined
        ? null
        : deviceClockSchema.parse(clockAtVerificationStartRaw).lastObservedAt;
    if (!(await currentIdentityConfirmed(options, db, userId, marker.generation)))
      return supersededResult(stateBox.current, session);
    // Always call the idempotent RPC during online bootstrap; its response proves the
    // current membership-scoped actor enrollment before a lease becomes usable.
    const enrollment = await registerDeviceActor(
      options.client,
      userId,
      verified.shopId,
      deviceId,
      verified.id,
    );
    if (!(await currentIdentityConfirmed(options, db, userId, marker.generation)))
      return supersededResult(stateBox.current, session);
    if (enrollment.kind !== 'enrolled') {
      move('NEEDS_VERIFICATION');
      return makeResult(stateBox.current, null, session, null, {
        diagnostic: `device_enrollment_${enrollment.kind}`,
      });
    }
    const verifiedAt = new Date(now()).toISOString();
    const persistedAuthority = await persistVerifiedAuthority(
      db,
      userId,
      marker.generation,
      verified,
      deviceId,
      verifiedAt,
      clockAtVerificationStart,
      (membershipResult.historicalMemberships ?? [])
        .filter((item) => item.shopId === verified.shopId)
        .map((item) => item.id),
    );
    if (!persistedAuthority || persistedAuthority.binding.verifiedAt === null)
      return supersededResult(stateBox.current, session);
    const binding = persistedAuthority.binding;
    const authorityVerifiedAt = binding.verifiedAt;
    if (authorityVerifiedAt === null) return supersededResult(stateBox.current, session);
    const authorityGeneration = persistedAuthority.generation;
    if (!(await currentIdentityConfirmed(options, db, userId, authorityGeneration)))
      return supersededResult(stateBox.current, session);
    grantRuntimeOfflineCreation({
      userId,
      membershipId: binding.membershipId,
      shopId: binding.shopId,
      deviceId: binding.deviceId,
      role: binding.role,
      generation: authorityGeneration,
      verifiedAt: authorityVerifiedAt,
    });
    rebaseRuntimeClock(Date.parse(authorityVerifiedAt));
    // Lifecycle observation after the server round trip advances time monotonically
    // unless the successful verification above already rebased a prior rollback.
    await observeDeviceClock(db, deviceId, now());
    const account = safeAccount(userId, verified, deviceId, verifiedAt, authorityGeneration);
    const isCurrent = () => currentIdentityConfirmed(options, db, userId, authorityGeneration);
    if (!(await isCurrent())) return supersededResult(stateBox.current, session);
    if (verified.role === 'owner') {
      await recoverRevokedForeignHeads(
        db,
        options,
        verified.shopId,
        userId,
        deviceId,
        authorityGeneration,
        now,
      );
      if (!(await isCurrent())) return supersededResult(stateBox.current, session);
    }
    const transport = createSupabaseOperationTransport(options.client);
    const syncResult = await syncUntilBlocked(
      {
        db,
        transport,
        now,
        isCurrent: () => persistedIdentityConfirmed(options, db, userId, authorityGeneration),
        expectedAuthGeneration: authorityGeneration,
      },
      { shopId: verified.shopId, actorId: userId, deviceId, membershipId: binding.membershipId },
    );
    if (!(await isCurrent())) return supersededResult(stateBox.current, session);
    if (syncResult.blockReason === 'auth_reverification_required') {
      const reverified = await resolveCurrentSession(options.client);
      if (
        reverified.kind !== 'session' ||
        canonicalizeUuid(reverified.session.user.id, 'session.user.id') !== userId
      ) {
        move('NEEDS_VERIFICATION');
        return makeResult(stateBox.current, null, session, null, {
          syncResult,
          pullResult: 'retryable_failure',
          diagnostic: 'auth_reverification_required',
        });
      }
      session = reverified.session;
    }
    let pullResult: StartupResult['pullResult'];
    try {
      const existingCoordinatedSnapshot = options.resumeCoordinatedPull
        ? await loadWorkerSnapshot(db, verified.shopId)
        : null;
      const pullOutcome = existingCoordinatedSnapshot
        ? 'coordinated_elsewhere'
        : await pullStartupProjection(
            db,
            options,
            createSupabaseWorkerPullSource(options.client),
            verified.shopId,
            userId,
            authorityGeneration,
            now,
          );
      pullResult = pullOutcome;
      if (pullOutcome !== 'completed') {
        const durableSnapshot = await loadWorkerSnapshot(db, verified.shopId);
        if (!durableSnapshot) {
          if (pullOutcome === 'coordinated_elsewhere') {
            const observed = await waitForCoordinatedSnapshot(db, verified.shopId, options);
            if (!stillCurrent(options)) return supersededResult(stateBox.current, session);
            if (observed) {
              // Another tab committed the authoritative snapshot. Keep the result
              // honest while completing startup from the shared durable state.
              pullResult = 'coordinated_elsewhere';
            } else {
              const leaseRemaining = await pullLeaseRemainingMs(db, verified.shopId, now);
              return makeResult(stateBox.current, verified.role, session, account, {
                syncResult,
                pullResult: 'coordinated_elsewhere',
                diagnostic: 'pull_coordinating',
                retryAfterMs: Math.max(500, leaseRemaining + 100),
              });
            }
          }
        }
      }
    } catch (error) {
      if (!(await isCurrent())) return supersededResult(stateBox.current, session);
      if (error instanceof RefreshRebaseError && error.code === 'invalid_local_projection_state') {
        move('LOCAL_STATE_INCOMPATIBLE');
        return makeResult(stateBox.current, null, session, null, {
          syncResult,
          diagnostic: error.code,
        });
      }
      if (retryablePull(error)) {
        move('NEEDS_VERIFICATION');
        return makeResult(stateBox.current, null, session, null, {
          syncResult,
          pullResult: 'retryable_failure',
          diagnostic: error instanceof RefreshRebaseError ? error.code : 'pull_failed',
        });
      }
      move('NEEDS_VERIFICATION');
      return makeResult(stateBox.current, null, session, null, {
        syncResult,
        diagnostic: error instanceof RefreshRebaseError ? error.code : 'pull_failed',
      });
    }
    await checkLocalIntegrity(db);
    if (!(await isCurrent())) return supersededResult(stateBox.current, session);
    const ready = await setAuthOperationalState(db, userId, authorityGeneration, 'ready');
    if (!ready || !(await isCurrent())) return supersededResult(stateBox.current, session);
    move('ONLINE_READY');
    return makeResult(stateBox.current, verified.role, session, account, {
      syncResult,
      pullResult,
    });
  } catch (error) {
    if (error instanceof RefreshRebaseError && error.code === 'invalid_local_projection_state') {
      move('LOCAL_STATE_INCOMPATIBLE');
      return makeResult(stateBox.current, null, session, null, { diagnostic: error.code });
    }
    if (
      error instanceof LocalStateIncompatibleError ||
      error instanceof AppUpdateRequiredError ||
      error instanceof LocalStateIncompatibleStorageError
    ) {
      const auth = await readAuthContext(db).catch(() => ({ kind: 'missing' as const }));
      if (auth.kind === 'valid' && auth.context.status === 'authenticated')
        await setAuthOperationalState(
          db,
          auth.context.userId!,
          auth.context.generation,
          'unready',
        ).catch(() => false);
    }
    const storageCode = classifyLocalStorageError(error);
    const localStateIncompatible =
      error instanceof LocalStateIncompatibleError ||
      error instanceof LocalStateIncompatibleStorageError ||
      storageCode === 'local_state_incompatible';
    const appUpdateRequired =
      error instanceof AppUpdateRequiredError ||
      storageCode === 'app_update_required' ||
      db.outdated;
    const storageUnavailable = storageCode === 'storage_unavailable';
    if (
      stateBox.current === 'AUTHENTICATED' ||
      stateBox.current === 'ACCOUNT_CHANGED' ||
      stateBox.current === 'MEMBERSHIP_LOADING'
    ) {
      if (localStateIncompatible || appUpdateRequired) move('LOCAL_STATE_INCOMPATIBLE');
      else move('FATAL_STARTUP_ERROR');
    } else if (stateBox.current === 'AUTH_UNKNOWN') {
      move(
        localStateIncompatible || appUpdateRequired
          ? 'LOCAL_STATE_INCOMPATIBLE'
          : 'FATAL_STARTUP_ERROR',
      );
    } else if (stateBox.current === 'BOOTING') {
      move('FATAL_STARTUP_ERROR');
    }
    return makeResult(stateBox.current, null, session, null, {
      diagnostic: appUpdateRequired
        ? 'app_update_required'
        : storageUnavailable
          ? 'storage_unavailable'
          : localStateIncompatible
            ? 'local_state_incompatible'
            : 'startup_failure',
    });
  }
}
