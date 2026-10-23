import { canonicalizeUuid, startupCapabilities } from '@avyl/sync';
import { isOfflineEligibleOperation } from '@avyl/sync-contracts';
import { vi } from 'vitest';
import type { OutboxRecord } from '@avyl/sync';
import type { ShopLocalDatabase } from '../../data/local/database';
import {
  enqueueOperation,
  persistResult,
  type EnqueueInput,
} from '../../data/local/outbox-repository';
import {
  authContextSchema,
  beginDurableLogout,
  beginExplicitSignIn,
  completeExplicitSignIn,
  completeDurableLogout,
  noteLiveAuthIdentity,
  setAuthOperationalState,
  setCurrentAuthContext,
} from '../../data/local/auth-context';
import { grantRuntimeOfflineCreation } from '../../data/local/runtime-authority';
import { rebaseRuntimeClock } from '../../data/local/runtime-clock';

type EnqueueWithoutAuthorization = Omit<EnqueueInput, 'authorization'>;
type EnqueueTestInput = EnqueueWithoutAuthorization & {
  readonly membershipId?: string;
  /** Binding role. Defaults to worker, or owner for a free-text expense a Worker may not queue. */
  readonly bindingRole?: 'owner' | 'worker';
  readonly catalogueProductKinds?: Readonly<Record<string, 'physical' | 'digital_service'>>;
};
type EnqueueFunction = (db: ShopLocalDatabase, input: EnqueueInput) => Promise<OutboxRecord>;

export async function setTestAuthIdentity(db: ShopLocalDatabase, actorId: string, now: string) {
  const existing = authContextSchema.safeParse(await db.authContexts.get('current'));
  if (
    existing.success &&
    existing.data.status === 'authenticated' &&
    existing.data.userId === actorId &&
    existing.data.logoutIntent === 'none'
  ) {
    noteLiveAuthIdentity(actorId);
    return existing.data;
  }
  if (!existing.success) return setCurrentAuthContext(db, actorId, now);
  if (existing.data.logoutIntent === 'none' || existing.data.status === 'authenticated')
    await beginDurableLogout(db, now);
  await completeDurableLogout(db);
  const attemptId = crypto.randomUUID();
  await beginExplicitSignIn(db, attemptId, now);
  const next = await completeExplicitSignIn(db, attemptId, actorId, now);
  if (!next) throw new Error('Test explicit identity transition was fenced.');
  noteLiveAuthIdentity(actorId);
  return next;
}

export interface SeedTestAuthorityInput {
  readonly shopId: string;
  readonly actorId: string;
  readonly shopSessionId: string;
  readonly deviceId?: string;
  readonly membershipId?: string;
  readonly bindingRole: 'owner' | 'worker';
  readonly catalogueProductKinds?: Readonly<Record<string, 'physical' | 'digital_service'>>;
  readonly sessionState?: 'open' | 'active' | 'closing' | 'closed';
}

/**
 * Seeds a version 2 worker projection in which every listed product is initialized, active and sellable.
 * Returns true only when this call created the row, so a caller can remove exactly what it added.
 */
export async function seedInitializedPhysicalStockForTest(
  db: ShopLocalDatabase,
  rawShopId: string,
  rawProductIds: readonly string[],
  now: string,
): Promise<boolean> {
  const shopId = canonicalizeUuid(rawShopId, 'shopId');
  const productIds = [
    ...new Set(rawProductIds.map((id) => canonicalizeUuid(id, 'test.productId'))),
  ];
  if (productIds.length === 0 || (await db.snapshots.get(`${shopId}:worker_projection`)))
    return false;
  await db.snapshots.put({
    id: `${shopId}:worker_projection`,
    shopId,
    resourceType: 'worker_projection',
    contractVersion: 2,
    fetchedAt: now,
    payload: {
      shopId,
      fetchedAt: now,
      contractVersion: 2,
      catalogue: [],
      projectionProductReferences: [],
      sessions: [],
      inventory: {
        items: [],
        movementOperationIds: [],
        initialization: productIds.map((productId) => ({
          productId,
          isInitialized: true,
          isActive: true,
          isSellable: true,
          expectedQuantityThousandths: '0',
          lowStockThresholdThousandths: null,
          thresholdVersion: null,
          inTransitThousandths: '0',
          state: 'out_of_stock',
        })),
      },
      cash: { sessionId: null, expectedCents: null, movementOperationIds: [] },
    },
  });
  return true;
}

