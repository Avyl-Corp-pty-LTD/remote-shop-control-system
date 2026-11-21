import Dexie, { type EntityTable, type Table } from 'dexie';
import { canonicalJsonText } from '@avyl/sync-contracts';
import { canonicalizeUuid } from '@avyl/sync';
import type { OutboxRecord, OperationResultRecord, SnapshotRecord } from '@avyl/sync';
import { AppUpdateRequiredError, mapLocalStorageError } from './storage-errors';
import { publishCoordinationEvent } from '../../offline/browser-coordination';
import type { ResolutionCommandAttemptRecord } from './resolution-journal';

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
  /** Monotonic canonical Worker sync-pass sequence for the stable (shop, device) lane. */
  nextSyncPass?: number;
  createdAt: string;
}

/** Safe Worker-entered observations only; this record deliberately has no Expected fields. */
export interface StockCountDraftRecord {
  readonly id: string;
  readonly shopId: string;
  readonly actorId: string;
  readonly sessionId: string;
  readonly closingAttemptSeq: number;
  /** Stable online attempt identity; safe to persist beside entry data for uncertainty recovery. */
  readonly attemptId?: string;
  readonly countId?: string;
  readonly lines: readonly {
    readonly productId: string;
    readonly unitCode: string;
    readonly quantityText: string;
    readonly explicitlyConfirmedZero: boolean;
  }[];
  readonly updatedAt: string;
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
  readonly logoutIntent: 'none' | 'pending' | 'complete';
  readonly signInAttempt: {
    readonly attemptId: string;
    readonly ownerRuntimeId: string;
    readonly expiresAt: string;
  } | null;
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

/** Payload-free, actor/shop-scoped owner of the one active credit recovery flow. */
export interface CreditRecoveryClaimRecord {
  readonly id: string;
  readonly shopId: string;
  readonly actorId: string;
  readonly pointerKind: 'reservation_request' | 'operation';
  readonly pointerId: string;
  readonly updatedAt: string;
}
/** Cleanup-only ownership marker for a known operation that could not be terminalized immediately. */
export interface PendingCreditFenceRecord {
  readonly id: string;
  readonly shopId: string;
  readonly actorId: string;
  readonly operationId: string;
  readonly createdAt: string;
}
/**
 * Sprint 11.3 durable prepared Worker expense. PREPARED has zero physical,
 * sequence, outbox and projection effect; QUEUED means the canonical outbox row
 * was committed in the same transaction. Identity is (shop, actor, attemptId);
 * the attemptId is opaque and is neither the operation ID nor the expense ID.
 * No customer data, national IDs, evidence or credentials are stored.
 */
/**
 * Online inventory operation attempt (Sprint 11.4). Created PREPARED before any network call, moved to
 * SUBMITTED before the first irreversible send, then to TERMINAL by a canonical result. It never enters the
 * offline outbox and carries no local stock or cash effect. The frozen envelope lives only here.
 */
export interface InventoryOperationAttemptRecord {
  readonly shopId: string;
  readonly actorId: string;
  readonly attemptId: string;
  readonly operationId: string;
  readonly operationType:
    | 'purchase.record'
    | 'purchase.receive'
    | 'purchase.record_emergency'
    | 'inventory.opening_balance'
    | 'inventory.stock_receive'
    | 'inventory.cost_resolution'
    | 'inventory.costing.checkpoint_attest'
    | 'inventory.costing.declaration_save'
    | 'inventory.costing.activate'
    | 'stock.count_submit'
    | 'cash.count'
    | 'stock.reconciliation_decide'
    | 'cash_deposit.request'
    | 'cash_deposit.decision'
    | 'cash_deposit.cancel'
    | 'cash_deposit.delivery_report'
    | 'cash_deposit.evidence_review'
    | 'bank_deposit.record';
  readonly payloadVersion: 1 | 2;
  readonly deviceId: string;
  readonly localSequence: number;
  readonly shopSessionId: string;
  readonly membershipId: string;
  /** Exact frozen request envelope; identity and payload never change after the first send. */
  readonly envelope: Record<string, unknown>;
  readonly state: 'PREPARED' | 'SUBMITTED' | 'TERMINAL' | 'CANCELLED_NEVER_SENT';
  /** Canonical terminal outcome; null until the server has answered with a committed or refused result. */
  readonly terminalOutcome: 'ACCEPTED' | 'REJECTED' | 'NEEDS_ATTENTION' | 'NOT_RECORDED' | null;
  readonly resultCode: string | null;
  readonly createdAt: string;
  readonly submittedAt: string | null;
  readonly closedAt: string | null;
}

/**
 * Owner-visible discovery metadata for a device-local attempt. It mirrors only safe identifiers and state;
 * it never copies the envelope, supplier, quantities, costs, payment or notes.
 */
export interface InventoryAttemptRecoveryRecord {
  readonly shopId: string;
  readonly attemptId: string;
  readonly operationId: string;
  readonly operationType:
    | 'purchase.record'
    | 'purchase.receive'
    | 'purchase.record_emergency'
    | 'inventory.opening_balance'
    | 'inventory.stock_receive'
    | 'inventory.cost_resolution'
    | 'inventory.costing.checkpoint_attest'
    | 'inventory.costing.declaration_save'
    | 'inventory.costing.activate'
    | 'stock.count_submit'
    | 'cash.count'
    | 'stock.reconciliation_decide'
    | 'cash_deposit.request'
    | 'cash_deposit.decision'
    | 'cash_deposit.cancel'
    | 'cash_deposit.delivery_report'
    | 'cash_deposit.evidence_review'
    | 'bank_deposit.record';
  readonly originActorId: string;
  readonly deviceId: string;
  readonly state: 'PREPARED' | 'SUBMITTED' | 'TERMINAL' | 'CANCELLED_NEVER_SENT';
  readonly ownerState: 'open' | 'closed';
  readonly createdAt: string;
  readonly submittedAt: string | null;
  readonly safeStatusCode: string | null;
}

export interface ExpenseAttemptRecord {
  readonly shopId: string;
  readonly actorId: string;
  readonly attemptId: string;
  readonly createdUnderMembershipId: string;
  readonly sessionId: string;
  readonly operationId: string;
  readonly expenseId: string;
  readonly categoryCode:
    | 'purchase_transport'
    | 'supplies'
    | 'repairs_maintenance'
    | 'utilities'
    | 'other';
  /** Frozen canonical description (`Other: <note>` or the fixed label). */
  readonly description: string;
  readonly amountCents: string;
  readonly paymentSource: 'till_cash';
  readonly state: 'PREPARED' | 'QUEUED';
  readonly createdAt: string;
  readonly queuedAt: string | null;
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
  /** Canonical shop-scoped operational catalogue row used by sale eligibility. */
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
  /** Canonical local operational catalogue; startup pulls are its authoritative writer. */
  catalogueProducts!: EntityTable<CatalogueProductProjection, 'id'>;
  deviceStates!: EntityTable<DeviceStateRecord, 'id'>;
  dependencies!: EntityTable<DependencyRecord, 'id'>;
  operationResults!: EntityTable<LocalResultRecord, 'id'>;
  snapshots!: EntityTable<SnapshotRecord, 'id'>;
  accountBindings!: EntityTable<AccountBindingRecord, 'id'>;
  deviceClock!: EntityTable<DeviceClockRecord, 'id'>;
  authContexts!: EntityTable<AuthContextRecord, 'id'>;
  deviceLaneMetadata!: EntityTable<DeviceLaneMetadataRecord, 'id'>;
  creditRecoveryClaims!: EntityTable<CreditRecoveryClaimRecord, 'id'>;
  pendingCreditFences!: EntityTable<PendingCreditFenceRecord, 'id'>;
  expenseAttempts!: Table<ExpenseAttemptRecord, [string, string, string]>;
  inventoryOperationAttempts!: Table<InventoryOperationAttemptRecord, [string, string, string]>;
  inventoryAttemptRecoveryIndex!: Table<InventoryAttemptRecoveryRecord, [string, string]>;
  stockCountDrafts!: Table<StockCountDraftRecord, string>;
  /** Sprint 13.4 durable resolution command journal (design §11.2). */
  resolutionCommandAttempts!: Table<ResolutionCommandAttemptRecord, [string, string, string]>;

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
            nextSyncPass: existing?.nextSyncPass ?? 1,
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
    this.version(9).stores({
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
      creditRecoveryClaims: 'id, shopId, actorId, updatedAt',
    });
    this.version(10).stores({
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
      creditRecoveryClaims: 'id, shopId, actorId, updatedAt',
      pendingCreditFences:
        'id, shopId, actorId, operationId, createdAt, [shopId+actorId], &[shopId+actorId+operationId]',
    });
    this.version(11).stores({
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
      creditRecoveryClaims: 'id, shopId, actorId, updatedAt',
      pendingCreditFences:
        'id, shopId, actorId, operationId, createdAt, [shopId+actorId], &[shopId+actorId+operationId]',
      expenseAttempts: '[shopId+actorId+attemptId], [shopId+actorId+state], [shopId+operationId]',
    });
    // Additive: online inventory attempts and their Owner recovery index; existing stores and rows are untouched.
    // Worker projections written before this version are contract version 1 (their payload is not rewritten).
    this.version(12)
      .stores({
        inventoryOperationAttempts:
          '[shopId+actorId+attemptId], [shopId+operationId], [shopId+deviceId+localSequence], [shopId+actorId+state]',
        inventoryAttemptRecoveryIndex:
          '[shopId+attemptId], [shopId+ownerState], [shopId+originActorId]',
      })
      .upgrade(async (transaction) => {
        await transaction
          .table('snapshots')
          .toCollection()
          .modify((row: { contractVersion?: number }) => {
            if (row.contractVersion === undefined) row.contractVersion = 1;
          });
      });
    // Count drafts are actor and attempt scoped, observational input only, and never outbox rows.
    this.version(13).stores({
      stockCountDrafts:
        'id, shopId, actorId, sessionId, closingAttemptSeq, [shopId+actorId+sessionId+closingAttemptSeq]',
    });
    // Additive auth-fencing metadata. Existing outbox, result, snapshot and draft rows are preserved.
    this.version(14)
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
        creditRecoveryClaims: 'id, shopId, actorId, updatedAt',
        pendingCreditFences:
          'id, shopId, actorId, operationId, createdAt, [shopId+actorId], &[shopId+actorId+operationId]',
        expenseAttempts: '[shopId+actorId+attemptId], [shopId+actorId+state], [shopId+operationId]',
        inventoryOperationAttempts:
          '[shopId+actorId+attemptId], [shopId+operationId], [shopId+deviceId+localSequence], [shopId+actorId+state]',
        inventoryAttemptRecoveryIndex:
          '[shopId+attemptId], [shopId+ownerState], [shopId+originActorId]',
        stockCountDrafts:
          'id, shopId, actorId, sessionId, closingAttemptSeq, [shopId+actorId+sessionId+closingAttemptSeq]',
      })
      .upgrade(async (transaction) => {
        await transaction
          .table('authContexts')
          .toCollection()
          .modify((row: Record<string, unknown>) => {
            if (row.logoutIntent === undefined)
              row.logoutIntent = row.status === 'signed_out' ? 'complete' : 'none';
            if (row.signInAttempt === undefined) row.signInAttempt = null;
          });
      });
    // Preserve historical rows exactly; absence means their creation-time authority
    // verification was never captured and must not be inferred from a later binding.
    this.version(15)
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
        creditRecoveryClaims: 'id, shopId, actorId, updatedAt',
        pendingCreditFences:
          'id, shopId, actorId, operationId, createdAt, [shopId+actorId], &[shopId+actorId+operationId]',
        expenseAttempts: '[shopId+actorId+attemptId], [shopId+actorId+state], [shopId+operationId]',
        inventoryOperationAttempts:
          '[shopId+actorId+attemptId], [shopId+operationId], [shopId+deviceId+localSequence], [shopId+actorId+state]',
        inventoryAttemptRecoveryIndex:
          '[shopId+attemptId], [shopId+ownerState], [shopId+originActorId]',
        stockCountDrafts:
          'id, shopId, actorId, sessionId, closingAttemptSeq, [shopId+actorId+sessionId+closingAttemptSeq]',
      })
      .upgrade(async (transaction) => {
        await transaction
          .table('outbox')
          .toCollection()
          .modify((row: Record<string, unknown>) => {
            if (row.authorityVerifiedAt === undefined) row.authorityVerifiedAt = null;
          });
      });
    // Sprint 13.4: adds only the durable resolution command journal (design §11.2). Every v15 store
    // is unchanged and no upgrade() rewrites existing rows; new outbox fields are introduced lazily.
    this.version(16).stores({
      resolutionCommandAttempts:
        '[shopId+actorId+attemptId], [shopId+operationId], [shopId+deviceId+localSequence], [shopId+actorId+state], [shopId+actorId+subjectKey]',
    });
    const immutableFields = new Set([
      'operationId',
      'actorMembershipId',
      'authorityVerifiedAt',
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
        // The migration's null is the only safe representation of absent historical
        // authority provenance. Treat both as the same unavailable fact, while still
        // rejecting any attempt to replace it with a timestamp.
        const normalize = (candidate: unknown) =>
          root === 'authorityVerifiedAt' && (candidate === undefined || candidate === null)
            ? null
            : candidate;
        const priorValue = normalize(prior);
        const nextValue = normalize(value);
        const priorText =
          priorValue === undefined ? '__undefined__' : canonicalJsonText(priorValue);
        const nextText = nextValue === undefined ? '__undefined__' : canonicalJsonText(nextValue);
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

export const LOCAL_DATABASE_VERSION = 16;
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
