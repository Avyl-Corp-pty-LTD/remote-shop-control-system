import { startupCapabilities } from '@avyl/sync';
import type { OutboxRecord } from '@avyl/sync';
import { isOfflineEligibleOperation } from '@avyl/sync-contracts';
import type { Session } from '@supabase/supabase-js';
import { localDatabase, openLocalDatabase } from '../data/local/database';
import {
  beginDurableLogout,
  beginExplicitSignIn,
  completeDurableLogout,
  completeExplicitSignIn,
  noteLiveAuthIdentity,
  readAuthContext,
  setAuthOperationalState,
  setCurrentAuthContext,
} from '../data/local/auth-context';
import { accountBindingSchema } from '../data/local/account-binding';
import {
  claimDeviceLaneHead,
  enqueueOperation,
  getDeviceLaneRows,
  getSnapshot,
} from '../data/local/outbox-repository';
import type { OfflineEnqueueAuthorization } from '../data/local/outbox-repository';
import {
  getInventoryAttempt,
  InventoryAttemptRefusedError,
  markInventoryAttemptSubmitted,
  prepareInventoryAttempt,
} from '../data/local/inventory-attempts';
import { workerPullSnapshotV2Schema } from '../data/remote/sync-pull';
import { refreshAndRebase, loadWorkerSnapshot } from '../offline/projection-coordinator';
import { getBrowserCapabilities, getRuntimeId } from '../offline/browser-coordination';
import {
  grantRuntimeOfflineCreation,
  runtimeOfflineCreationGrantMatches,
} from '../data/local/runtime-authority';
import { rebaseRuntimeClock } from '../data/local/runtime-clock';
import { syncUntilBlocked } from '../offline/sync-coordinator';
import type { OperationTransport } from '../data/remote/operation-transport';
import type { SafeAccountContext, StartupResult } from '../startup/startup-coordinator';
import type { SupabaseClientState } from '../data/remote/client';
import { inspectCurrentActorSignOutWork } from '../data/local/sign-out-inspection';
import { readOwnWorkerSavedItems, readWorkerHomeData } from '../routes/worker/worker-home-data';

export interface E2EAuthority {
  readonly role: 'owner' | 'worker';
  readonly userId: string;
  readonly shopId: string;
  readonly membershipId: string;
  readonly deviceId: string;
  readonly sessionId: string;
  readonly productId: string;
  readonly authGeneration: number;
}

interface BridgeCallbacks {
  readonly clientState: SupabaseClientState;
  readonly startup: () => Pick<
    StartupResult,
    'state' | 'capabilities' | 'account' | 'diagnostic' | 'pullResult'
  >;
  readonly installReady: (account: SafeAccountContext, session: Session) => void;
  readonly installOfflineReady: () => void;
  readonly installAuthExpired: () => void;
  readonly signOut: () => Promise<void>;
  readonly runStartup: () => Promise<void>;
  readonly runRuntimeRefresh: () => Promise<void>;
  readonly runtimeRefreshCount: () => number;
  readonly startupRunCount: () => number;
  readonly appUpdateRequiredObserved: () => boolean;
  readonly seedSensitiveQueryForTest: () => void;
  readonly readSensitiveQueryForTest: () => unknown;
}

const isoNow = () => new Date().toISOString();

function makeTestToken(userId: string): { access_token: string; refresh_token: string } {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) =>
    btoa(JSON.stringify(value)).replace(/=/gu, '').replace(/\+/gu, '-').replace(/\//gu, '_');
  const access_token = `${encode({ alg: 'none', typ: 'JWT' })}.${encode({
    sub: userId,
    aud: 'authenticated',
    role: 'authenticated',
    iat: now,
    exp: now + 3_600,
  })}.e2e`;
  return { access_token, refresh_token: `e2e-${crypto.randomUUID()}` };
}

