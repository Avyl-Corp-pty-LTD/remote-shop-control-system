import Dexie, { type EntityTable } from 'dexie';
import { canonicalJsonText } from '@avyl/sync-contracts';
import { canonicalizeUuid } from '@avyl/sync';
import type { OutboxRecord, OperationResultRecord, SnapshotRecord } from '@avyl/sync';
import { AppUpdateRequiredError, mapLocalStorageError } from './storage-errors';
import { publishCoordinationEvent } from '../../offline/browser-coordination';

/** Conceptual local persistence only. No business ledger behavior is implemented here. */
export interface LocalRecord {
  id: string;
  updatedAt: string;
}

export interface SyncMetadataRecord extends LocalRecord {
  value?: unknown;
  shopId?: string;
}

export interface DeviceStateRecord {
  id: string;
  shopId: string;
  deviceId: string;
  nextLocalSequence: number;
  createdAt: string;
}
export interface AccountBindingRecord {
  readonly id: 'current';
  readonly schemaVersion: 1;
  readonly userId: string;
  readonly shopId: string;
  readonly membershipId: string;
  readonly role: 'owner' | 'worker';
  readonly deviceId: string;
  readonly enrollment: 'unproven' | 'enrolled';
  readonly verifiedAt: string | null;
  readonly status: 'active' | 'signed_out' | 'revoked';
  readonly statusAt: string;
}
export interface DeviceClockRecord {
  readonly id: string;
  readonly schemaVersion: 1;
  readonly deviceId: string;
  readonly lastObservedAt: string;
}
export interface AuthContextRecord {
  readonly id: 'current';
  readonly schemaVersion: 1;
  readonly userId: string | null;
  readonly status: 'authenticated' | 'signed_out';
  readonly generation: number;
  readonly operationalState: 'unready' | 'ready';
}
/** Derived, payload-free scheduling metadata. The outbox remains the sole claim ledger. */
export interface DeviceLaneMetadataRecord {
  readonly id: string;
  readonly schemaVersion: 1;
  readonly shopId: string;
  readonly operationId: string;
  readonly actorId: string;
  readonly actorMembershipId?: string;
  readonly deviceId: string;
  readonly localSequence: number;
  readonly operationType: string;
  readonly payloadVersion: number;
  readonly attemptCount: number;
  readonly deliveryState: OutboxRecord['deliveryState'];
  readonly businessOutcome: OutboxRecord['businessOutcome'];
  readonly leaseExpiresAt: string | null;
  readonly nextRetryAt: string | null;
  readonly supported: boolean;
  readonly localAttention: boolean;
  readonly lastTransportClass: string | null;
  readonly lastTransportMessageCode: string | null;
}
export interface DependencyRecord {
  id: string;
  shopId: string;
  operationId: string;
  dependsOnOperationId: string;
}
export interface LocalResultRecord extends OperationResultRecord {
  id: string;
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
  outdated = false;
  referenceSnapshots!: EntityTable<LocalRecord, 'id'>;
  sessions!: EntityTable<SessionProjection, 'id'>;
  outbox!: EntityTable<OutboxRecord, 'id'>;
  acknowledgements!: EntityTable<LocalRecord, 'id'>;
  syncMetadata!: EntityTable<SyncMetadataRecord, 'id'>;
  stockProjectionState!: EntityTable<LocalRecord, 'id'>;
  cashProjectionState!: EntityTable<LocalRecord, 'id'>;
  customerReferences!: EntityTable<LocalRecord, 'id'>;
  catalogueProducts!: EntityTable<CatalogueProductProjection, 'id'>;
  deviceStates!: EntityTable<DeviceStateRecord, 'id'>;
  dependencies!: EntityTable<DependencyRecord, 'id'>;
  operationResults!: EntityTable<LocalResultRecord, 'id'>;
  snapshots!: EntityTable<SnapshotRecord, 'id'>;
  accountBindings!: EntityTable<AccountBindingRecord, 'id'>;
  deviceClock!: EntityTable<DeviceClockRecord, 'id'>;
  authContexts!: EntityTable<AuthContextRecord, 'id'>;
  deviceLaneMetadata!: EntityTable<DeviceLaneMetadataRecord, 'id'>;

