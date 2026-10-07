import Dexie, { type EntityTable } from 'dexie';

/** Conceptual local persistence only. No business ledger behavior is implemented here. */
export interface LocalRecord {
  id: string;
  updatedAt: string;
}

export interface SyncMetadataRecord extends LocalRecord {
  value?: string | number;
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
  pricingMode: 'fixed' | 'entered_at_sale' | 'not_for_sale';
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
  syncMetadata!: EntityTable<SyncMetadataRecord, 'id'>;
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

export interface LocalOperationIdentity {
  readonly shopId: string;
  readonly deviceId: string;
  readonly localSequence: number;
}

/** Atomically get this shop's stable device ID and reserve its next local sequence. */
export async function allocateLocalOperationIdentity(
  db: ShopLocalDatabase,
  shopId: string,
): Promise<LocalOperationIdentity> {
  if (!shopId) throw new TypeError('A shop ID is required.');
  await db.open();
  return db.transaction('rw', db.syncMetadata, async () => {
    const deviceKey = `device_identity:${shopId}`;
    let device = await db.syncMetadata.get(deviceKey);
    if (!device) {
      device = { id: deviceKey, updatedAt: new Date().toISOString(), value: crypto.randomUUID() };
      await db.syncMetadata.add(device);
    }
    const deviceId = device.value as string;
    if (
      typeof deviceId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deviceId)
    ) {
      throw new TypeError('Stored local device identity is invalid.');
    }
    const sequenceKey = `local_sequence:${shopId}:${deviceId}`;
    const stored = await db.syncMetadata.get(sequenceKey);
    const prior = stored ? Number(stored.value) : 0;
    if (!Number.isSafeInteger(prior) || prior < 0 || prior >= Number.MAX_SAFE_INTEGER)
      throw new RangeError('Local operation sequence is exhausted or corrupt.');
    const localSequence = prior + 1;
    await db.syncMetadata.put({
      id: sequenceKey,
      updatedAt: new Date().toISOString(),
      value: localSequence,
    });
    return { shopId, deviceId, localSequence };
  });
}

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
