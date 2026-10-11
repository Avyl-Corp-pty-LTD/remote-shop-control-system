import { startupCapabilities } from '@avyl/sync';
import type { OutboxRecord } from '@avyl/sync';
import { isOfflineEligibleOperation } from '@avyl/sync-contracts';
import type { Session } from '@supabase/supabase-js';
import { localDatabase, openLocalDatabase } from '../data/local/database';
import {
  authContextSchema,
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
import { workerPullSnapshotSchema } from '../data/remote/sync-pull';
import { refreshAndRebase, loadWorkerSnapshot } from '../offline/projection-coordinator';
import { getBrowserCapabilities, getRuntimeId } from '../offline/browser-coordination';
import { syncUntilBlocked } from '../offline/sync-coordinator';
import type { OperationTransport } from '../data/remote/operation-transport';
import type { SafeAccountContext, StartupResult } from '../startup/startup-coordinator';
import type { SupabaseClientState } from '../data/remote/client';

export interface E2EAuthority {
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
  readonly signOut: () => Promise<void>;
  readonly runStartup: () => Promise<void>;
  readonly runRuntimeRefresh: () => Promise<void>;
  readonly runtimeRefreshCount: () => number;
  readonly startupRunCount: () => number;
  readonly appUpdateRequiredObserved: () => boolean;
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
  return workerPullSnapshotSchema.parse({
    shopId: authority.shopId,
    fetchedAt,
    catalogue: [],
    projectionProductReferences: [],
    sessions: [
      {
        id: authority.sessionId,
        state: 'active',
        businessDate: fetchedAt.slice(0, 10),
        openedAt: fetchedAt,
      },
    ],
    inventory: { items: [], movementOperationIds: [] },
    cash: { sessionId: authority.sessionId, expectedCents: '0', movementOperationIds: [] },
  });
}

async function seedAuthority(includeSnapshot = true): Promise<E2EAuthority> {
  await openLocalDatabase();
  const now = isoNow();
  const userId = crypto.randomUUID();
  const shopId = crypto.randomUUID();
  const membershipId = crypto.randomUUID();
  const deviceId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const productId = crypto.randomUUID();
  const previous = await readAuthContext(localDatabase);
  const authGeneration = previous.kind === 'valid' ? previous.context.generation + 1 : 1;
  const auth = authContextSchema.parse({
    id: 'current',
    schemaVersion: 1,
    userId,
    status: 'authenticated',
    generation: authGeneration,
    operationalState: 'ready',
  });
  const binding = accountBindingSchema.parse({
    id: 'current',
    schemaVersion: 1,
    userId,
    shopId,
    membershipId,
    role: 'worker',
    deviceId,
    enrollment: 'enrolled',
    verifiedAt: now,
    status: 'active',
    statusAt: now,
  });
  const authority = {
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
      await localDatabase.authContexts.put(auth);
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
        await localDatabase.snapshots.put({
          id: `${shopId}:worker_projection`,
          shopId,
          resourceType: 'worker_projection',
          payload: makeSnapshot(authority),
          fetchedAt: now,
        });
    },
  );
  return authority;
}

function accountFrom(authority: E2EAuthority): SafeAccountContext {
  return {
    userId: authority.userId,
    shopId: authority.shopId,
    membershipId: authority.membershipId,
    role: 'worker',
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
    async seedWorkerAuthority(publishReady = true, includeSnapshot = true) {
      authority = await seedAuthority(includeSnapshot);
      if (publishReady)
        callbacks.installReady(accountFrom(authority), {
          user: { id: authority.userId },
        } as Session);
      return authority;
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
      const { error } = await callbacks.clientState.client.auth.setSession(makeTestToken(userId));
      if (error) throw new Error(`E2E auth setup failed (${error.name}).`);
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
    async requestProductionSync() {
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
    async readSnapshotCount() {
      return localDatabase.snapshots.count();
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