function makeSnapshot(authority: E2EAuthority) {
  const fetchedAt = isoNow();
  // Version 2 projection: the physical product is initialized, so offline physical sales are admitted.
  return workerPullSnapshotV2Schema.parse({
    shopId: authority.shopId,
    contractVersion: 2,
    fetchedAt,
    catalogue: [],
    projectionProductReferences: [{ productId: authority.productId, productKind: 'physical' }],
    sessions: [
      {
        id: authority.sessionId,
        state: 'active',
        businessDate: fetchedAt.slice(0, 10),
        openedAt: fetchedAt,
      },
    ],
    inventory: {
      items: [{ productId: authority.productId, quantityThousandths: '1000' }],
      movementOperationIds: [],
      initialization: [
        {
          productId: authority.productId,
          isInitialized: true,
          isActive: true,
          isSellable: true,
          expectedQuantityThousandths: '1000',
          lowStockThresholdThousandths: null,
          thresholdVersion: null,
          inTransitThousandths: '0',
          state: 'in_stock',
        },
      ],
    },
    cash: { sessionId: authority.sessionId, expectedCents: '0', movementOperationIds: [] },
  });
}

async function seedAuthority(
  includeSnapshot = true,
  role: 'owner' | 'worker' = 'worker',
  identity?: Partial<
    Pick<
      E2EAuthority,
      'userId' | 'shopId' | 'membershipId' | 'deviceId' | 'sessionId' | 'productId'
    >
  >,
): Promise<E2EAuthority> {
  await openLocalDatabase();
  const now = isoNow();
  const userId = identity?.userId ?? crypto.randomUUID();
  const shopId = identity?.shopId ?? crypto.randomUUID();
  const membershipId = identity?.membershipId ?? crypto.randomUUID();
  const deviceId = identity?.deviceId ?? crypto.randomUUID();
  const sessionId = identity?.sessionId ?? crypto.randomUUID();
  const productId = identity?.productId ?? crypto.randomUUID();
  const previous = await readAuthContext(localDatabase);
  if (previous.kind === 'valid' && previous.context.logoutIntent === 'none')
    await beginDurableLogout(localDatabase, now);
  else if (previous.kind !== 'valid') await beginDurableLogout(localDatabase, now);
  await completeDurableLogout(localDatabase);
  const attemptId = crypto.randomUUID();
  await beginExplicitSignIn(localDatabase, attemptId, now);
  const auth = await completeExplicitSignIn(localDatabase, attemptId, userId, now);
  if (!auth) throw new Error('E2E identity transition was fenced.');
  const authGeneration = auth.generation;
  const binding = accountBindingSchema.parse({
    id: 'current',
    schemaVersion: 1,
    userId,
    shopId,
    membershipId,
    role,
    deviceId,
    enrollment: 'enrolled',
    verifiedAt: now,
    status: 'active',
    statusAt: now,
  });
  const authority: E2EAuthority = {
    role,
    userId,
    shopId,
    membershipId,
    deviceId,
    sessionId,
    productId,
    authGeneration,
  };
  await localDatabase.transaction(
    'rw',
    [
      localDatabase.authContexts,
      localDatabase.accountBindings,
      localDatabase.deviceStates,
      localDatabase.syncMetadata,
      localDatabase.deviceClock,
      localDatabase.sessions,
      localDatabase.catalogueProducts,
      localDatabase.snapshots,
    ],
    async () => {
      const current = await readAuthContext(localDatabase);
      if (
        current.kind !== 'valid' ||
        current.context.logoutIntent !== 'none' ||
        current.context.status !== 'authenticated' ||
        current.context.userId !== userId ||
        current.context.generation !== authGeneration
      )
        throw new Error('E2E identity changed before binding seed.');
      await localDatabase.accountBindings.put(binding);
      await localDatabase.deviceStates.put({
        id: `${shopId}:${deviceId}`,
        shopId,
        deviceId,
        nextLocalSequence: 1,
        createdAt: now,
      });
      await localDatabase.syncMetadata.put({
        id: `device_identity:${shopId}`,
        shopId,
        updatedAt: now,
        value: deviceId,
      });
      await localDatabase.deviceClock.put({
        id: deviceId,
        schemaVersion: 1,
        deviceId,
        lastObservedAt: now,
      });
      await localDatabase.sessions.put({
        id: sessionId,
        shopId,
        state: 'active',
        businessDate: now.slice(0, 10),
        openedAt: now,
        updatedAt: now,
        serverSyncedAt: now,
      });
      await localDatabase.catalogueProducts.put({
        id: productId,
        shopId,
        name: 'E2E test item',
        kind: 'physical',
        unitCode: 'each',
        unitMaxDecimals: 0,
        pricingMode: 'fixed',
        isActive: true,
        priceId: crypto.randomUUID(),
        priceCents: '100',
        priceEffectiveFrom: now,
        updatedAt: now,
        fetchedAt: now,
      });
      if (includeSnapshot)
        await localDatabase.syncMetadata.put({
          id: `snapshot_identity:${shopId}:worker_projection`,
          shopId,
          updatedAt: now,
          value: {
            userId,
            generation: authGeneration,
            role,
            membershipId,
          },
        });
      if (includeSnapshot)
        await localDatabase.snapshots.put({
          id: `${shopId}:worker_projection`,
          shopId,
          resourceType: 'worker_projection',
          payload: makeSnapshot(authority),
          fetchedAt: now,
          contractVersion: 2,
        });
    },
  );
  if (!(await setAuthOperationalState(localDatabase, userId, authGeneration, 'ready')))
    throw new Error('E2E auth readiness was fenced.');
  grantRuntimeOfflineCreation({
    userId,
    membershipId,
    shopId,
    deviceId,
    role,
    generation: authGeneration,
    verifiedAt: now,
  });
  rebaseRuntimeClock(Date.parse(now));
  return authority;
}

