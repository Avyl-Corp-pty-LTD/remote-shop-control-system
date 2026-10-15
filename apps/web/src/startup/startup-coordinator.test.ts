import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ShopLocalDatabase } from '../data/local/database';
import {
  beginDurableLogout,
  setAuthOperationalState,
  setCurrentAuthContext,
} from '../data/local/auth-context';
import {
  grantRuntimeOfflineCreation,
  resetRuntimeOfflineCreationForTests,
} from '../data/local/runtime-authority';
import { rebaseRuntimeClock, resetRuntimeClockForTests } from '../data/local/runtime-clock';
import {
  enqueueAuthorizedTestOperation,
  setTestAuthIdentity,
  seedInitializedPhysicalStockForTest,
} from '../test/support/enqueue';
import { enqueueOperation as persistEnqueueOperation } from '../data/local/outbox-repository';
import { publishCoordinationEvent } from '../offline/browser-coordination';
import { RefreshRebaseError } from '../offline/projection-coordinator';
import { coordinateStartup } from './startup-coordinator';
import type { Session } from '@supabase/supabase-js';

const mocks = vi.hoisted(() => ({
  resolveSession: vi.fn(),
  verifyMembership: vi.fn(),
  registerDevice: vi.fn(),
  sync: vi.fn(),
  revokedDrain: vi.fn(),
  authorizeRecovery: vi.fn(),
  pull: vi.fn(),
  loadSnapshot: vi.fn(),
  pullLeaseRemaining: vi.fn(),
  callOrder: [] as string[],
}));

vi.mock('../auth/auth-session-adapter', () => ({
  resolveCurrentSession: mocks.resolveSession,
}));
vi.mock('../data/remote/membership-access', () => ({
  verifyCurrentMembership: mocks.verifyMembership,
}));
vi.mock('../data/remote/device-actor-registration', () => ({
  registerDeviceActor: mocks.registerDevice,
}));
vi.mock('../data/remote/revoked-local-recovery', () => ({
  authorizeRevokedLocalRecovery: mocks.authorizeRecovery,
}));
vi.mock('../offline/sync-coordinator', () => ({
  syncUntilBlocked: mocks.sync,
  revokedActorDrain: mocks.revokedDrain,
}));
vi.mock('../data/remote/operation-transport', () => ({
  createSupabaseOperationTransport: () => ({}),
}));
vi.mock('../data/remote/sync-pull', () => ({
  createSupabaseWorkerPullSource: () => ({}),
  parseWorkerPullSnapshotByVersion: (value: unknown) => {
    if (!(value && typeof value === 'object' && 'shopId' in value))
      throw new TypeError('invalid worker snapshot');
    const version = 'contractVersion' in value && value.contractVersion === 2 ? 2 : 1;
    return { contractVersion: version, snapshot: value };
  },
}));
vi.mock('../offline/projection-coordinator', () => ({
  loadWorkerSnapshot: mocks.loadSnapshot,
  pullLeaseRemainingMs: mocks.pullLeaseRemaining,
  refreshAndRebase: mocks.pull,
  RefreshRebaseError: class RefreshRebaseError extends Error {
    readonly code: string;
    readonly status: number | undefined;
    constructor(code: string, details: { status?: number } = {}) {
      super(code);
      this.code = code;
      this.status = details.status;
    }
  },
}));

const actor = 'a1000000-0000-4000-8000-000000000001';
const otherActor = 'a1000000-0000-4000-8000-000000000002';
const shop = 'a2000000-0000-4000-8000-000000000001';
const membership = 'a3000000-0000-4000-8000-000000000001';
const device = 'a4000000-0000-4000-8000-000000000001';
const now = Date.parse('2026-10-10T08:00:00.000Z');
const instant = new Date(now).toISOString();
const session = {
  access_token: 'memory-only',
  refresh_token: 'memory-only',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: Math.floor(now / 1000) + 3600,
  user: {
    id: actor,
    app_metadata: {},
    user_metadata: {},
    aud: 'authenticated',
    created_at: '2026-01-01T00:00:00Z',
  },
} as Session;
const activeMembership = {
  id: membership,
  userId: actor,
  shopId: shop,
  role: 'worker' as const,
  revokedAt: null,
  shopName: 'Shop',
};

