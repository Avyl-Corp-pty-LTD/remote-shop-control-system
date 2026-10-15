import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import type { SignOutWorkInspection } from '../../data/local/sign-out-inspection';
import { ShopLocalDatabase } from '../../data/local/database';
import { putSnapshot } from '../../data/local/outbox-repository';
import { readOwnWorkerSavedItems, readWorkerHomeData } from './worker-home-data';
import {
  noteLiveAuthIdentity,
  resetLiveAuthIdentityHintForTests,
  setCurrentAuthContext,
} from '../../data/local/auth-context';
import type { OutboxRecord } from '@avyl/sync';

const shopA = 'a1000000-0000-4000-8000-000000000001';
const shopB = 'b1000000-0000-4000-8000-000000000001';
const productA = 'a2000000-0000-4000-8000-000000000001';
const productB = 'b2000000-0000-4000-8000-000000000001';
const inspection: SignOutWorkInspection = {
  status: 'CLEAR',
  inspectionAvailable: true,
  unresolvedCount: 0,
  pendingSyncCount: 0,
  recoveryOrAttentionCount: 0,
};

async function putSavedExpense(
  db: ShopLocalDatabase,
  actorId: string,
  shopId: string,
  operationId: string,
  now: string,
) {
  await setCurrentAuthContext(db, actorId, now);
  await db.accountBindings.put({
    id: 'current',
    schemaVersion: 1,
    userId: actorId,
    shopId,
    membershipId: 'c3000000-0000-4000-8000-000000000011',
    role: 'worker',
    deviceId: 'c3000000-0000-4000-8000-000000000012',
    enrollment: 'enrolled',
    verifiedAt: now,
    status: 'active',
    statusAt: now,
  });
  await db.outbox.add({
    id: `${shopId}:${operationId}`,
    envelopeVersion: 1,
    operationId,
    operationType: 'expense.record',
    payloadVersion: 2,
    shopId,
    actorId,
    deviceId: 'c3000000-0000-4000-8000-000000000012',
    localSequence: 1,
    shopSessionId: 'c5000000-0000-4000-8000-000000000011',
    clientCreatedAt: now,
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      expenseId: 'c6000000-0000-4000-8000-000000000011',
      categoryCode: 'supplies',
      description: 'Private draft text',
      amountCents: '1200',
      paymentSource: 'till_cash',
    },
    authorityVerifiedAt: null,
    deliveryState: 'QUEUED',
    businessOutcome: 'NONE',
    leaseOwner: null,
    leaseExpiresAt: null,
    attemptCount: 0,
    nextRetryAt: null,
    lastAttemptAt: null,
    lastTransportClass: null,
    lastTransportMessageCode: null,
    createdAt: now,
  } satisfies OutboxRecord);
}

