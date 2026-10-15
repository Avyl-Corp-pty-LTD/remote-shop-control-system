import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, describe, expect, it } from 'vitest';
import { ShopLocalDatabase } from './database';
import {
  acquireCreditRecoveryClaim,
  clearCreditRecoveryClaim,
  readCreditRecoveryClaim,
  transitionCreditRecoveryClaim,
} from './credit-recovery-claim';

const shopId = '10000000-0000-4000-8000-000000000001';
const actorId = '20000000-0000-4000-8000-000000000001';
const request = {
  kind: 'reservation_request' as const,
  id: '30000000-0000-4000-8000-000000000001',
};
const operation = { kind: 'operation' as const, id: '40000000-0000-4000-8000-000000000001' };

describe('durable credit recovery claim', () => {
  const databases: ShopLocalDatabase[] = [];
  const makeDatabase = async (name: string) => {
    const db = new ShopLocalDatabase(name);
    databases.push(db);
    await db.open();
    return db;
  };

  afterEach(async () => {
    await Promise.all(
      databases.splice(0).map(async (db) => {
        db.close();
        if (!db.outdated) await db.delete();
      }),
    );
  });

  it('atomically grants one claim across two IndexedDB connections for one actor and shop', async () => {
    const name = `credit-claim-race-${crypto.randomUUID()}`;
    const first = await makeDatabase(name);
    const second = await makeDatabase(name);
    const requestA = { ...request, id: crypto.randomUUID() };
    const requestB = { ...request, id: crypto.randomUUID() };
    const [claimA, claimB] = await Promise.all([
      acquireCreditRecoveryClaim(shopId, actorId, requestA, first),
      acquireCreditRecoveryClaim(shopId, actorId, requestB, second),
    ]);
    expect([claimA.kind, claimB.kind].sort()).toEqual(['acquired', 'conflict']);
    expect(await first.creditRecoveryClaims.count()).toBe(1);
    expect(await readCreditRecoveryClaim(shopId, actorId, first)).toEqual(
      claimA.kind === 'acquired' ? requestA : requestB,
    );
  });

  it('replays the same claim and rejects a different claim without overwriting', async () => {
    const db = await makeDatabase(`credit-claim-idempotent-${crypto.randomUUID()}`);
    expect(await acquireCreditRecoveryClaim(shopId, actorId, request, db)).toEqual({
      kind: 'acquired',
      pointer: request,
    });
    expect(await acquireCreditRecoveryClaim(shopId, actorId, request, db)).toEqual({
      kind: 'acquired',
      pointer: request,
    });
    expect(await acquireCreditRecoveryClaim(shopId, actorId, operation, db)).toEqual({
      kind: 'conflict',
      pointer: request,
    });
    expect(await readCreditRecoveryClaim(shopId, actorId, db)).toEqual(request);
  });

  it('transitions request to operation by exact compare-and-set and allows same-target replay', async () => {
    const db = await makeDatabase(`credit-claim-transition-${crypto.randomUUID()}`);
    await acquireCreditRecoveryClaim(shopId, actorId, request, db);
    expect(await transitionCreditRecoveryClaim(shopId, actorId, request, operation, db)).toEqual({
      changed: true,
      current: operation,
      alreadyCurrent: false,
    });
    expect(await transitionCreditRecoveryClaim(shopId, actorId, request, operation, db)).toEqual({
      changed: true,
      current: operation,
      alreadyCurrent: true,
    });
    const wrongExpected = { ...request, id: '30000000-0000-4000-8000-000000000002' };
    expect(
      await transitionCreditRecoveryClaim(shopId, actorId, wrongExpected, request, db),
    ).toEqual({ changed: false, current: operation, alreadyCurrent: false });
    expect(await readCreditRecoveryClaim(shopId, actorId, db)).toEqual(operation);
  });

  it('clears only the matching pointer and cannot clear a newer claim', async () => {
    const db = await makeDatabase(`credit-claim-clear-${crypto.randomUUID()}`);
    await acquireCreditRecoveryClaim(shopId, actorId, request, db);
    expect(await clearCreditRecoveryClaim(shopId, actorId, operation, db)).toEqual({
      changed: false,
      current: request,
    });
    expect(await clearCreditRecoveryClaim(shopId, actorId, request, db)).toEqual({
      changed: true,
      current: null,
    });
    const next = { ...operation, id: '40000000-0000-4000-8000-000000000002' };
    await acquireCreditRecoveryClaim(shopId, actorId, next, db);
    expect(await clearCreditRecoveryClaim(shopId, actorId, request, db)).toEqual({
      changed: false,
      current: next,
    });
    expect(await readCreditRecoveryClaim(shopId, actorId, db)).toEqual(next);
  });

  it('isolates different actors and shops', async () => {
    const db = await makeDatabase(`credit-claim-scope-${crypto.randomUUID()}`);
    await acquireCreditRecoveryClaim(shopId, actorId, request, db);
    expect(
      await acquireCreditRecoveryClaim(shopId, '20000000-0000-4000-8000-000000000002', request, db),
    ).toMatchObject({ kind: 'acquired' });
    expect(
      await acquireCreditRecoveryClaim(
        '10000000-0000-4000-8000-000000000002',
        actorId,
        request,
        db,
      ),
    ).toMatchObject({ kind: 'acquired' });
    expect(await db.creditRecoveryClaims.count()).toBe(3);
  });

  it('adds the claim store on upgrade without dropping existing operational state', async () => {
    const name = `credit-claim-upgrade-${crypto.randomUUID()}`;
    const previous = new Dexie(name);
    previous.version(8).stores({
      outbox: 'id, shopId',
      sessions: 'id, shopId',
      deviceStates: 'id, shopId',
      deviceLaneMetadata: 'id, shopId',
    });
    await previous.open();
    await previous.table('outbox').put({ id: 'pending-operation', shopId });
    await previous.table('sessions').put({ id: 'active-session', shopId });
    await previous.table('deviceStates').put({ id: 'device-sequence', shopId });
    await previous.table('deviceLaneMetadata').put({ id: 'lane-metadata', shopId });
    previous.close();

    const upgraded = await makeDatabase(name);
    expect(await upgraded.outbox.get('pending-operation')).toMatchObject({ shopId });
    expect(await upgraded.sessions.get('active-session')).toMatchObject({ shopId });
    expect(await upgraded.deviceStates.get('device-sequence')).toMatchObject({ shopId });
    expect(await upgraded.deviceLaneMetadata.get('lane-metadata')).toMatchObject({ shopId });
    expect(upgraded.creditRecoveryClaims).toBeDefined();
  });
});