function accountFrom(authority: E2EAuthority): SafeAccountContext {
  return {
    userId: authority.userId,
    shopId: authority.shopId,
    membershipId: authority.membershipId,
    role: authority.role,
    deviceId: authority.deviceId,
    shopName: 'E2E Shop',
    verifiedAt: new Date().toISOString(),
    authGeneration: authority.authGeneration,
  };
}

function salePayload() {
  return {
    saleId: crypto.randomUUID(),
    lines: [
      {
        lineId: crypto.randomUUID(),
        productId: '',
        pricingMode: 'fixed',
        quantityThousandths: '1000',
        priceId: '',
        expectedLineTotalCents: '100',
      },
    ],
    payments: [{ paymentId: crypto.randomUUID(), method: 'cash', amountCents: '100' }],
  };
}

function makeTransport(
  actorId: string,
  onSubmit?: (operation: OutboxRecord) => void,
): OperationTransport {
  return {
    resolveAuthorization: async () => ({ actorId, accessToken: 'e2e-test-access-token' }),
    submit: async (operation) => {
      onSubmit?.(operation as OutboxRecord);
      return {
        kind: 'outcome',
        outcome: {
          kind: 'result',
          operationId: operation.operationId,
          state: 'accepted',
          code: 'sale_recorded',
          metadata: {},
          payloadHash: 'a'.repeat(64),
          receivedAt: isoNow(),
          processedAt: isoNow(),
          replayed: false,
        },
      };
    },
  };
}

