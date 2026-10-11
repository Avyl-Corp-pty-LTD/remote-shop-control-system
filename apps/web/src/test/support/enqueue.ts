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
  noteLiveAuthIdentity,
  setAuthOperationalState,
  setCurrentAuthContext,
} from '../../data/local/auth-context';

type EnqueueWithoutAuthorization = Omit<EnqueueInput, 'authorization'>;
type EnqueueTestInput = EnqueueWithoutAuthorization & {
  readonly membershipId?: string;
  readonly catalogueProductKinds?: Readonly<Record<string, 'physical' | 'digital_service'>>;
};
type EnqueueFunction = (db: ShopLocalDatabase, input: EnqueueInput) => Promise<OutboxRecord>;

export async function enqueueAuthorizedTestOperation(
  _persist: EnqueueFunction,
  db: ShopLocalDatabase,
  input: EnqueueTestInput | EnqueueInput,
  now = new Date().toISOString(),
) {
  void _persist;
  await db.openSafely();
  const shopId = canonicalizeUuid(input.shopId, 'shopId');
  const actorId = canonicalizeUuid(input.actorId, 'actorId');
  noteLiveAuthIdentity(actorId);
  const sessionId = canonicalizeUuid(input.shopSessionId, 'shopSessionId');
  const legacyKinds = (input as EnqueueTestInput).catalogueProductKinds ?? {};
  const requestedDeviceId =
    'deviceId' in input && typeof input.deviceId === 'string'
      ? canonicalizeUuid(input.deviceId, 'deviceId')
      : undefined;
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
    'membershipId' in input && typeof input.membershipId === 'string'
      ? canonicalizeUuid(input.membershipId, 'membershipId')
      : actorId;
  const existingAuthContext = authContextSchema.safeParse(await db.authContexts.get('current'));
  const authContext =
    existingAuthContext.success &&
    existingAuthContext.data.status === 'authenticated' &&
    existingAuthContext.data.userId === actorId
      ? existingAuthContext.data
      : await setCurrentAuthContext(db, actorId, now);
  await db.accountBindings.put({
    id: 'current',
    schemaVersion: 1,
    userId: actorId,
    shopId,
    membershipId,
    role: 'worker',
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
    state: 'active',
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
  const {
    membershipId: _testMembershipId,
    catalogueProductKinds: _testKinds,
    ...request
  } = input as EnqueueTestInput;
  void _testMembershipId;
  void _testKinds;
  const role = 'worker';
  const authorization = {
    state: 'OFFLINE_READY' as const,
    capabilities: startupCapabilities('OFFLINE_READY', role),
    userId: actorId,
    membershipId,
    deviceId,
    authGeneration: authContext.generation,
  };
  if (authContext.operationalState !== 'ready') {
    const setReady = await setAuthOperationalState(db, actorId, authContext.generation, 'ready');
    if (!setReady) throw new Error('Test auth context was superseded.');
  }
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
): Promise<void> {
  const now = new Date().toISOString();
  shopId = canonicalizeUuid(shopId, 'shopId');
  actorId = canonicalizeUuid(actorId, 'actorId');
  deviceId = canonicalizeUuid(deviceId, 'deviceId');
  membershipId = canonicalizeUuid(membershipId, 'membershipId');
  const auth = await setCurrentAuthContext(db, actorId, now);
  if (status === 'active' && auth.operationalState !== 'ready')
    await setAuthOperationalState(db, actorId, auth.generation, 'ready');
  const prior = await db.accountBindings.get('current');
  await db.transaction('rw', [db.accountBindings, db.deviceStates, db.syncMetadata], async () => {
    await db.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId: actorId,
      shopId,
      membershipId,
      role: prior?.role ?? 'worker',
      deviceId,
      enrollment: 'enrolled',
      verifiedAt: prior?.verifiedAt ?? now,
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
  });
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