/** Seeds the persisted authority the production enqueue transaction requires and returns it. */
export async function seedTestEnqueueAuthority(
  db: ShopLocalDatabase,
  input: SeedTestAuthorityInput,
  now = new Date().toISOString(),
) {
  await db.openSafely();
  const shopId = canonicalizeUuid(input.shopId, 'shopId');
  const actorId = canonicalizeUuid(input.actorId, 'actorId');
  noteLiveAuthIdentity(actorId);
  const sessionId = canonicalizeUuid(input.shopSessionId, 'shopSessionId');
  const legacyKinds = input.catalogueProductKinds ?? {};
  const requestedDeviceId =
    input.deviceId !== undefined ? canonicalizeUuid(input.deviceId, 'deviceId') : undefined;
  let deviceId = '';
  await db.transaction('rw', [db.syncMetadata, db.deviceStates], async () => {
    const key = `device_identity:${shopId}`;
    const existing = await db.syncMetadata.get(key);
    deviceId = existing?.value
      ? canonicalizeUuid(String(existing.value), 'deviceId')
      : (requestedDeviceId ?? canonicalizeUuid(crypto.randomUUID(), 'deviceId'));
    await db.syncMetadata.put({ id: key, shopId, updatedAt: now, value: deviceId });
    const stateId = `${shopId}:${deviceId}`;
    if (!(await db.deviceStates.get(stateId)))
      await db.deviceStates.add({
        id: stateId,
        shopId,
        deviceId,
        nextLocalSequence: 1,
        createdAt: now,
      });
  });
  const membershipId =
    input.membershipId !== undefined
      ? canonicalizeUuid(input.membershipId, 'membershipId')
      : actorId;
  const authContext = await setTestAuthIdentity(db, actorId, now);
  await db.accountBindings.put({
    id: 'current',
    schemaVersion: 1,
    userId: actorId,
    shopId,
    membershipId,
    role: input.bindingRole,
    deviceId,
    enrollment: 'enrolled',
    verifiedAt: now,
    status: 'active',
    statusAt: now,
  });
  const oldClock = await db.deviceClock.get(deviceId);
  if (!oldClock || Date.parse(now) >= Date.parse(oldClock.lastObservedAt))
    await db.deviceClock.put({
      id: deviceId,
      schemaVersion: 1,
      deviceId,
      lastObservedAt: now,
    });
  await db.sessions.put({
    id: sessionId,
    shopId,
    state: input.sessionState ?? 'active',
    businessDate: now.slice(0, 10),
    openedAt: now,
    updatedAt: now,
    serverSyncedAt: now,
  });
  for (const [rawProductId, kind] of Object.entries(legacyKinds)) {
    const productId = canonicalizeUuid(rawProductId, 'test.productId');
    const cached = await db.catalogueProducts.get(productId);
    if (cached?.shopId === shopId) continue;
    await db.catalogueProducts.put({
      id: productId,
      shopId,
      name: 'Test product',
      kind,
      unitCode: 'each',
      unitMaxDecimals: 3,
      pricingMode: 'fixed',
      isActive: true,
      priceId: null,
      priceCents: null,
      priceEffectiveFrom: null,
      updatedAt: now,
      fetchedAt: now,
    });
  }
  // Offline physical sales need a version 2 projection proving each physical product is initialized.
  // The persisted catalogue is authorization input; a caller supplied kind map is inert and
  // must not alter fixture stock readiness either.
  const physicalProductIds = (await db.catalogueProducts.where('shopId').equals(shopId).toArray())
    .filter((product) => product.kind === 'physical')
    .map((product) => product.id);
  await seedInitializedPhysicalStockForTest(db, shopId, physicalProductIds, now);
  const authorization = {
    state: 'OFFLINE_READY' as const,
    capabilities: startupCapabilities('OFFLINE_READY', input.bindingRole),
    userId: actorId,
    membershipId,
    deviceId,
    authGeneration: authContext.generation,
  };
  if (authContext.operationalState !== 'ready') {
    const setReady = await setAuthOperationalState(db, actorId, authContext.generation, 'ready');
    if (!setReady) throw new Error('Test auth context was superseded.');
  }
  grantRuntimeOfflineCreation({
    userId: actorId,
    membershipId,
    shopId,
    deviceId,
    role: input.bindingRole,
    generation: authContext.generation,
    verifiedAt: now,
  });
  rebaseRuntimeClock(Date.parse(now));
  return authorization;
}

