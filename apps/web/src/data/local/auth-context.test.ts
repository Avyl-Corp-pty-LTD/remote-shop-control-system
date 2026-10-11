import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { ShopLocalDatabase } from './database';
import { setCurrentAuthContext, setAuthOperationalState } from './auth-context';

const actorA = 'a1000000-0000-4000-8000-000000000001';
const actorB = 'a1000000-0000-4000-8000-000000000002';
const shop = 'a2000000-0000-4000-8000-000000000001';
const membership = 'a3000000-0000-4000-8000-000000000001';
const device = 'a4000000-0000-4000-8000-000000000001';
const instant = '2026-10-10T08:00:00.000Z';

describe('persisted current auth context', () => {
  const databases: ShopLocalDatabase[] = [];
  async function createDb() {
    const db = new ShopLocalDatabase(`auth-context-test-${crypto.randomUUID()}`);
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

  it('stores only opaque identity, auth state, generation, and operational readiness', async () => {
    const db = await createDb();
    const context = await setCurrentAuthContext(db, actorA, instant);
    await setAuthOperationalState(db, actorA, context.generation, 'ready');
    const row = await db.authContexts.get('current');
    expect(row).toEqual({
      id: 'current',
      schemaVersion: 1,
      userId: actorA,
      status: 'authenticated',
      generation: 1,
      operationalState: 'ready',
    });
    expect(JSON.stringify(row)).not.toMatch(/token|email|name|payload/iu);
  });

  it('atomically invalidates account A before publishing B and retains device history', async () => {
    const db = await createDb();
    const context = await setCurrentAuthContext(db, actorA, instant);
    await setAuthOperationalState(db, actorA, context.generation, 'ready');
    await db.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId: actorA,
      shopId: shop,
      membershipId: membership,
      role: 'worker',
      deviceId: device,
      enrollment: 'enrolled',
      verifiedAt: instant,
      status: 'active',
      statusAt: instant,
    });
    await db.deviceClock.put({
      id: device,
      schemaVersion: 1,
      deviceId: device,
      lastObservedAt: instant,
    });
    await db.syncMetadata.put({
      id: `device_identity:${shop}`,
      shopId: shop,
      updatedAt: instant,
      value: device,
    });
    const next = await setCurrentAuthContext(db, actorB, instant);
    expect(await db.accountBindings.get('current')).toMatchObject({
      userId: actorA,
      status: 'signed_out',
      verifiedAt: null,
    });
    expect(await db.authContexts.get('current')).toMatchObject({
      userId: actorB,
      status: 'authenticated',
      generation: next.generation,
      operationalState: 'unready',
    });
    expect(await db.deviceClock.get(device)).toBeDefined();
    expect(await db.syncMetadata.get(`device_identity:${shop}`)).toBeDefined();
  });

  it('invalidates binding and current identity before Supabase signout completes', async () => {
    const db = await createDb();
    await setCurrentAuthContext(db, actorA, instant);
    await db.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId: actorA,
      shopId: shop,
      membershipId: membership,
      role: 'worker',
      deviceId: device,
      enrollment: 'enrolled',
      verifiedAt: instant,
      status: 'active',
      statusAt: instant,
    });
    await setCurrentAuthContext(db, null, instant);
    expect(await db.accountBindings.get('current')).toMatchObject({
      status: 'signed_out',
      verifiedAt: null,
    });
    expect(await db.authContexts.get('current')).toMatchObject({
      userId: null,
      status: 'signed_out',
      operationalState: 'unready',
    });
  });
});