describe('startup coordinator', () => {
  const databases: ShopLocalDatabase[] = [];
  async function createDb() {
    const db = new ShopLocalDatabase(`startup-coordinator-test-${crypto.randomUUID()}`);
    databases.push(db);
    await db.open();
    return db;
  }
  async function seedReturningActor(
    db: ShopLocalDatabase,
    overrides: { userId?: string; verifiedAt?: string; lastObservedAt?: string } = {},
  ) {
    const userId = overrides.userId ?? actor;
    const verifiedAt = overrides.verifiedAt ?? new Date(now - 60 * 60 * 1000).toISOString();
    await db.syncMetadata.put({
      id: `device_identity:${shop}`,
      shopId: shop,
      updatedAt: instant,
      value: device,
    });
    await db.deviceStates.put({
      id: `${shop}:${device}`,
      shopId: shop,
      deviceId: device,
      nextLocalSequence: 1,
      createdAt: instant,
    });
    await db.deviceClock.put({
      id: device,
      schemaVersion: 1,
      deviceId: device,
      lastObservedAt: overrides.lastObservedAt ?? instant,
    });
    await db.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId,
      shopId: shop,
      membershipId: membership,
      role: 'worker',
      deviceId: device,
      enrollment: 'enrolled',
      verifiedAt,
      status: 'active',
      statusAt: verifiedAt,
    });
    const context = await setCurrentAuthContext(db, userId, verifiedAt);
    await setAuthOperationalState(db, userId, context.generation, 'ready');
    grantRuntimeOfflineCreation({
      userId,
      membershipId: membership,
      shopId: shop,
      deviceId: device,
      role: 'worker',
      generation: context.generation,
      verifiedAt,
    });
    rebaseRuntimeClock(Date.parse(verifiedAt));
  }

  beforeEach(() => {
    resetRuntimeClockForTests();
    mocks.callOrder.length = 0;
    mocks.resolveSession.mockReset().mockResolvedValue({
      kind: 'session',
      session,
    });
    mocks.verifyMembership.mockReset().mockImplementation(async () => {
      mocks.callOrder.push('membership');
      return { kind: 'active', membership: activeMembership };
    });
    mocks.registerDevice.mockReset().mockImplementation(async () => {
      mocks.callOrder.push('enroll');
      return { kind: 'enrolled', replayed: false };
    });
    mocks.sync.mockReset().mockImplementation(async () => {
      mocks.callOrder.push('sync');
      return { processed: 0, blockReason: 'empty' };
    });
    mocks.revokedDrain.mockReset().mockResolvedValue({ processed: 1, blockReason: 'empty' });
    mocks.authorizeRecovery.mockReset().mockResolvedValue({ kind: 'denied' });
    mocks.pull.mockReset().mockImplementation(async () => {
      mocks.callOrder.push('pull');
      return {};
    });
    mocks.loadSnapshot.mockReset().mockImplementation(async (_db, shopId) => ({ shopId }));
    mocks.pullLeaseRemaining.mockReset().mockResolvedValue(35_000);
  });

  afterEach(async () => {
    await Promise.all(
      databases.splice(0).map(async (db) => {
        db.close();
        await db.delete();
      }),
    );
  });

  it('performs online verification, explicit enrollment, sync, then pull and rebase', async () => {
    const db = await createDb();
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('ONLINE_READY');
    expect(result.capabilities).toMatchObject({
      canViewOperationalProjection: true,
      canCreateOfflineOperation: true,
      canSync: true,
    });
    expect(mocks.registerDevice).toHaveBeenCalledWith(
      expect.anything(),
      actor,
      shop,
      expect.any(String),
      membership,
    );
    expect(mocks.callOrder).toEqual(['membership', 'enroll', 'sync', 'pull']);
    expect(await db.accountBindings.get('current')).toMatchObject({
      userId: actor,
      membershipId: membership,
      role: 'worker',
      enrollment: 'enrolled',
      verifiedAt: instant,
      status: 'active',
    });
    expect(
      await db.deviceClock.get((await db.accountBindings.get('current'))!.deviceId),
    ).toMatchObject({
      lastObservedAt: instant,
    });
  });

  it('re-resolves auth on a new bounded pull attempt after the prior pull returns 401', async () => {
    const db = await createDb();
    mocks.pull
      .mockImplementationOnce(async () => {
        mocks.callOrder.push('pull');
        throw new RefreshRebaseError('authorization_denied', { status: 401 });
      })
      .mockImplementationOnce(async () => {
        mocks.callOrder.push('pull_after_auth_reverify');
        return {};
      });

    const result = await coordinateStartup({ client: {} as never, db, now: () => now });

    expect(result.state).toBe('ONLINE_READY');
    expect(mocks.pull).toHaveBeenCalledTimes(2);
    expect(mocks.callOrder).toEqual([
      'membership',
      'enroll',
      'sync',
      'pull',
      'pull_after_auth_reverify',
    ]);
  });

  it('continues startup when another tab supersedes a sync attempt', async () => {
    const db = await createDb();
    mocks.sync.mockResolvedValueOnce({ processed: 0, blockReason: 'attempt_superseded' });

    const result = await coordinateStartup({ client: {} as never, db, now: () => now });

    expect(result.state).toBe('ONLINE_READY');
    expect(result.syncResult).toMatchObject({ blockReason: 'attempt_superseded' });
    expect(mocks.pull).toHaveBeenCalledOnce();
    expect(await db.authContexts.get('current')).toMatchObject({ operationalState: 'ready' });
  });

  it('waits for a coordinated first snapshot and becomes ready from the shared durable commit', async () => {
    const tabA = await createDb();
    const tabB = new ShopLocalDatabase(tabA.name);
    databases.push(tabB);
    await tabB.open();
    mocks.loadSnapshot.mockImplementation(async (db: ShopLocalDatabase, shopId: string) => {
      const row = await db.snapshots.get(`${shopId}:worker_projection`);
      return row?.payload ?? null;
    });
    mocks.pull.mockImplementationOnce(async () => {
      setTimeout(() => {
        void tabA.snapshots
          .put({
            id: `${shop}:worker_projection`,
            shopId: shop,
            resourceType: 'worker_projection',
            payload: { shopId: shop },
            fetchedAt: instant,
          })
          .then(() => publishCoordinationEvent({ event: 'PROJECTION_CHANGED', shopId: shop }));
      }, 25);
      throw new RefreshRebaseError('coordinated_elsewhere');
    });

    const result = await coordinateStartup({ client: {} as never, db: tabB, now: () => now });

    expect(result.state).toBe('ONLINE_READY');
    expect(result.pullResult).toBe('coordinated_elsewhere');
    expect(result.diagnostic).toBeUndefined();
    expect(await tabB.snapshots.get(`${shop}:worker_projection`)).toBeDefined();
    expect(mocks.pull).toHaveBeenCalledOnce();
  });

  it('treats a stale first pull attempt without a snapshot as transient coordination', async () => {
    const tabA = await createDb();
    const tabB = new ShopLocalDatabase(tabA.name);
    databases.push(tabB);
    await tabB.open();
    mocks.loadSnapshot.mockImplementation(async (db: ShopLocalDatabase, shopId: string) => {
      const row = await db.snapshots.get(`${shopId}:worker_projection`);
      return row?.payload ?? null;
    });
    mocks.pull.mockImplementationOnce(async () => {
      setTimeout(() => {
        void tabA.snapshots
          .put({
            id: `${shop}:worker_projection`,
            shopId: shop,
            resourceType: 'worker_projection',
            payload: { shopId: shop },
            fetchedAt: instant,
          })
          .then(() => publishCoordinationEvent({ event: 'PROJECTION_CHANGED', shopId: shop }));
      }, 25);
      throw new RefreshRebaseError('stale_pull_attempt');
    });

    const result = await coordinateStartup({ client: {} as never, db: tabB, now: () => now });

    expect(result.state).toBe('ONLINE_READY');
    expect(result.pullResult).toBe('coordinated_elsewhere');
    expect(result.diagnostic).toBeUndefined();
    expect(await tabB.snapshots.get(`${shop}:worker_projection`)).toBeDefined();
    expect(mocks.pull).toHaveBeenCalledOnce();
  });

  it('rebases at verification completion without lowering a concurrent clock advance', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    let currentNow = now;
    mocks.registerDevice.mockImplementationOnce(async () => {
      mocks.callOrder.push('enroll');
      await db.deviceClock.put({
        id: device,
        schemaVersion: 1,
        deviceId: device,
        lastObservedAt: new Date(now + 15_000).toISOString(),
      });
      currentNow = now + 10_000;
      return { kind: 'enrolled', replayed: false };
    });

    const result = await coordinateStartup({ client: {} as never, db, now: () => currentNow });

    expect(result.state).toBe('ONLINE_READY');
    expect(await db.accountBindings.get('current')).toMatchObject({
      verifiedAt: new Date(now + 10_000).toISOString(),
    });
    expect(await db.deviceClock.get(device)).toMatchObject({
      lastObservedAt: new Date(now + 15_000).toISOString(),
    });
  });

  it('keeps shared operational authority ready during same-user lifecycle re-verification', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    mocks.verifyMembership.mockImplementationOnce(async () => {
      expect(await db.authContexts.get('current')).toMatchObject({
        userId: actor,
        status: 'authenticated',
        operationalState: 'ready',
      });
      return { kind: 'active', membership: activeMembership };
    });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('ONLINE_READY');
    expect(await db.authContexts.get('current')).toMatchObject({ operationalState: 'ready' });
  });

  it('fails closed before auth restoration for a Worker on a missing Web Locks browser', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    const locks = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    try {
      const result = await coordinateStartup({ client: {} as never, db, now: () => now });
      expect(result).toMatchObject({
        state: 'FATAL_STARTUP_ERROR',
        diagnostic: 'web_locks_unavailable',
      });
      expect(mocks.resolveSession).not.toHaveBeenCalled();
      expect(mocks.verifyMembership).not.toHaveBeenCalled();
      expect(await db.authContexts.get('current')).toMatchObject({ operationalState: 'ready' });
    } finally {
      if (locks) Object.defineProperty(navigator, 'locks', locks);
    }
  });

  it('allows Tab A enqueue while Tab B refreshes the same persisted authority', async () => {
    const tabA = await createDb();
    await seedReturningActor(tabA);
    const tabB = new ShopLocalDatabase(tabA.name);
    databases.push(tabB);
    await tabB.open();
    let notifyMembershipStarted!: () => void;
    let finishMembership!: () => void;
    const membershipStarted = new Promise<void>((resolve) => (notifyMembershipStarted = resolve));
    const membershipGate = new Promise<void>((resolve) => (finishMembership = resolve));
    mocks.verifyMembership.mockImplementationOnce(async () => {
      expect(await tabB.authContexts.get('current')).toMatchObject({
        userId: actor,
        status: 'authenticated',
        operationalState: 'ready',
      });
      notifyMembershipStarted();
      await membershipGate;
      return { kind: 'active', membership: activeMembership };
    });
    const refresh = coordinateStartup({ client: {} as never, db: tabB, now: () => now });
    await membershipStarted;
    const productId = crypto.randomUUID();
    // Tab A enqueues at real time: the offline lease is measured from the verified-at instant.
    const enqueueAt = new Date().toISOString();
    await seedInitializedPhysicalStockForTest(tabA, shop, [productId], enqueueAt);
    const row = await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      tabA,
      {
        operationId: crypto.randomUUID(),
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        shopSessionId: crypto.randomUUID(),
        dependencyIds: [],
        payload: {
          saleId: crypto.randomUUID(),
          lines: [
            {
              lineId: crypto.randomUUID(),
              productId,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: crypto.randomUUID(),
              expectedLineTotalCents: '500',
            },
          ],
          payments: [{ paymentId: crypto.randomUUID(), method: 'cash', amountCents: '500' }],
        },
        catalogueProductKinds: { [productId]: 'physical' },
      },
      enqueueAt,
    );
    expect(row.localSequence).toBe(1);
    finishMembership();
    expect((await refresh).state).toBe('ONLINE_READY');
    expect(await tabB.authContexts.get('current')).toMatchObject({ operationalState: 'ready' });
  });

  it('requires online verification after runtime restart even when the persisted lease is unexpired', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    resetRuntimeOfflineCreationForTests();
    resetRuntimeClockForTests();
    mocks.verifyMembership.mockResolvedValue({ kind: 'retryable_failure' });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('NEEDS_VERIFICATION');
    expect(result.capabilities).toMatchObject({
      canViewOperationalProjection: false,
      canCreateOfflineOperation: false,
      canSync: false,
      canAccessOwnerOnlineRoutes: false,
    });
    expect(result.account).toBeNull();
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.pull).not.toHaveBeenCalled();
  });

  it('does not persist verified binding or readiness when logout commits during device enrollment', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    resetRuntimeOfflineCreationForTests();
    let notifyAuthorityWriteStarted!: () => void;
    let finishAuthorityWrite!: () => void;
    const authorityWriteStarted = new Promise<void>(
      (resolve) => (notifyAuthorityWriteStarted = resolve),
    );
    const authorityWriteGate = new Promise<void>((resolve) => (finishAuthorityWrite = resolve));
    const transaction = db.transaction.bind(db);
    const transactionSpy = vi.spyOn(db, 'transaction').mockImplementation((...args) => {
      const tables = args[1];
      if (
        args[0] === 'rw' &&
        Array.isArray(tables) &&
        tables.includes(db.deviceClock) &&
        tables.includes(db.accountBindings) &&
        tables.includes(db.customerReferences)
      ) {
        notifyAuthorityWriteStarted();
        return Dexie.Promise.resolve(authorityWriteGate).then(() => transaction(...args));
      }
      return transaction(...args);
    });

    const startup = coordinateStartup({ client: {} as never, db, now: () => now });
    await authorityWriteStarted;
    const current = (await db.authContexts.get('current'))!;
    const logout = await beginDurableLogout(db, instant, {
      userId: actor,
      generation: current.generation,
    });
    expect(logout).not.toBeNull();
    finishAuthorityWrite();

    const result = await startup;
    transactionSpy.mockRestore();
    expect(result.state).not.toBe('ONLINE_READY');
    expect(await db.authContexts.get('current')).toMatchObject({
      userId: null,
      status: 'signed_out',
      generation: current.generation + 1,
      operationalState: 'unready',
      logoutIntent: 'pending',
    });
    expect(await db.accountBindings.get('current')).toMatchObject({
      userId: actor,
      status: 'signed_out',
      verifiedAt: null,
    });
    expect(await db.deviceClock.get(device)).toMatchObject({ lastObservedAt: instant });
  });

  it('keeps a crash-recovered durable logout signed out when auth restoration is unreadable', async () => {
    const db = await createDb();
    await db.authContexts.put({
      id: 'current',
      schemaVersion: 1,
      userId: null,
      status: 'signed_out',
      generation: 3,
      operationalState: 'unready',
      logoutIntent: 'complete',
      signInAttempt: null,
    });
    mocks.resolveSession.mockResolvedValue({ kind: 'retryable_failure' });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('SIGNED_OUT');
    expect(result.account).toBeNull();
    expect(result.capabilities).toMatchObject({
      canViewOperationalProjection: false,
      canCreateOfflineOperation: false,
      canSync: false,
      canAccessOwnerOnlineRoutes: false,
    });
    expect(mocks.verifyMembership).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.pull).not.toHaveBeenCalled();
  });

  it('does not use an identity-only marker to restore creation authority after restart', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    resetRuntimeOfflineCreationForTests();
    resetRuntimeClockForTests();
    mocks.resolveSession.mockResolvedValue({ kind: 'retryable_failure' });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('NEEDS_VERIFICATION');
    expect(result.session).toBeNull();
    expect(result.account).toBeNull();
    expect(mocks.verifyMembership).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.pull).not.toHaveBeenCalled();
  });

  it.each([
    [
      'expired lease',
      async (db: ShopLocalDatabase) => {
        await seedReturningActor(db, {
          verifiedAt: new Date(now - 72 * 60 * 60 * 1000).toISOString(),
        });
      },
    ],
    [
      'cached user mismatch',
      async (db: ShopLocalDatabase) => {
        await seedReturningActor(db);
        await setTestAuthIdentity(db, otherActor, instant);
      },
    ],
    [
      'missing enrollment proof',
      async (db: ShopLocalDatabase) => {
        await seedReturningActor(db);
        await db.accountBindings.update('current', { enrollment: 'unproven' });
      },
    ],
  ])('does not restore offline after retryable token refresh with %s', async (_label, seed) => {
    const db = await createDb();
    await seed(db);
    mocks.resolveSession.mockResolvedValue({ kind: 'retryable_failure' });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('NEEDS_VERIFICATION');
    expect(result.capabilities.canViewOperationalProjection).toBe(false);
    expect(result.capabilities.canCreateOfflineOperation).toBe(false);
  });

  it('keeps a nonretryable auth restoration failure in AUTH_EXPIRED', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    mocks.resolveSession.mockResolvedValue({ kind: 'expired' });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('AUTH_EXPIRED');
    expect(result.capabilities.canCreateOfflineOperation).toBe(false);
    expect(await db.accountBindings.get('current')).toMatchObject({
      status: 'signed_out',
      verifiedAt: null,
    });
  });

  it('requires verification instead of fabricating a projection from a corrupt offline snapshot', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    mocks.verifyMembership.mockResolvedValue({ kind: 'retryable_failure' });
    mocks.loadSnapshot.mockRejectedValueOnce(new Error('corrupt worker projection'));
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('NEEDS_VERIFICATION');
    expect(result.account).toBeNull();
    expect(result.capabilities.canViewOperationalProjection).toBe(false);
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.pull).not.toHaveBeenCalled();
  });

  it.each([
    ['lease expiry', { verifiedAt: new Date(now - 72 * 60 * 60 * 1000).toISOString() }],
    ['clock rollback', { lastObservedAt: new Date(now + 121_000).toISOString() }],
  ])('requires online verification after %s', async (_label, overrides) => {
    const db = await createDb();
    await seedReturningActor(db, overrides);
    mocks.verifyMembership.mockResolvedValue({ kind: 'retryable_failure' });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('NEEDS_VERIFICATION');
    expect(result.capabilities.canViewOperationalProjection).toBe(false);
    expect(result.capabilities.canCreateOfflineOperation).toBe(false);
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.pull).not.toHaveBeenCalled();
  });

  it('rebases an offline rollback only after successful online membership and enrollment verification', async () => {
    const db = await createDb();
    await seedReturningActor(db, { lastObservedAt: new Date(now + 60_000).toISOString() });
    const online = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(online.state).toBe('ONLINE_READY');
    expect(await db.deviceClock.get(device)).toMatchObject({ lastObservedAt: instant });
    mocks.resolveSession.mockResolvedValue({ kind: 'retryable_failure' });
    const offline = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(offline.state).toBe('OFFLINE_READY');
    expect(mocks.sync).toHaveBeenCalledTimes(1);
    expect(mocks.pull).toHaveBeenCalledTimes(1);
  });

  it('does not adopt a mismatched stored session or reuse the prior binding', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    const changedSession = {
      ...session,
      user: { ...session.user, id: otherActor },
    } as Session;
    mocks.resolveSession.mockResolvedValue({
      kind: 'session',
      session: changedSession,
    });
    mocks.verifyMembership.mockResolvedValue({ kind: 'retryable_failure' });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('NEEDS_VERIFICATION');
    expect(result.account).toBeNull();
    expect(result.capabilities.canViewOperationalProjection).toBe(false);
    expect(result.capabilities.canCreateOfflineOperation).toBe(false);
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.pull).not.toHaveBeenCalled();
    expect(await db.accountBindings.get('current')).toMatchObject({
      userId: actor,
      status: 'active',
    });
    expect(await db.authContexts.get('current')).toMatchObject({
      userId: actor,
      operationalState: 'ready',
    });
  });

  it('invalidates actor A before membership verification can grant actor B authority', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    await setTestAuthIdentity(db, otherActor, instant);
    const changedSession = { ...session, user: { ...session.user, id: otherActor } } as Session;
    mocks.resolveSession.mockResolvedValue({ kind: 'session', session: changedSession });
    mocks.verifyMembership.mockImplementationOnce(async () => {
      expect(await db.accountBindings.get('current')).toMatchObject({
        userId: actor,
        status: 'signed_out',
        verifiedAt: null,
      });
      return {
        kind: 'active',
        membership: {
          ...activeMembership,
          userId: otherActor,
          id: 'a3000000-0000-4000-8000-000000000002',
        },
      };
    });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('ONLINE_READY');
    expect(result.account?.userId).toBe(otherActor);
    expect(await db.accountBindings.get('current')).toMatchObject({
      userId: otherActor,
      status: 'active',
      verifiedAt: instant,
    });
  });

  it('does not let stale actor A startup reactivate A after auth changes to B', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    let current = true;
    mocks.verifyMembership.mockImplementationOnce(async () => {
      await setTestAuthIdentity(db, otherActor, instant);
      current = false;
      return { kind: 'active', membership: activeMembership };
    });
    const result = await coordinateStartup({
      client: {} as never,
      db,
      now: () => now,
      isCurrentRun: () => current,
    });
    expect(result.state).toBe('ACCOUNT_CHANGED');
    expect(await db.accountBindings.get('current')).toMatchObject({
      userId: actor,
      status: 'signed_out',
      verifiedAt: null,
    });
    expect(mocks.registerDevice).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it('compare-and-set rejects a stale A identity write after B increments the persisted generation', async () => {
    const db = await createDb();
    mocks.resolveSession
      .mockResolvedValueOnce({ kind: 'session', session })
      .mockImplementationOnce(async () => {
        await setTestAuthIdentity(db, otherActor, instant);
        return { kind: 'session', session };
      });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('ACCOUNT_CHANGED');
    expect(await db.authContexts.get('current')).toMatchObject({
      userId: otherActor,
      status: 'authenticated',
      operationalState: 'unready',
      generation: 1,
    });
    expect(await db.accountBindings.count()).toBe(0);
    expect(mocks.registerDevice).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.pull).not.toHaveBeenCalled();
  });

  it('drains revoked Actor A after Actor B owned the binding on the same device', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    const operationId = 'a6000000-0000-4000-8000-000000000041';
    await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      db,
      {
        operationId,
        operationType: 'expense.record',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        membershipId: membership,
        shopSessionId: 'a7000000-0000-4000-8000-000000000041',
        dependencyIds: [],
        payload: {
          expenseId: 'a8000000-0000-4000-8000-000000000041',
          categoryCode: 'supplies',
          description: 'Supplies',
          amountCents: '500',
          paymentSource: 'till_cash',
        },
      },
      instant,
    );
    await setTestAuthIdentity(db, otherActor, instant);
    await db.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId: otherActor,
      shopId: shop,
      membershipId: 'a3000000-0000-4000-8000-000000000002',
      role: 'worker',
      deviceId: device,
      enrollment: 'enrolled',
      verifiedAt: instant,
      status: 'active',
      statusAt: instant,
    });
    await setTestAuthIdentity(db, actor, instant);
    mocks.verifyMembership.mockResolvedValue({
      kind: 'revoked',
      membership: { ...activeMembership, revokedAt: instant },
      memberships: [{ ...activeMembership, revokedAt: instant }],
    });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('MEMBERSHIP_REVOKED');
    expect(mocks.revokedDrain).toHaveBeenCalledWith(
      expect.objectContaining({ db, isCurrent: expect.any(Function) }),
      { shopId: shop, actorId: actor, deviceId: device, membershipIds: [membership] },
    );
    expect(await db.accountBindings.get('current')).toMatchObject({
      userId: otherActor,
      status: 'signed_out',
      verifiedAt: null,
    });
    expect(await db.outbox.get(`${shop}:${operationId}`)).toMatchObject({
      actorId: actor,
      actorMembershipId: membership,
    });
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.pull).not.toHaveBeenCalled();
  });

  it('lets an online Owner classify foreign revoked heads without loading or submitting their payload', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    const firstOperationId = 'a6000000-0000-4000-8000-000000000051';
    const secondOperationId = 'a6000000-0000-4000-8000-000000000052';
    const input = (operationId: string, sequence: number) => ({
      operationId,
      operationType: 'expense.record',
      payloadVersion: 2,
      shopId: shop,
      actorId: actor,
      membershipId: membership,
      shopSessionId: `a7000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
      dependencyIds: [],
      payload: {
        expenseId: `a8000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
        categoryCode: 'supplies',
        description: 'Supplies',
        amountCents: String(sequence * 100),
        paymentSource: 'till_cash',
      },
    });
    const first = await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      db,
      input(firstOperationId, 1),
      instant,
    );
    const second = await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      db,
      input(secondOperationId, 2),
      instant,
    );
    const workerB = 'a1000000-0000-4000-8000-000000000003';
    const workerBMembership = 'a3000000-0000-4000-8000-000000000003';
    const workerBOperationId = 'a6000000-0000-4000-8000-000000000053';
    await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      db,
      {
        ...input(workerBOperationId, 3),
        actorId: workerB,
        membershipId: workerBMembership,
      },
      instant,
    );
    await setTestAuthIdentity(db, otherActor, instant);
    const ownerMembershipId = 'a3000000-0000-4000-8000-000000000002';
    await db.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId: otherActor,
      shopId: shop,
      membershipId: ownerMembershipId,
      role: 'owner',
      deviceId: device,
      enrollment: 'enrolled',
      verifiedAt: instant,
      status: 'active',
      statusAt: instant,
    });
    const ownerSession = {
      ...session,
      user: { ...session.user, id: otherActor },
    } as Session;
    mocks.resolveSession.mockResolvedValue({ kind: 'session', session: ownerSession });
    mocks.verifyMembership.mockResolvedValue({
      kind: 'active',
      membership: {
        ...activeMembership,
        id: ownerMembershipId,
        userId: otherActor,
        role: 'owner',
      },
    });
    mocks.authorizeRecovery.mockImplementation(async (_client, input) =>
      input.actorId === actor ? { kind: 'authorized' } : { kind: 'denied' },
    );
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('ONLINE_READY');
    expect(mocks.authorizeRecovery).toHaveBeenCalledTimes(3);
    expect(mocks.authorizeRecovery).toHaveBeenNthCalledWith(1, expect.anything(), {
      shopId: shop,
      deviceId: device,
      actorId: actor,
      membershipId: membership,
    });
    expect(mocks.authorizeRecovery).toHaveBeenNthCalledWith(2, expect.anything(), {
      shopId: shop,
      deviceId: device,
      actorId: actor,
      membershipId: membership,
    });
    expect(mocks.authorizeRecovery).toHaveBeenNthCalledWith(3, expect.anything(), {
      shopId: shop,
      deviceId: device,
      actorId: workerB,
      membershipId: workerBMembership,
    });
    expect(await db.outbox.get(first.id)).toMatchObject({
      operationId: firstOperationId,
      actorId: actor,
      actorMembershipId: membership,
      shopSessionId: first.shopSessionId,
      deviceId: device,
      localSequence: 1,
      deliveryState: 'LOCAL_RECOVERY',
      businessOutcome: 'NONE',
      lastTransportMessageCode: 'revoked_actor_unavailable_owner_verified',
    });
    expect(await db.outbox.get(second.id)).toMatchObject({
      actorId: actor,
      actorMembershipId: membership,
      localSequence: 2,
      deliveryState: 'LOCAL_RECOVERY',
      businessOutcome: 'NONE',
    });
    expect(await db.operationResults.count()).toBe(0);
    expect(mocks.sync).toHaveBeenCalledTimes(1);
    expect(mocks.pull).toHaveBeenCalledTimes(1);

    await setTestAuthIdentity(db, workerB, instant);
    await db.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId: workerB,
      shopId: shop,
      membershipId: workerBMembership,
      role: 'worker',
      deviceId: device,
      enrollment: 'enrolled',
      verifiedAt: instant,
      status: 'active',
      statusAt: instant,
    });
    const actualSync = await vi.importActual<typeof import('../offline/sync-coordinator')>(
      '../offline/sync-coordinator',
    );
    const progressed = await actualSync.syncUntilBlocked(
      {
        db,
        now: () => now,
        transport: {
          resolveAuthorization: async () => ({
            actorId: workerB,
            accessToken: 'test-access-token',
          }),
          submit: async (operation) => ({
            kind: 'outcome' as const,
            outcome: {
              kind: 'result' as const,
              operationId: operation.operationId,
              state: 'accepted' as const,
              code: 'sale_recorded',
              metadata: {},
              payloadHash: 'b'.repeat(64),
              receivedAt: instant,
              processedAt: instant,
              replayed: false,
            },
          }),
        },
      },
      { shopId: shop, actorId: workerB, deviceId: device, membershipId: workerBMembership },
    );
    expect(progressed).toMatchObject({ processed: 1, blockReason: 'empty' });
    expect(await db.outbox.get(`${shop}:${workerBOperationId}`)).toMatchObject({
      actorId: workerB,
      actorMembershipId: workerBMembership,
      localSequence: 3,
      deliveryState: 'DELIVERED',
    });
    expect(await db.outbox.get(first.id)).toMatchObject({
      actorId: actor,
      deliveryState: 'LOCAL_RECOVERY',
      businessOutcome: 'NONE',
    });
  });

  it('does not record false revocation when an empty response completes after signout', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    mocks.verifyMembership.mockImplementationOnce(async () => {
      await setCurrentAuthContext(db, null, instant);
      mocks.resolveSession.mockResolvedValue({ kind: 'signed_out' });
      return { kind: 'none' };
    });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('ACCOUNT_CHANGED');
    expect(await db.accountBindings.get('current')).toMatchObject({
      status: 'signed_out',
      verifiedAt: null,
    });
  });

  it('does not record false revocation when an empty response completes after account switch', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    const changedSession = { ...session, user: { ...session.user, id: otherActor } } as Session;
    mocks.verifyMembership.mockImplementationOnce(async () => {
      await setTestAuthIdentity(db, otherActor, instant);
      mocks.resolveSession.mockResolvedValue({ kind: 'session', session: changedSession });
      return { kind: 'none' };
    });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('ACCOUNT_CHANGED');
    expect(await db.accountBindings.get('current')).toMatchObject({
      userId: actor,
      status: 'signed_out',
      verifiedAt: null,
    });
  });

  it('requires verification for an authenticated zero-membership user without prior binding', async () => {
    const db = await createDb();
    mocks.verifyMembership.mockResolvedValue({ kind: 'none' });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('NEEDS_VERIFICATION');
    expect(await db.accountBindings.count()).toBe(0);
  });

  it('fails closed on membership ambiguity and incomplete enrollment', async () => {
    const ambiguousDb = await createDb();
    mocks.verifyMembership.mockResolvedValueOnce({ kind: 'ambiguous' });
    const ambiguous = await coordinateStartup({
      client: {} as never,
      db: ambiguousDb,
      now: () => now,
    });
    expect(ambiguous.state).toBe('FATAL_STARTUP_ERROR');

    const enrollmentDb = await createDb();
    mocks.registerDevice.mockResolvedValueOnce({ kind: 'retryable_failure' });
    const enrollment = await coordinateStartup({
      client: {} as never,
      db: enrollmentDb,
      now: () => now,
    });
    expect(enrollment.state).toBe('NEEDS_VERIFICATION');
    expect(await enrollmentDb.accountBindings.get('current')).toBeUndefined();
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.pull).not.toHaveBeenCalled();
  });

  it('marks a matching revoked membership without deleting device history', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    mocks.verifyMembership.mockResolvedValue({
      kind: 'revoked',
      membership: { ...activeMembership, revokedAt: instant },
      memberships: [{ ...activeMembership, revokedAt: instant }],
    });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('MEMBERSHIP_REVOKED');
    expect(await db.accountBindings.get('current')).toMatchObject({
      status: 'revoked',
      verifiedAt: null,
      membershipId: membership,
      deviceId: device,
    });
    expect(await db.deviceClock.get(device)).toBeDefined();
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.pull).not.toHaveBeenCalled();
  });

  it('runs bounded revoked actor drain for that actor’s own pending rows', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    await enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      db,
      {
        operationId: 'a6000000-0000-4000-8000-000000000001',
        operationType: 'expense.record',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        membershipId: membership,
        shopSessionId: 'a7000000-0000-4000-8000-000000000001',
        dependencyIds: [],
        payload: {
          expenseId: 'a8000000-0000-4000-8000-000000000001',
          categoryCode: 'supplies',
          description: 'Supplies',
          amountCents: '500',
          paymentSource: 'till_cash',
        },
      },
      instant,
    );
    mocks.verifyMembership.mockResolvedValue({
      kind: 'revoked',
      membership: { ...activeMembership, revokedAt: instant },
      memberships: [{ ...activeMembership, revokedAt: instant }],
    });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('MEMBERSHIP_REVOKED');
    expect(mocks.revokedDrain).toHaveBeenCalledWith(
      expect.objectContaining({ db, now: expect.any(Function), isCurrent: expect.any(Function) }),
      {
        shopId: activeMembership.shopId,
        actorId: actor,
        deviceId: device,
        membershipIds: [membership],
      },
    );
    expect(await db.outbox.count()).toBe(1);
    expect(await db.accountBindings.get('current')).toMatchObject({
      status: 'revoked',
      verifiedAt: null,
    });
  });

  it('invalidates a prior binding when a successful query finds no active membership', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    mocks.verifyMembership.mockResolvedValue({ kind: 'none' });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('MEMBERSHIP_REVOKED');
    expect(await db.accountBindings.get('current')).toMatchObject({
      status: 'revoked',
      verifiedAt: null,
      userId: actor,
      membershipId: membership,
    });
    mocks.verifyMembership.mockResolvedValue({ kind: 'retryable_failure' });
    const offlineRetry = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(offlineRetry.state).toBe('NEEDS_VERIFICATION');
    expect(mocks.sync).not.toHaveBeenCalled();
    expect(mocks.pull).not.toHaveBeenCalled();
  });

  it('replaces revoked membership provenance only after fresh online verification', async () => {
    const db = await createDb();
    await seedReturningActor(db);
    const oldMembershipId = membership;
    const newMembershipId = 'a3000000-0000-4000-8000-000000000002';
    await db.accountBindings.update('current', {
      membershipId: oldMembershipId,
      status: 'revoked',
      verifiedAt: null,
    });
    mocks.verifyMembership.mockResolvedValue({
      kind: 'active',
      membership: { ...activeMembership, id: newMembershipId },
    });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('ONLINE_READY');
    expect(mocks.registerDevice).toHaveBeenCalledWith(
      expect.anything(),
      actor,
      shop,
      device,
      newMembershipId,
    );
    expect(await db.accountBindings.get('current')).toMatchObject({
      membershipId: newMembershipId,
      status: 'active',
      enrollment: 'enrolled',
      verifiedAt: instant,
    });
  });

  it('does not grant a first-ever offline device a binding or device identity', async () => {
    const db = await createDb();
    mocks.verifyMembership.mockResolvedValue({ kind: 'retryable_failure' });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('NEEDS_VERIFICATION');
    expect(await db.accountBindings.count()).toBe(0);
    expect(await db.syncMetadata.count()).toBe(0);
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it('enters online ready after a retryable sync block only when final pull and rebase complete', async () => {
    const db = await createDb();
    mocks.sync.mockImplementationOnce(async () => {
      mocks.callOrder.push('sync');
      return { processed: 0, blockReason: 'retry_wait' };
    });
    const result = await coordinateStartup({ client: {} as never, db, now: () => now });
    expect(result.state).toBe('ONLINE_READY');
    expect(result.syncResult).toEqual({ processed: 0, blockReason: 'retry_wait' });
    expect(result.pullResult).toBe('completed');
    expect(mocks.callOrder).toEqual(['membership', 'enroll', 'sync', 'pull']);
  });
});
