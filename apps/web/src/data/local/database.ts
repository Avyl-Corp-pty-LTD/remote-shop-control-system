import Dexie, { type EntityTable } from 'dexie';

/** Conceptual local persistence only. No business ledger behavior is implemented here. */
export interface LocalRecord {
  id: string;
  updatedAt: string;
}

export class ShopLocalDatabase extends Dexie {
  referenceSnapshots!: EntityTable<LocalRecord, 'id'>;
  sessions!: EntityTable<LocalRecord, 'id'>;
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
        // Baseline migration deliberately preserves all pending/local records.
      });
  }
}

export const LOCAL_DATABASE_VERSION = 2;
export const localDatabase = new ShopLocalDatabase();

/** Open the versioned local database without clearing or rewriting existing records. */
export async function openLocalDatabase(): Promise<ShopLocalDatabase> {
  await localDatabase.open();
  return localDatabase;
}
