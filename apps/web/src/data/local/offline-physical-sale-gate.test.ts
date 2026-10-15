import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { ShopLocalDatabase } from './database';
import { enqueueOperation } from './outbox-repository';
import { seedTestEnqueueAuthority } from '../../test/support/enqueue';

const shop = '31000000-0000-4000-8000-000000000001';
const otherShop = '31000000-0000-4000-8000-000000000002';
const actor = '31000000-0000-4000-8000-000000000003';
const session = '31000000-0000-4000-8000-000000000004';
const product = '31000000-0000-4000-8000-000000000005';
const operation = '31000000-0000-4000-8000-000000000006';
// Real time: the offline lease check rejects a verified-at instant later than the enqueue clock.
const now = new Date().toISOString();

type InitEntry = {
  productId: string;
  isInitialized: boolean;
  isActive: boolean;
  isSellable: boolean;
  expectedQuantityThousandths: string;
  lowStockThresholdThousandths: null;
  thresholdVersion: null;
  inTransitThousandths: string;
  state: 'in_stock' | 'out_of_stock';
};

const initialized = (overrides: Partial<InitEntry> = {}): InitEntry => ({
  productId: product,
  isInitialized: true,
  isActive: true,
  isSellable: true,
  expectedQuantityThousandths: '0',
  lowStockThresholdThousandths: null,
  thresholdVersion: null,
  inTransitThousandths: '0',
  state: 'out_of_stock',
  ...overrides,
});

const payloadFor = (shopId: string, inventory: Record<string, unknown>, contractVersion?: 2) => ({
  shopId,
  fetchedAt: now,
  ...(contractVersion === undefined ? {} : { contractVersion }),
  catalogue: [],
  projectionProductReferences: [],
  sessions: [],
  inventory: { items: [], movementOperationIds: [], ...inventory },
  cash: { sessionId: null, expectedCents: null, movementOperationIds: [] },
});

const GATE_DIAGNOSTIC = 'stock_not_initialized_or_contract_unsupported';

const databases: ShopLocalDatabase[] = [];
afterEach(async () => {
  for (const db of databases.splice(0)) {
    db.close();
    await db.delete();
  }
});

async function createSeededDb() {
  const db = new ShopLocalDatabase(`physical-sale-gate-${crypto.randomUUID()}`);
  databases.push(db);
  await db.open();
  // No catalogue kind map here, so the shared helper seeds no projection of its own.
  const authorization = await seedTestEnqueueAuthority(
    db,
    { shopId: shop, actorId: actor, shopSessionId: session, bindingRole: 'worker' },
    now,
  );
  await db.catalogueProducts.put({
    id: product,
    shopId: shop,
    name: 'Physical product',
    kind: 'physical',
    unitCode: 'each',
    unitMaxDecimals: 3,
    pricingMode: 'fixed',
    isActive: true,
    priceId: null,
    priceCents: '500',
    priceEffectiveFrom: now,
    updatedAt: now,
    fetchedAt: now,
  });
  return { db, authorization };
}

function saleRequest(authorization: Awaited<ReturnType<typeof seedTestEnqueueAuthority>>) {
  return {
    operationId: operation,
    operationType: 'sale.create' as const,
    payloadVersion: 2 as const,
    shopId: shop,
    actorId: actor,
    shopSessionId: session,
    dependencyIds: [] as string[],
    authorization,
    payload: {
      saleId: actor,
      lines: [
        {
          lineId: actor,
          productId: product,
          pricingMode: 'fixed',
          quantityThousandths: '1000',
          priceId: actor,
          expectedLineTotalCents: '500',
        },
      ],
      payments: [{ paymentId: actor, method: 'cash', amountCents: '500' }],
    },
  };
}

