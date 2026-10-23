import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startupCapabilities } from '@avyl/sync';
import {
  enqueueOperation as persistEnqueueOperation,
  claimDeviceLaneHead,
  countUnresolvedOperations,
  getDependencies,
  getDependents,
  getDeviceState,
  dependencyState,
  getActorOperation,
  getActorResult,
  getUnresolvedOperations,
  getSnapshot,
  hasUnresolvedOperations,
  listLegacyOutboxRowsForMigrationAttention,
  LocalResultConflictError,
  OfflineEnqueueDeniedError,
  StaleLeaseWriteError,
  persistResult as persistResultWithFence,
  putSnapshot,
  recoverExpiredLeases,
  reserveOnlineOperationSequence,
} from './outbox-repository';
import type { EnqueueInput } from './outbox-repository';
import { LOCAL_DATABASE_VERSION, ShopLocalDatabase } from './database';
import { beginDurableLogout, noteLiveAuthIdentity } from './auth-context';
import { AppUpdateRequiredError, StorageUnavailableError } from './storage-errors';
import { resetRuntimeOfflineCreationForTests } from './runtime-authority';
import { resetRuntimeClockForTests } from './runtime-clock';
import {
  enqueueAtTestTime,
  enqueueAuthorizedTestOperation,
  setTestAuthIdentity,
  persistClaimedResultForTest,
  seedInitializedPhysicalStockForTest,
} from '../../test/support/enqueue';

const enqueueOperation = (
  database: ShopLocalDatabase,
  input: Omit<EnqueueInput, 'authorization'> | EnqueueInput,
  now?: string,
) => enqueueAuthorizedTestOperation(persistEnqueueOperation, database, input, now);
const persistResult = (
  database: ShopLocalDatabase,
  shopId: string,
  actorId: string,
  operationId: string,
  response: unknown,
  leaseFence?: { readonly leaseOwner: string; readonly attemptCount: number },
) =>
  leaseFence
    ? persistResultWithFence(database, shopId, actorId, operationId, response, leaseFence)
    : persistClaimedResultForTest(database, shopId, actorId, operationId, response);

