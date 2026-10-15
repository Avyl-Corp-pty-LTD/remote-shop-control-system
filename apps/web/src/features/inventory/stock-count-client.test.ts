import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OutboxRecord } from '@avyl/sync';
import { ShopLocalDatabase } from '../../data/local/database';
import { seedTestEnqueueAuthority } from '../../test/support/enqueue';
import {
  countLocalUnsyncedPhysicalOperations,
  PendingLocalPhysicalOperationsError,
  submitStockCount,
} from './stock-count-client';

const shop = 'a1000000-0000-4000-8000-000000000001';
const otherShop = 'a1000000-0000-4000-8000-000000000002';
const actor = 'a2000000-0000-4000-8000-000000000001';
const otherActor = 'a2000000-0000-4000-8000-000000000002';
const session = 'a3000000-0000-4000-8000-000000000001';
const physicalProduct = 'a4000000-0000-4000-8000-000000000001';
const digitalProduct = 'a4000000-0000-4000-8000-000000000002';
const now = new Date().toISOString();

const databases: ShopLocalDatabase[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(
    databases.splice(0).map(async (db) => {
      db.close();
      await db.delete();
    }),
  );
});

async function createDb() {
  const db = new ShopLocalDatabase(`stock-count-pending-${crypto.randomUUID()}`);
  databases.push(db);
  await db.open();
  await db.catalogueProducts.bulkPut([
    {
      id: physicalProduct,
      shopId: shop,
      name: 'Flour',
      kind: 'physical',
      unitCode: 'bag',
      unitMaxDecimals: 0,
      pricingMode: 'fixed',
      isActive: true,
      priceId: null,
      priceCents: null,
      priceEffectiveFrom: null,
      updatedAt: now,
      fetchedAt: now,
    },
    {
      id: digitalProduct,
      shopId: shop,
      name: 'Service',
      kind: 'digital_service',
      unitCode: 'each',
      unitMaxDecimals: 0,
      pricingMode: 'fixed',
      isActive: true,
      priceId: null,
      priceCents: null,
      priceEffectiveFrom: null,
      updatedAt: now,
      fetchedAt: now,
    },
  ]);
  return db;
}

function sale(
  operationId: string,
  options: {
    readonly shopId?: string;
    readonly actorId?: string;
    readonly productId?: string;
    readonly deliveryState?: OutboxRecord['deliveryState'];
  } = {},
): OutboxRecord {
  const shopId = options.shopId ?? shop;
  const actorId = options.actorId ?? actor;
  const productId = options.productId ?? physicalProduct;
  return {
    id: `${shopId}:${operationId}`,
    envelopeVersion: 1,
    operationId,
    operationType: 'sale.create',
    payloadVersion: 2,
    shopId,
    actorId,
    deviceId: 'a5000000-0000-4000-8000-000000000001',
    localSequence: Number.parseInt(operationId.slice(-4), 16),
    shopSessionId: session,
    clientCreatedAt: now,
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      saleId: operationId,
      lines: [
        {
          lineId: 'a6000000-0000-4000-8000-000000000001',
          productId,
          pricingMode: 'fixed',
          quantityThousandths: '1000',
          priceId: 'a7000000-0000-4000-8000-000000000001',
          expectedLineTotalCents: '100',
        },
      ],
      payments: [
        { paymentId: 'a8000000-0000-4000-8000-000000000001', method: 'cash', amountCents: '100' },
      ],
    },
    deliveryState: options.deliveryState ?? 'QUEUED',
    businessOutcome: 'NONE',
    leaseOwner: null,
    leaseExpiresAt: null,
    attemptCount: 0,
    nextRetryAt: null,
    lastAttemptAt: null,
    lastTransportClass: null,
    lastTransportMessageCode: null,
    createdAt: now,
    authorityVerifiedAt: null,
  };
}

