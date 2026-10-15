import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  acquireCreditRecoveryClaim,
  clearCreditRecoveryClaim,
  readCreditRecoveryClaim,
  transitionCreditRecoveryClaim,
} from '../../data/local/credit-recovery-claim';
import { localDatabase, ShopLocalDatabase } from '../../data/local/database';
import { listPendingCreditFences } from '../../data/local/pending-credit-fence';
import { startupCapabilities } from '@avyl/sync';
import { createCreditSaleSubmission } from './credit-domain';
import { prepareWorkerCreditSale, resolveWorkerCreditSale } from './credit-client';

const mocks = vi.hoisted(() => ({
  clientState: null as unknown,
  reserveSequence: vi.fn(),
}));

vi.mock('../../data/local/database', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/local/database')>();
  return {
    ...actual,
    localDatabase: new actual.ShopLocalDatabase(`credit-client-claim-race-${crypto.randomUUID()}`),
  };
});

vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => mocks.clientState,
}));

vi.mock('../../data/local/outbox-repository', () => ({
  reserveOnlineOperationSequence: (...args: unknown[]) => mocks.reserveSequence(...args),
}));

const shopId = '10000000-0000-4000-8000-000000000001';
const actorId = '20000000-0000-4000-8000-000000000001';
const otherActorId = '20000000-0000-4000-8000-000000000002';
const sessionId = '30000000-0000-4000-8000-000000000001';
const membershipId = '40000000-0000-4000-8000-000000000001';
const deviceId = '50000000-0000-4000-8000-000000000001';
const customerId = '60000000-0000-4000-8000-000000000001';
const productId = '70000000-0000-4000-8000-000000000001';
const priceId = '80000000-0000-4000-8000-000000000001';
const operationId = '90000000-0000-4000-8000-000000000101';
const operationPointer = (id: string) => ({ kind: 'operation' as const, id });
const account = {
  role: 'worker' as const,
  userId: actorId,
  shopId,
  membershipId,
  deviceId,
  shopName: 'Test Shop',
  verifiedAt: '2026-10-11T08:00:00.000Z',
  authGeneration: 3,
};
const otherActorAccount = { ...account, userId: otherActorId };
const capabilities = startupCapabilities('ONLINE_READY', 'worker');
const session = { id: sessionId, state: 'active', stale: false };
const line = {
  productId,
  name: 'Cooking oil',
  unitCode: 'each' as const,
  unitMaxDecimals: 0,
  priceId,
  unitPriceCents: '1200',
  quantityThousandths: '1000',
};

