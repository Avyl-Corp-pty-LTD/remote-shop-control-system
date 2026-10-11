import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { ShopLocalDatabase } from './database';
import { enqueueOperation as persistEnqueueOperation } from './outbox-repository';
import {
  checkLocalIntegrity,
  ensureStableDeviceIdentity,
  LocalStateIncompatibleError,
} from './local-integrity';
import { enqueueAuthorizedTestOperation } from '../../test/support/enqueue';

const actor = 'a1000000-0000-4000-8000-000000000001';
const shop = 'a2000000-0000-4000-8000-000000000001';
const session = 'a3000000-0000-4000-8000-000000000001';
const product = 'a4000000-0000-4000-8000-000000000001';
const device = 'a5000000-0000-4000-8000-000000000001';
const instant = '2026-10-10T08:00:00.000Z';

describe('durable local integrity', () => {
  const databases: ShopLocalDatabase[] = [];
  async function createDb() {
    const db = new ShopLocalDatabase(`local-integrity-test-${crypto.randomUUID()}`);
    databases.push(db);
    await db.open();
    return db;
  }
  async function enqueue(db: ShopLocalDatabase) {
    return enqueueAuthorizedTestOperation(
      persistEnqueueOperation,
      db,
      {
        operationId: crypto.randomUUID(),
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId: shop,
        actorId: actor,
        shopSessionId: session,
        dependencyIds: [],
        payload: {
          saleId: crypto.randomUUID(),
          lines: [
            {
              lineId: crypto.randomUUID(),
              productId: product,
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: crypto.randomUUID(),
              expectedLineTotalCents: '500',
            },
          ],
          payments: [{ paymentId: crypto.randomUUID(), method: 'cash', amountCents: '500' }],
        },
        catalogueProductKinds: { [product]: 'physical' },
      },
      instant,
    );
  }
  afterEach(async () => {
    await Promise.all(
      databases.splice(0).map(async (db) => {
        db.close();
        await db.delete();
      }),
    );
  });

  it('creates a stable device identity only on the explicit online bootstrap path', async () => {
    const db = await createDb();
    const first = await ensureStableDeviceIdentity(db, shop, instant, true);
    const reopened = await ensureStableDeviceIdentity(db, shop, instant, false);
    expect(reopened).toBe(first);
    expect(await db.deviceStates.get(`${shop}:${first}`)).toMatchObject({
      shopId: shop,
      deviceId: first,
      nextLocalSequence: 1,
    });
    const emptyOfflineDevice = await createDb();
    await expect(
      ensureStableDeviceIdentity(emptyOfflineDevice, shop, instant, false),
    ).rejects.toBeInstanceOf(LocalStateIncompatibleError);
  });

  it.each([
    [
      'results-only history',
      async (db: ShopLocalDatabase) => {
        const operationId = crypto.randomUUID();
        await db.operationResults.put({
          id: `${shop}:${operationId}`,
          shopId: shop,
          operationId,
          businessOutcome: 'ACCEPTED',
          resultCode: 'sale_recorded',
          replayed: false,
          serverReceivedAt: instant,
          serverProcessedAt: instant,
        });
      },
    ],
    [
      'dependencies-only history',
      async (db: ShopLocalDatabase) => {
        const operationId = crypto.randomUUID();
        await db.dependencies.put({
          id: `${shop}:${operationId}:a5000000-0000-4000-8000-000000000001`,
          shopId: shop,
          operationId,
          dependsOnOperationId: 'a5000000-0000-4000-8000-000000000001',
        });
      },
    ],
    [
      'sequence-only history',
      async (db: ShopLocalDatabase) => {
        await db.syncMetadata.put({
          id: `local_sequence:${shop}:${device}`,
          shopId: shop,
          updatedAt: instant,
          value: 1,
        });
      },
    ],
    [
      'outbox-only history',
      async (db: ShopLocalDatabase) => {
        const row = await enqueue(db);
        await db.syncMetadata.delete(`device_identity:${shop}`);
        await db.syncMetadata.delete(`local_sequence:${shop}:${row.deviceId}`);
        await db.deviceStates.delete(`${shop}:${row.deviceId}`);
        await db.authContexts.clear();
        await db.accountBindings.clear();
      },
    ],
  ])('refuses to mint a device ID when it finds %s', async (_label, seed) => {
    const db = await createDb();
    await seed(db);
    await expect(ensureStableDeviceIdentity(db, shop, instant, true)).rejects.toBeInstanceOf(
      LocalStateIncompatibleError,
    );
    expect(await db.syncMetadata.get(`device_identity:${shop}`)).toBeUndefined();
  });

  it('fails closed when device identity is lost with existing outbox and preserves every row', async () => {
    const db = await createDb();
    const row = await enqueue(db);
    await db.syncMetadata.delete(`device_identity:${shop}`);
    await expect(checkLocalIntegrity(db)).rejects.toBeInstanceOf(LocalStateIncompatibleError);
    await expect(ensureStableDeviceIdentity(db, shop, instant, true)).rejects.toBeInstanceOf(
      LocalStateIncompatibleError,
    );
    expect(await db.outbox.get(row.id)).toBeDefined();
    expect(await db.deviceStates.get(`${shop}:${row.deviceId}`)).toBeDefined();
    expect(await db.syncMetadata.get(`device_identity:${shop}`)).toBeUndefined();
  });

  it('detects impossible sequence counters and unexpected row fields without deleting claims', async () => {
    const db = await createDb();
    const row = await enqueue(db);
    await db.deviceStates.update(`${shop}:${row.deviceId}`, { nextLocalSequence: 1 });
    await expect(checkLocalIntegrity(db)).rejects.toBeInstanceOf(LocalStateIncompatibleError);
    expect(await db.outbox.get(row.id)).toBeDefined();

    await db.deviceStates.update(`${shop}:${row.deviceId}`, { nextLocalSequence: 2 });
    await db.outbox.update(row.id, { unexpectedPrivateNote: 'do not expose' } as never);
    await expect(checkLocalIntegrity(db)).rejects.toBeInstanceOf(LocalStateIncompatibleError);
    expect(await db.outbox.get(row.id)).toBeDefined();
  });

  it('reads integrity tables in one transaction while another connection enqueues', async () => {
    const db = await createDb();
    await enqueue(db);
    const secondConnection = new ShopLocalDatabase(db.name);
    databases.push(secondConnection);
    await secondConnection.open();
    const inspection = checkLocalIntegrity(db);
    const mutation = enqueue(secondConnection);
    await expect(inspection).resolves.toBeUndefined();
    await mutation;
    await expect(checkLocalIntegrity(db)).resolves.toBeUndefined();
    expect(await db.outbox.count()).toBe(2);
    expect(await db.deviceLaneMetadata.count()).toBe(2);
  });
});