describe('Worker home data', () => {
  let db: ShopLocalDatabase | undefined;
  afterEach(async () => {
    resetLiveAuthIdentityHintForTests();
    if (!db) return;
    const name = db.name;
    db.close();
    await ShopLocalDatabase.delete(name);
    db = undefined;
  });

  it('reads catalogue and physical projection only from the active shop', async () => {
    db = new ShopLocalDatabase(`worker-home-${crypto.randomUUID()}`);
    const actorId = 'c1000000-0000-4000-8000-000000000001';
    const membershipId = 'c2000000-0000-4000-8000-000000000001';
    const verifiedAt = '2026-10-10T07:00:00.000Z';
    const context = await setCurrentAuthContext(db, actorId, verifiedAt);
    await db.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId: actorId,
      shopId: shopB,
      membershipId,
      role: 'worker',
      deviceId: 'c3000000-0000-4000-8000-000000000001',
      enrollment: 'enrolled',
      verifiedAt,
      status: 'active',
      statusAt: verifiedAt,
    });
    await db.syncMetadata.put({
      id: `snapshot_identity:${shopB}:worker_projection`,
      shopId: shopB,
      updatedAt: verifiedAt,
      value: { userId: actorId, generation: context.generation, role: 'worker', membershipId },
    });
    const fetchedAt = '2026-10-10T08:00:00.000Z';
    await db.catalogueProducts.bulkPut([
      {
        id: productA,
        shopId: shopA,
        name: 'Shop A item',
        kind: 'physical',
        unitCode: 'each',
        unitMaxDecimals: 0,
        pricingMode: 'fixed',
        isActive: true,
        priceId: null,
        priceCents: '100',
        priceEffectiveFrom: null,
        updatedAt: fetchedAt,
        fetchedAt,
      },
      {
        id: productB,
        shopId: shopB,
        name: 'Shop B item',
        kind: 'physical',
        unitCode: 'each',
        unitMaxDecimals: 0,
        pricingMode: 'fixed',
        isActive: true,
        priceId: null,
        priceCents: '200',
        priceEffectiveFrom: null,
        updatedAt: fetchedAt,
        fetchedAt,
      },
    ]);
    for (const shopId of [shopA, shopB]) {
      const productId = shopId === shopA ? productA : productB;
      await putSnapshot(db, {
        shopId,
        resourceType: 'worker_projection',
        fetchedAt,
        payload: {
          shopId,
          fetchedAt,
          catalogue: [],
          projectionProductReferences: [{ productId, productKind: 'physical' }],
          sessions: [],
          inventory: {
            items: [{ productId, quantityThousandths: '1000' }],
            movementOperationIds: [],
          },
          cash: {
            sessionId: null,
            expectedCents: null,
            movementOperationIds: [],
          },
        },
      });
    }

    const result = await readWorkerHomeData(db, shopB, async () => inspection);

    expect(result.stock).toEqual({ available: true, tracked: 1, outOfStock: 0 });
    expect(result.cash).toEqual({
      sessionId: null,
      projectedCurrentCashCents: null,
      currentUnresolvedCashCents: '0',
      historicalUnresolvedCashCents: '0',
    });
    expect(result.work).toEqual(inspection);
    expect(JSON.stringify(result)).not.toContain(shopA);
    expect(JSON.stringify(result)).not.toContain(shopB);
    expect(JSON.stringify(result)).not.toContain(productA);
    expect(JSON.stringify(result)).not.toContain(productB);
  });

  it('keeps the current actor work summary visible when projection data is invalid', async () => {
    db = new ShopLocalDatabase(`worker-home-${crypto.randomUUID()}`);
    await db.snapshots.put({
      id: `${shopA}:worker_projection`,
      shopId: shopA,
      resourceType: 'worker_projection',
      payload: { invalid: true },
      fetchedAt: '2026-10-10T08:00:00.000Z',
    });
    const pending: SignOutWorkInspection = {
      status: 'PENDING_SYNC',
      inspectionAvailable: true,
      unresolvedCount: 1,
      pendingSyncCount: 1,
      recoveryOrAttentionCount: 0,
    };

    const result = await readWorkerHomeData(db, shopA, async () => pending);

    expect(result.projectionAvailable).toBe(false);
    expect(result.stock.available).toBe(false);
    expect(result.cash.projectedCurrentCashCents).toBeNull();
    expect(result.work).toEqual(pending);
  });

  it('shows only the active Worker own saved items with plain status and no payload details', async () => {
    db = new ShopLocalDatabase(`worker-home-saved-items-${crypto.randomUUID()}`);
    const actorId = 'c1000000-0000-4000-8000-000000000011';
    const operationId = 'c4000000-0000-4000-8000-000000000011';
    const now = new Date().toISOString();
    await putSavedExpense(db, actorId, shopA, operationId, now);

    const items = await readOwnWorkerSavedItems(db, shopA, actorId);
    expect(items).toEqual([
      {
        createdAt: now,
        type: 'Expense',
        totalCents: '1200',
        state: 'Saved. Waiting to send.',
      },
    ]);
    expect(JSON.stringify(items)).not.toContain(operationId);
    expect(JSON.stringify(items)).not.toContain('Shop supplies');

    await db.authContexts.update('current', {
      status: 'authenticated',
      userId: 'd1000000-0000-4000-8000-000000000011',
      generation: 99,
      logoutIntent: 'none',
      signInAttempt: null,
    });
    expect(await readOwnWorkerSavedItems(db, shopA, actorId)).toEqual([]);
    expect(await readOwnWorkerSavedItems(db, shopB)).toEqual([]);
  });

  it('does not show saved items after durable logout', async () => {
    db = new ShopLocalDatabase(`worker-home-saved-items-identity-${crypto.randomUUID()}`);
    const actorId = 'c1000000-0000-4000-8000-000000000021';
    const now = new Date().toISOString();
    await putSavedExpense(db, actorId, shopA, 'c4000000-0000-4000-8000-000000000021', now);
    expect(await readOwnWorkerSavedItems(db, shopA, actorId)).toHaveLength(1);
    await db.authContexts.update('current', {
      status: 'signed_out',
      userId: null,
      generation: 99,
      logoutIntent: 'complete',
    });
    expect(await readOwnWorkerSavedItems(db, shopA)).toEqual([]);
  });

  it('fails closed for an old saved-work view when the live auth session changes actor', async () => {
    db = new ShopLocalDatabase(`worker-home-saved-items-live-identity-${crypto.randomUUID()}`);
    const actorId = 'c1000000-0000-4000-8000-000000000031';
    const now = new Date().toISOString();
    await putSavedExpense(db, actorId, shopA, 'c4000000-0000-4000-8000-000000000031', now);
    noteLiveAuthIdentity('d1000000-0000-4000-8000-000000000031');
    expect(await readOwnWorkerSavedItems(db, shopA, actorId)).toEqual([]);
  });
});