describe('local database foundation', () => {
  const dbPrefix = 'avyl-test-' + Math.random().toString(36).slice(2);
  let db: ShopLocalDatabase;
  const peerDbs: ShopLocalDatabase[] = [];

  beforeEach(() => {
    db = new ShopLocalDatabase(`${dbPrefix}-${Math.random().toString(36).slice(2)}`);
  });

  afterEach(async () => {
    db.close();
    if (db.outdated) {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.deleteDatabase(db.name);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('Database cleanup was blocked.'));
      });
    } else {
      await db.delete();
    }
    await Promise.all(
      peerDbs.splice(0).map(async (peer) => {
        peer.close();
        await peer.delete();
      }),
    );
  });

  it('opens at the explicit version with conceptual stores available', async () => {
    await db.open();
    expect(db.verno).toBe(LOCAL_DATABASE_VERSION);
    expect(db.tables.map((table) => table.name)).toEqual([
      'referenceSnapshots',
      'sessions',
      'outbox',
      'acknowledgements',
      'syncMetadata',
      'stockProjectionState',
      'cashProjectionState',
      'customerReferences',
      'catalogueProducts',
      'deviceStates',
      'dependencies',
      'operationResults',
      'snapshots',
      'accountBindings',
      'deviceClock',
      'authContexts',
      'deviceLaneMetadata',
      'creditRecoveryClaims',
      'pendingCreditFences',
      'expenseAttempts',
      'inventoryOperationAttempts',
      'inventoryAttemptRecoveryIndex',
      'stockCountDrafts',
      'resolutionCommandAttempts',
    ]);
  });

  it('upgrades v14 outbox provenance to unavailable without inferring a historical authority timestamp', async () => {
    const legacy = new Dexie(db.name);
    legacy.version(14).stores({
      outbox:
        'id, updatedAt, shopId, actorId, deviceId, localSequence, deliveryState, businessOutcome, &[shopId+operationId], &[shopId+deviceId+localSequence], [shopId+actorId+deliveryState]',
      accountBindings: 'id',
    });
    const row = {
      id: 'A1100000-0000-4000-8000-000000000001:C1100000-0000-4000-8000-000000000001',
      envelopeVersion: 1,
      operationId: 'C1100000-0000-4000-8000-000000000001',
      operationType: 'worker_expense.create',
      payloadVersion: 1,
      shopId: 'A1100000-0000-4000-8000-000000000001',
      actorId: 'B1100000-0000-4000-8000-000000000001',
      deviceId: 'D1100000-0000-4000-8000-000000000001',
      localSequence: 19,
      shopSessionId: 'E1100000-0000-4000-8000-000000000001',
      clientCreatedAt: '2025-01-02T03:04:05.000Z',
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload: { amountCents: '500', categoryCode: 'supplies' },
      actorMembershipId: 'F1100000-0000-4000-8000-000000000001',
      deliveryState: 'QUEUED',
      businessOutcome: 'NONE',
      leaseOwner: null,
      leaseExpiresAt: null,
      attemptCount: 0,
      nextRetryAt: null,
      lastAttemptAt: null,
      lastTransportClass: null,
      lastTransportMessageCode: null,
      createdAt: '2025-01-02T03:04:06.000Z',
    };
    await legacy.open();
    await legacy.table('outbox').put(row);
    await legacy.table('accountBindings').put({
      id: 'current',
      verifiedAt: '2026-10-14T08:00:00.000Z',
    });
    legacy.close();

    await db.open();
    expect(db.verno).toBe(LOCAL_DATABASE_VERSION);
    expect(await db.outbox.get(row.id)).toMatchObject({
      ...row,
      authorityVerifiedAt: null,
    });
    expect(await db.accountBindings.get('current')).toMatchObject({
      verifiedAt: '2026-10-14T08:00:00.000Z',
    });
    expect(await db.outbox.get(row.id)).toMatchObject({
      actorId: row.actorId,
      actorMembershipId: row.actorMembershipId,
      deviceId: row.deviceId,
      shopId: row.shopId,
      shopSessionId: row.shopSessionId,
      localSequence: row.localSequence,
      operationId: row.operationId,
      clientCreatedAt: row.clientCreatedAt,
      createdAt: row.createdAt,
    });
  });

  it('upgrades v9 to v10 without losing operational state or the primary recovery claim', async () => {
    const shop = 'A7000000-0000-4000-8000-000000000001';
    const actor = 'B7000000-0000-4000-8000-000000000001';
    const operation = 'C7000000-0000-4000-8000-000000000001';
    const v9 = new Dexie(db.name);
    v9.version(9).stores({
      referenceSnapshots: 'id, shopId, updatedAt',
      sessions: 'id, shopId, state, businessDate, updatedAt, serverSyncedAt',
      outbox:
        'id, updatedAt, shopId, actorId, deviceId, localSequence, deliveryState, businessOutcome, &[shopId+operationId], &[shopId+deviceId+localSequence], [shopId+actorId+deliveryState]',
      acknowledgements: 'id, shopId, operationId, updatedAt',
      syncMetadata: 'id, shopId, updatedAt',
      stockProjectionState: 'id, shopId, updatedAt',
      cashProjectionState: 'id, shopId, updatedAt',
      customerReferences: 'id, shopId, updatedAt',
      catalogueProducts: 'id, shopId, isActive, name',
      deviceStates: 'id, &[shopId+deviceId]',
      dependencies:
        'id, shopId, operationId, dependsOnOperationId, &[shopId+operationId+dependsOnOperationId], [shopId+operationId], [shopId+dependsOnOperationId]',
      operationResults: 'id, shopId, operationId, businessOutcome, &[shopId+operationId]',
      snapshots: 'id, shopId, resourceType, fetchedAt, &[shopId+resourceType+id]',
      accountBindings: 'id, userId, shopId, membershipId, deviceId, status',
      deviceClock: 'id, deviceId',
      authContexts: 'id, userId, status, generation',
      deviceLaneMetadata:
        'id, shopId, deviceId, actorId, actorMembershipId, localSequence, deliveryState, &[shopId+deviceId+localSequence]',
      creditRecoveryClaims: 'id, shopId, actorId, updatedAt',
    });
    await v9.open();
    await v9.table('outbox').put({
      id: 'v9-outbox',
      shopId: shop,
      actorId: actor,
      operationId: operation,
      deviceId: 'D7000000-0000-4000-8000-000000000001',
      localSequence: 41,
      deliveryState: 'LEASED',
      leaseOwner: 'v9-lease',
      updatedAt: new Date().toISOString(),
    });
    await v9.table('sessions').put({ id: 'v9-session', shopId: shop, state: 'active' });
    await v9.table('syncMetadata').put({
      id: 'v9-sequence',
      shopId: shop,
      value: 42,
      updatedAt: new Date().toISOString(),
    });
    await v9.table('deviceStates').put({
      id: `${shop}:D7000000-0000-4000-8000-000000000001`,
      shopId: shop,
      deviceId: 'D7000000-0000-4000-8000-000000000001',
      nextLocalSequence: 42,
      createdAt: new Date().toISOString(),
    });
    await v9.table('creditRecoveryClaims').put({
      id: `${shop}:${actor}`,
      shopId: shop,
      actorId: actor,
      pointerKind: 'operation',
      pointerId: operation,
      updatedAt: new Date().toISOString(),
    });
    await v9.table('authContexts').put({
      id: 'current',
      schemaVersion: 1,
      userId: null,
      status: 'signed_out',
      generation: 8,
      operationalState: 'unready',
    });
    v9.close();

    await db.open();
    expect(db.verno).toBe(LOCAL_DATABASE_VERSION);
    expect(await db.outbox.get('v9-outbox')).toMatchObject({ deliveryState: 'LEASED' });
    expect(await db.sessions.get('v9-session')).toMatchObject({ state: 'active' });
    expect(await db.syncMetadata.get('v9-sequence')).toMatchObject({ value: 42 });
    expect(await db.deviceStates.get(`${shop}:D7000000-0000-4000-8000-000000000001`)).toMatchObject(
      {
        nextLocalSequence: 42,
      },
    );
    expect(await db.creditRecoveryClaims.get(`${shop}:${actor}`)).toMatchObject({
      pointerKind: 'operation',
      pointerId: operation,
    });
    expect(await db.authContexts.get('current')).toMatchObject({
      userId: null,
      status: 'signed_out',
      logoutIntent: 'complete',
      signInAttempt: null,
    });
    expect(await db.pendingCreditFences.count()).toBe(0);
  });

  it('upgrades v10 to v11 additively, keeping every prior store and adding expenseAttempts', async () => {
    const shop = 'A8000000-0000-4000-8000-000000000001';
    const actor = 'B8000000-0000-4000-8000-000000000001';
    const v10 = new Dexie(db.name);
    v10.version(10).stores({
      referenceSnapshots: 'id, shopId, updatedAt',
      sessions: 'id, shopId, state, businessDate, updatedAt, serverSyncedAt',
      outbox:
        'id, updatedAt, shopId, actorId, deviceId, localSequence, deliveryState, businessOutcome, &[shopId+operationId], &[shopId+deviceId+localSequence], [shopId+actorId+deliveryState]',
      acknowledgements: 'id, shopId, operationId, updatedAt',
      syncMetadata: 'id, shopId, updatedAt',
      stockProjectionState: 'id, shopId, updatedAt',
      cashProjectionState: 'id, shopId, updatedAt',
      customerReferences: 'id, shopId, updatedAt',
      catalogueProducts: 'id, shopId, isActive, name',
      deviceStates: 'id, &[shopId+deviceId]',
      dependencies:
        'id, shopId, operationId, dependsOnOperationId, &[shopId+operationId+dependsOnOperationId], [shopId+operationId], [shopId+dependsOnOperationId]',
      operationResults: 'id, shopId, operationId, businessOutcome, &[shopId+operationId]',
      snapshots: 'id, shopId, resourceType, fetchedAt, &[shopId+resourceType+id]',
      accountBindings: 'id, userId, shopId, membershipId, deviceId, status',
      deviceClock: 'id, deviceId',
      authContexts: 'id, userId, status, generation',
      deviceLaneMetadata:
        'id, shopId, deviceId, actorId, actorMembershipId, localSequence, deliveryState, &[shopId+deviceId+localSequence]',
      creditRecoveryClaims: 'id, shopId, actorId, updatedAt',
      pendingCreditFences:
        'id, shopId, actorId, operationId, createdAt, [shopId+actorId], &[shopId+actorId+operationId]',
    });
    await v10.open();
    await v10.table('outbox').put({
      id: 'v10-outbox',
      shopId: shop,
      actorId: actor,
      operationId: 'C8000000-0000-4000-8000-000000000001',
      deviceId: 'D8000000-0000-4000-8000-000000000001',
      localSequence: 7,
      deliveryState: 'QUEUED',
      updatedAt: new Date().toISOString(),
    });
    await v10.table('pendingCreditFences').put({
      id: 'v10-fence',
      shopId: shop,
      actorId: actor,
      operationId: 'C8000000-0000-4000-8000-000000000002',
      createdAt: new Date().toISOString(),
    });
    v10.close();

    await db.open();
    expect(db.verno).toBe(LOCAL_DATABASE_VERSION);
    expect(await db.outbox.get('v10-outbox')).toMatchObject({ deliveryState: 'QUEUED' });
    expect(await db.pendingCreditFences.get('v10-fence')).toMatchObject({ shopId: shop });
    expect(await db.expenseAttempts.count()).toBe(0);
    await db.expenseAttempts.add({
      shopId: shop,
      actorId: actor,
      attemptId: 'E8000000-0000-4000-8000-000000000001',
      createdUnderMembershipId: 'F8000000-0000-4000-8000-000000000001',
      sessionId: 'A9000000-0000-4000-8000-000000000001',
      operationId: 'C9000000-0000-4000-8000-000000000001',
      expenseId: 'D9000000-0000-4000-8000-000000000001',
      categoryCode: 'supplies',
      description: 'Supplies',
      amountCents: '500',
      paymentSource: 'till_cash',
      state: 'PREPARED',
      createdAt: new Date().toISOString(),
      queuedAt: null,
    });
    expect(
      await db.expenseAttempts
        .where('[shopId+actorId+state]')
        .equals([shop, actor, 'PREPARED'])
        .count(),
    ).toBe(1);
  });

  it('closes an outdated connection, preserves rows, and fails operational writes closed', async () => {
    const row = await enqueueOperation(db, request());
    const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
      const upgrade = indexedDB.open(db.name, (LOCAL_DATABASE_VERSION + 1) * 10);
      upgrade.onupgradeneeded = () => undefined;
      upgrade.onerror = () => reject(upgrade.error);
      upgrade.onsuccess = () => resolve(upgrade.result);
    });
    expect(db.outdated).toBe(true);
    expect(db.isOpen()).toBe(false);
    await expect(db.openSafely()).rejects.toBeInstanceOf(AppUpdateRequiredError);
    await expect(
      enqueueOperation(db, request({ operationId: crypto.randomUUID() })),
    ).rejects.toBeInstanceOf(AppUpdateRequiredError);
    const preservedCount = await new Promise<number>((resolve, reject) => {
      const transaction = upgraded.transaction('outbox', 'readonly');
      const count = transaction.objectStore('outbox').count();
      count.onsuccess = () => resolve(count.result);
      count.onerror = () => reject(count.error);
    });
    expect(preservedCount).toBe(1);
    expect(row.operationId).toBeDefined();
    upgraded.close();
  });

  it('upgrades v11 to v12 additively: legacy projections read as contract v1, new attempt stores work', async () => {
    const shop = 'A8100000-0000-4000-8000-000000000001';
    const actor = 'B8100000-0000-4000-8000-000000000001';
    const v11 = new Dexie(db.name);
    v11.version(11).stores({
      outbox:
        'id, updatedAt, shopId, actorId, deviceId, localSequence, deliveryState, businessOutcome, &[shopId+operationId], &[shopId+deviceId+localSequence], [shopId+actorId+deliveryState]',
      snapshots: 'id, shopId, resourceType, fetchedAt, &[shopId+resourceType+id]',
      expenseAttempts: '[shopId+actorId+attemptId], [shopId+actorId+state], [shopId+operationId]',
    });
    await v11.open();
    await v11.table('outbox').put({
      id: 'v11-outbox',
      shopId: shop,
      actorId: actor,
      operationId: 'C8100000-0000-4000-8000-000000000001',
      deviceId: 'D8100000-0000-4000-8000-000000000001',
      localSequence: 3,
      deliveryState: 'QUEUED',
      updatedAt: new Date().toISOString(),
    });
    await v11.table('snapshots').put({
      id: `${shop}:worker_projection`,
      shopId: shop,
      resourceType: 'worker_projection',
      payload: { legacy: true },
      fetchedAt: new Date().toISOString(),
    });
    v11.close();

    await db.open();
    expect(db.verno).toBe(LOCAL_DATABASE_VERSION);
    expect(await db.outbox.get('v11-outbox')).toMatchObject({
      deliveryState: 'QUEUED',
      localSequence: 3,
    });
    expect(await db.snapshots.get(`${shop}:worker_projection`)).toMatchObject({
      contractVersion: 1,
      payload: { legacy: true },
    });
    await db.inventoryOperationAttempts.add({
      shopId: shop,
      actorId: actor,
      attemptId: 'E8100000-0000-4000-8000-000000000001',
      operationId: 'C8100000-0000-4000-8000-000000000002',
      operationType: 'purchase.receive',
      payloadVersion: 1,
      deviceId: 'D8100000-0000-4000-8000-000000000001',
      localSequence: 4,
      shopSessionId: 'A9100000-0000-4000-8000-000000000001',
      membershipId: 'F8100000-0000-4000-8000-000000000001',
      envelope: {},
      state: 'PREPARED',
      terminalOutcome: null,
      resultCode: null,
      createdAt: new Date().toISOString(),
      submittedAt: null,
      closedAt: null,
    });
    expect(
      await db.inventoryOperationAttempts
        .where('[shopId+actorId+state]')
        .equals([shop, actor, 'PREPARED'])
        .count(),
    ).toBe(1);
    await db.inventoryAttemptRecoveryIndex.add({
      shopId: shop,
      attemptId: 'E8100000-0000-4000-8000-000000000001',
      operationId: 'C8100000-0000-4000-8000-000000000002',
      operationType: 'purchase.receive',
      originActorId: actor,
      deviceId: 'D8100000-0000-4000-8000-000000000001',
      state: 'PREPARED',
      ownerState: 'open',
      createdAt: new Date().toISOString(),
      submittedAt: null,
      safeStatusCode: null,
    });
    expect(
      await db.inventoryAttemptRecoveryIndex
        .where('[shopId+ownerState]')
        .equals([shop, 'open'])
        .count(),
    ).toBe(1);
  });

  it('preserves pending data through the non-destructive upgrade', async () => {
    const migratedShopId = 'A7000000-0000-4000-8000-000000000001';
    const oldDb = new Dexie(db.name);
    oldDb.version(1).stores({
      referenceSnapshots: 'id, updatedAt',
      sessions: 'id, updatedAt',
      outbox: 'id, updatedAt',
      acknowledgements: 'id, updatedAt',
      syncMetadata: 'id, updatedAt',
      stockProjectionState: 'id, updatedAt',
      cashProjectionState: 'id, updatedAt',
      customerReferences: 'id, updatedAt',
    });
    oldDb.version(2).stores({});
    oldDb.version(3).stores({
      referenceSnapshots: 'id, updatedAt',
      sessions: 'id, shopId, state, businessDate, updatedAt, serverSyncedAt',
      outbox: 'id, updatedAt',
      acknowledgements: 'id, updatedAt',
      syncMetadata: 'id, updatedAt',
      stockProjectionState: 'id, updatedAt',
      cashProjectionState: 'id, updatedAt',
      customerReferences: 'id, updatedAt',
    });
    oldDb.version(4).stores({
      referenceSnapshots: 'id, updatedAt',
      sessions: 'id, shopId, state, businessDate, updatedAt, serverSyncedAt',
      outbox: 'id, updatedAt',
      acknowledgements: 'id, updatedAt',
      syncMetadata: 'id, updatedAt',
      stockProjectionState: 'id, updatedAt',
      cashProjectionState: 'id, updatedAt',
      customerReferences: 'id, updatedAt',
      catalogueProducts: 'id, shopId, isActive, name',
    });
    await oldDb.open();
    await oldDb.table('outbox').put({
      id: 'synthetic-pending-record',
      updatedAt: '2026-01-01T00:00:00Z',
    });
    const deviceId = '54A00000-0000-4000-8000-000000000001';
    await oldDb.table('syncMetadata').put({
      id: `device_identity:${migratedShopId}`,
      updatedAt: '2026-01-01T00:00:00Z',
      value: deviceId,
    });
    await oldDb.table('syncMetadata').put({
      id: `local_sequence:${migratedShopId}:${deviceId}`,
      updatedAt: '2026-01-02T00:00:00Z',
      value: 41,
    });
    await oldDb.table('referenceSnapshots').put({
      id: 'catalogue-snapshot-v4',
      updatedAt: '2026-01-02T00:00:00Z',
      shopId: 'shop-a',
      payload: [{ id: 'product-v4' }],
    });
    await oldDb.table('stockProjectionState').put({
      id: 'inventory-projection-v4',
      updatedAt: '2026-01-02T00:00:00Z',
      shopId: 'shop-a',
      quantity: '2',
    });
    await oldDb.table('cashProjectionState').put({
      id: 'cash-projection-v4',
      updatedAt: '2026-01-02T00:00:00Z',
      shopId: 'shop-a',
      cents: '2000',
    });
    await oldDb.table('sessions').put({
      id: 'session-v4',
      shopId: 'shop-a',
      state: 'active',
      businessDate: '2026-01-01',
      openedAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      serverSyncedAt: '2026-01-01T00:00:00Z',
    });
    await oldDb.table('catalogueProducts').put({
      id: 'product-v4',
      shopId: 'shop-a',
      name: 'Item',
      kind: 'physical',
      unitCode: 'each',
      unitMaxDecimals: 0,
      pricingMode: 'fixed',
      isActive: true,
      priceId: null,
      priceCents: null,
      priceEffectiveFrom: null,
      updatedAt: '2026-01-01T00:00:00Z',
      fetchedAt: '2026-01-01T00:00:00Z',
    });
    expect(await oldDb.table('referenceSnapshots').get('catalogue-snapshot-v4')).toBeDefined();
    oldDb.close();

    const upgraded = new ShopLocalDatabase(db.name);
    await upgraded.open();
    expect(await upgraded.outbox.get('synthetic-pending-record')).toEqual({
      id: 'synthetic-pending-record',
      updatedAt: '2026-01-01T00:00:00Z',
      authorityVerifiedAt: null,
    });
    expect(
      await upgraded.deviceStates.get(`${migratedShopId.toLowerCase()}:${deviceId.toLowerCase()}`),
    ).toMatchObject({
      shopId: migratedShopId.toLowerCase(),
      deviceId: deviceId.toLowerCase(),
      nextLocalSequence: 42,
    });
    expect(await upgraded.referenceSnapshots.get('catalogue-snapshot-v4')).toBeDefined();
    expect(await upgraded.stockProjectionState.get('inventory-projection-v4')).toBeDefined();
    expect(await upgraded.cashProjectionState.get('cash-projection-v4')).toBeDefined();
    const resumed = await enqueueOperation(
      upgraded,
      request({ shopId: migratedShopId, operationId: '55000000-0000-4000-8000-000000000094' }),
    );
    expect(resumed).toMatchObject({
      deviceId: deviceId.toLowerCase(),
      localSequence: 42,
      shopId: migratedShopId.toLowerCase(),
    });
    expect(await upgraded.sessions.get('session-v4')).toBeDefined();
    expect(await upgraded.catalogueProducts.get('product-v4')).toBeDefined();
    expect(await upgraded.referenceSnapshots.get('catalogue-snapshot-v4')).toBeUndefined();
    expect(await upgraded.stockProjectionState.get('inventory-projection-v4')).toBeUndefined();
    expect(await upgraded.cashProjectionState.get('cash-projection-v4')).toBeUndefined();
    await upgraded.sessions.put({
      id: 's1',
      shopId: 'shop1',
      state: 'open',
      businessDate: '2026-01-01',
      openedAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      serverSyncedAt: '2026-01-01T00:00:00Z',
    });
    expect(await upgraded.sessions.get('s1')).toMatchObject({
      state: 'open',
      businessDate: '2026-01-01',
    });
    upgraded.close();
  });

  const ids = {
    operationId: '55000000-0000-4000-8000-000000000001',
    actorId: '56000000-0000-4000-8000-000000000001',
    shopId: '57000000-0000-4000-8000-000000000001',
    sessionId: '58000000-0000-4000-8000-000000000001',
    saleId: '59000000-0000-4000-8000-000000000001',
    lineId: '5a000000-0000-4000-8000-000000000001',
    productId: '5b000000-0000-4000-8000-000000000001',
    priceId: '5c000000-0000-4000-8000-000000000001',
    paymentId: '5d000000-0000-4000-8000-000000000001',
  };
  const salePayload = {
    saleId: ids.saleId,
    lines: [
      {
        lineId: ids.lineId,
        productId: ids.productId,
        pricingMode: 'fixed',
        quantityThousandths: '1000',
        priceId: ids.priceId,
        expectedLineTotalCents: '1200',
      },
    ],
    payments: [{ paymentId: ids.paymentId, method: 'cash', amountCents: '1200' }],
  };
  const request = (changes: Record<string, unknown> = {}) => ({
    operationId: ids.operationId,
    operationType: 'sale.create',
    payloadVersion: 2,
    shopId: ids.shopId,
    actorId: ids.actorId,
    shopSessionId: ids.sessionId,
    dependencyIds: [],
    payload: salePayload,
    catalogueProductKinds: { [ids.productId]: 'physical' as const },
    ...changes,
  });
  const makeLegacyAuthorityUnavailable = async (row: { readonly id: string }) => {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.backendDB().transaction('outbox', 'readwrite');
      const store = transaction.objectStore('outbox');
      const get = store.get(row.id);
      get.onsuccess = () => {
        store.put({ ...get.result, authorityVerifiedAt: null });
      };
      get.onerror = () => reject(get.error);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error('Legacy row write aborted.'));
    });
  };
  const letterIds = {
    shopId: 'A7000000-0000-4000-8000-000000000001',
    actorId: 'A6000000-0000-4000-8000-000000000001',
    sessionId: 'A8000000-0000-4000-8000-000000000001',
    operationId: 'A5000000-0000-4000-8000-000000000001',
  };
  const terminalResponse = (
    operationId: string,
    state: 'accepted' | 'rejected' | 'needs_attention',
    code: string,
    replayed = false,
  ) => ({
    kind: 'result',
    operationId,
    state,
    code,
    metadata: {},
    payloadHash: 'a'.repeat(64),
    receivedAt: '2026-10-02T00:00:00Z',
    processedAt: '2026-10-02T00:00:01Z',
    replayed,
  });

  it('atomically queues eligible records and survives database reopen', async () => {
    const row = await enqueueOperation(db, request());
    await expect(db.outbox.update(row.id, { payload: {} })).rejects.toThrow(
      'semantic fields are immutable',
    );
    await expect(db.outbox.delete(row.id)).rejects.toThrow('cannot be deleted');
    await expect(
      db.outbox.update(row.id, { lastTransportMessageCode: 'raw network response body' }),
    ).rejects.toThrow('bounded stable code');
    await expect(db.outbox.put({ ...row, payload: {} })).rejects.toThrow(
      'semantic fields are immutable',
    );
    db.close();
    await db.open();
    expect(await db.outbox.get(row.id)).toMatchObject({
      operationId: ids.operationId,
      localSequence: 1,
      deliveryState: 'QUEUED',
      businessOutcome: 'NONE',
      timezone: 'Africa/Johannesburg',
      clientCreatedAt: expect.any(String),
    });
    expect(await db.deviceStates.get(`${ids.shopId}:${row.deviceId}`)).toMatchObject({
      nextLocalSequence: 2,
    });
  });

  it('denies new offline work after runtime restart while preserving the old immutable operation', async () => {
    const fixedNow = '2026-10-09T12:00:00.000Z';
    const original = await enqueueOperation(db, request(), fixedNow);
    await makeLegacyAuthorityUnavailable(original);
    const context = await db.authContexts.get('current');
    expect(context).toBeDefined();
    resetRuntimeOfflineCreationForTests();
    resetRuntimeClockForTests();
    const authorization = {
      state: 'OFFLINE_READY' as const,
      capabilities: startupCapabilities('OFFLINE_READY', 'worker'),
      userId: ids.actorId,
      membershipId: ids.actorId,
      deviceId: original.deviceId,
      authGeneration: context!.generation,
    };
    await expect(
      enqueueAtTestTime(
        db,
        { ...request({ operationId: '55000000-0000-4000-8000-000000000299' }), authorization },
        fixedNow,
      ),
    ).rejects.toBeInstanceOf(OfflineEnqueueDeniedError);
    expect(await db.outbox.get(original.id)).toMatchObject({
      operationId: original.operationId,
      actorId: ids.actorId,
      shopSessionId: ids.sessionId,
      localSequence: original.localSequence,
      deliveryState: 'QUEUED',
      authorityVerifiedAt: null,
    });
    expect(await db.outbox.count()).toBe(1);
  });
  it('does not allocate an offline operation when Web Locks are unavailable', async () => {
    const locks = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    try {
      await expect(enqueueOperation(db, request())).rejects.toMatchObject({
        code: 'OFFLINE_ENQUEUE_DENIED',
        diagnostic: 'web_locks_unavailable',
      });
    } finally {
      if (locks) Object.defineProperty(navigator, 'locks', locks);
    }
    expect(await db.outbox.count()).toBe(0);
    expect(await db.deviceStates.toArray()).toMatchObject([{ nextLocalSequence: 1 }]);
  });
  it('does not claim an operation when Web Locks are unavailable', async () => {
    const row = await enqueueOperation(db, request());
    const locks = Object.getOwnPropertyDescriptor(navigator, 'locks');
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    try {
      const generation = (await db.authContexts.get('current'))!.generation;
      const claim = await claimDeviceLaneHead(
        db,
        row.shopId,
        row.actorId,
        row.deviceId,
        'unsupported-browser-attempt',
        '2026-10-09T12:00:00.000Z',
        60_000,
        {
          expectedGeneration: generation,
          ...(row.actorMembershipId ? { membershipId: row.actorMembershipId } : {}),
        },
      );
      expect(claim).toMatchObject({ kind: 'unsupported' });
    } finally {
      if (locks) Object.defineProperty(navigator, 'locks', locks);
    }
    expect(await db.outbox.get(row.id)).toMatchObject({
      deliveryState: 'QUEUED',
      attemptCount: 0,
    });
  });
  it('shares one sequence across actors, isolates shops, and handles duplicate/conflicting IDs', async () => {
    const first = await enqueueOperation(db, request());
    expect(await enqueueOperation(db, request())).toEqual(first);
    await expect(
      enqueueOperation(
        db,
        request({ payload: { ...salePayload, saleId: '5e000000-0000-4000-8000-000000000001' } }),
      ),
    ).rejects.toThrow('Operation ID conflict');
    const second = await enqueueOperation(
      db,
      request({
        operationId: '55000000-0000-4000-8000-000000000002',
        actorId: '56000000-0000-4000-8000-000000000002',
      }),
    );
    expect(second.deviceId).toBe(first.deviceId);
    expect(second.localSequence).toBe(first.localSequence + 1);
    const otherShop = await enqueueOperation(
      db,
      request({
        shopId: '57000000-0000-4000-8000-000000000002',
        actorId: '56000000-0000-4000-8000-000000000002',
      }),
    );
    expect(otherShop.operationId).toBe(first.operationId);
    expect(await countUnresolvedOperations(db, ids.shopId, ids.actorId)).toBe(1);
    expect(
      await hasUnresolvedOperations(db, ids.shopId, '56000000-0000-4000-8000-000000000002'),
    ).toBe(true);
    expect(await countUnresolvedOperations(db, otherShop.shopId, ids.actorId)).toBe(0);
  });

  it('reserves the shared online-only sequence without creating an outbox operation', async () => {
    const first = await enqueueOperation(db, request());
    const auth = (await db.authContexts.get('current'))!;
    const reserved = await reserveOnlineOperationSequence({
      db,
      shopId: ids.shopId,
      sessionId: ids.sessionId,
      role: 'worker',
      authorization: {
        state: 'ONLINE_READY',
        capabilities: startupCapabilities('ONLINE_READY', 'worker'),
        userId: ids.actorId,
        membershipId: first.actorMembershipId!,
        deviceId: first.deviceId,
        authGeneration: auth.generation,
      },
    });
    expect(reserved).toBe(first.localSequence + 1);
    expect(await db.outbox.count()).toBe(1);
    expect(await db.deviceStates.get(`${ids.shopId}:${first.deviceId}`)).toMatchObject({
      nextLocalSequence: reserved + 1,
    });
    const next = await enqueueOperation(
      db,
      request({ operationId: '55000000-0000-4000-8000-000000000205' }),
    );
    expect(next.localSequence).toBe(reserved + 1);
  });
  it('canonicalizes operation, shop, actor, session, and device UUID boundaries before enqueue', async () => {
    const lower = Object.fromEntries(
      Object.entries(letterIds).map(([key, value]) => [key, value.toLowerCase()]),
    );
    const externalDeviceId = 'A9000000-0000-4000-8000-000000000001';
    await db.syncMetadata.put({
      id: `device_identity:${lower.shopId!}`,
      shopId: lower.shopId!,
      updatedAt: '2026-10-09T00:00:00.000Z',
      value: externalDeviceId,
    });
    const first = await enqueueOperation(
      db,
      request({
        operationId: lower.operationId,
        shopId: lower.shopId,
        actorId: lower.actorId,
        shopSessionId: lower.sessionId,
      }),
    );
    const replay = await enqueueOperation(
      db,
      request({
        operationId: letterIds.operationId,
        shopId: letterIds.shopId,
        actorId: letterIds.actorId,
        shopSessionId: letterIds.sessionId,
      }),
    );
    expect(replay.id).toBe(first.id);
    expect(replay.localSequence).toBe(1);
    expect(await db.outbox.where('shopId').equals(lower.shopId!).count()).toBe(1);
    await expect(
      enqueueOperation(
        db,
        request({
          operationId: letterIds.operationId,
          shopId: letterIds.shopId,
          actorId: letterIds.actorId,
          shopSessionId: letterIds.sessionId,
          payload: { ...salePayload, saleId: '5e000000-0000-4000-8000-000000000001' },
        }),
      ),
    ).rejects.toThrow('Operation ID conflict');
    const next = await enqueueOperation(
      db,
      request({
        operationId: 'A5000000-0000-4000-8000-000000000002',
        shopId: letterIds.shopId,
        actorId: letterIds.actorId.toLowerCase(),
        shopSessionId: letterIds.sessionId.toLowerCase(),
      }),
    );
    expect(next).toMatchObject({
      shopId: lower.shopId,
      actorId: lower.actorId,
      shopSessionId: lower.sessionId,
      localSequence: 2,
      deviceId: externalDeviceId.toLowerCase(),
    });
    expect(
      await getDeviceState(db, letterIds.shopId.toUpperCase(), externalDeviceId.toUpperCase()),
    ).toMatchObject({
      shopId: lower.shopId,
      deviceId: externalDeviceId.toLowerCase(),
    });
    expect(await db.deviceStates.count()).toBe(1);
    expect(
      await getActorOperation(db, letterIds.shopId, letterIds.actorId, letterIds.operationId),
    ).toEqual(first);
    expect(await getUnresolvedOperations(db, letterIds.shopId, letterIds.actorId)).toHaveLength(2);
  });
  it('canonicalizes dependency edges and resolves case-variant prerequisite IDs', async () => {
    const prerequisiteId = 'A5000000-0000-4000-8000-000000000010';
    const prerequisite = await enqueueOperation(
      db,
      request({
        operationId: prerequisiteId.toLowerCase(),
        shopId: letterIds.shopId.toLowerCase(),
        actorId: letterIds.actorId.toLowerCase(),
        shopSessionId: letterIds.sessionId.toLowerCase(),
      }),
    );
    await persistResult(
      db,
      letterIds.shopId,
      letterIds.actorId,
      prerequisiteId,
      terminalResponse(prerequisiteId.toUpperCase(), 'accepted', 'sale_recorded'),
    );
    const dependent = await enqueueOperation(
      db,
      request({
        operationId: 'A5000000-0000-4000-8000-000000000011',
        shopId: letterIds.shopId,
        actorId: letterIds.actorId,
        shopSessionId: letterIds.sessionId,
        dependencyIds: [prerequisiteId.toUpperCase()],
      }),
    );
    expect(dependent.dependencyIds).toEqual([prerequisiteId.toLowerCase()]);
    expect(
      await getDependencies(db, letterIds.shopId, dependent.operationId.toUpperCase()),
    ).toMatchObject([
      {
        operationId: dependent.operationId.toLowerCase(),
        dependsOnOperationId: prerequisite.operationId.toLowerCase(),
      },
    ]);
    expect(await getDependents(db, letterIds.shopId, prerequisiteId.toUpperCase())).toHaveLength(1);
    expect(await dependencyState(db, letterIds.shopId, dependent.operationId)).toBe('ALL_ACCEPTED');
    await expect(
      enqueueOperation(
        db,
        request({
          operationId: 'A5000000-0000-4000-8000-000000000012',
          shopId: letterIds.shopId,
          actorId: letterIds.actorId,
          shopSessionId: letterIds.sessionId,
          dependencyIds: [prerequisiteId.toLowerCase(), prerequisiteId.toUpperCase()],
        }),
      ),
    ).rejects.toThrow('unique after UUID normalization');
  });
  it('keeps the first terminal server result immutable except for exact replay metadata', async () => {
    const cases = [
      [
        'A5000000-0000-4000-8000-000000000020',
        'accepted',
        'sale_recorded',
        'rejected',
        'sale_rejected',
        'accepted',
      ],
      [
        'A5000000-0000-4000-8000-000000000021',
        'rejected',
        'invalid_payload',
        'accepted',
        'sale_recorded',
        'rejected',
      ],
      [
        'A5000000-0000-4000-8000-000000000022',
        'needs_attention',
        'session_not_active',
        'accepted',
        'sale_recorded',
        'needs_attention',
      ],
    ] as const;
    for (const [
      operationId,
      initialState,
      initialCode,
      nextState,
      nextCode,
      expectedOutcome,
    ] of cases) {
      await enqueueOperation(
        db,
        request({
          operationId,
          shopId: letterIds.shopId,
          actorId: letterIds.actorId,
          shopSessionId: letterIds.sessionId,
        }),
      );
      const first = await persistResult(
        db,
        letterIds.shopId,
        letterIds.actorId,
        operationId,
        terminalResponse(operationId, initialState, initialCode),
      );
      expect(first.kind).toBe('persisted');
      await expect(
        persistResult(
          db,
          letterIds.shopId,
          letterIds.actorId,
          operationId,
          terminalResponse(operationId, nextState, nextCode),
        ),
      ).rejects.toMatchObject({ code: 'LOCAL_RESULT_CONFLICT' });
      expect(
        await getActorResult(db, letterIds.shopId, letterIds.actorId, operationId),
      ).toMatchObject({ businessOutcome: expectedOutcome.toUpperCase(), resultCode: initialCode });
      expect(
        await getActorOperation(db, letterIds.shopId, letterIds.actorId, operationId),
      ).toMatchObject({ businessOutcome: expectedOutcome.toUpperCase() });
    }
    const replayId = 'A5000000-0000-4000-8000-000000000023';
    await enqueueOperation(
      db,
      request({
        operationId: replayId,
        shopId: letterIds.shopId,
        actorId: letterIds.actorId,
        shopSessionId: letterIds.sessionId,
      }),
    );
    const first = await persistResult(
      db,
      letterIds.shopId,
      letterIds.actorId,
      replayId,
      terminalResponse(replayId, 'accepted', 'sale_recorded'),
    );
    const replay = await persistResult(
      db,
      letterIds.shopId,
      letterIds.actorId,
      replayId,
      terminalResponse(replayId, 'accepted', 'sale_recorded', true),
    );
    expect(first.kind).toBe('persisted');
    expect(replay.kind).toBe('replay');
    expect(replay.result.replayed).toBe(false);
    const codeChangeId = 'A5000000-0000-4000-8000-000000000024';
    await enqueueOperation(
      db,
      request({
        operationId: codeChangeId,
        shopId: letterIds.shopId,
        actorId: letterIds.actorId,
        shopSessionId: letterIds.sessionId,
      }),
    );
    await persistResult(
      db,
      letterIds.shopId,
      letterIds.actorId,
      codeChangeId,
      terminalResponse(codeChangeId, 'accepted', 'sale_recorded'),
    );
    await expect(
      persistResult(
        db,
        letterIds.shopId,
        letterIds.actorId,
        codeChangeId,
        terminalResponse(codeChangeId, 'accepted', 'sale_replayed'),
      ),
    ).rejects.toBeInstanceOf(LocalResultConflictError);
    expect(
      await getActorResult(db, letterIds.shopId, letterIds.actorId, codeChangeId),
    ).toMatchObject({ resultCode: 'sale_recorded' });
  });
  it('attaches uppercase result and entity UUIDs to canonical local records', async () => {
    await enqueueOperation(
      db,
      request({
        operationId: letterIds.operationId.toLowerCase(),
        shopId: letterIds.shopId.toLowerCase(),
        actorId: letterIds.actorId.toLowerCase(),
        shopSessionId: letterIds.sessionId.toLowerCase(),
      }),
    );
    const response = {
      ...terminalResponse(letterIds.operationId.toUpperCase(), 'accepted', 'sale_recorded'),
      metadata: { entity_refs: [{ type: 'sale', id: ids.saleId.toUpperCase() }] },
    };
    const outcome = await persistResult(
      db,
      letterIds.shopId.toUpperCase(),
      letterIds.actorId.toUpperCase(),
      letterIds.operationId.toUpperCase(),
      response,
    );
    expect(outcome.kind).toBe('persisted');
    expect(outcome.result).toMatchObject({
      shopId: letterIds.shopId.toLowerCase(),
      operationId: letterIds.operationId.toLowerCase(),
      entityRefs: [{ type: 'sale', id: ids.saleId.toLowerCase() }],
    });
    expect(
      await getActorResult(db, letterIds.shopId, letterIds.actorId, letterIds.operationId),
    ).toEqual(outcome.result);
  });
  it('canonicalizes snapshot shop and operation IDs across all resource types', async () => {
    const resourceTypes = [
      'catalogue',
      'session',
      'inventory',
      'cash',
      'operational_reference',
      'worker_projection',
    ] as const;
    for (const resourceType of resourceTypes) {
      const row = await putSnapshot(db, {
        shopId: letterIds.shopId.toLowerCase(),
        resourceType,
        payload: { productId: ids.productId, productUrl: 'https://example.test/products/1' },
        fetchedAt: '2026-10-09T10:00:00+02:00',
        operationIds: [letterIds.operationId.toUpperCase()],
      });
      expect(row).toMatchObject({
        shopId: letterIds.shopId.toLowerCase(),
        operationIds: [letterIds.operationId.toLowerCase()],
      });
      expect(await getSnapshot(db, letterIds.shopId.toUpperCase(), resourceType)).toEqual(row);
    }
    expect(await db.snapshots.count()).toBe(resourceTypes.length);
  });
  it('validates full snapshot metadata and rejects realistic sensitive keys and signed URLs', async () => {
    const base = {
      shopId: letterIds.shopId,
      resourceType: 'operational_reference',
      fetchedAt: '2026-10-09T10:00:00Z',
    };
    for (const key of [
      'idNumber',
      'nationalId',
      'national_id',
      'identityNumber',
      'id_number',
      'p_id_number',
      'customerIdNumber',
      'identityCiphertext',
      'id_ciphertext',
      'identity_blind_v1',
      'blindIndex',
      'blind_index',
      'accessToken',
      'access_token',
      'refreshToken',
      'token',
      'authorization',
      'idImage',
      'id_image',
      'signedUrl',
      'signed_url',
      'evidenceUrl',
      'evidence_blob',
      'phone',
      'email',
      'address',
      'privateAddress',
      'accessInstructions',
      'accessCode',
      'credentials',
      'password',
    ]) {
      await expect(
        putSnapshot(db, { ...base, payload: { nested: { [key]: 'sensitive-marker' } } }),
      ).rejects.toThrow('Forbidden sensitive field');
    }
    await expect(
      putSnapshot(db, { ...base, payload: {}, operationIds: ['not-a-uuid'] }),
    ).rejects.toThrow();
    await expect(
      putSnapshot(db, {
        ...base,
        payload: {},
        operationIds: ['https://bucket.example/object?token=secret'],
      }),
    ).rejects.toThrow();
    await expect(
      putSnapshot(db, {
        ...base,
        payload: {},
        operationIds: [letterIds.operationId, letterIds.operationId.toLowerCase()],
      }),
    ).rejects.toThrow('unique');
    await expect(
      putSnapshot(db, { ...base, payload: {}, movementWatermark: 'token=secret' } as unknown),
    ).rejects.toThrow();
    await expect(
      putSnapshot(db, {
        ...base,
        payload: { evidence: 'https://storage.example/object?sig=abc123' },
      }),
    ).rejects.toThrow('Forbidden sensitive field');
    await expect(
      putSnapshot(db, {
        ...base,
        payload: { evidence: 'https://storage.example/object?X-Amz-Signature=abc123' },
      }),
    ).rejects.toThrow('Forbidden sensitive field');
    await expect(
      putSnapshot(db, {
        ...base,
        payload: { attachmentUrl: 'https://storage.example/object?sig=abc123' },
      }),
    ).rejects.toThrow('signed URL');
    await expect(
      putSnapshot(db, { ...base, payload: { operatorNote: 'Identity note 8001015009087' } }),
    ).rejects.toThrow('ID-like digit sequence');
    await expect(
      putSnapshot(db, { ...base, payload: { operatorNote: 'Contact worker@example.test' } }),
    ).rejects.toThrow('Forbidden email address');
    const benign = await putSnapshot(db, {
      ...base,
      payload: {
        productId: ids.productId,
        gridNumber: 3,
        productUrl: 'https://example.test/products/1',
      },
    });
    expect(benign.payload).toMatchObject({ productUrl: 'https://example.test/products/1' });
    const numericName = await putSnapshot(db, {
      ...base,
      resourceType: 'worker_projection',
      payload: { catalogue: [{ productId: ids.productId, name: 'Catalogue item 1234567890123' }] },
    });
    expect(numericName.payload).toMatchObject({
      catalogue: [{ name: 'Catalogue item 1234567890123' }],
    });
    expect(await db.snapshots.count()).toBe(2);
  });
  it('keeps result references narrow and applies privacy checks to the complete result', async () => {
    const operationId = 'A5000000-0000-4000-8000-000000000030';
    await enqueueOperation(
      db,
      request({
        operationId,
        shopId: letterIds.shopId,
        actorId: letterIds.actorId,
        shopSessionId: letterIds.sessionId,
      }),
    );
    await expect(
      persistResult(db, letterIds.shopId, letterIds.actorId, operationId, {
        ...terminalResponse(operationId, 'accepted', 'sale_recorded'),
        metadata: { rawBody: { authorization: 'Bearer secret' } },
      }),
    ).rejects.toThrow();
    const accepted = await persistResult(db, letterIds.shopId, letterIds.actorId, operationId, {
      ...terminalResponse(operationId, 'accepted', 'sale_recorded'),
      metadata: { entity_refs: [{ type: 'sale', id: ids.saleId }] },
    });
    expect(accepted.result.entityRefs).toEqual([{ type: 'sale', id: ids.saleId }]);
  });
  it('keeps delivered Needs Attention operations unresolved for account-switch guards', async () => {
    const row = await enqueueOperation(db, request());
    const result = {
      kind: 'result',
      operationId: ids.operationId,
      state: 'needs_attention',
      code: 'session_not_active',
      metadata: {},
      payloadHash: 'a'.repeat(64),
      receivedAt: '2026-10-02T00:00:00Z',
      processedAt: '2026-10-02T00:00:01Z',
      replayed: false,
    };
    await persistResult(db, ids.shopId, ids.actorId, ids.operationId, result);
    expect(await db.outbox.get(row.id)).toMatchObject({
      deliveryState: 'DELIVERED',
      businessOutcome: 'NEEDS_ATTENTION',
    });
    expect(await countUnresolvedOperations(db, ids.shopId, ids.actorId)).toBe(1);
  });
  it('queues terminal-approved card sales and expense v2, but no expense v1', async () => {
    const card = await enqueueOperation(
      db,
      request({
        operationId: '55000000-0000-4000-8000-000000000097',
        payload: {
          ...salePayload,
          payments: [
            {
              paymentId: ids.paymentId,
              method: 'card',
              amountCents: '1200',
              terminalApproved: true,
            },
          ],
        },
      }),
    );
    expect(card.deliveryState).toBe('QUEUED');
    const expense = await enqueueOperation(
      db,
      request({
        operationId: '55000000-0000-4000-8000-000000000096',
        operationType: 'expense.record',
        payloadVersion: 2,
        payload: {
          expenseId: '5e000000-0000-4000-8000-000000000001',
          categoryCode: 'supplies',
          description: 'Supplies',
          amountCents: '500',
          paymentSource: 'till_cash',
        },
      }),
    );
    expect(expense.payloadVersion).toBe(2);
    await expect(
      enqueueOperation(
        db,
        request({
          operationId: '55000000-0000-4000-8000-000000000095',
          operationType: 'expense.record',
          payloadVersion: 1,
          payload: {
            expenseId: '5e000000-0000-4000-8000-000000000001',
            categoryCode: 'supplies',
            description: 'Supplies',
            amountCents: '500',
            paymentSource: 'till_cash',
          },
        }),
      ),
    ).rejects.toThrow('not eligible');
  });
  it('enforces offline eligibility and queue-time privacy including expense v1 and credit sale', async () => {
    await expect(
      enqueueOperation(
        db,
        request({ operationType: 'expense.record', payloadVersion: 1, payload: {} }),
      ),
    ).rejects.toThrow('not eligible');
    await expect(
      enqueueOperation(
        db,
        request({
          payload: {
            ...salePayload,
            payments: [{ paymentId: ids.paymentId, method: 'credit', amountCents: '1200' }],
          },
        }),
      ),
    ).rejects.toThrow('not eligible');
    await expect(
      enqueueOperation(db, request({ payload: { ...salePayload, memo: '800101-5009-087' } })),
    ).rejects.toThrow('not eligible');
    await expect(
      enqueueOperation(db, request({ payload: { ...salePayload, auth_token: 'marker' } })),
    ).rejects.toThrow('Forbidden sensitive field');
    for (const key of [
      'idNumber',
      'id_number',
      'p_id_number',
      'customerIdNumber',
      'identityCiphertext',
      'id_ciphertext',
      'identity_blind_v1',
      'blindIndex',
      'blind_index',
      'accessToken',
      'access_token',
      'refreshToken',
      'authorization',
      'idImage',
      'id_image',
      'signedUrl',
      'signed_url',
      'evidenceUrl',
      'evidence_blob',
      'phone',
      'email',
      'address',
      'privateAddress',
      'accessInstructions',
      'accessCode',
      'credentials',
      'password',
    ])
      await expect(
        enqueueOperation(db, request({ payload: { ...salePayload, nested: { [key]: 'marker' } } })),
      ).rejects.toThrow('Forbidden sensitive field');
    await expect(
      enqueueOperation(
        db,
        request({
          payload: { ...salePayload, attachment: 'https://storage.example/object?sig=abc123' },
        }),
      ),
    ).rejects.toThrow('signed URL');
    await expect(
      enqueueOperation(
        db,
        request({ payload: { ...salePayload, note: 'Contact worker@example.test' } }),
      ),
    ).rejects.toThrow('Forbidden email address');
    for (const forbidden of ['id_number', 'identityCiphertext', 'blind_index', 'idImageUrl'])
      await expect(
        enqueueOperation(db, request({ payload: { ...salePayload, [forbidden]: 'marker' } })),
      ).rejects.toThrow('Forbidden sensitive field');
    await expect(
      enqueueOperation(
        db,
        request({
          payload: { ...salePayload, evidenceUrl: 'https://example.test/signed?token=x' },
        }),
      ),
    ).rejects.toThrow('Forbidden sensitive field');
    expect(await db.outbox.count()).toBe(0);
  });
  it('guards offline enqueue against logout, expired lease, rollback, stale session, and membership mismatch', async () => {
    const now = '2026-10-09T12:00:00.000Z';
    const initial = await enqueueOperation(db, request(), now);
    const authorization = {
      state: 'OFFLINE_READY' as const,
      capabilities: startupCapabilities('OFFLINE_READY', 'worker'),
      userId: ids.actorId,
      membershipId: ids.actorId,
      deviceId: initial.deviceId,
    };
    const persistAtFixedClock = (input: EnqueueInput) => enqueueAtTestTime(db, input, now);
    const tryQueue = (operationId: string, override = {}) =>
      persistAtFixedClock({
        ...request({ operationId }),
        authorization: { ...authorization, ...override },
      });

    await db.accountBindings.update('current', { status: 'signed_out', verifiedAt: null });
    await expect(tryQueue('55000000-0000-4000-8000-000000000101')).rejects.toBeInstanceOf(
      OfflineEnqueueDeniedError,
    );
    await db.accountBindings.update('current', {
      status: 'active',
      verifiedAt: '2026-10-06T12:00:00.000Z',
      statusAt: now,
    });
    await expect(tryQueue('55000000-0000-4000-8000-000000000102')).rejects.toBeInstanceOf(
      OfflineEnqueueDeniedError,
    );
    await db.accountBindings.update('current', { verifiedAt: now });
    await db.deviceClock.update(initial.deviceId, { lastObservedAt: '2026-10-09T12:02:00.001Z' });
    await expect(tryQueue('55000000-0000-4000-8000-000000000103')).rejects.toBeInstanceOf(
      OfflineEnqueueDeniedError,
    );
    await db.deviceClock.update(initial.deviceId, { lastObservedAt: now });
    await db.sessions.update(ids.sessionId, { state: 'closing' });
    await expect(tryQueue('55000000-0000-4000-8000-000000000104')).rejects.toBeInstanceOf(
      OfflineEnqueueDeniedError,
    );
    await db.sessions.update(ids.sessionId, { state: 'active' });
    await expect(
      tryQueue('55000000-0000-4000-8000-000000000105', {
        membershipId: '57000000-0000-4000-8000-000000000099',
      }),
    ).rejects.toBeInstanceOf(OfflineEnqueueDeniedError);
    await expect(
      tryQueue('55000000-0000-4000-8000-000000000106', {
        state: 'NEEDS_VERIFICATION',
        capabilities: startupCapabilities('NEEDS_VERIFICATION', 'worker'),
      }),
    ).rejects.toBeInstanceOf(OfflineEnqueueDeniedError);
    expect(await db.outbox.count()).toBe(1);
    expect(await db.deviceStates.get(`${ids.shopId}:${initial.deviceId}`)).toMatchObject({
      nextLocalSequence: 2,
    });
  });

  it('denies enqueue when the captured auth generation is stale', async () => {
    const fixedNow = '2026-10-09T12:00:00.000Z';
    const first = await enqueueOperation(db, request(), fixedNow);
    const persisted = (await db.authContexts.get('current'))!;
    await db.authContexts.update('current', { generation: persisted.generation + 1 });
    const authorization = {
      state: 'OFFLINE_READY' as const,
      capabilities: startupCapabilities('OFFLINE_READY', 'worker'),
      userId: ids.actorId,
      membershipId: ids.actorId,
      deviceId: first.deviceId,
      authGeneration: persisted.generation,
    };

    await expect(
      enqueueAtTestTime(
        db,
        { ...request({ operationId: '55000000-0000-4000-8000-000000000107' }), authorization },
        fixedNow,
      ),
    ).rejects.toBeInstanceOf(OfflineEnqueueDeniedError);
    expect(await db.outbox.count()).toBe(1);
    expect(await db.deviceStates.get(`${ids.shopId}:${first.deviceId}`)).toMatchObject({
      nextLocalSequence: 2,
    });
  });

  it('uses its injected clock internally and ignores any caller-supplied enqueue timestamp', async () => {
    const fixedNow = '2026-10-09T12:00:00.000Z';
    const initial = await enqueueOperation(db, request(), fixedNow);
    await db.accountBindings.update('current', {
      verifiedAt: '2026-10-04T12:00:00.000Z',
      statusAt: '2026-10-04T12:00:00.000Z',
    });
    const repository = (input: EnqueueInput) => enqueueAtTestTime(db, input, fixedNow);
    const authorization = {
      state: 'OFFLINE_READY' as const,
      capabilities: startupCapabilities('OFFLINE_READY', 'worker'),
      userId: ids.actorId,
      membershipId: ids.actorId,
      deviceId: initial.deviceId,
    };
    await expect(
      repository({
        ...request({ operationId: '55000000-0000-4000-8000-000000000201' }),
        authorization,
      }),
    ).rejects.toBeInstanceOf(OfflineEnqueueDeniedError);
    expect(await db.outbox.count()).toBe(1);
  });

  it('captures immutable authority verification provenance only from the active binding', async () => {
    const fixedNow = '2026-10-09T12:00:00.000Z';
    const row = await enqueueOperation(db, request(), fixedNow);
    expect(row.authorityVerifiedAt).toBe(fixedNow);
    await expect(
      db.outbox.update(row.id, { authorityVerifiedAt: '2026-10-14T08:00:00.000Z' }),
    ).rejects.toThrow('Queued operation semantic fields are immutable.');
    expect((await db.outbox.get(row.id))?.authorityVerifiedAt).toBe(fixedNow);
  });

  it('refuses new offline work when the active binding has no authority verification timestamp', async () => {
    const verifiedAt = '2026-10-09T12:00:00.000Z';
    const prior = await enqueueOperation(db, request(), verifiedAt);
    const context = (await db.authContexts.get('current'))!;
    await db.accountBindings.update('current', { verifiedAt: null });
    const authorization = {
      state: 'OFFLINE_READY' as const,
      capabilities: startupCapabilities('OFFLINE_READY', 'worker'),
      userId: ids.actorId,
      membershipId: ids.actorId,
      deviceId: prior.deviceId,
      authGeneration: context.generation,
    };
    await expect(
      enqueueAtTestTime(
        db,
        {
          ...request({ operationId: '55000000-0000-4000-8000-000000000298' }),
          authorization,
        },
        verifiedAt,
      ),
    ).rejects.toBeInstanceOf(OfflineEnqueueDeniedError);
    expect(await db.outbox.count()).toBe(1);
  });

  it('allows the original verified actor to deliver a legacy row whose authority timestamp is unavailable', async () => {
    const verifiedAt = '2026-10-09T12:00:00.000Z';
    const row = await enqueueOperation(db, request(), verifiedAt);
    // Model a pre-capture persisted row below Dexie's application update hook.
    // Normal application updates remain guarded by the immutability hook.
    await makeLegacyAuthorityUnavailable(row);
    const auth = (await db.authContexts.get('current'))!;
    const result = await claimDeviceLaneHead(
      db,
      ids.shopId,
      ids.actorId,
      row.deviceId,
      'legacy-delivery-attempt',
      '2026-10-09T12:00:01.000Z',
      30_000,
      { expectedGeneration: auth.generation, membershipId: ids.actorId },
    );
    expect(result.kind).toBe('claimed');
    if (result.kind === 'claimed') {
      expect(result.operation.operationId).toBe(row.operationId);
      expect(result.operation.actorId).toBe(ids.actorId);
      expect(result.operation.authorityVerifiedAt).toBeNull();
    }
  });

  it('denies an enqueue racing with logout after persisted identity is invalidated', async () => {
    const fixedNow = '2026-10-09T12:00:00.000Z';
    const initial = await enqueueOperation(db, request(), fixedNow);
    const authorization = {
      state: 'OFFLINE_READY' as const,
      capabilities: startupCapabilities('OFFLINE_READY', 'worker'),
      userId: ids.actorId,
      membershipId: ids.actorId,
      deviceId: initial.deviceId,
    };
    const repository = (input: EnqueueInput) => enqueueAtTestTime(db, input, fixedNow);

    // This is the same durable first step as provider logout. A caller retaining
    // the previous READY object cannot enqueue after that transaction commits.
    await beginDurableLogout(db, fixedNow);
    await expect(
      repository({
        ...request({ operationId: '55000000-0000-4000-8000-000000000202' }),
        authorization,
      }),
    ).rejects.toBeInstanceOf(OfflineEnqueueDeniedError);
    expect(await db.outbox.count()).toBe(1);
    expect(await db.accountBindings.get('current')).toMatchObject({
      status: 'signed_out',
      verifiedAt: null,
    });
  });

  it('denies a stale Actor A claim after persisted auth switches to Actor B', async () => {
    const row = await enqueueOperation(db, request());
    const originalAuthorityVerifiedAt = row.authorityVerifiedAt;
    const generationA = (await db.authContexts.get('current'))!.generation;
    await setTestAuthIdentity(db, '50000000-0000-4000-8000-000000000002', '2026-10-09T12:01:00Z');
    const claim = await claimDeviceLaneHead(
      db,
      ids.shopId,
      ids.actorId,
      row.deviceId,
      'stale-actor-a',
      '2026-10-09T12:02:00Z',
      60_000,
      { expectedGeneration: generationA, membershipId: ids.actorId },
    );
    expect(claim).toMatchObject({ kind: 'unsupported' });
    expect(await db.outbox.get(row.id)).toMatchObject({
      actorId: ids.actorId,
      actorMembershipId: ids.actorId,
      shopSessionId: ids.sessionId,
      authorityVerifiedAt: originalAuthorityVerifiedAt,
      deliveryState: 'QUEUED',
      attemptCount: 0,
    });
  });

  it('serializes device-head claims across two Dexie connections without a Web Lock', async () => {
    const first = await enqueueOperation(db, request({ operationId: crypto.randomUUID() }));
    await enqueueOperation(db, request({ operationId: crypto.randomUUID() }));
    const secondTab = new ShopLocalDatabase(db.name);
    peerDbs.push(secondTab);
    await secondTab.open();
    const generation = (await db.authContexts.get('current'))!.generation;
    const claimNow = new Date().toISOString();
    const [claimA, claimB] = await Promise.all([
      claimDeviceLaneHead(
        db,
        ids.shopId,
        ids.actorId,
        first.deviceId,
        crypto.randomUUID(),
        claimNow,
        60_000,
        { expectedGeneration: generation, membershipId: ids.actorId },
      ),
      claimDeviceLaneHead(
        secondTab,
        ids.shopId,
        ids.actorId,
        first.deviceId,
        crypto.randomUUID(),
        claimNow,
        60_000,
        { expectedGeneration: generation, membershipId: ids.actorId },
      ),
    ]);
    expect([claimA.kind, claimB.kind].sort()).toEqual(['claimed', 'leased']);
    expect(await db.outbox.orderBy('localSequence').toArray()).toEqual([
      expect.objectContaining({ localSequence: 1, deliveryState: 'LEASED' }),
      expect.objectContaining({ localSequence: 2, deliveryState: 'QUEUED' }),
    ]);
  });

  it('rejects attempt 4 after attempt 5 reclaims and stores the canonical result', async () => {
    const row = await enqueueOperation(db, request());
    await db.outbox.update(row.id, { attemptCount: 3 });
    await db.deviceLaneMetadata.update(row.id, { attemptCount: 3 });
    const secondTab = new ShopLocalDatabase(db.name);
    peerDbs.push(secondTab);
    await secondTab.open();
    const generation = (await db.authContexts.get('current'))!.generation;
    const firstClaimAt = Date.now();
    const claimA = await claimDeviceLaneHead(
      db,
      row.shopId,
      row.actorId,
      row.deviceId,
      'lease-attempt-4',
      new Date(firstClaimAt).toISOString(),
      60_000,
      {
        expectedGeneration: generation,
        ...(row.actorMembershipId ? { membershipId: row.actorMembershipId } : {}),
      },
    );
    expect(claimA.kind).toBe('claimed');
    if (claimA.kind !== 'claimed') return;
    expect(claimA.operation.attemptCount).toBe(4);

    const claimB = await claimDeviceLaneHead(
      secondTab,
      row.shopId,
      row.actorId,
      row.deviceId,
      'lease-attempt-4',
      new Date(firstClaimAt + 60_000).toISOString(),
      60_000,
      {
        expectedGeneration: generation,
        ...(row.actorMembershipId ? { membershipId: row.actorMembershipId } : {}),
      },
    );
    expect(claimB.kind).toBe('claimed');
    if (claimB.kind !== 'claimed') return;
    expect(claimB.operation.attemptCount).toBe(5);
    await expect(
      persistResult(
        db,
        row.shopId,
        row.actorId,
        row.operationId,
        terminalResponse(row.operationId, 'accepted', 'sale_recorded', true),
        { leaseOwner: 'lease-attempt-4', attemptCount: claimA.operation.attemptCount },
      ),
    ).rejects.toBeInstanceOf(StaleLeaseWriteError);
    await persistResult(
      secondTab,
      row.shopId,
      row.actorId,
      row.operationId,
      terminalResponse(row.operationId, 'accepted', 'sale_recorded'),
      { leaseOwner: 'lease-attempt-4', attemptCount: claimB.operation.attemptCount },
    );
    await expect(
      persistResult(
        db,
        row.shopId,
        row.actorId,
        row.operationId,
        terminalResponse(row.operationId, 'accepted', 'sale_recorded', true),
        { leaseOwner: 'lease-attempt-4', attemptCount: claimA.operation.attemptCount },
      ),
    ).rejects.toBeInstanceOf(StaleLeaseWriteError);
    expect(await db.operationResults.get(row.id)).toMatchObject({
      businessOutcome: 'ACCEPTED',
      resultCode: 'sale_recorded',
    });
    expect(await db.outbox.get(row.id)).toMatchObject({
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
      leaseOwner: null,
    });
  });

  it('denies a stale Actor A caller while Actor B is the persisted current identity', async () => {
    const fixedNow = '2026-10-09T12:00:00.000Z';
    const initial = await enqueueOperation(db, request(), fixedNow);
    const staleAuthorization = {
      state: 'OFFLINE_READY' as const,
      capabilities: startupCapabilities('OFFLINE_READY', 'worker'),
      userId: ids.actorId,
      membershipId: ids.actorId,
      deviceId: initial.deviceId,
    };
    const actorB = '56000000-0000-4000-8000-000000000002';
    await setTestAuthIdentity(db, actorB, fixedNow);
    await expect(
      enqueueAtTestTime(
        db,
        {
          ...request({ operationId: '55000000-0000-4000-8000-000000000203' }),
          authorization: staleAuthorization,
        },
        fixedNow,
      ),
    ).rejects.toBeInstanceOf(OfflineEnqueueDeniedError);
    expect(await db.authContexts.get('current')).toMatchObject({ userId: actorB });
    expect(await db.outbox.count()).toBe(1);
  });

  it('denies a stale enqueue immediately after the B auth event before IndexedDB invalidation completes', async () => {
    const fixedNow = '2026-10-09T12:00:00.000Z';
    const initial = await enqueueOperation(db, request(), fixedNow);
    const staleAuthorization = {
      state: 'OFFLINE_READY' as const,
      capabilities: startupCapabilities('OFFLINE_READY', 'worker'),
      userId: ids.actorId,
      membershipId: ids.actorId,
      deviceId: initial.deviceId,
    };
    const actorB = '56000000-0000-4000-8000-000000000003';
    noteLiveAuthIdentity(actorB);
    expect(await db.authContexts.get('current')).toMatchObject({
      userId: ids.actorId,
      operationalState: 'ready',
    });
    await expect(
      enqueueAtTestTime(
        db,
        {
          ...request({ operationId: '55000000-0000-4000-8000-000000000204' }),
          authorization: staleAuthorization,
        },
        fixedNow,
      ),
    ).rejects.toBeInstanceOf(OfflineEnqueueDeniedError);
    expect(await db.outbox.count()).toBe(1);
  });

  it('uses the persisted catalogue product kind when a caller supplies a false kind map', async () => {
    await db.catalogueProducts.put({
      id: ids.productId,
      shopId: ids.shopId,
      name: 'Physical product',
      kind: 'physical',
      unitCode: 'each',
      unitMaxDecimals: 3,
      pricingMode: 'fixed',
      isActive: true,
      priceId: null,
      priceCents: null,
      priceEffectiveFrom: null,
      updatedAt: '2026-10-09T12:00:00.000Z',
      fetchedAt: '2026-10-09T12:00:00.000Z',
    });
    await seedInitializedPhysicalStockForTest(
      db,
      ids.shopId,
      [ids.productId],
      '2026-10-09T12:00:00.000Z',
    );
    const row = await enqueueOperation(
      db,
      request({ catalogueProductKinds: { [ids.productId]: 'digital_service' } }),
    );
    expect(row.operationId).toBe(ids.operationId);
    expect(await db.outbox.count()).toBe(1);
  });

  it('does not let a new account or shop consume another shop catalogue authority', async () => {
    const shopA = '56000000-0000-4000-8000-000000000011';
    const shopB = '56000000-0000-4000-8000-000000000012';
    const actorB = '56000000-0000-4000-8000-000000000013';
    const sessionB = '56000000-0000-4000-8000-000000000014';
    const fixedNow = '2026-10-09T12:00:00.000Z';
    await db.catalogueProducts.put({
      id: ids.productId,
      shopId: shopA,
      name: 'Shop A product',
      kind: 'physical',
      unitCode: 'each',
      unitMaxDecimals: 0,
      pricingMode: 'fixed',
      isActive: true,
      priceId: ids.priceId,
      priceCents: '1200',
      priceEffectiveFrom: fixedNow,
      updatedAt: fixedNow,
      fetchedAt: fixedNow,
    });

    await expect(
      enqueueOperation(
        db,
        request({
          operationId: '56000000-0000-4000-8000-000000000015',
          shopId: shopB,
          actorId: actorB,
          shopSessionId: sessionB,
          catalogueProductKinds: undefined,
        }),
        fixedNow,
      ),
    ).rejects.toBeInstanceOf(OfflineEnqueueDeniedError);
    expect(await db.catalogueProducts.get(ids.productId)).toMatchObject({ shopId: shopA });
    expect(await db.outbox.count()).toBe(0);
  });
  it('scans every local store after legitimate fixtures for sensitive markers', async () => {
    await enqueueOperation(db, request());
    await db.sessions.put({
      id: 'session-fixture',
      shopId: ids.shopId,
      state: 'active',
      businessDate: '2026-10-09',
      openedAt: '2026-10-09T06:00:00+02:00',
      updatedAt: '2026-10-09T06:00:00+02:00',
      serverSyncedAt: '2026-10-09T06:00:00+02:00',
    });
    const serialized = JSON.stringify(await Promise.all(db.tables.map((table) => table.toArray())));
    for (const marker of [
      '8001015009087',
      'ciphertext-marker',
      'blind-index-marker',
      'access-token-marker',
      'refresh-token-marker',
      'signed-evidence-url-marker',
      'id-image-marker',
    ])
      expect(serialized).not.toContain(marker);
  });
  it('rolls back sequence and outbox when a dependency write fails', async () => {
    const original = db.dependencies.bulkAdd.bind(db.dependencies);
    db.dependencies.bulkAdd = (async () => {
      throw new Error('forced dependency failure');
    }) as unknown as typeof db.dependencies.bulkAdd;
    await expect(
      enqueueOperation(db, request({ dependencyIds: ['5f000000-0000-4000-8000-000000000001'] })),
    ).rejects.toThrow('forced dependency failure');
    db.dependencies.bulkAdd = original;
    expect(await db.outbox.count()).toBe(0);
    expect(await db.deviceStates.count()).toBe(1);
    expect((await db.deviceStates.toCollection().first())?.nextLocalSequence).toBe(1);
    const afterFailure = await enqueueOperation(
      db,
      request({ operationId: '55000000-0000-4000-8000-000000000093' }),
    );
    expect(afterFailure.localSequence).toBe(1);
  });
  it('does not burn a nonzero sequence when enqueue fails before commit', async () => {
    const first = await enqueueOperation(db, request());
    expect(first.localSequence).toBe(1);
    const original = db.dependencies.bulkAdd.bind(db.dependencies);
    db.dependencies.bulkAdd = (async () => {
      throw new Error('forced dependency failure after allocation');
    }) as unknown as typeof db.dependencies.bulkAdd;
    await expect(
      enqueueOperation(
        db,
        request({
          operationId: '55000000-0000-4000-8000-000000000094',
          dependencyIds: ['5f000000-0000-4000-8000-000000000001'],
        }),
      ),
    ).rejects.toThrow('forced dependency failure');
    db.dependencies.bulkAdd = original;
    expect(await db.outbox.count()).toBe(1);
    expect(await db.dependencies.count()).toBe(0);
    expect(await db.deviceStates.get(`${ids.shopId}:${first.deviceId}`)).toMatchObject({
      nextLocalSequence: 2,
    });
    const afterFailure = await enqueueOperation(
      db,
      request({ operationId: '55000000-0000-4000-8000-000000000095' }),
    );
    expect(afterFailure.localSequence).toBe(2);
  });
  it('classifies quota failure as storage unavailable and rolls back the enqueue sequence', async () => {
    const original = db.outbox.add.bind(db.outbox);
    db.outbox.add = (async () => {
      throw new DOMException('test quota failure', 'QuotaExceededError');
    }) as unknown as typeof db.outbox.add;
    await expect(enqueueOperation(db, request())).rejects.toBeInstanceOf(StorageUnavailableError);
    db.outbox.add = original;
    expect(await db.outbox.count()).toBe(0);
    expect((await db.deviceStates.toCollection().first())?.nextLocalSequence).toBe(1);
    const afterFailure = await enqueueOperation(
      db,
      request({ operationId: '55000000-0000-4000-8000-000000000096' }),
    );
    expect(afterFailure.localSequence).toBe(1);
  });
  it('allocates unique ordered sequences concurrently on one authenticated actor and shared device', async () => {
    const first = await enqueueOperation(
      db,
      request({ operationId: '55000000-0000-4000-8000-000000000010' }),
    );
    const authContext = (await db.authContexts.get('current'))!;
    const authorization = {
      state: 'OFFLINE_READY' as const,
      capabilities: startupCapabilities('OFFLINE_READY', 'worker'),
      userId: ids.actorId,
      membershipId: ids.actorId,
      deviceId: first.deviceId,
      authGeneration: authContext.generation,
    };
    const rows = [
      first,
      ...(await Promise.all(
        Array.from({ length: 11 }, (_, i) =>
          persistEnqueueOperation(db, {
            ...request({
              operationId: `55000000-0000-4000-8000-${String(i + 11).padStart(12, '0')}`,
            }),
            authorization,
          }),
        ),
      )),
    ];
    expect(new Set(rows.map((row) => row.localSequence)).size).toBe(12);
    expect(rows.map((row) => row.localSequence).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 12 }, (_, i) => i + 1),
    );
    expect(await db.outbox.count()).toBe(12);
  });
  it('enforces sequence exhaustion and actor scoped result/snapshot reads', async () => {
    const first = await enqueueOperation(db, request());
    expect(await getActorOperation(db, ids.shopId, ids.actorId, ids.operationId)).toEqual(first);
    expect(
      await getActorOperation(
        db,
        ids.shopId,
        '56000000-0000-4000-8000-000000000002',
        ids.operationId,
      ),
    ).toBeUndefined();
    await expect(
      getActorResult(db, ids.shopId, '56000000-0000-4000-8000-000000000002', ids.operationId),
    ).resolves.toBeUndefined();
    const result = {
      kind: 'result',
      operationId: ids.operationId,
      state: 'accepted',
      code: 'sale_recorded',
      metadata: {},
      payloadHash: 'a'.repeat(64),
      receivedAt: '2026-10-02T00:00:00Z',
      processedAt: '2026-10-02T00:00:01Z',
      replayed: false,
    };
    await persistResult(db, ids.shopId, ids.actorId, ids.operationId, result);
    expect(await getActorResult(db, ids.shopId, ids.actorId, ids.operationId)).toBeDefined();
    await putSnapshot(db, {
      shopId: ids.shopId,
      resourceType: 'catalogue',
      payload: [{ productId: ids.productId }],
      fetchedAt: '2026-10-09T10:00:00+02:00',
    });
    expect(await getSnapshot(db, ids.shopId, 'catalogue')).toBeDefined();
    expect(
      await getSnapshot(db, '57000000-0000-4000-8000-000000000002', 'catalogue'),
    ).toBeUndefined();
    await db.deviceStates.update(`${ids.shopId}:${first.deviceId}`, {
      nextLocalSequence: Number.MAX_SAFE_INTEGER,
    });
    await expect(
      enqueueOperation(db, request({ operationId: '55000000-0000-4000-8000-000000000098' })),
    ).rejects.toThrow('exhausted');
  });

  it('persists dependency edges and proves result transaction rollback after its first write', async () => {
    const first = await enqueueOperation(db, request());
    const dependent = await enqueueOperation(
      db,
      request({
        operationId: '55000000-0000-4000-8000-000000000099',
        dependencyIds: [ids.operationId],
      }),
    );
    expect(
      await db.dependencies
        .where('[shopId+operationId]')
        .equals([ids.shopId, dependent.operationId])
        .count(),
    ).toBe(1);
    expect(await dependencyState(db, ids.shopId, dependent.operationId)).toBe('UNRESOLVED');
    await db.outbox.update(first.id, {
      deliveryState: 'LEASED',
      leaseOwner: 'worker',
      leaseExpiresAt: '2026-10-01T00:00:00Z',
    });
    db.close();
    await db.open();
    const recoveryNow = new Date().toISOString();
    expect(await recoverExpiredLeases(db, recoveryNow)).toBe(1);
    const generation = (await db.authContexts.get('current'))!.generation;
    const claim = await claimDeviceLaneHead(
      db,
      ids.shopId,
      ids.actorId,
      first.deviceId,
      'rollback-owner',
      new Date(Date.parse(recoveryNow) + 1_000).toISOString(),
      60_000,
      {
        expectedGeneration: generation,
        ...(first.actorMembershipId ? { membershipId: first.actorMembershipId } : {}),
      },
    );
    expect(claim.kind).toBe('claimed');
    if (claim.kind !== 'claimed') return;
    const fence = { leaseOwner: 'rollback-owner', attemptCount: claim.operation.attemptCount };
    const result = {
      kind: 'result',
      operationId: ids.operationId,
      state: 'accepted',
      code: 'sale_recorded',
      metadata: {},
      payloadHash: 'a'.repeat(64),
      receivedAt: '2026-10-02T00:00:00Z',
      processedAt: '2026-10-02T00:00:01Z',
      replayed: false,
    };
    const putResult = db.operationResults.put.bind(db.operationResults);
    const updateOutbox = db.outbox.update.bind(db.outbox);
    let resultWriteCompleted = false;
    db.operationResults.put = (async (value: Parameters<typeof db.operationResults.put>[0]) => {
      const key = await putResult(value);
      resultWriteCompleted = true;
      return key;
    }) as unknown as typeof db.operationResults.put;
    db.outbox.update = (async () => {
      expect(resultWriteCompleted).toBe(true);
      throw new Error('forced outbox terminal update failure after result write');
    }) as unknown as typeof db.outbox.update;
    try {
      expect(await db.operationResults.get(first.id)).toBeUndefined();
      expect(await db.outbox.get(first.id)).toMatchObject({
        deliveryState: 'LEASED',
        businessOutcome: 'NONE',
        leaseOwner: fence.leaseOwner,
      });
      await expect(
        persistResult(db, ids.shopId, ids.actorId, ids.operationId, result, fence),
      ).rejects.toThrow('forced outbox terminal update failure after result write');
      expect(resultWriteCompleted).toBe(true);
    } finally {
      db.operationResults.put = putResult;
      db.outbox.update = updateOutbox;
    }
    expect(await db.operationResults.get(first.id)).toBeUndefined();
    expect(await db.outbox.get(first.id)).toMatchObject({
      deliveryState: 'LEASED',
      leaseOwner: fence.leaseOwner,
      attemptCount: fence.attemptCount,
    });
    await persistResult(db, ids.shopId, ids.actorId, ids.operationId, result, fence);
    expect(await db.outbox.get(first.id)).toMatchObject({
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
      leaseOwner: null,
    });
    expect(await db.operationResults.get(first.id)).toMatchObject({
      resultCode: 'sale_recorded',
      businessOutcome: 'ACCEPTED',
    });
    expect(await db.operationResults.count()).toBe(1);
  });
  it('compares lease expiry by instant across timezone offsets after reload', async () => {
    const row = await enqueueOperation(db, request());
    await db.outbox.update(row.id, {
      deliveryState: 'LEASED',
      leaseOwner: 'worker',
      leaseExpiresAt: '2026-10-02T02:00:00+02:00',
    });
    db.close();
    await db.open();
    expect(await recoverExpiredLeases(db, '2026-10-02T00:00:00Z')).toBe(1);
    expect(await db.outbox.get(row.id)).toMatchObject({
      deliveryState: 'QUEUED',
      leaseOwner: null,
      leaseExpiresAt: null,
    });
  });
  it('skips malformed pseudo-typed rows when claiming and lists them for migration attention', async () => {
    await enqueueOperation(db, request());
    const valid = (await db.outbox.toArray())[0]!;
    await db.outbox.put({
      ...valid,
      id: 'pseudo-row',
      operationId: 'A5000000-0000-4000-8000-000000000199',
      localSequence: 99,
    });
    const claimed = await claimDeviceLaneHead(
      db,
      ids.shopId,
      ids.actorId,
      (await db.outbox.get(valid.id))!.deviceId,
      'worker',
      new Date().toISOString(),
      60_000,
    );
    expect(claimed.kind).toBe('claimed');
    if (claimed.kind === 'claimed') expect(claimed.operation.operationId).toBe(ids.operationId);
    expect(await listLegacyOutboxRowsForMigrationAttention(db)).toHaveLength(1);
  });
  it('exports no alternate claim API outside the canonical device lane head', async () => {
    const repository = await import('./outbox-repository');
    expect('claimNextOperation' in repository).toBe(false);
  });
  it('retains unsupported payload versions for attention without claiming or rewriting them', async () => {
    const supported = await enqueueOperation(db, request());
    const unsupported = {
      ...supported,
      id: `${ids.shopId}:60000000-0000-4000-8000-000000000001`,
      operationId: '60000000-0000-4000-8000-000000000001',
      payloadVersion: 99,
      localSequence: 99,
    };
    await db.outbox.add(unsupported);
    const claimed = await claimDeviceLaneHead(
      db,
      ids.shopId,
      ids.actorId,
      supported.deviceId,
      'worker',
      new Date().toISOString(),
      60_000,
    );
    expect(claimed.kind).toBe('claimed');
    if (claimed.kind === 'claimed')
      expect(claimed.operation.operationId).toBe(supported.operationId);
    expect(await db.outbox.get(unsupported.id)).toMatchObject({
      operationId: unsupported.operationId,
      payloadVersion: 99,
      deliveryState: 'QUEUED',
    });
    expect(await listLegacyOutboxRowsForMigrationAttention(db)).toEqual([unsupported]);
  });
  it('preserves malformed v4 generic outbox rows without interpreting or dropping them', async () => {
    const oldDb = new Dexie(db.name);
    oldDb.version(4).stores({
      referenceSnapshots: 'id, updatedAt',
      sessions: 'id, shopId, state, businessDate, updatedAt, serverSyncedAt',
      outbox: 'id, updatedAt',
      acknowledgements: 'id, updatedAt',
      syncMetadata: 'id, updatedAt',
      stockProjectionState: 'id, updatedAt',
      cashProjectionState: 'id, updatedAt',
      customerReferences: 'id, updatedAt',
      catalogueProducts: 'id, shopId, isActive, name',
    });
    await oldDb.open();
    await oldDb.table('outbox').put({ id: 'unknown-pending', mystery: { raw: 'keep' } });
    oldDb.close();
    await db.open();
    expect(await db.outbox.get('unknown-pending')).toEqual({
      id: 'unknown-pending',
      mystery: { raw: 'keep' },
      authorityVerifiedAt: null,
    });
  });

  it('allocates a stable shop-scoped device identity and monotonic sequence across reopen', async () => {
    const first = await enqueueOperation(db, request());
    db.close();
    await db.open();
    const second = await enqueueOperation(
      db,
      request({ operationId: '55000000-0000-4000-8000-000000000092' }),
    );
    const otherShop = await enqueueOperation(
      db,
      request({ shopId: '57000000-0000-4000-8000-000000000002' }),
    );
    expect(second.deviceId).toBe(first.deviceId);
    expect(second.localSequence).toBe(first.localSequence + 1);
    expect(otherShop.deviceId).not.toBe(first.deviceId);
    expect(otherShop.localSequence).toBe(1);
  });

  it('preserves one gap-free shop/device sequence namespace across actors', async () => {
    const allocated: import('@avyl/sync').OutboxRecord[] = [];
    for (let i = 0; i < 20; i++)
      allocated.push(
        await enqueueOperation(
          db,
          request({
            operationId: `55000000-0000-4000-8000-${String(i + 100).padStart(12, '0')}`,
            actorId: i % 2 ? ids.actorId : '56000000-0000-4000-8000-000000000002',
          }),
        ),
      );
    expect(new Set(allocated.map((item) => item.localSequence)).size).toBe(20);
    expect(allocated.map((item) => item.localSequence).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    expect(new Set(allocated.map((item) => item.deviceId)).size).toBe(1);
    expect(await db.outbox.count()).toBe(20);
  });

  it('starts a new identity and sequence after local database data is deleted', async () => {
    const beforeWipe = await enqueueOperation(db, request());
    db.close();
    await db.delete();
    const replacement = new ShopLocalDatabase(db.name);
    await replacement.open();
    const afterWipe = await enqueueOperation(
      replacement,
      request({ operationId: '55000000-0000-4000-8000-000000000091' }),
    );
    expect(afterWipe.deviceId).not.toBe(beforeWipe.deviceId);
    expect(afterWipe.localSequence).toBe(1);
    replacement.close();
  });
});
