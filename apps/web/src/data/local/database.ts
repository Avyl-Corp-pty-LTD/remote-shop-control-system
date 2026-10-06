import Dexie, { type EntityTable } from 'dexie';

/** Conceptual local persistence only. No business ledger behavior is implemented here. */
export interface LocalRecord {
  id: string;
  updatedAt: string;
}

export interface SessionProjection {
  id: string;
  shopId: string;
  state: 'open' | 'active' | 'closing' | 'closed';
  businessDate: string;
  openedAt: string;
  updatedAt: string;
  serverSyncedAt: string;
}

export class ShopLocalDatabase extends Dexie {
  referenceSnapshots!: EntityTable<LocalRecord, 'id'>;
  sessions!: EntityTable<SessionProjection, 'id'>;
  outbox!: EntityTable<LocalRecord, 'id'>;
  acknowledgements!: EntityTable<LocalRecord, 'id'>;
  syncMetadata!: EntityTable<LocalRecord, 'id'>;
  stockProjectionState!: EntityTable<LocalRecord, 'id'>;
  cashProjectionState!: EntityTable<LocalRecord, 'id'>;
  customerReferences!: EntityTable<LocalRecord, 'id'>;

  constructor(name = 'avyl-remote-shop-control') {
    super(name);
    this.version(1).stores({
      referenceSnapshots: 'id, updatedAt',
      sessions: 'id, updatedAt',
      outbox: 'id, updatedAt',
      acknowledgements: 'id, updatedAt',
      syncMetadata: 'id, updatedAt',
      stockProjectionState: 'id, updatedAt',
      cashProjectionState: 'id, updatedAt',
      customerReferences: 'id, updatedAt',
    });
    this.version(2)
      .stores({})
      .upgrade(() => {
        // Existing conceptual stores remain intact.
      });
    this.version(3).stores({
      referenceSnapshots: 'id, updatedAt',
      sessions: 'id, shopId, state, businessDate, updatedAt, serverSyncedAt',
      outbox: 'id, updatedAt',
      acknowledgements: 'id, updatedAt',
      syncMetadata: 'id, updatedAt',
      stockProjectionState: 'id, updatedAt',
      cashProjectionState: 'id, updatedAt',
      customerReferences: 'id, updatedAt',
    });
  }
}

export const LOCAL_DATABASE_VERSION = 3;
export const localDatabase = new ShopLocalDatabase();

/** Open the versioned local database without clearing or rewriting existing records. */
export async function openLocalDatabase(): Promise<ShopLocalDatabase> {
  await localDatabase.open();
  return localDatabase;
}
