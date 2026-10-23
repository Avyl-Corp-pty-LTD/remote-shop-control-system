import { canonicalizeUuid } from '@avyl/sync';
import { isRecognizableTypedOutbox } from './outbox-repository';
import type { DeviceStateRecord, ShopLocalDatabase } from './database';
import {
  expenseRecordPayloadV2Schema,
  isOfflineEligibleOperation,
  saleCreatePayloadV2Schema,
} from '@avyl/sync-contracts';

export class LocalStateIncompatibleError extends Error {
  constructor() {
    super('Local durable state is incompatible and requires manual recovery.');
    this.name = 'LocalStateIncompatibleError';
  }
}

/** Checks durable operation claims and shop/device/sequence identity without repairing them. */
export async function checkLocalIntegrity(db: ShopLocalDatabase): Promise<void> {
  return db.transaction(
    'r',
    [
      db.outbox,
      db.deviceLaneMetadata,
      db.deviceStates,
      db.syncMetadata,
      db.dependencies,
      db.operationResults,
      db.snapshots,
      db.deviceClock,
      db.authContexts,
      db.accountBindings,
      db.sessions,
      db.catalogueProducts,
      db.acknowledgements,
      db.stockProjectionState,
      db.cashProjectionState,
      db.customerReferences,
      db.referenceSnapshots,
      db.inventoryOperationAttempts,
      db.resolutionCommandAttempts,
    ],
    async () => {
      const [rawRows, laneRows, states, metadata, inventoryAttempts, resolutionAttempts] =
        await Promise.all([
          db.outbox.toArray(),
          db.deviceLaneMetadata.toArray(),
          db.deviceStates.toArray(),
          db.syncMetadata.toArray(),
          db.inventoryOperationAttempts.toArray(),
          db.resolutionCommandAttempts.toArray(),
        ]);
      const rows: unknown[] = rawRows;
      const laneById = new Map(laneRows.map((row) => [row.id, row]));
      const stateById = new Map((states as DeviceStateRecord[]).map((row) => [row.id, row]));
      const metadataById = new Map(metadata.map((row) => [row.id, row]));
      if (laneRows.length !== rows.length) throw new LocalStateIncompatibleError();

      for (const row of rows) {
        if (!isRecognizableTypedOutbox(row)) throw new LocalStateIncompatibleError();
        const lane = laneById.get(row.id);
        if (
          !lane ||
          lane.schemaVersion !== 1 ||
          lane.shopId !== row.shopId ||
          lane.operationId !== row.operationId ||
          lane.actorId !== row.actorId ||
          lane.actorMembershipId !== row.actorMembershipId ||
          lane.deviceId !== row.deviceId ||
          lane.localSequence !== row.localSequence ||
          lane.operationType !== row.operationType ||
          lane.payloadVersion !== row.payloadVersion ||
          lane.supported !== isOfflineEligibleOperation(row) ||
          lane.attemptCount !== row.attemptCount ||
          lane.deliveryState !== row.deliveryState ||
          lane.businessOutcome !== row.businessOutcome ||
          lane.leaseExpiresAt !== row.leaseExpiresAt ||
          lane.nextRetryAt !== row.nextRetryAt ||
          lane.localAttention !== (row.lastTransportClass === 'local_attention') ||
          lane.lastTransportClass !== row.lastTransportClass ||
          lane.lastTransportMessageCode !== row.lastTransportMessageCode
        )
          throw new LocalStateIncompatibleError();
        if (
          (row.operationType === 'sale.create' &&
            (row.payloadVersion !== 2 ||
              !saleCreatePayloadV2Schema.safeParse(row.payload).success)) ||
          (row.operationType === 'expense.record' &&
            (row.payloadVersion !== 2 ||
              !expenseRecordPayloadV2Schema.safeParse(row.payload).success))
        )
          throw new LocalStateIncompatibleError();
        const identity = metadataById.get(`device_identity:${row.shopId}`);
        if (!identity || identity.value !== row.deviceId) throw new LocalStateIncompatibleError();
        if (!stateById.has(`${row.shopId}:${row.deviceId}`))
          throw new LocalStateIncompatibleError();
      }

      const typedStates = states as DeviceStateRecord[];
      for (const state of typedStates) {
        try {
          if (
            canonicalizeUuid(state.shopId) !== state.shopId ||
            canonicalizeUuid(state.deviceId) !== state.deviceId ||
            state.id !== `${state.shopId}:${state.deviceId}` ||
            !Number.isSafeInteger(state.nextLocalSequence) ||
            state.nextLocalSequence < 1 ||
            (state.nextSyncPass !== undefined &&
              (!Number.isSafeInteger(state.nextSyncPass) || state.nextSyncPass < 1))
          )
            throw new Error('invalid');
          const identity = metadataById.get(`device_identity:${state.shopId}`);
          if (identity?.value !== state.deviceId) throw new Error('identity');
          const deviceRows = rows.filter(
            (row): row is DeviceStateRecord & { localSequence: number } =>
              isRecognizableTypedOutbox(row) &&
              row.shopId === state.shopId &&
              row.deviceId === state.deviceId,
          );
          // One device-wide sequence space: the outbox and both online journals (design §11.2.1).
          const sequences = [
            ...deviceRows.map((row) => row.localSequence),
            ...[...inventoryAttempts, ...resolutionAttempts]
              .filter((row) => row.shopId === state.shopId && row.deviceId === state.deviceId)
              .map((row) => row.localSequence),
          ];
          if (
            new Set(sequences).size !== sequences.length ||
            sequences.some((sequence) => sequence >= state.nextLocalSequence)
          )
            throw new Error('sequence');
        } catch {
          throw new LocalStateIncompatibleError();
        }
      }

      for (const row of metadata) {
        if (!row.id.startsWith('local_sequence:')) continue;
        const [, shopId, deviceId, ...extra] = row.id.split(':');
        try {
          if (extra.length || !shopId || !deviceId) throw new Error('key');
          canonicalizeUuid(shopId);
          canonicalizeUuid(deviceId);
          const value = Number(row.value);
          if (!Number.isSafeInteger(value) || value < 0) throw new Error('sequence');
          const identity = metadataById.get(`device_identity:${shopId}`);
          if (identity?.value !== deviceId) throw new Error('identity');
          const state = stateById.get(`${shopId}:${deviceId}`);
          if (state && value >= state.nextLocalSequence)
            throw new Error('sequence ahead of durable counter');
        } catch {
          throw new LocalStateIncompatibleError();
        }
      }
    },
  );
}