describe('credit prepare with the durable Dexie claim implementation', () => {
  const databases: ShopLocalDatabase[] = [];

  afterEach(async () => {
    for (const db of databases.splice(0)) db.close();
    localDatabase.close();
    await localDatabase.delete();
  });

  it('converges after another tab makes the reserved operation primary during prepare', async () => {
    await localDatabase.open();
    databases.push(localDatabase);
    await localDatabase.authContexts.put({
      id: 'current',
      schemaVersion: 1,
      userId: actorId,
      status: 'authenticated',
      generation: account.authGeneration,
      operationalState: 'ready',
      logoutIntent: 'none',
      signInAttempt: null,
    });

    const otherTab = new ShopLocalDatabase(localDatabase.name);
    await otherTab.open();
    databases.push(otherTab);
    let otherTabPrimaryTransition = false;
    let resolveCalls = 0;
    const requestId = '90000000-0000-4000-8000-000000000102';
    const rpc = vi.fn(async (name: string) => {
      if (name === 'reserve_credit_sale_operation') {
        const existing = await readCreditRecoveryClaim(shopId, actorId, otherTab);
        if (!existing || existing.kind !== 'reservation_request')
          throw new Error('The prepare request claim was not visible to the other tab.');
        const transition = await transitionCreditRecoveryClaim(
          shopId,
          actorId,
          existing,
          operationPointer(operationId),
          otherTab,
        );
        otherTabPrimaryTransition = transition.changed && !transition.alreadyCurrent;
        return { data: { kind: 'reserved', operationId, replayed: true }, error: null };
      }
      if (name === 'resolve_credit_sale') resolveCalls += 1;
      return { data: null, error: { message: `Unexpected RPC: ${name}` } };
    });
    mocks.clientState = { kind: 'ready', client: { rpc } };
    mocks.reserveSequence.mockReset().mockResolvedValue(9);

    const submission = createCreditSaleSubmission([line], customerId, 1200n, {
      createId: (() => {
        let next = 10;
        return () => `90000000-0000-4000-8000-${String(next++).padStart(12, '0')}`;
      })(),
      createdAt: () => '2026-10-11T08:00:00.000Z',
    });
    // Keep this test's request ID deterministic and aligned with the RPC's claim.
    const matchingSubmission = { ...submission, reservationRequestId: requestId };

    await expect(
      prepareWorkerCreditSale({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session,
        submission: matchingSubmission,
      }),
    ).rejects.toMatchObject({
      name: 'CreditPreparationResolutionError',
      result: { kind: 'credit_status_unknown' },
    });

    expect(otherTabPrimaryTransition).toBe(true);
    expect(resolveCalls).toBe(0);
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['reserve_credit_sale_operation']);
    expect(await readCreditRecoveryClaim(shopId, actorId)).toEqual(operationPointer(operationId));
    expect(await listPendingCreditFences(shopId, actorId)).toEqual([]);
    expect(mocks.reserveSequence).not.toHaveBeenCalled();
    expect(await localDatabase.outbox.count()).toBe(0);
  });

  it('does not reacquire an operation claim cleared between Resolve authority reads', async () => {
    await localDatabase.open();
    databases.push(localDatabase);
    await localDatabase.authContexts.put({
      id: 'current',
      schemaVersion: 1,
      userId: actorId,
      status: 'authenticated',
      generation: account.authGeneration,
      operationalState: 'ready',
      logoutIntent: 'none',
      signInAttempt: null,
    });
    expect(
      await acquireCreditRecoveryClaim(shopId, actorId, operationPointer(operationId)),
    ).toEqual({
      kind: 'acquired',
      pointer: operationPointer(operationId),
    });

    const otherTab = new ShopLocalDatabase(localDatabase.name);
    await otherTab.open();
    databases.push(otherTab);
    const rpc = vi.fn(async () => ({ data: null, error: { message: 'unexpected RPC' } }));
    mocks.clientState = { kind: 'ready', client: { rpc } };
    mocks.reserveSequence.mockReset();

    const table = localDatabase.creditRecoveryClaims;
    const originalGet = table.get.bind(table);
    let clearedByOtherTab = false;
    const getSpy = vi.spyOn(table, 'get').mockImplementation((key) =>
      originalGet(key).then(async (record) => {
        if (!clearedByOtherTab) {
          clearedByOtherTab = true;
          const clear = await clearCreditRecoveryClaim(
            shopId,
            actorId,
            operationPointer(operationId),
            otherTab,
          );
          expect(clear.changed).toBe(true);
        }
        return record;
      }),
    );

    try {
      await expect(
        resolveWorkerCreditSale(account, operationPointer(operationId)),
      ).resolves.toMatchObject({ kind: 'credit_recovery_unavailable' });
    } finally {
      getSpy.mockRestore();
    }

    expect(clearedByOtherTab).toBe(true);
    expect(await readCreditRecoveryClaim(shopId, actorId)).toBeNull();
    expect(await listPendingCreditFences(shopId, actorId)).toEqual([]);
    expect(rpc).not.toHaveBeenCalled();
    expect(mocks.reserveSequence).not.toHaveBeenCalled();
    expect(await localDatabase.outbox.count()).toBe(0);
  });

  it('does not let another actor adopt or Resolve an operation pointer through Dexie', async () => {
    await localDatabase.open();
    databases.push(localDatabase);
    await localDatabase.authContexts.put({
      id: 'current',
      schemaVersion: 1,
      userId: actorId,
      status: 'authenticated',
      generation: account.authGeneration,
      operationalState: 'ready',
      logoutIntent: 'none',
      signInAttempt: null,
    });

    const resolveCreditSale = vi.fn();
    const rpc = vi.fn(async (name: string) => {
      if (name === 'reserve_credit_sale_operation')
        return { data: { kind: 'reserved', operationId, replayed: false }, error: null };
      if (name === 'resolve_credit_sale') resolveCreditSale();
      return { data: null, error: { message: `Unexpected RPC: ${name}` } };
    });
    mocks.clientState = {
      kind: 'ready',
      client: { rpc },
    };
    mocks.reserveSequence.mockReset().mockResolvedValue(9);
    const prepared = await prepareWorkerCreditSale({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      submission: createCreditSaleSubmission([line], customerId, 1200n),
    });
    expect(prepared.operationId).toBe(operationId);
    expect(await readCreditRecoveryClaim(shopId, actorId)).toEqual(operationPointer(operationId));

    await localDatabase.authContexts.put({
      id: 'current',
      schemaVersion: 1,
      userId: otherActorId,
      status: 'authenticated',
      generation: otherActorAccount.authGeneration,
      operationalState: 'ready',
      logoutIntent: 'none',
      signInAttempt: null,
    });

    await expect(
      resolveWorkerCreditSale(otherActorAccount, operationPointer(operationId)),
    ).resolves.toMatchObject({ kind: 'credit_recovery_unavailable' });

    expect(resolveCreditSale).not.toHaveBeenCalled();
    expect(await readCreditRecoveryClaim(shopId, otherActorId)).toBeNull();
    expect(await readCreditRecoveryClaim(shopId, actorId)).toEqual(operationPointer(operationId));
    expect(await listPendingCreditFences(shopId, otherActorId)).toEqual([]);
    expect(await listPendingCreditFences(shopId, actorId)).toEqual([]);

    await localDatabase.authContexts.put({
      id: 'current',
      schemaVersion: 1,
      userId: actorId,
      status: 'authenticated',
      generation: account.authGeneration,
      operationalState: 'ready',
      logoutIntent: 'none',
      signInAttempt: null,
    });
    await expect(
      resolveWorkerCreditSale(account, operationPointer(operationId)),
    ).resolves.toMatchObject({ kind: 'credit_status_unknown' });
    expect(await readCreditRecoveryClaim(shopId, actorId)).toEqual(operationPointer(operationId));
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['reserve_credit_sale_operation']);
    expect(resolveCreditSale).not.toHaveBeenCalled();
    expect(mocks.reserveSequence).toHaveBeenCalledTimes(1);
  });
});