describe('stock count local pending physical operation gate', () => {
  it('counts unresolved physical Sales for this actor and shop, excluding delivered, digital, and foreign rows', async () => {
    const db = await createDb();
    await db.outbox.bulkPut([
      sale('b1000000-0000-4000-8000-000000000001'),
      sale('b1000000-0000-4000-8000-000000000002', { deliveryState: 'DELIVERED' }),
      sale('b1000000-0000-4000-8000-000000000003', { productId: digitalProduct }),
      sale('b1000000-0000-4000-8000-000000000004', { actorId: otherActor }),
      sale('b1000000-0000-4000-8000-000000000005', { shopId: otherShop }),
    ]);

    await expect(countLocalUnsyncedPhysicalOperations(db, shop, actor)).resolves.toBe(1);
  });

  it('fails closed when a pending Sale payload or its catalogue identity cannot prove digital-only scope', async () => {
    const db = await createDb();
    const malformed = sale('b1000000-0000-4000-8000-000000000006');
    await db.outbox.bulkPut([
      { ...sale('b1000000-0000-4000-8000-000000000007'), payload: {} },
      sale('b1000000-0000-4000-8000-000000000008', {
        productId: 'a4000000-0000-4000-8000-000000000099',
      }),
      { ...malformed, deliveryState: 'LOCAL_RECOVERY' },
    ]);

    await expect(countLocalUnsyncedPhysicalOperations(db, shop, actor)).resolves.toBe(3);
  });

  it('blocks canonical submission before transport while this actor has an unresolved physical Sale', async () => {
    const db = await createDb();
    await db.outbox.add(sale('b1000000-0000-4000-8000-000000000009'));
    const productId = 'a4000000-0000-4000-8000-000000000010';
    const input = {
      client: {} as never,
      db,
      shopId: shop,
      actorId: actor,
      membershipId: actor,
      deviceId: 'a5000000-0000-4000-8000-000000000001',
      sessionId: session,
      attemptId: 'a9000000-0000-4000-8000-000000000001',
      countId: 'a9000000-0000-4000-8000-000000000002',
      scope: {
        products: [
          {
            productId,
            name: 'Rice',
            unitCode: 'bag',
            unitMaxDecimals: 0,
            isActive: true,
          },
        ],
        blindContext: {
          sessionId: session,
          closingAttemptSeq: 1,
          visibilityGeneration: 2,
          contextId: 'aa000000-0000-4000-8000-000000000001',
        },
      },
      entries: [{ productId, unitCode: 'bag', quantityText: '1', zeroConfirmed: false }],
    };

    await expect(submitStockCount(input)).rejects.toBeInstanceOf(
      PendingLocalPhysicalOperationsError,
    );
  });

  it('keeps the result hidden when count submission has an uncertain transport outcome', async () => {
    const db = await createDb();
    const authority = await seedTestEnqueueAuthority(db, {
      shopId: shop,
      actorId: actor,
      membershipId: actor,
      shopSessionId: session,
      bindingRole: 'worker',
    });
    const fetch = vi.fn(async () => new Response('{}', { status: 503 }));
    const resultReader = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const client = {
      auth: {
        getSession: vi.fn(async () => ({
          data: { session: { access_token: 'test-token' } },
          error: null,
        })),
      },
      supabaseUrl: 'https://example.supabase.co',
      supabaseKey: 'test-anon-key',
      headers: {},
      rest: { schemaName: 'public' },
      rpc: resultReader,
    } as never;
    const input = {
      client,
      db,
      shopId: shop,
      actorId: actor,
      membershipId: actor,
      deviceId: authority.deviceId,
      sessionId: session,
      attemptId: 'a9000000-0000-4000-8000-000000000011',
      countId: 'a9000000-0000-4000-8000-000000000012',
      scope: {
        products: [
          {
            productId: physicalProduct,
            name: 'Flour',
            unitCode: 'bag',
            unitMaxDecimals: 0,
            isActive: true,
          },
        ],
        blindContext: {
          sessionId: session,
          closingAttemptSeq: 1,
          visibilityGeneration: 2,
          contextId: 'aa000000-0000-4000-8000-000000000011',
        },
      },
      entries: [
        { productId: physicalProduct, unitCode: 'bag', quantityText: '1', zeroConfirmed: false },
      ],
    };

    await expect(submitStockCount(input)).resolves.toEqual({ state: 'unknown' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(resultReader).not.toHaveBeenCalled();
    const [attempt] = await db.inventoryOperationAttempts.toArray();
    expect(attempt).toMatchObject({
      attemptId: input.attemptId,
      operationType: 'stock.count_submit',
      state: 'SUBMITTED',
    });
  });
});
