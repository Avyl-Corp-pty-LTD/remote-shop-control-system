import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { ShopLocalDatabase } from './database';
import { accountBindingSchema } from './account-binding';
import { observeDeviceClock, readDeviceClock } from './device-clock';

const actor = 'a1000000-0000-4000-8000-000000000001';
const shop = 'a2000000-0000-4000-8000-000000000001';
const membership = 'a3000000-0000-4000-8000-000000000001';
const device = 'a4000000-0000-4000-8000-000000000001';
const verifiedAt = '2026-10-10T07:00:00.000Z';

describe('local authorization records', () => {
  const databases: ShopLocalDatabase[] = [];
  async function createDb() {
    const db = new ShopLocalDatabase(`account-binding-test-${crypto.randomUUID()}`);
    databases.push(db);
    await db.open();
    return db;
  }

  afterEach(async () => {
    await Promise.all(
      databases.splice(0).map(async (db) => {
        db.close();
        await db.delete();
      }),
    );
  });

  it('accepts only strict canonical non-sensitive account binding fields', async () => {
    const binding = accountBindingSchema.parse({
      id: 'current',
      schemaVersion: 1,
      userId: actor,
      shopId: shop,
      membershipId: membership,
      role: 'worker',
      deviceId: device,
      enrollment: 'unproven',
      verifiedAt,
      status: 'active',
      statusAt: verifiedAt,
    });
    expect(Object.keys(binding).sort()).toEqual(
      [
        'id',
        'schemaVersion',
        'userId',
        'shopId',
        'membershipId',
        'role',
        'deviceId',
        'enrollment',
        'verifiedAt',
        'status',
        'statusAt',
      ].sort(),
    );
    expect(JSON.stringify(binding)).not.toMatch(
      /token|email|name|national|ciphertext|blind|evidence/iu,
    );
    expect(
      accountBindingSchema.safeParse({ ...binding, email: 'worker@example.test' }).success,
    ).toBe(false);
    expect(
      accountBindingSchema.safeParse({ ...binding, userId: actor.toUpperCase() }).success,
    ).toBe(false);
    expect(accountBindingSchema.safeParse({ ...binding, accessToken: 'secret' }).success).toBe(
      false,
    );
  });

  it('keeps the device clock monotonic and requires verification after rollback', async () => {
    const db = await createDb();
    const first = await observeDeviceClock(db, device, Date.parse(verifiedAt));
    expect(first).toMatchObject({ rollback: false, clock: { lastObservedAt: verifiedAt } });
    const advancedAt = Date.parse('2026-10-10T08:00:00.000Z');
    await observeDeviceClock(db, device, advancedAt);
    const rolledBack = await observeDeviceClock(db, device, advancedAt - 120_001);
    expect(rolledBack).toMatchObject({
      rollback: true,
      clock: { lastObservedAt: '2026-10-10T08:00:00.000Z' },
    });
    expect(await readDeviceClock(db, device)).toMatchObject({
      kind: 'valid',
      clock: { lastObservedAt: '2026-10-10T08:00:00.000Z' },
    });
    const later = await observeDeviceClock(db, device, advancedAt + 1);
    expect(later).toMatchObject({
      rollback: false,
      clock: { lastObservedAt: '2026-10-10T08:00:00.001Z' },
    });
  });

  it('marks malformed or sensitive device clock records invalid', async () => {
    const db = await createDb();
    await db.deviceClock.put({
      id: device,
      schemaVersion: 1,
      deviceId: device,
      lastObservedAt: verifiedAt,
      refreshToken: 'must-not-be-here',
    } as never);
    expect(await readDeviceClock(db, device)).toEqual({ kind: 'invalid' });
  });
});