/** Device IDs may only be created by an authorized online startup bootstrap. */
export async function ensureStableDeviceIdentity(
  db: ShopLocalDatabase,
  rawShopId: string,
  now: string,
  allowCreate: boolean,
): Promise<string> {
  const shopId = canonicalizeUuid(rawShopId, 'shopId');
  return db.transaction(
    'rw',
    [
      db.syncMetadata,
      db.deviceStates,
      db.outbox,
      db.deviceLaneMetadata,
      db.operationResults,
      db.dependencies,
      db.acknowledgements,
      db.snapshots,
      db.stockProjectionState,
      db.cashProjectionState,
      db.accountBindings,
    ],
    async () => {
      const identityKey = `device_identity:${shopId}`;
      const identity = await db.syncMetadata.get(identityKey);
      const localMetadata = await db.syncMetadata.where('shopId').equals(shopId).toArray();
      const hasSequenceHistory = localMetadata.some((row) => row.id.startsWith('local_sequence:'));
      const hasObservationOrProjectionHistory = localMetadata.some((row) =>
        /observation|projection|operation/u.test(row.id.toLowerCase()),
      );
      const stateRows = (await db.deviceStates
        .where('shopId')
        .equals(shopId)
        .toArray()) as DeviceStateRecord[];
      const operationRows = await db.outbox.where('shopId').equals(shopId).toArray();
      const laneMetadataRows = await db.deviceLaneMetadata.where('shopId').equals(shopId).toArray();
      const resultRows = await db.operationResults.where('shopId').equals(shopId).toArray();
      const dependencyRows = await db.dependencies.where('shopId').equals(shopId).toArray();
      const acknowledgementRows = await db.acknowledgements
        .where('shopId')
        .equals(shopId)
        .toArray();
      const snapshotRows = await db.snapshots.where('shopId').equals(shopId).toArray();
      const projectionRows = [
        ...(await db.stockProjectionState.where('shopId').equals(shopId).toArray()),
        ...(await db.cashProjectionState.where('shopId').equals(shopId).toArray()),
      ];
      const priorBinding = await db.accountBindings.get('current');
      const hasDeviceBoundHistory =
        resultRows.length > 0 ||
        dependencyRows.length > 0 ||
        laneMetadataRows.length > 0 ||
        acknowledgementRows.length > 0 ||
        hasObservationOrProjectionHistory ||
        snapshotRows.some(
          (row) => row.resourceType === 'worker_projection' || row.operationIds?.length,
        );
      if (!identity) {
        if (
          hasSequenceHistory ||
          stateRows.length > 0 ||
          operationRows.length > 0 ||
          hasDeviceBoundHistory ||
          projectionRows.length > 0 ||
          (priorBinding && priorBinding.shopId === shopId)
        )
          throw new LocalStateIncompatibleError();
        if (!allowCreate) throw new LocalStateIncompatibleError();
        const deviceId = canonicalizeUuid(crypto.randomUUID(), 'deviceId');
        await db.syncMetadata.add({ id: identityKey, shopId, updatedAt: now, value: deviceId });
        await db.deviceStates.add({
          id: `${shopId}:${deviceId}`,
          shopId,
          deviceId,
          nextLocalSequence: 1,
          nextSyncPass: 1,
          createdAt: now,
        });
        return deviceId;
      }
      let deviceId: string;
      try {
        if (typeof identity.value !== 'string') throw new Error('missing');
        deviceId = canonicalizeUuid(identity.value, 'deviceId');
        if (deviceId !== identity.value) throw new Error('noncanonical');
      } catch {
        throw new LocalStateIncompatibleError();
      }
      if (stateRows.length > 1 || stateRows.some((row) => row.deviceId !== deviceId))
        throw new LocalStateIncompatibleError();
      if (operationRows.some((row) => !isRecognizableTypedOutbox(row) || row.deviceId !== deviceId))
        throw new LocalStateIncompatibleError();
      const stateId = `${shopId}:${deviceId}`;
      const state = await db.deviceStates.get(stateId);
      if (!state) {
        if (hasSequenceHistory || operationRows.length > 0) throw new LocalStateIncompatibleError();
        await db.deviceStates.add({
          id: stateId,
          shopId,
          deviceId,
          nextLocalSequence: 1,
          nextSyncPass: 1,
          createdAt: now,
        });
      } else if (state.nextSyncPass === undefined) {
        await db.deviceStates.update(stateId, { nextSyncPass: 1 });
      }
      return deviceId;
    },
  );
}
