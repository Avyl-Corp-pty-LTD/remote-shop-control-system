import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { ShopLocalDatabase } from './database';
import {
  deletePendingCreditFence,
  enqueuePendingCreditFence,
  listPendingCreditFences,
} from './pending-credit-fence';

const shopA = '10000000-0000-4000-8000-000000000001';
const shopB = '10000000-0000-4000-8000-000000000002';
const actorA = '20000000-0000-4000-8000-000000000001';
const actorB = '20000000-0000-4000-8000-000000000002';
const operationA = '90000000-0000-4000-8000-000000000001';
const operationB = '90000000-0000-4000-8000-000000000002';

describe('pending credit fence store', () => {
  const prefix = `pending-credit-fence-${Math.random().toString(36).slice(2)}`;
  const databases: ShopLocalDatabase[] = [];

  function createDb(): ShopLocalDatabase {
    const db = new ShopLocalDatabase(`${prefix}-${databases.length}`);
    databases.push(db);
    return db;
  }

  afterEach(async () => {
    await Promise.all(
      databases.splice(0).map(async (db) => {
        db.close();
        await db.delete();
      }),
    );
  });

  it('enqueues idempotently with opaque scope and operation identifiers only', async () => {
    const db = createDb();
    const first = await enqueuePendingCreditFence(shopA, actorA, operationA, db);
    const replay = await enqueuePendingCreditFence(shopA, actorA, operationA, db);

    expect(replay).toEqual(first);
    expect(Object.keys(first).sort()).toEqual(
      ['actorId', 'createdAt', 'id', 'operationId', 'shopId'].sort(),
    );
    expect(await db.pendingCreditFences.count()).toBe(1);
  });

  it('isolates pending cleanup records by shop and actor', async () => {
    const db = createDb();
    await enqueuePendingCreditFence(shopA, actorA, operationA, db);
    await enqueuePendingCreditFence(shopA, actorB, operationA, db);
    await enqueuePendingCreditFence(shopB, actorA, operationB, db);

    expect(await listPendingCreditFences(shopA, actorA, db)).toHaveLength(1);
    expect(await listPendingCreditFences(shopA, actorB, db)).toHaveLength(1);
    expect(await listPendingCreditFences(shopB, actorA, db)).toHaveLength(1);
  });

  it('deletes only the exact operation and preserves sibling records', async () => {
    const db = createDb();
    await enqueuePendingCreditFence(shopA, actorA, operationA, db);
    await enqueuePendingCreditFence(shopA, actorA, operationB, db);

    expect(await deletePendingCreditFence(shopA, actorA, operationA, db)).toBe(true);
    expect(await deletePendingCreditFence(shopA, actorA, operationA, db)).toBe(false);
    expect(await listPendingCreditFences(shopA, actorA, db)).toMatchObject([
      { operationId: operationB },
    ]);
  });

  it('serializes two Dexie connections enqueuing the same operation', async () => {
    const firstDb = createDb();
    const secondDb = new ShopLocalDatabase(firstDb.name);
    databases.push(secondDb);

    const [first, second] = await Promise.all([
      enqueuePendingCreditFence(shopA, actorA, operationA, firstDb),
      enqueuePendingCreditFence(shopA, actorA, operationA, secondDb),
    ]);

    expect(first).toEqual(second);
    expect(await firstDb.pendingCreditFences.count()).toBe(1);
  });

  it('persists cleanup responsibility across a close and reopen', async () => {
    const db = createDb();
    await enqueuePendingCreditFence(shopA, actorA, operationA, db);
    db.close();
    await db.open();

    expect(await listPendingCreditFences(shopA, actorA, db)).toMatchObject([
      { shopId: shopA, actorId: actorA, operationId: operationA },
    ]);
  });
});