describe('offline physical sale admission requires an initialized version 2 projection (Sprint 11.4)', () => {
  it('denies a physical sale when no projection exists', async () => {
    const { db, authorization } = await createSeededDb();
    await expect(enqueueOperation(db, saleRequest(authorization))).rejects.toMatchObject({
      diagnostic: GATE_DIAGNOSTIC,
    });
    expect(await db.outbox.count()).toBe(0);
  });

  it('denies a physical sale under a version 1 projection, however complete its quantities look', async () => {
    const { db, authorization } = await createSeededDb();
    await db.snapshots.put({
      id: `${shop}:worker_projection`,
      shopId: shop,
      resourceType: 'worker_projection',
      fetchedAt: now,
      payload: payloadFor(shop, {}),
    });
    await expect(enqueueOperation(db, saleRequest(authorization))).rejects.toMatchObject({
      diagnostic: GATE_DIAGNOSTIC,
    });
    expect(await db.outbox.count()).toBe(0);
  });

  it('denies a physical sale when the record marker and payload contract disagree', async () => {
    const { db, authorization } = await createSeededDb();
    await db.snapshots.put({
      id: `${shop}:worker_projection`,
      shopId: shop,
      resourceType: 'worker_projection',
      contractVersion: 2,
      fetchedAt: now,
      payload: payloadFor(shop, {}),
    });
    await expect(enqueueOperation(db, saleRequest(authorization))).rejects.toMatchObject({
      diagnostic: GATE_DIAGNOSTIC,
    });
  });

  it('denies a physical sale for a product whose stock was never initialized', async () => {
    const { db, authorization } = await createSeededDb();
    await db.snapshots.put({
      id: `${shop}:worker_projection`,
      shopId: shop,
      resourceType: 'worker_projection',
      contractVersion: 2,
      fetchedAt: now,
      payload: {
        ...payloadFor(shop, { initialization: [initialized({ isInitialized: false })] }, 2),
      },
    });
    await expect(enqueueOperation(db, saleRequest(authorization))).rejects.toMatchObject({
      diagnostic: GATE_DIAGNOSTIC,
    });
  });

  it('denies a physical sale for an uninitialized product even when its expected quantity is positive', async () => {
    // Canonical initialization truth controls eligibility. A positive expected quantity, an inventory balance row and
    // the product row are all present here; none of them may be read as "initialized".
    const { db, authorization } = await createSeededDb();
    await db.snapshots.put({
      id: `${shop}:worker_projection`,
      shopId: shop,
      resourceType: 'worker_projection',
      contractVersion: 2,
      fetchedAt: now,
      payload: payloadFor(
        shop,
        {
          items: [{ productId: product, quantityThousandths: '5000' }],
          initialization: [
            initialized({
              isInitialized: false,
              expectedQuantityThousandths: '5000',
              state: 'in_stock',
            }),
          ],
        },
        2,
      ),
    });
    await expect(enqueueOperation(db, saleRequest(authorization))).rejects.toMatchObject({
      diagnostic: GATE_DIAGNOSTIC,
    });
    expect(await db.outbox.count()).toBe(0);
  });

  it('denies a physical sale for an uninitialized product with a positive expected quantity and no balance row', async () => {
    const { db, authorization } = await createSeededDb();
    await db.snapshots.put({
      id: `${shop}:worker_projection`,
      shopId: shop,
      resourceType: 'worker_projection',
      contractVersion: 2,
      fetchedAt: now,
      payload: payloadFor(
        shop,
        {
          initialization: [
            initialized({
              isInitialized: false,
              expectedQuantityThousandths: '5000',
              state: 'in_stock',
            }),
          ],
        },
        2,
      ),
    });
    await expect(enqueueOperation(db, saleRequest(authorization))).rejects.toMatchObject({
      diagnostic: GATE_DIAGNOSTIC,
    });
    expect(await db.outbox.count()).toBe(0);
  });

  it('denies a physical sale when the product is not sellable', async () => {
    const { db, authorization } = await createSeededDb();
    await db.snapshots.put({
      id: `${shop}:worker_projection`,
      shopId: shop,
      resourceType: 'worker_projection',
      contractVersion: 2,
      fetchedAt: now,
      payload: payloadFor(shop, { initialization: [initialized({ isSellable: false })] }, 2),
    });
    await expect(enqueueOperation(db, saleRequest(authorization))).rejects.toMatchObject({
      diagnostic: GATE_DIAGNOSTIC,
    });
  });

  it('denies a physical sale under another shop projection', async () => {
    const { db, authorization } = await createSeededDb();
    await db.snapshots.put({
      id: `${shop}:worker_projection`,
      shopId: shop,
      resourceType: 'worker_projection',
      contractVersion: 2,
      fetchedAt: now,
      payload: payloadFor(otherShop, { initialization: [initialized()] }, 2),
    });
    await expect(enqueueOperation(db, saleRequest(authorization))).rejects.toMatchObject({
      diagnostic: GATE_DIAGNOSTIC,
    });
  });

  it('admits a physical sale once the product is initialized, even when its expected quantity is zero', async () => {
    const { db, authorization } = await createSeededDb();
    await db.snapshots.put({
      id: `${shop}:worker_projection`,
      shopId: shop,
      resourceType: 'worker_projection',
      contractVersion: 2,
      fetchedAt: now,
      payload: payloadFor(shop, { initialization: [initialized()] }, 2),
    });
    const row = await enqueueOperation(db, saleRequest(authorization));
    expect(row.operationId).toBe(operation);
    expect(await db.outbox.count()).toBe(1);
  });
});