export function createAvylTestBridge(callbacks: BridgeCallbacks) {
  let authority: E2EAuthority | null = null;
  let releasePullSource: (() => void) | null = null;
  const requireAuthority = () => {
    if (!authority) throw new Error('E2E authority has not been seeded.');
    return authority;
  };
  return {
    async ready() {
      await openLocalDatabase();
      return localDatabase.verno;
    },
    getCapabilities() {
      return getBrowserCapabilities();
    },
    readRuntimeId() {
      return getRuntimeId();
    },
    readStartupState() {
      return callbacks.startup();
    },
    readRuntimeRefreshCount() {
      return callbacks.runtimeRefreshCount();
    },
    readStartupRunCount() {
      return callbacks.startupRunCount();
    },
    readAppUpdateRequiredObserved() {
      return callbacks.appUpdateRequiredObserved();
    },
    seedSensitiveQueryForTest() {
      callbacks.seedSensitiveQueryForTest();
    },
    readSensitiveQueryForTest() {
      return callbacks.readSensitiveQueryForTest();
    },
    installAuthExpiredForTest() {
      callbacks.installAuthExpired();
    },
    async seedOwnerAuthority(
      identity?: Partial<
        Pick<
          E2EAuthority,
          'userId' | 'shopId' | 'membershipId' | 'deviceId' | 'sessionId' | 'productId'
        >
      >,
    ) {
      authority = await seedAuthority(false, 'owner', identity);
      callbacks.installReady(accountFrom(authority), {
        user: { id: authority.userId },
      } as Session);
      return authority;
    },
    /**
     * Creates a local inventory attempt through the production engine. PREPARED is never sent; SUBMITTED
     * is marked by the same last-local-write rule the transport uses before a send.
     */
    async seedInventoryAttempt(input: {
      readonly state: 'PREPARED' | 'SUBMITTED';
      readonly operationType: 'purchase.receive' | 'purchase.record_emergency';
      readonly payloadVersion: 1 | 2;
      readonly payload: Record<string, unknown>;
    }) {
      const current = requireAuthority();
      const attemptId = crypto.randomUUID();
      const key = { shopId: current.shopId, actorId: current.userId, attemptId };
      const prepared = await prepareInventoryAttempt(localDatabase, {
        ...key,
        deviceId: current.deviceId,
        membershipId: current.membershipId,
        shopSessionId: current.sessionId,
        operationType: input.operationType,
        payloadVersion: input.payloadVersion,
        payload: input.payload,
      });
      if (input.state === 'SUBMITTED') await markInventoryAttemptSubmitted(localDatabase, key);
      return {
        attemptId,
        operationId: prepared.attempt.operationId,
        state: input.state,
        actorId: current.userId,
        shopId: current.shopId,
      };
    },
    async readInventoryAttempt(attemptId: string) {
      const current = requireAuthority();
      const row = await getInventoryAttempt(localDatabase, {
        shopId: current.shopId,
        actorId: current.userId,
        attemptId,
      });
      if (!row) return null;
      return {
        state: row.state,
        terminalOutcome: row.terminalOutcome,
        resultCode: row.resultCode,
        operationType: row.operationType,
        localSequence: row.localSequence,
      };
    },
    /** Attempts to move the attempt to SUBMITTED. A closed attempt must refuse, so it cannot be sent later. */
    async trySubmitInventoryAttempt(attemptId: string) {
      const current = requireAuthority();
      try {
        await markInventoryAttemptSubmitted(localDatabase, {
          shopId: current.shopId,
          actorId: current.userId,
          attemptId,
        });
        return { kind: 'submitted' as const };
      } catch (error) {
        return {
          kind: 'refused' as const,
          reason: error instanceof InventoryAttemptRefusedError ? error.reason : 'unknown',
        };
      }
    },
    async readRecoveryEntries() {
      const current = requireAuthority();
      const rows = await localDatabase.inventoryAttemptRecoveryIndex
        .where('shopId')
        .equals(current.shopId)
        .toArray();
      return rows.map((row) => ({
        attemptId: row.attemptId,
        operationType: row.operationType,
        state: row.state,
        ownerState: row.ownerState,
        originActorId: row.originActorId,
      }));
    },
    async readDeviceNextSequence() {
      const current = requireAuthority();
      const state = await localDatabase.deviceStates.get(`${current.shopId}:${current.deviceId}`);
      return state?.nextLocalSequence ?? null;
    },
    async advanceDeviceSequenceAfterServerOperationForTest(nextSequence: number) {
      const current = requireAuthority();
      if (!Number.isSafeInteger(nextSequence) || nextSequence < 1)
        throw new Error('Invalid E2E device sequence.');
      await localDatabase.deviceStates.put({
        id: `${current.shopId}:${current.deviceId}`,
        shopId: current.shopId,
        deviceId: current.deviceId,
        nextLocalSequence: nextSequence,
        createdAt: isoNow(),
      });
    },
    async seedWorkerAuthority(
      publishReady = true,
      includeSnapshot = true,
      identity?: Partial<
        Pick<
          E2EAuthority,
          'userId' | 'shopId' | 'membershipId' | 'deviceId' | 'sessionId' | 'productId'
        >
      >,
    ) {
      authority = await seedAuthority(includeSnapshot, 'worker', identity);
      if (publishReady)
        callbacks.installReady(accountFrom(authority), {
          user: { id: authority.userId },
        } as Session);
      return authority;
    },
    installOfflineReady() {
      callbacks.installOfflineReady();
    },
    async adoptWorkerAuthority(value: E2EAuthority, publishReady = true) {
      const auth = await readAuthContext(localDatabase);
      const binding = accountBindingSchema.safeParse(
        await localDatabase.accountBindings.get('current'),
      );
      if (
        auth.kind !== 'valid' ||
        auth.context.userId !== value.userId ||
        auth.context.generation !== value.authGeneration ||
        !binding.success ||
        binding.data.userId !== value.userId ||
        binding.data.shopId !== value.shopId ||
        binding.data.deviceId !== value.deviceId
      )
        throw new Error('E2E authority does not match the shared local database.');
      authority = value;
      if (binding.data.verifiedAt === null)
        throw new Error('E2E verified authority timestamp is unavailable.');
      grantRuntimeOfflineCreation({
        userId: value.userId,
        membershipId: value.membershipId,
        shopId: value.shopId,
        deviceId: value.deviceId,
        role: binding.data.role,
        generation: value.authGeneration,
        verifiedAt: binding.data.verifiedAt,
      });
      rebaseRuntimeClock(Date.parse(binding.data.verifiedAt));
      if (publishReady)
        callbacks.installReady(accountFrom(value), { user: { id: value.userId } } as Session);
      return authority;
    },
    async restoreWorkerAuthority(value: E2EAuthority) {
      const now = isoNow();
      const auth = await setCurrentAuthContext(localDatabase, value.userId, now);
      if (!(await setAuthOperationalState(localDatabase, value.userId, auth.generation, 'ready')))
        throw new Error('E2E authority restoration was superseded.');
      await localDatabase.transaction('rw', localDatabase.accountBindings, async () => {
        const binding = accountBindingSchema.safeParse(
          await localDatabase.accountBindings.get('current'),
        );
        if (
          !binding.success ||
          binding.data.userId !== value.userId ||
          binding.data.shopId !== value.shopId ||
          binding.data.deviceId !== value.deviceId ||
          binding.data.membershipId !== value.membershipId
        )
          throw new Error('E2E authority binding cannot be restored.');
        await localDatabase.accountBindings.put({
          ...binding.data,
          status: 'active',
          verifiedAt: now,
          statusAt: now,
        });
      });
      authority = { ...value, authGeneration: auth.generation };
      grantRuntimeOfflineCreation({
        userId: authority.userId,
        membershipId: authority.membershipId,
        shopId: authority.shopId,
        deviceId: authority.deviceId,
        role: 'worker',
        generation: auth.generation,
        verifiedAt: now,
      });
      rebaseRuntimeClock(Date.parse(now));
      callbacks.installReady(accountFrom(authority), { user: { id: authority.userId } } as Session);
      return authority;
    },
    async currentAuthority() {
      return requireAuthority();
    },
    async setSupabaseIdentity(userId: string | null) {
      if (callbacks.clientState.kind !== 'ready')
        throw new Error('E2E Supabase client unavailable.');
      if (userId === null) {
        await callbacks.signOut();
        return;
      }
      const before = await readAuthContext(localDatabase);
      const requiresExplicitTransition =
        before.kind === 'valid' &&
        (before.context.status !== 'authenticated' || before.context.userId !== userId);
      const attemptId = requiresExplicitTransition ? crypto.randomUUID() : null;
      const now = isoNow();
      if (attemptId) {
        if (before.kind === 'valid' && before.context.logoutIntent === 'none')
          await beginDurableLogout(localDatabase, now);
        await beginExplicitSignIn(localDatabase, attemptId, now);
      }
      const { error } = await callbacks.clientState.client.auth.setSession(makeTestToken(userId));
      if (error) throw new Error(`E2E auth setup failed (${error.name}).`);
      if (attemptId) {
        const auth = await completeExplicitSignIn(localDatabase, attemptId, userId, isoNow());
        if (!auth) throw new Error('E2E explicit identity transition was fenced.');
        noteLiveAuthIdentity(userId);
      }
    },
    async setSupabaseSession(accessToken: string, refreshToken: string) {
      if (callbacks.clientState.kind !== 'ready')
        throw new Error('E2E Supabase client unavailable.');
      const auth = await readAuthContext(localDatabase);
      const tokenParts = accessToken.split('.');
      if (tokenParts.length !== 3) throw new Error('E2E auth token is malformed.');
      const payload = tokenParts[1]!.replace(/-/gu, '+').replace(/_/gu, '/');
      const claims = JSON.parse(atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, '='))) as {
        readonly sub?: unknown;
      };
      if (typeof claims.sub !== 'string') throw new Error('E2E auth token has no user subject.');
      const userId = claims.sub;
      const requiresExplicitTransition =
        auth.kind !== 'valid' ||
        auth.context.logoutIntent !== 'none' ||
        auth.context.status !== 'authenticated' ||
        auth.context.userId !== userId;
      const attemptId = requiresExplicitTransition ? crypto.randomUUID() : null;
      const now = isoNow();
      if (attemptId) {
        if (auth.kind === 'valid' && auth.context.logoutIntent === 'none')
          await beginDurableLogout(localDatabase, now);
        await beginExplicitSignIn(localDatabase, attemptId, now);
      }
      const { data, error } = await callbacks.clientState.client.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      });
      if (error) throw new Error(`E2E real auth setup failed (${error.name}).`);
      if (!data.session || data.session.user.id !== userId)
        throw new Error('E2E auth session subject changed during explicit sign-in.');
      if (attemptId) {
        const transition = await completeExplicitSignIn(
          localDatabase,
          attemptId,
          data.session.user.id,
          isoNow(),
        );
        if (!transition) throw new Error('E2E explicit auth transition was fenced.');
        noteLiveAuthIdentity(data.session.user.id);
      }
    },
    async requestStartup() {
      await callbacks.runStartup();
      return callbacks.startup();
    },
    async requestRuntimeRefresh() {
      await callbacks.runRuntimeRefresh();
      return callbacks.startup();
    },
    async readAuthContext() {
      return readAuthContext(localDatabase);
    },
    async beginCrashSafeLogoutForTest() {
      const auth = await readAuthContext(localDatabase);
      if (auth.kind !== 'valid' || auth.context.status !== 'authenticated' || !auth.context.userId)
        throw new Error('E2E authenticated identity is unavailable.');
      const invalidated = await beginDurableLogout(localDatabase, isoNow(), {
        userId: auth.context.userId,
        generation: auth.context.generation,
      });
      if (!invalidated) throw new Error('E2E logout boundary was superseded.');
      return invalidated;
    },
    readAuthStorageForTest() {
      return localStorage.getItem('avyl-remote-shop-auth-v1');
    },
    async readPersistedAuthority() {
      const auth = await readAuthContext(localDatabase);
      const binding = accountBindingSchema.safeParse(
        await localDatabase.accountBindings.get('current'),
      );
      const current = authority;
      return {
        auth: auth.kind === 'valid' ? auth.context : { kind: auth.kind },
        binding: binding.success
          ? {
              userId: binding.data.userId,
              shopId: binding.data.shopId,
              membershipId: binding.data.membershipId,
              deviceId: binding.data.deviceId,
              status: binding.data.status,
              enrollment: binding.data.enrollment,
              verifiedAt: binding.data.verifiedAt,
            }
          : { kind: 'invalid' },
        ...(current ? { expectedGeneration: current.authGeneration } : {}),
      };
    },
    async enqueueSale(input: { readonly userId?: string; readonly authGeneration?: number } = {}) {
      const current = requireAuthority();
      const userId = input.userId ?? current.userId;
      const auth = await readAuthContext(localDatabase);
      const generation =
        input.authGeneration ?? (auth.kind === 'valid' ? auth.context.generation : -1);
      const payload = salePayload();
      payload.lines[0]!.productId = current.productId;
      payload.lines[0]!.priceId = crypto.randomUUID();
      const authorization: OfflineEnqueueAuthorization = {
        state: 'ONLINE_READY',
        capabilities: startupCapabilities('ONLINE_READY', 'worker'),
        userId,
        membershipId: current.membershipId,
        deviceId: current.deviceId,
        authGeneration: generation,
      };
      return enqueueOperation(localDatabase, {
        operationId: crypto.randomUUID(),
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: current.shopId,
        actorId: userId,
        shopSessionId: current.sessionId,
        clientCreatedAt: isoNow(),
        timezone: 'Africa/Johannesburg',
        dependencyIds: [],
        payload,
        authorization,
      });
    },
    async claimHead(leaseMs = 60_000) {
      const current = requireAuthority();
      const auth = await readAuthContext(localDatabase);
      const generation = auth.kind === 'valid' ? auth.context.generation : -1;
      return claimDeviceLaneHead(
        localDatabase,
        current.shopId,
        current.userId,
        current.deviceId,
        crypto.randomUUID(),
        isoNow(),
        leaseMs,
        { expectedGeneration: generation, membershipId: current.membershipId },
      );
    },
    async requestProductionSync(maxOperationsPerPass = 20) {
      const current = requireAuthority();
      const auth = await readAuthContext(localDatabase);
      const generation = auth.kind === 'valid' ? auth.context.generation : -1;
      const lane = await getDeviceLaneRows(localDatabase, current.shopId, current.deviceId);
      let submitted = 0;
      const result = await syncUntilBlocked(
        {
          db: localDatabase,
          transport: makeTransport(current.userId, () => submitted++),
          expectedAuthGeneration: generation,
          maxOperationsPerPass,
        },
        {
          shopId: current.shopId,
          actorId: current.userId,
          deviceId: current.deviceId,
          membershipId: current.membershipId,
        },
      );
      return { result, submitted, laneRows: lane.length };
    },
    async readOutbox() {
      return localDatabase.outbox.toArray();
    },
    /** Sprint 13.4 E2E: puts an own enqueued row into LOCAL_RECOVERY as delivery would. */
    async markOutboxLocalRecoveryForTest(operationId: string, messageCode: string | null = null) {
      const current = requireAuthority();
      await localDatabase.outbox.update(`${current.shopId}:${operationId}`, {
        deliveryState: 'LOCAL_RECOVERY',
        attemptCount: 1,
        lastTransportMessageCode: messageCode,
      });
    },
    /** Sprint 13.4 E2E: the current actor's resolution journal rows (state and send count only). */
    async readResolutionAttemptsForTest() {
      const current = requireAuthority();
      const rows = await localDatabase.resolutionCommandAttempts.toArray();
      return rows
        .filter((row) => row.shopId === current.shopId && row.actorId === current.userId)
        .map((row) => ({
          subjectKey: row.subjectKey,
          state: row.state,
          sendCount: row.sendCount,
          terminalOutcome: row.terminalOutcome,
          lastSignal: row.lastSignal,
          lastSignalToken: row.lastSignalToken,
          leaseOwnerToken: row.leaseOwnerToken,
          terminalToken: row.terminalToken,
          sendEvidence: row.sends.map((entry) => entry.evidence),
          possiblyCommittedSends: row.possiblyCommittedSends,
          faultCount: row.journalIntegrityFaults.length + row.journalIntegrityFaultOverflow,
        }));
    },
    async readSnapshotCount() {
      return localDatabase.snapshots.count();
    },
    async readWorkerHomeData() {
      const current = requireAuthority();
      return readWorkerHomeData(
        localDatabase,
        current.shopId,
        () => inspectCurrentActorSignOutWork(localDatabase),
        current.userId,
      );
    },
    async readOwnWorkerSavedItems() {
      return readOwnWorkerSavedItems(localDatabase);
    },
    async readDeviceClock() {
      const current = requireAuthority();
      return localDatabase.deviceClock.get(current.deviceId);
    },
    async runtimeCreationGrantIsAbsentForTest() {
      const auth = await readAuthContext(localDatabase);
      const binding = accountBindingSchema.safeParse(
        await localDatabase.accountBindings.get('current'),
      );
      if (auth.kind !== 'valid' || !binding.success || binding.data.verifiedAt === null)
        return true;
      return !runtimeOfflineCreationGrantMatches({
        userId: auth.context.userId ?? '',
        membershipId: binding.data.membershipId,
        shopId: binding.data.shopId,
        deviceId: binding.data.deviceId,
        role: binding.data.role,
        generation: auth.context.generation,
        verifiedAt: binding.data.verifiedAt,
      });
    },
    async readExpenseAttempts() {
      return localDatabase.expenseAttempts.toArray();
    },
    async setCachedSessionState(state: 'open' | 'active' | 'closing' | 'closed') {
      const current = requireAuthority();
      await localDatabase.sessions.update(current.sessionId, {
        state,
        updatedAt: isoNow(),
        serverSyncedAt: isoNow(),
      });
      window.dispatchEvent(new Event('avyl:projection-changed'));
    },
    async expirePullLeaseForTest() {
      const current = requireAuthority();
      const id = `pull_lease:${current.shopId}`;
      const record = await localDatabase.syncMetadata.get(id);
      if (!record || !record.value || typeof record.value !== 'object')
        throw new Error('No durable pull lease is available to expire.');
      const lease = record.value as Record<string, unknown>;
      const attempt = lease.attempt;
      if (!Number.isSafeInteger(attempt)) throw new Error('Durable pull attempt is invalid.');
      await localDatabase.syncMetadata.put({
        ...record,
        value: { ...lease, expiresAt: new Date(0).toISOString() },
      });
      return { attempt };
    },
    async readPullAttemptForTest() {
      const current = requireAuthority();
      const record = await localDatabase.syncMetadata.get(`pull_attempt:${current.shopId}`);
      return record?.value ?? 0;
    },
    readDatabaseOutdated() {
      return localDatabase.outdated;
    },
    async bumpDatabaseVersionForTest() {
      const name = localDatabase.name;
      const currentVersion = localDatabase.backendDB()?.version ?? localDatabase.verno * 10;
      return new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(name, currentVersion + 1);
        request.onupgradeneeded = () => undefined;
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          request.result.close();
          resolve();
        };
      });
    },
    async readOutboxCountAfterVersionChange() {
      return new Promise<number>((resolve, reject) => {
        const request = indexedDB.open(localDatabase.name);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          try {
            const transaction = database.transaction('outbox', 'readonly');
            const count = transaction.objectStore('outbox').count();
            count.onsuccess = () => resolve(count.result);
            count.onerror = () => reject(count.error);
            transaction.oncomplete = () => database.close();
            transaction.onerror = transaction.onabort = () => database.close();
          } catch (error) {
            database.close();
            reject(error);
          }
        };
      });
    },
    async requestProductionProjectionRefresh(
      sessionState: 'active' | 'closed' = 'active',
      stallSource = false,
    ) {
      const current = requireAuthority();
      const auth = await readAuthContext(localDatabase);
      const generation = auth.kind === 'valid' ? auth.context.generation : -1;
      const now = isoNow();
      const source = {
        readSnapshot: async () => {
          const key = `avyl-e2e-pull-count:${current.shopId}`;
          localStorage.setItem(key, String(Number(localStorage.getItem(key) ?? '0') + 1));
          if (stallSource)
            await new Promise<void>((resolve) => {
              releasePullSource = resolve;
            });
          return {
            shop_id: current.shopId,
            catalogue: [],
            sessions:
              sessionState === 'active'
                ? [
                    {
                      id: current.sessionId,
                      shop_id: current.shopId,
                      state: 'active',
                      business_date: now.slice(0, 10),
                      opened_at: now,
                      created_at: now,
                    },
                  ]
                : [],
            projection_product_references: [],
            inventory: { balances: [], movements: [] },
            cash: {
              position:
                sessionState === 'active'
                  ? {
                      shop_id: current.shopId,
                      shop_session_id: current.sessionId,
                      state: 'active',
                      expected_cash_cents: '0',
                      basis_cents: '0',
                      movement_net_cents: '0',
                    }
                  : null,
              movements: [],
            },
          };
        },
      };
      return refreshAndRebase(localDatabase, source, current.shopId, now, {
        userId: current.userId,
        generation,
      });
    },
    releaseHeldProductionPull() {
      releasePullSource?.();
      releasePullSource = null;
    },
    readProductionPullCount() {
      const current = requireAuthority();
      return Number(localStorage.getItem(`avyl-e2e-pull-count:${current.shopId}`) ?? '0');
    },
    async readProjection() {
      const current = requireAuthority();
      return loadWorkerSnapshot(localDatabase, current.shopId);
    },
    async readSessions() {
      const current = requireAuthority();
      return localDatabase.sessions.where('shopId').equals(current.shopId).toArray();
    },
    async hasCanonicalSaleEligibility() {
      return isOfflineEligibleOperation({
        operationType: 'sale.create',
        payloadVersion: 2,
        payload: salePayload(),
      });
    },
    async readCachedProjectionRecord() {
      const current = requireAuthority();
      return getSnapshot(localDatabase, current.shopId, 'worker_projection');
    },
  };
}
