import type { ShopLocalDatabase } from './database';

export type DeviceSequenceRefusal = 'device_not_enrolled' | 'sequence_exhausted';

export class DeviceSequenceAllocationError extends Error {
  readonly reason: DeviceSequenceRefusal;
  constructor(reason: DeviceSequenceRefusal) {
    super(`Device sequence allocation refused: ${reason}.`);
    this.name = 'DeviceSequenceAllocationError';
    this.reason = reason;
  }
}

/**
 * Allocates the next device-wide local sequence (design §11.2.1). Must run inside the caller's
 * Dexie read-write transaction, whose scope includes `deviceStates` and `syncMetadata` and the
 * table that stores the row carrying the sequence. It awaits only Dexie operations, so the read
 * and the increment of `deviceStates[shopId:deviceId]` commit together with that row. The sequence
 * is consumed by the commit and is never reused, even if the row is later cancelled.
 */
export async function allocateDeviceLocalSequence(
  db: ShopLocalDatabase,
  shopId: string,
  deviceId: string,
  at: string,
): Promise<number> {
  const stateId = `${shopId}:${deviceId}`;
  const deviceState = await db.deviceStates.get(stateId);
  if (!deviceState) throw new DeviceSequenceAllocationError('device_not_enrolled');
  if (
    !Number.isSafeInteger(deviceState.nextLocalSequence) ||
    deviceState.nextLocalSequence < 1 ||
    deviceState.nextLocalSequence >= Number.MAX_SAFE_INTEGER
  )
    throw new DeviceSequenceAllocationError('sequence_exhausted');
  const localSequence = deviceState.nextLocalSequence;
  await db.deviceStates.update(stateId, { nextLocalSequence: localSequence + 1 });
  await db.syncMetadata.put({
    id: `local_sequence:${shopId}:${deviceId}`,
    shopId,
    updatedAt: at,
    value: localSequence,
  });
  return localSequence;
}