  constructor(name = 'avyl-remote-shop-control') {
    super(name);
    const requestUpdate = () => {
      publishCoordinationEvent({ event: 'APP_UPDATE_REQUIRED' });
      if (typeof window !== 'undefined')
        window.dispatchEvent(new CustomEvent('avyl:app-update-required'));
    };
    this.on('versionchange', () => {
      this.outdated = true;
      this.close();
      requestUpdate();
    });
    this.on('blocked', requestUpdate);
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
    this.version(5)
      .stores({
        referenceSnapshots: 'id, shopId, updatedAt',
        sessions: 'id, shopId, state, businessDate, updatedAt, serverSyncedAt',
        outbox:
          'id, updatedAt, shopId, actorId, deviceId, localSequence, deliveryState, businessOutcome, &[shopId+operationId], &[shopId+deviceId+localSequence], [shopId+actorId+deliveryState]',
        acknowledgements: 'id, shopId, operationId, updatedAt',
        syncMetadata: 'id, shopId, updatedAt',
        stockProjectionState: 'id, shopId, updatedAt',
        cashProjectionState: 'id, shopId, updatedAt',
        customerReferences: 'id, shopId, updatedAt',
        catalogueProducts: 'id, shopId, isActive, name',
        deviceStates: 'id, &[shopId+deviceId]',
        dependencies:
          'id, shopId, operationId, dependsOnOperationId, &[shopId+operationId+dependsOnOperationId], [shopId+operationId], [shopId+dependsOnOperationId]',
        operationResults: 'id, shopId, operationId, businessOutcome, &[shopId+operationId]',
        snapshots: 'id, shopId, resourceType, fetchedAt, &[shopId+resourceType+id]',
      })
      .upgrade(async (tx) => {
        const metadata = tx.table('syncMetadata');
        const states = tx.table('deviceStates');
        const keys = await metadata.toArray();
        for (const row of keys) {
          if (typeof row.id !== 'string' || !row.id.startsWith('device_identity:')) continue;
          let shopId: string;
          let deviceId: string;
          try {
            shopId = canonicalizeUuid(row.id.slice('device_identity:'.length), 'legacy shopId');
            if (typeof row.value !== 'string') continue;
            deviceId = canonicalizeUuid(row.value, 'legacy deviceId');
          } catch {
            continue;
          }
          const sequences = keys.flatMap((candidate) => {
            if (typeof candidate.id !== 'string') return [];
            const parts = candidate.id.split(':');
            if (parts.length !== 3 || parts[0] !== 'local_sequence') return [];
            try {
              if (
                canonicalizeUuid(parts[1]!, 'legacy shopId') !== shopId ||
                canonicalizeUuid(parts[2]!, 'legacy deviceId') !== deviceId
              )
                return [];
            } catch {
              return [];
            }
            const value = Number(candidate.value);
            return Number.isSafeInteger(value) && value >= 0 ? [value] : [];
          });
          const prior = sequences.length ? Math.max(...sequences) : 0;
          const id = `${shopId}:${deviceId}`;
          const existing = await states.get(id);
          const nextLocalSequence = Math.max(
            existing?.nextLocalSequence ?? 1,
            prior >= Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : prior + 1,
          );
          const canonicalDeviceKey = `device_identity:${shopId}`;
          if (!(await metadata.get(canonicalDeviceKey)))
            await metadata.put({
              id: canonicalDeviceKey,
              shopId,
              updatedAt: row.updatedAt,
              value: deviceId,
            });
          await states.put({
            id,
            shopId,
            deviceId,
            nextLocalSequence,
            createdAt: existing?.createdAt ?? row.updatedAt,
          });
        }
        // Legacy generic outbox rows are deliberately left byte-for-byte in `outbox`.
        // Rows without a typed envelope are visible to migration tooling, never promoted.
      });
    this.version(6).stores({
      referenceSnapshots: 'id, shopId, updatedAt',
      sessions: 'id, shopId, state, businessDate, updatedAt, serverSyncedAt',
      outbox:
        'id, updatedAt, shopId, actorId, deviceId, localSequence, deliveryState, businessOutcome, &[shopId+operationId], &[shopId+deviceId+localSequence], [shopId+actorId+deliveryState]',
      acknowledgements: 'id, shopId, operationId, updatedAt',
      syncMetadata: 'id, shopId, updatedAt',
      stockProjectionState: 'id, shopId, updatedAt',
      cashProjectionState: 'id, shopId, updatedAt',
      customerReferences: 'id, shopId, updatedAt',
      catalogueProducts: 'id, shopId, isActive, name',
      deviceStates: 'id, &[shopId+deviceId]',
      dependencies:
        'id, shopId, operationId, dependsOnOperationId, &[shopId+operationId+dependsOnOperationId], [shopId+operationId], [shopId+dependsOnOperationId]',
      operationResults: 'id, shopId, operationId, businessOutcome, &[shopId+operationId]',
      snapshots: 'id, shopId, resourceType, fetchedAt, &[shopId+resourceType+id]',
      accountBindings: 'id, userId, shopId, membershipId, deviceId, status',
      deviceClock: 'id, deviceId',
    });
    this.version(7).stores({
      referenceSnapshots: 'id, shopId, updatedAt',
      sessions: 'id, shopId, state, businessDate, updatedAt, serverSyncedAt',
      outbox:
        'id, updatedAt, shopId, actorId, deviceId, localSequence, deliveryState, businessOutcome, &[shopId+operationId], &[shopId+deviceId+localSequence], [shopId+actorId+deliveryState]',
      acknowledgements: 'id, shopId, operationId, updatedAt',
      syncMetadata: 'id, shopId, updatedAt',
      stockProjectionState: 'id, shopId, updatedAt',
      cashProjectionState: 'id, shopId, updatedAt',
      customerReferences: 'id, shopId, updatedAt',
      catalogueProducts: 'id, shopId, isActive, name',
      deviceStates: 'id, &[shopId+deviceId]',
      dependencies:
        'id, shopId, operationId, dependsOnOperationId, &[shopId+operationId+dependsOnOperationId], [shopId+operationId], [shopId+dependsOnOperationId]',
      operationResults: 'id, shopId, operationId, businessOutcome, &[shopId+operationId]',
      snapshots: 'id, shopId, resourceType, fetchedAt, &[shopId+resourceType+id]',
      accountBindings: 'id, userId, shopId, membershipId, deviceId, status',
      deviceClock: 'id, deviceId',
      authContexts: 'id, userId, status, generation',
    });
    this.version(8)
      .stores({
        referenceSnapshots: 'id, shopId, updatedAt',
        sessions: 'id, shopId, state, businessDate, updatedAt, serverSyncedAt',
        outbox:
          'id, updatedAt, shopId, actorId, deviceId, localSequence, deliveryState, businessOutcome, &[shopId+operationId], &[shopId+deviceId+localSequence], [shopId+actorId+deliveryState]',
        acknowledgements: 'id, shopId, operationId, updatedAt',
        syncMetadata: 'id, shopId, updatedAt',
        stockProjectionState: 'id, shopId, updatedAt',
        cashProjectionState: 'id, shopId, updatedAt',
        customerReferences: 'id, shopId, updatedAt',
        catalogueProducts: 'id, shopId, isActive, name',
        deviceStates: 'id, &[shopId+deviceId]',
        dependencies:
          'id, shopId, operationId, dependsOnOperationId, &[shopId+operationId+dependsOnOperationId], [shopId+operationId], [shopId+dependsOnOperationId]',
        operationResults: 'id, shopId, operationId, businessOutcome, &[shopId+operationId]',
        snapshots: 'id, shopId, resourceType, fetchedAt, &[shopId+resourceType+id]',
        accountBindings: 'id, userId, shopId, membershipId, deviceId, status',
        deviceClock: 'id, deviceId',
        authContexts: 'id, userId, status, generation',
        deviceLaneMetadata:
          'id, shopId, deviceId, actorId, actorMembershipId, localSequence, deliveryState, &[shopId+deviceId+localSequence]',
      })
      .upgrade(async (tx) => {
        // A payload-free index is derived from immutable envelopes during the
        // upgrade. Invalid legacy rows remain untouched for integrity handling.
        const outbox = await tx.table('outbox').toArray();
        const metadata = tx.table('deviceLaneMetadata');
        for (const row of outbox) {
          if (
            !row ||
            typeof row !== 'object' ||
            typeof row.id !== 'string' ||
            typeof row.shopId !== 'string' ||
            typeof row.operationId !== 'string' ||
            typeof row.actorId !== 'string' ||
            typeof row.deviceId !== 'string' ||
            !Number.isSafeInteger(row.localSequence) ||
            typeof row.operationType !== 'string' ||
            !Number.isSafeInteger(row.payloadVersion) ||
            !['QUEUED', 'LEASED', 'AWAITING_DEPENDENCIES', 'DELIVERED', 'LOCAL_RECOVERY'].includes(
              row.deliveryState,
            )
          )
            continue;
          await metadata.put({
            id: row.id,
            schemaVersion: 1,
            shopId: row.shopId,
            operationId: row.operationId,
            actorId: row.actorId,
            ...(typeof row.actorMembershipId === 'string'
              ? { actorMembershipId: row.actorMembershipId }
              : {}),
            deviceId: row.deviceId,
            localSequence: row.localSequence,
            operationType: row.operationType,
            payloadVersion: row.payloadVersion,
            attemptCount: Number.isSafeInteger(row.attemptCount) ? row.attemptCount : 0,
            deliveryState: row.deliveryState,
            businessOutcome: row.businessOutcome,
            leaseExpiresAt: row.leaseExpiresAt ?? null,
            nextRetryAt: row.nextRetryAt ?? null,
            supported:
              row.operationType === 'sale.create' || row.operationType === 'expense.record',
            localAttention: row.lastTransportClass === 'local_attention',
            lastTransportClass: row.lastTransportClass ?? null,
            lastTransportMessageCode: row.lastTransportMessageCode ?? null,
          });
        }
      });
    const immutableFields = new Set([
      'operationId',
      'actorMembershipId',
      'operationType',
      'payloadVersion',
      'envelopeVersion',
      'payload',
      'shopId',
      'actorId',
      'deviceId',
      'localSequence',
      'shopSessionId',
      'clientCreatedAt',
      'timezone',
      'dependencyIds',
      'clientAppVersion',
    ]);
    this.outbox.hook('updating', (changes, _key, original) => {
      for (const [path, value] of Object.entries(changes)) {
        const root = path.split('.')[0] ?? path;
        if (
          root === 'lastTransportMessageCode' &&
          value !== null &&
          (typeof value !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/u.test(value))
        )
          throw new TypeError('Transport message must be a bounded stable code.');
        if (
          root === 'lastTransportClass' &&
          value !== null &&
          (typeof value !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/u.test(value))
        )
          throw new TypeError('Transport class must be a bounded stable code.');
        if (
          root === 'leaseOwner' &&
          value !== null &&
          (typeof value !== 'string' || value.length < 1 || value.length > 128)
        )
          throw new TypeError('Lease owner must be a bounded identifier.');
        if (
          root === 'attemptCount' &&
          (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
        )
          throw new TypeError('Attempt count must be a non-negative safe integer.');
        if (!immutableFields.has(root)) continue;
        const prior = path.split('.').reduce<unknown>((current, part) => {
          return current && typeof current === 'object'
            ? (current as Record<string, unknown>)[part]
            : undefined;
        }, original);
        const priorText = prior === undefined ? '__undefined__' : canonicalJsonText(prior);
        const nextText = value === undefined ? '__undefined__' : canonicalJsonText(value);
        if (priorText !== nextText)
          throw new TypeError('Queued operation semantic fields are immutable.');
      }
    });
    this.outbox.hook('deleting', (_key, original) => {
      if ('operationType' in original)
        throw new TypeError('Queued operations cannot be deleted from the outbox.');
    });
  }

  async openSafely(): Promise<void> {
    if (this.outdated) throw new AppUpdateRequiredError();
    try {
      await this.open();
    } catch (error) {
      throw mapLocalStorageError(error);
    }
  }
}

export const LOCAL_DATABASE_VERSION = 8;
export const localDatabase = new ShopLocalDatabase();

/** Open the versioned local database without clearing or rewriting existing records. */
export async function openLocalDatabase(): Promise<ShopLocalDatabase> {
  if (localDatabase.outdated) throw new AppUpdateRequiredError();
  try {
    await localDatabase.openSafely();
    return localDatabase;
  } catch (error) {
    throw mapLocalStorageError(error);
  }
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
