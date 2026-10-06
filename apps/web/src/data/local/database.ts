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

export interface CatalogueProductProjection {
  id: string;
  shopId: string;
  name: string;
  kind: 'physical' | 'digital_service';
  unitCode: string;
  unitMaxDecimals: number;
  pricingMode: 'fixed' | 'entered_at_sale';
  isActive: boolean;
  priceId: string | null;
  priceCents: string | null;
  priceEffectiveFrom: string | null;
  updatedAt: string;
  fetchedAt: string;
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
  catalogueProducts!: EntityTable<CatalogueProductProjection, 'id'>;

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
    this.version(4).stores({
      referenceSnapshots: 'id, updatedAt',
      sessions: 'id, shopId, state, businessDate, updatedAt, serverSyncedAt',
      outbox: 'id, updatedAt',
      acknowledgements: 'id, updatedAt',
      syncMetadata: 'id, updatedAt',
      stockProjectionState: 'id, updatedAt',
      cashProjectionState: 'id, updatedAt',
      customerReferences: 'id, updatedAt',
      catalogueProducts: 'id, shopId, isActive, name',
    });
  }
}

export const LOCAL_DATABASE_VERSION = 4;
export const localDatabase = new ShopLocalDatabase();

/** Open the versioned local database without clearing or rewriting existing records. */
export async function openLocalDatabase(): Promise<ShopLocalDatabase> {
  await localDatabase.open();
  return localDatabase;
}

/** Fetch first; a rejected/offline refresh leaves the prior shop snapshot untouched. */
export async function refreshCatalogueSnapshot(
  db: ShopLocalDatabase,
  shopId: string,
  fetchSnapshot: () => Promise<readonly Omit<CatalogueProductProjection, 'fetchedAt'>[]>,
  fetchedAt = new Date().toISOString(),
): Promise<readonly CatalogueProductProjection[]> {
  const remoteRows = await fetchSnapshot();
  const localRows = remoteRows
    .filter((row) => row.shopId === shopId)
    .map((row) => ({ ...row, fetchedAt }));
  await db.transaction('rw', db.catalogueProducts, async () => {
    await db.catalogueProducts.where('shopId').equals(shopId).delete();
    await db.catalogueProducts.bulkPut(localRows);
  });
  return localRows;
}
