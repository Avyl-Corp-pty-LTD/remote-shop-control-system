import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { ShopLocalDatabase } from './database';
import {
  beginDurableLogout,
  beginExplicitSignIn,
  completeDurableLogout,
  completeExplicitSignIn,
  compareAndSetCurrentAuthContext,
  setCurrentAuthContext,
  setAuthOperationalState,
  IdentityWriteBlockedError,
} from './auth-context';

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
      logoutIntent: 'none',
      signInAttempt: null,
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
    await beginDurableLogout(db, instant);
    expect(await db.accountBindings.get('current')).toMatchObject({
      userId: actorA,
      status: 'signed_out',
      verifiedAt: null,
    });
    const logout = await db.authContexts.get('current');
    expect(logout).toMatchObject({
      userId: null,
      status: 'signed_out',
      generation: context.generation + 1,
      logoutIntent: 'pending',
    });
    const attemptId = crypto.randomUUID();
    await beginExplicitSignIn(db, attemptId, instant);
    const next = await completeExplicitSignIn(db, attemptId, actorB, instant);
    expect(next).toMatchObject({
      userId: actorB,
      status: 'authenticated',
      logoutIntent: 'none',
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
    await beginDurableLogout(db, instant);
    expect(await db.accountBindings.get('current')).toMatchObject({
      status: 'signed_out',
      verifiedAt: null,
    });
    expect(await db.authContexts.get('current')).toMatchObject({
      userId: null,
      status: 'signed_out',
      operationalState: 'unready',
      logoutIntent: 'pending',
    });
  });

  it('purges legacy derived stores atomically while preserving unresolved operation evidence', async () => {
    const db = await createDb();
    await setCurrentAuthContext(db, actorA, instant);
    await db.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId: actorA,
      shopId: shop,
      membershipId: membership,
      role: 'owner',
      deviceId: device,
      enrollment: 'enrolled',
      verifiedAt: instant,
      status: 'active',
      statusAt: instant,
    });
    await db.snapshots.put({
      id: `${shop}:worker_projection`,
      shopId: shop,
      resourceType: 'worker_projection',
      fetchedAt: instant,
      payload: { privateCashCents: '90123' },
    });
    await db.referenceSnapshots.put({
      id: 'legacy-ref',
      shopId: shop,
      updatedAt: instant,
      payload: 'private',
    } as never);
    await db.acknowledgements.put({
      id: 'legacy-ack',
      shopId: shop,
      operationId: actorA,
      updatedAt: instant,
      payload: 'private',
    } as never);
    await db.stockProjectionState.put({
      id: 'legacy-stock',
      shopId: shop,
      updatedAt: instant,
      expected: 'private',
    } as never);
    await db.cashProjectionState.put({
      id: 'legacy-cash',
      shopId: shop,
      updatedAt: instant,
      expected: 'private',
    } as never);
    await db.customerReferences.put({
      id: 'legacy-customer',
      shopId: shop,
      updatedAt: instant,
      reference: 'private',
    } as never);
    await db.outbox.put({
      id: `${shop}:${actorA}`,
      operationId: actorA,
      shopId: shop,
      actorId: actorA,
    } as never);

    await beginDurableLogout(db, instant);

    expect(await db.snapshots.get(`${shop}:worker_projection`)).toBeUndefined();
    expect(await db.referenceSnapshots.get('legacy-ref')).toBeUndefined();
    expect(await db.acknowledgements.get('legacy-ack')).toBeUndefined();
    expect(await db.stockProjectionState.get('legacy-stock')).toBeUndefined();
    expect(await db.cashProjectionState.get('legacy-cash')).toBeUndefined();
    expect(await db.customerReferences.get('legacy-customer')).toBeUndefined();
    expect(await db.outbox.get(`${shop}:${actorA}`)).toBeDefined();
  });

  it('blocks passive identity writers while logout intent exists and leaves generation and binding fenced', async () => {
    const db = await createDb();
    const original = await setCurrentAuthContext(db, actorA, instant);
    await db.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId: actorA,
      shopId: shop,
      membershipId: membership,
      role: 'owner',
      deviceId: device,
      enrollment: 'enrolled',
      verifiedAt: instant,
      status: 'active',
      statusAt: instant,
    });
    const signedOut = await beginDurableLogout(db, instant);
    await expect(setCurrentAuthContext(db, actorA, instant)).rejects.toBeInstanceOf(
      IdentityWriteBlockedError,
    );
    await expect(setCurrentAuthContext(db, actorB, instant)).rejects.toBeInstanceOf(
      IdentityWriteBlockedError,
    );
    await expect(
      compareAndSetCurrentAuthContext(db, actorA, instant, {
        generation: signedOut.generation,
        userId: null,
      }),
    ).resolves.toBeNull();
    await expect(setAuthOperationalState(db, actorA, signedOut.generation, 'ready')).resolves.toBe(
      false,
    );
    expect(await db.authContexts.get('current')).toMatchObject({
      userId: null,
      generation: original.generation + 1,
      operationalState: 'unready',
      logoutIntent: 'pending',
    });
    expect(await db.accountBindings.get('current')).toMatchObject({
      status: 'signed_out',
      verifiedAt: null,
    });
  });

  it('keeps crash recovery signed out before controlled sign-in and leaves explicit sign-in unready', async () => {
    const db = await createDb();
    await setCurrentAuthContext(db, actorA, instant);
    await beginDurableLogout(db, instant);
    await completeDurableLogout(db);
    expect(await db.authContexts.get('current')).toMatchObject({
      logoutIntent: 'complete',
      userId: null,
    });
    const attemptId = crypto.randomUUID();
    await beginExplicitSignIn(db, attemptId, instant);
    expect(await db.authContexts.get('current')).toMatchObject({
      logoutIntent: 'pending',
      status: 'signed_out',
    });
    const next = await completeExplicitSignIn(db, attemptId, actorB, instant);
    expect(next).toMatchObject({
      userId: actorB,
      logoutIntent: 'none',
      operationalState: 'unready',
    });
  });

  it('rejects a stale stored-session user after the durable post-sign-in marker changes', async () => {
    const db = await createDb();
    await setCurrentAuthContext(db, actorA, instant);
    await beginDurableLogout(db, instant);
    const attemptId = crypto.randomUUID();
    await beginExplicitSignIn(db, attemptId, instant);
    const current = await completeExplicitSignIn(db, attemptId, actorB, instant);
    expect(current).not.toBeNull();
    await expect(setCurrentAuthContext(db, actorA, instant)).rejects.toBeInstanceOf(
      IdentityWriteBlockedError,
    );
    await expect(
      compareAndSetCurrentAuthContext(db, actorA, instant, {
        generation: current!.generation,
        userId: actorB,
      }),
    ).resolves.toBeNull();
    expect(await db.authContexts.get('current')).toMatchObject({
      userId: actorB,
      generation: current!.generation,
      operationalState: 'unready',
      logoutIntent: 'none',
    });
  });
});
