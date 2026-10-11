import { z } from 'zod';
import { advanceDeviceClock, hasClockRollback } from '@avyl/sync';
import type { DeviceClockRecord, ShopLocalDatabase } from './database';

const canonicalUuid = z
  .string()
  .uuid()
  .refine((value) => value === value.toLowerCase());
export const deviceClockSchema = z
  .object({
    id: canonicalUuid,
    schemaVersion: z.literal(1),
    deviceId: canonicalUuid,
    lastObservedAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .refine((record) => record.id === record.deviceId);

export type DeviceClockRead =
  | { readonly kind: 'missing' }
  | { readonly kind: 'valid'; readonly clock: DeviceClockRecord }
  | { readonly kind: 'invalid' };

export async function readDeviceClock(
  db: ShopLocalDatabase,
  deviceId: string,
): Promise<DeviceClockRead> {
  const raw: unknown = await db.deviceClock.get(deviceId);
  if (raw === undefined) return { kind: 'missing' };
  const parsed = deviceClockSchema.safeParse(raw);
  return parsed.success ? { kind: 'valid', clock: parsed.data } : { kind: 'invalid' };
}

/** Startup, authorization-guard and lifecycle boundary only; never call while rendering. */
export async function observeDeviceClock(
  db: ShopLocalDatabase,
  deviceId: string,
  now: number,
): Promise<{ readonly rollback: boolean; readonly clock: DeviceClockRecord | null }> {
  return db.transaction('rw', db.deviceClock, async () => {
    const current = await readDeviceClock(db, deviceId);
    if (current.kind === 'invalid') throw new TypeError('Local device clock record is invalid.');
    const prior = current.kind === 'valid' ? current.clock : null;
    const rollback = hasClockRollback(prior, now);
    if (prior && rollback) return { rollback, clock: prior };
    const advanced = advanceDeviceClock(prior, deviceId, now);
    const next = { ...advanced, id: deviceId } as DeviceClockRecord;
    if (!prior || next.lastObservedAt !== prior.lastObservedAt) await db.deviceClock.put(next);
    return { rollback, clock: next };
  });
}
