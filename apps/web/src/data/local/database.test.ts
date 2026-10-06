import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import {
  allocateLocalOperationIdentity,
  LOCAL_DATABASE_VERSION,
  ShopLocalDatabase,
} from './database';

describe('local database foundation', () => {
  const dbName = 'avyl-test-' + Math.random().toString(36).slice(2);
  const db = new ShopLocalDatabase(dbName);

  afterEach(async () => {
    db.close();
    await db.delete();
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
    ]);
  });

  it('replaces only the fetched shop snapshot atomically and preserves rows after failed refresh', async () => {
    const { refreshCatalogueSnapshot } = await import('./database');
    await db.open();
    const row = {
      id: 'p1',
      shopId: 'shop-a',
      name: 'Variable service',
      kind: 'digital_service' as const,
      unitCode: 'each',
      unitMaxDecimals: 0,
      pricingMode: 'entered_at_sale' as const,
      isActive: true,
      priceId: null,
      priceCents: null,
      priceEffectiveFrom: null,
      updatedAt: '2026-10-01T00:00:00Z',
    };
    await refreshCatalogueSnapshot(db, 'shop-a', async () => [row], '2026-10-02T00:00:00Z');
    await db.catalogueProducts.put({ ...row, id: 'p-other', shopId: 'shop-b', fetchedAt: 'old' });
    expect(await db.catalogueProducts.get('p1')).toMatchObject({
      priceCents: null,
      priceId: null,
      fetchedAt: '2026-10-02T00:00:00Z',
    });
    await expect(
      refreshCatalogueSnapshot(db, 'shop-a', async () => {
        throw new Error('offline');
      }),
    ).rejects.toThrow('offline');
    expect(await db.catalogueProducts.get('p1')).toBeDefined();
    await refreshCatalogueSnapshot(db, 'shop-a', async () => [], '2026-10-03T00:00:00Z');
    expect(await db.catalogueProducts.get('p1')).toBeUndefined();
    expect(await db.catalogueProducts.get('p-other')).toBeDefined();
  });

  it('preserves pending data through the non-destructive upgrade', async () => {
    const oldDb = new Dexie(dbName);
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
    await oldDb.open();
    await oldDb.table('outbox').put({
      id: 'synthetic-pending-record',
      updatedAt: '2026-01-01T00:00:00Z',
    });
    oldDb.close();

    const upgraded = new ShopLocalDatabase(dbName);
    await upgraded.open();
    expect(await upgraded.outbox.get('synthetic-pending-record')).toEqual({
      id: 'synthetic-pending-record',
      updatedAt: '2026-01-01T00:00:00Z',
    });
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

  it('allocates a stable shop-scoped device identity and monotonic sequence across reopen', async () => {
    const first = await allocateLocalOperationIdentity(db, 'shop-a');
    db.close();
    await db.open();
    const second = await allocateLocalOperationIdentity(db, 'shop-a');
    const otherShop = await allocateLocalOperationIdentity(db, 'shop-b');
    expect(second.deviceId).toBe(first.deviceId);
    expect(second.localSequence).toBe(first.localSequence + 1);
    expect(otherShop.deviceId).not.toBe(first.deviceId);
    expect(otherShop.localSequence).toBe(1);
  });

  it('serializes concurrent sequence reservations without gaps or duplicate values', async () => {
    const allocated = await Promise.all(
      Array.from({ length: 20 }, () => allocateLocalOperationIdentity(db, 'shop-concurrent')),
    );
    expect(new Set(allocated.map((item) => item.localSequence)).size).toBe(20);
    expect(allocated.map((item) => item.localSequence).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
    expect(new Set(allocated.map((item) => item.deviceId)).size).toBe(1);
    expect(await db.outbox.count()).toBe(0);
  });

  it('starts a new identity and sequence after local database data is deleted', async () => {
    const beforeWipe = await allocateLocalOperationIdentity(db, 'shop-wipe');
    db.close();
    await db.delete();
    const replacement = new ShopLocalDatabase(dbName);
    await replacement.open();
    const afterWipe = await allocateLocalOperationIdentity(replacement, 'shop-wipe');
    expect(afterWipe.deviceId).not.toBe(beforeWipe.deviceId);
    expect(afterWipe.localSequence).toBe(1);
    replacement.close();
  });
});