export async function enqueueAuthorizedTestOperation(
  _persist: EnqueueFunction,
  db: ShopLocalDatabase,
  input: EnqueueTestInput | EnqueueInput,
  now = new Date().toISOString(),
) {
  void _persist;
  const requestedRole = (input as EnqueueTestInput).bindingRole;
  const bindingRole: 'owner' | 'worker' =
    requestedRole ??
    (input.operationType === 'expense.record' &&
    !isOfflineEligibleOperation({
      operationType: input.operationType,
      payloadVersion: input.payloadVersion,
      payload: input.payload,
      dependencyIds: input.dependencyIds,
      role: 'worker',
    })
      ? 'owner'
      : 'worker');
  const requestedDeviceId =
    'deviceId' in input && typeof input.deviceId === 'string' ? input.deviceId : undefined;
  const authorization = await seedTestEnqueueAuthority(
    db,
    {
      shopId: input.shopId,
      actorId: input.actorId,
      shopSessionId: input.shopSessionId,
      ...(requestedDeviceId === undefined ? {} : { deviceId: requestedDeviceId }),
      ...('membershipId' in input && typeof input.membershipId === 'string'
        ? { membershipId: input.membershipId }
        : {}),
      bindingRole,
      catalogueProductKinds: (input as EnqueueTestInput).catalogueProductKinds ?? {},
    },
    now,
  );
  const {
    membershipId: _testMembershipId,
    catalogueProductKinds: _testKinds,
    bindingRole: _testBindingRole,
    ...request
  } = input as EnqueueTestInput;
  void _testMembershipId;
  void _testKinds;
  void _testBindingRole;
  return enqueueAtTestTime(db, { ...request, authorization }, now);
}

/** Test-only clock injection; production enqueue has no timestamp/factory parameter. */
export async function enqueueAtTestTime(
  db: ShopLocalDatabase,
  input: EnqueueInput,
  now: string,
): Promise<OutboxRecord> {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse(now));
  try {
    return await enqueueOperation(db, input);
  } finally {
    clock.mockRestore();
  }
}

/** Install one persisted test authority after simulating a cross-tab account/device switch. */
export async function setTestAuthority(
  db: ShopLocalDatabase,
  shopId: string,
  actorId: string,
  deviceId: string,
  membershipId = actorId,
  status: 'active' | 'revoked' = 'active',
  role?: 'owner' | 'worker',
): Promise<void> {
  const now = new Date().toISOString();
  shopId = canonicalizeUuid(shopId, 'shopId');
  actorId = canonicalizeUuid(actorId, 'actorId');
  deviceId = canonicalizeUuid(deviceId, 'deviceId');
  membershipId = canonicalizeUuid(membershipId, 'membershipId');
  const auth = await setTestAuthIdentity(db, actorId, now);
  if (status === 'active' && auth.operationalState !== 'ready')
    await setAuthOperationalState(db, actorId, auth.generation, 'ready');
  const prior = await db.accountBindings.get('current');
  const sameVerifiedIdentity =
    prior?.userId === actorId &&
    prior.shopId === shopId &&
    prior.membershipId === membershipId &&
    prior.deviceId === deviceId &&
    prior.status === 'active';
  await db.transaction(
    'rw',
    [db.accountBindings, db.deviceStates, db.deviceClock, db.syncMetadata],
    async () => {
      await db.accountBindings.put({
        id: 'current',
        schemaVersion: 1,
        userId: actorId,
        shopId,
        membershipId,
        role: role ?? prior?.role ?? 'worker',
        deviceId,
        enrollment: 'enrolled',
        verifiedAt: sameVerifiedIdentity ? (prior.verifiedAt ?? now) : now,
        status,
        statusAt: now,
      });
      const stateId = `${shopId}:${deviceId}`;
      if (!(await db.deviceStates.get(stateId)))
        await db.deviceStates.add({
          id: stateId,
          shopId,
          deviceId,
          nextLocalSequence: 1,
          createdAt: now,
        });
      await db.syncMetadata.put({
        id: `device_identity:${shopId}`,
        shopId,
        updatedAt: now,
        value: deviceId,
      });
      const clock = await db.deviceClock.get(deviceId);
      if (!clock || Date.parse(now) >= Date.parse(clock.lastObservedAt))
        await db.deviceClock.put({
          id: deviceId,
          schemaVersion: 1,
          deviceId,
          lastObservedAt: now,
        });
    },
  );
  const binding = await db.accountBindings.get('current');
  if (status === 'active' && binding?.verifiedAt)
    grantRuntimeOfflineCreation({
      userId: actorId,
      membershipId,
      shopId,
      deviceId,
      role: binding.role,
      generation: auth.generation,
      verifiedAt: binding.verifiedAt,
    });
  if (status === 'active' && binding?.verifiedAt)
    rebaseRuntimeClock(Date.parse(binding.verifiedAt));
}

