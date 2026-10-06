import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import { LOCAL_DATABASE_VERSION, ShopLocalDatabase } from './database';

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
    ]);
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
});
