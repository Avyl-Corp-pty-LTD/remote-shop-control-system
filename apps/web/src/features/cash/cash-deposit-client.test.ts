import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ShopLocalDatabase } from '../../data/local/database';
import { seedTestEnqueueAuthority } from '../../test/support/enqueue';
import { recoverCashDepositRequest, submitCashDepositAction } from './cash-deposit-client';

const shopId = 'a1000000-0000-4000-8000-000000000001';
const actorId = 'a2000000-0000-4000-8000-000000000001';
const membershipId = 'a3000000-0000-4000-8000-000000000001';
const sessionId = 'a4000000-0000-4000-8000-000000000001';
const requestId = 'a5000000-0000-4000-8000-000000000001';
const databases: ShopLocalDatabase[] = [];

async function createAuthority() {
  const db = new ShopLocalDatabase(`cash-deposit-client-${crypto.randomUUID()}`);
  databases.push(db);
  const authority = await seedTestEnqueueAuthority(db, {
    shopId,
    actorId,
    membershipId,
    shopSessionId: sessionId,
    bindingRole: 'worker',
  });
  return { db, deviceId: authority.deviceId };
}

function input(db: ShopLocalDatabase, deviceId: string, amountCents = '25000') {
  const client = {
    rpc: vi.fn(),
  };
  const account = {
    shopId,
    userId: actorId,
    membershipId,
    role: 'worker' as const,
    deviceId,
    shopName: 'Test shop',
    verifiedAt: new Date().toISOString(),
    authGeneration: 1,
  };
  return {
    db,
    client,
    account,
    startupState: 'ONLINE_READY' as const,
    capabilities: { canCreateOfflineOperation: true } as never,
    sessionId,
    operationType: 'cash_deposit.request' as const,
    payload: { requestId, amountCents },
  };
}

function accepted(operationId: string) {
  const now = new Date().toISOString();
  return {
    kind: 'result',
    operationId,
    state: 'accepted',
    code: 'deposit_requested',
    metadata: { entity_refs: [{ type: 'cash_deposit_request', id: requestId }] },
    payloadHash: 'a'.repeat(64),
    receivedAt: now,
    processedAt: now,
    replayed: false,
  };
}

afterEach(async () => {
  await Promise.all(
    databases.splice(0).map(async (db) => {
      db.close();
      await db.delete();
    }),
  );
  vi.restoreAllMocks();
});

describe('cash custody online attempt recovery', () => {
  it('reuses the same persisted operation identity after an uncertain transport response', async () => {
    const { db, deviceId } = await createAuthority();
    const request = input(db, deviceId);
    request.client.rpc
      .mockRejectedValueOnce(new TypeError('connection lost after send'))
      .mockImplementationOnce(async (_name, args) => ({
        data: accepted((args.p_envelope as { operationId: string }).operationId),
        error: null,
      }));

    await expect(submitCashDepositAction(request as never)).rejects.toThrow('connection lost');
    const firstEnvelope = request.client.rpc.mock.calls[0]![1]!.p_envelope as {
      operationId: string;
      localSequence: number;
    };

    const databaseName = db.name;
    db.close();
    databases.splice(databases.indexOf(db), 1);
    const reopenedDb = new ShopLocalDatabase(databaseName);
    databases.push(reopenedDb);
    await reopenedDb.open();
    request.db = reopenedDb;
    await expect(
      recoverCashDepositRequest({ db: reopenedDb, shopId, actorId, sessionId }),
    ).resolves.toEqual({ requestId, amountCents: '25000' });

    const retry = await submitCashDepositAction(request as never);
    const retryEnvelope = request.client.rpc.mock.calls[1]![1]!.p_envelope as {
      operationId: string;
      localSequence: number;
    };

    expect(retry.kind).toBe('result');
    expect(retryEnvelope.operationId).toBe(firstEnvelope.operationId);
    expect(retryEnvelope.localSequence).toBe(firstEnvelope.localSequence);
    expect(await reopenedDb.outbox.count()).toBe(0);
    expect(await reopenedDb.inventoryOperationAttempts.count()).toBe(1);
  });

  it('refuses changed payload under an unresolved identity without sending a new operation', async () => {
    const { db, deviceId } = await createAuthority();
    const request = input(db, deviceId);
    request.client.rpc.mockRejectedValueOnce(new TypeError('connection lost after send'));
    await expect(submitCashDepositAction(request as never)).rejects.toThrow('connection lost');

    const changed = input(db, deviceId, '25001');
    changed.client = request.client;
    await expect(submitCashDepositAction(changed as never)).rejects.toMatchObject({
      reason: 'attempt_conflict',
    });
    expect(request.client.rpc).toHaveBeenCalledTimes(1);
    expect(await db.inventoryOperationAttempts.count()).toBe(1);
  });
});
