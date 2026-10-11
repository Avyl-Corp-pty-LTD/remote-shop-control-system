import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { ShopLocalDatabase } from './database';
import { observeDeviceClock } from './device-clock';

describe('device clock transaction', () => {
  const databases: ShopLocalDatabase[] = [];
  afterEach(async () => {
    await Promise.all(
      databases.splice(0).map(async (db) => {
        db.close();
        await db.delete();
      }),
    );
  });

  it('keeps the maximum observed high-water across two database connections', async () => {
    const name = `device-clock-${crypto.randomUUID()}`;
    const first = new ShopLocalDatabase(name);
    const second = new ShopLocalDatabase(name);
    databases.push(first, second);
    await Promise.all([first.open(), second.open()]);
    const deviceId = 'a5000000-0000-4000-8000-000000000001';
    const later = Date.parse('2026-10-10T12:00:00.000Z');
    const earlier = Date.parse('2026-10-10T11:59:00.000Z');

    await Promise.all([
      observeDeviceClock(first, deviceId, later),
      observeDeviceClock(second, deviceId, earlier),
    ]);

    expect(await first.deviceClock.get(deviceId)).toMatchObject({
      lastObservedAt: new Date(later).toISOString(),
    });
  });
});