/** Test-only server-result injection through the same durable lease fence as production sync. */
export async function persistClaimedResultForTest(
  db: ShopLocalDatabase,
  shopId: string,
  actorId: string,
  operationId: string,
  response: unknown,
) {
  const row = await db.outbox
    .where('[shopId+operationId]')
    .equals([canonicalizeUuid(shopId, 'shopId'), canonicalizeUuid(operationId, 'operationId')])
    .first();
  if (!row) throw new Error('Test result row is missing.');
  if (row.deliveryState === 'DELIVERED')
    return persistResult(db, shopId, actorId, operationId, response);
  const owner = row.deliveryState === 'LEASED' ? row.leaseOwner : crypto.randomUUID();
  if (!owner) throw new Error('Test lease owner is missing.');
  let attemptCount = row.attemptCount;
  if (row.deliveryState !== 'LEASED') {
    const now = new Date();
    const leaseExpiresAt = new Date(now.getTime() + 60_000).toISOString();
    attemptCount++;
    await db.transaction('rw', [db.outbox, db.deviceLaneMetadata], async () => {
      const current = await db.outbox.get(row.id);
      if (
        !current ||
        current.deliveryState === 'DELIVERED' ||
        current.deliveryState === 'LOCAL_RECOVERY'
      )
        throw new Error('Test result row is not claimable.');
      const updated = {
        ...current,
        deliveryState: 'LEASED' as const,
        leaseOwner: owner,
        leaseExpiresAt,
        attemptCount,
        lastAttemptAt: now.toISOString(),
        nextRetryAt: null,
      };
      await db.outbox.put(updated);
      const lane = await db.deviceLaneMetadata.get(row.id);
      if (!lane) throw new Error('Test result lane metadata is missing.');
      await db.deviceLaneMetadata.put({
        ...lane,
        deliveryState: 'LEASED',
        leaseExpiresAt,
        attemptCount,
        nextRetryAt: null,
      });
    });
  }
  return persistResult(db, shopId, actorId, operationId, response, {
    leaseOwner: owner,
    attemptCount,
  });
}

/** Mirrors the payload-free derived scheduling index when a test seeds a raw row. */
export async function seedDeviceLaneMetadataForTest(
  db: ShopLocalDatabase,
  row: OutboxRecord,
): Promise<void> {
  await db.deviceLaneMetadata.put({
    id: row.id,
    schemaVersion: 1,
    shopId: row.shopId,
    operationId: row.operationId,
    actorId: row.actorId,
    ...(row.actorMembershipId ? { actorMembershipId: row.actorMembershipId } : {}),
    deviceId: row.deviceId,
    localSequence: row.localSequence,
    operationType: row.operationType,
    payloadVersion: row.payloadVersion,
    attemptCount: row.attemptCount,
    deliveryState: row.deliveryState,
    businessOutcome: row.businessOutcome,
    leaseExpiresAt: row.leaseExpiresAt,
    nextRetryAt: row.nextRetryAt,
    supported: isOfflineEligibleOperation(row),
    localAttention: row.lastTransportClass === 'local_attention',
    lastTransportClass: row.lastTransportClass,
    lastTransportMessageCode: row.lastTransportMessageCode,
  });
}
