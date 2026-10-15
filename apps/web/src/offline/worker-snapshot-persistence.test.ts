import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { ShopLocalDatabase } from '../data/local/database';
import { getSnapshot, putSnapshot } from '../data/local/outbox-repository';
import { loadWorkerSnapshot } from './projection-coordinator';
import { setCurrentAuthContext } from '../data/local/auth-context';

const shop = '11111111-1111-4111-8111-111111111111';
const product = '22222222-2222-4222-8222-222222222222';

const v1 = {
  shopId: shop,
  fetchedAt: '2026-10-13T08:00:00.000Z',
  catalogue: [],
  projectionProductReferences: [],
  sessions: [],
  inventory: {
    items: [{ productId: product, quantityThousandths: '2000' }],
    movementOperationIds: [],
  },
  cash: { sessionId: null, expectedCents: null, movementOperationIds: [] },
};
const v2 = {
  ...v1,
  contractVersion: 2,
  inventory: {
    ...v1.inventory,
    initialization: [
      {
        productId: product,
        isInitialized: true,
        isActive: true,
        isSellable: true,
        expectedQuantityThousandths: '2000',
        lowStockThresholdThousandths: null,
        thresholdVersion: null,
        inTransitThousandths: '0',
        state: 'in_stock',
      },
    ],
  },
};

const databases: ShopLocalDatabase[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) {
    db.close();
    await db.delete();
  }
});

async function openDb() {
  const db = new ShopLocalDatabase(`snapshot-contract-${crypto.randomUUID()}`);
  databases.push(db);
  await db.open();
  return db;
}

async function establishWorkerReadIdentity(db: ShopLocalDatabase, shopId: string) {
  const userId = '33333333-3333-4333-8333-333333333333';
  const membershipId = '44444444-4444-4444-8444-444444444444';
  const deviceId = '55555555-5555-4555-8555-555555555555';
  const verifiedAt = '2026-10-13T07:00:00.000Z';
  const context = await setCurrentAuthContext(db, userId, verifiedAt);
  await db.accountBindings.put({
    id: 'current',
    schemaVersion: 1,
    userId,
    shopId,
    membershipId,
    role: 'worker',
    deviceId,
    enrollment: 'enrolled',
    verifiedAt,
    status: 'active',
    statusAt: verifiedAt,
  });
  await db.syncMetadata.put({
    id: `snapshot_identity:${shopId}:worker_projection`,
    shopId,
    updatedAt: verifiedAt,
    value: { userId, generation: context.generation, role: 'worker', membershipId },
  });
}

describe('worker projection contract persistence (Sprint 11.4)', () => {
  it('stores a version 2 projection with its contract version on the record and reads it back as version 2', async () => {
    const db = await openDb();
    await establishWorkerReadIdentity(db, shop);
    const row = await putSnapshot(db, {
      shopId: shop,
      resourceType: 'worker_projection',
      payload: v2,
      fetchedAt: v2.fetchedAt,
      contractVersion: 2,
    });
    expect(row.contractVersion).toBe(2);
    expect((await getSnapshot(db, shop, 'worker_projection'))?.contractVersion).toBe(2);
    expect(await loadWorkerSnapshot(db, shop)).toMatchObject({
      contractVersion: 2,
      inventory: { initialization: [{ state: 'in_stock', isInitialized: true }] },
    });
  });

  it('keeps an existing version 1 projection readable without a contract marker', async () => {
    const db = await openDb();
    await establishWorkerReadIdentity(db, shop);
    await db.snapshots.put({
      id: `${shop}:worker_projection`,
      shopId: shop,
      resourceType: 'worker_projection',
      payload: v1,
      fetchedAt: v1.fetchedAt,
    });
    expect(await loadWorkerSnapshot(db, shop)).toMatchObject({
      shopId: shop,
      inventory: { items: [{ productId: product }] },
    });
    expect((await getSnapshot(db, shop, 'worker_projection'))?.contractVersion).toBeUndefined();
  });

  it('fails closed on a stored projection whose version is unknown instead of guessing its shape', async () => {
    const db = await openDb();
    await establishWorkerReadIdentity(db, shop);
    await db.snapshots.put({
      id: `${shop}:worker_projection`,
      shopId: shop,
      resourceType: 'worker_projection',
      payload: { ...v1, contractVersion: 3 },
      fetchedAt: v1.fetchedAt,
    });
    await expect(loadWorkerSnapshot(db, shop)).rejects.toThrow(
      'Unsupported worker snapshot contract version.',
    );
  });
});
