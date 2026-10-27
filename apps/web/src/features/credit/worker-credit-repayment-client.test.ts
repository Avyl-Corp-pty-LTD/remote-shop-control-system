import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkWorkerCreditRepayment,
  prepareWorkerCreditRepayment,
  recordWorkerCreditRepayment,
} from './worker-credit-repayment-client';

const shopId = '10000000-0000-4000-8000-000000000001';
const actorId = '20000000-0000-4000-8000-000000000001';
const membershipId = '30000000-0000-4000-8000-000000000001';
const deviceId = '40000000-0000-4000-8000-000000000001';
const sessionId = '50000000-0000-4000-8000-000000000001';
const customerId = '60000000-0000-4000-8000-000000000001';

const mocks = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  put: vi.fn(),
  get: vi.fn(),
  delete: vi.fn(),
  reserveSequence: vi.fn(),
  rpc: vi.fn(),
  maybeSingle: vi.fn(),
}));

vi.mock('../../data/local/database', () => ({
  localDatabase: {
    syncMetadata: {
      put: (...args: unknown[]) => mocks.put(...args),
      get: (...args: unknown[]) => mocks.get(...args),
      delete: (...args: unknown[]) => mocks.delete(...args),
    },
  },
}));
vi.mock('../../data/local/auth-context', () => ({
  authContextSchema: { safeParse: (value: unknown) => ({ success: true, data: value }) },
  liveAuthIdentityMatches: () => true,
  readAuthContext: async () => ({
    kind: 'valid',
    context: {
      id: 'current',
      schemaVersion: 1,
      userId: actorId,
      status: 'authenticated',
      generation: 3,
      operationalState: 'ready',
      logoutIntent: 'none',
      signInAttempt: null,
    },
  }),
}));
vi.mock('../../data/local/outbox-repository', () => ({
  reserveOnlineOperationSequence: (...args: unknown[]) => mocks.reserveSequence(...args),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({
    kind: 'ready',
    client: {
      rpc: (...args: unknown[]) => mocks.rpc(...args),
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({ maybeSingle: (...args: unknown[]) => mocks.maybeSingle(...args) }),
                }),
              }),
            }),
          }),
        }),
      }),
    },
  }),
}));

const account = {
  userId: actorId,
  shopId,
  membershipId,
  role: 'worker' as const,
  deviceId,
  shopName: 'Test Shop',
  verifiedAt: '2026-10-12T08:00:00.000Z',
  authGeneration: 3,
};
const session = { id: sessionId, state: 'active', stale: false };
const capabilities = { canCreateOfflineOperation: true } as never;

function accepted(operationId: string, repaymentId: string) {
  return {
    kind: 'result',
    operationId,
    state: 'accepted',
    code: 'repayment_recorded',
    metadata: {
      entity_refs: [{ type: 'credit_repayment', id: repaymentId }],
    },
    payloadHash: 'a'.repeat(64),
    receivedAt: new Date().toISOString(),
    processedAt: new Date().toISOString(),
    replayed: false,
  };
}

describe('Worker credit repayment client', () => {
  beforeEach(() => {
    mocks.rows.clear();
    mocks.put.mockReset().mockImplementation(async (row: { id: string; value: unknown }) => {
      mocks.rows.set(row.id, row.value);
    });
    mocks.get
      .mockReset()
      .mockImplementation(async (id: string) =>
        mocks.rows.has(id) ? { value: mocks.rows.get(id) } : undefined,
      );
    mocks.delete.mockReset().mockImplementation(async (id: string) => mocks.rows.delete(id));
    mocks.reserveSequence.mockReset().mockResolvedValue(8);
    mocks.rpc.mockReset();
    mocks.maybeSingle.mockReset().mockResolvedValue({ data: null, error: null });
  });

  it('prepares an online cash repayment with a frozen customer and durable identity', async () => {
    const draft = await prepareWorkerCreditRepayment({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      customer: { customerId, name: 'Ada', surname: 'Mokoena' },
      amountCents: '1250',
    });

    expect(draft).toMatchObject({
      shopId,
      actorId,
      customer: { id: customerId, name: 'Ada', surname: 'Mokoena' },
      sessionId,
      amountCents: '1250',
      state: 'ready',
      envelope: {
        operationType: 'credit.repayment.record',
        payloadVersion: 1,
        actorMembershipId: membershipId,
        payload: { customerId, method: 'cash', amountCents: '1250' },
      },
    });
    expect(mocks.reserveSequence).toHaveBeenCalledOnce();
    expect(mocks.put).toHaveBeenCalledOnce();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('records through the canonical RPC and keeps a recorded result after refresh', async () => {
    const draft = await prepareWorkerCreditRepayment({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      customer: { customerId, name: 'Ada', surname: 'Mokoena' },
      amountCents: '1250',
    });
    mocks.rpc.mockResolvedValue({
      data: accepted(draft.envelope.operationId, draft.envelope.payload.repaymentId),
      error: null,
    });

    const result = await recordWorkerCreditRepayment({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      draft,
    });

    expect(result).toMatchObject({ kind: 'recorded', operationId: draft.envelope.operationId });
    expect(mocks.rpc).toHaveBeenCalledWith('record_credit_repayment', {
      p_envelope: draft.envelope,
    });
    expect(mocks.rows.get(`worker_credit_repayment:${shopId}:${actorId}`)).toMatchObject({
      state: 'recorded',
    });
  });

  it('keeps uncertainty bound to the original operation and retries with the same envelope', async () => {
    const draft = await prepareWorkerCreditRepayment({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      customer: { customerId, name: 'Ada', surname: 'Mokoena' },
      amountCents: '1250',
    });
    mocks.rpc.mockRejectedValueOnce(new Error('network timeout'));
    const uncertain = await recordWorkerCreditRepayment({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      draft,
    });
    expect(uncertain).toEqual({ kind: 'uncertain', operationId: draft.envelope.operationId });

    mocks.rpc.mockResolvedValueOnce({
      data: accepted(draft.envelope.operationId, draft.envelope.payload.repaymentId),
      error: null,
    });
    const retried = await recordWorkerCreditRepayment({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      draft: { ...draft, state: 'uncertain' },
    });

    expect(retried).toMatchObject({ kind: 'recorded', operationId: draft.envelope.operationId });
    expect(mocks.rpc.mock.calls.map(([name, args]) => [name, args])).toEqual([
      ['record_credit_repayment', { p_envelope: draft.envelope }],
      ['record_credit_repayment', { p_envelope: draft.envelope }],
    ]);
  });

  it('reads the canonical operation result without submitting another repayment', async () => {
    const draft = await prepareWorkerCreditRepayment({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      customer: { customerId, name: 'Ada', surname: 'Mokoena' },
      amountCents: '1250',
    });
    mocks.maybeSingle.mockResolvedValue({
      data: {
        state: 'accepted',
        result_code: 'repayment_recorded',
        actor_user_id: actorId,
        operation_type: 'credit.repayment.record',
        payload_version: 1,
      },
      error: null,
    });

    const result = await checkWorkerCreditRepayment(account, draft);

    expect(result).toMatchObject({ kind: 'recorded', operationId: draft.envelope.operationId });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('keeps a definitively rejected payment tied to its original customer and asks for reconciliation', async () => {
    const draft = await prepareWorkerCreditRepayment({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      customer: { customerId, name: 'Ada', surname: 'Mokoena' },
      amountCents: '1250',
    });
    mocks.rpc.mockResolvedValue({
      data: {
        kind: 'result',
        operationId: draft.envelope.operationId,
        state: 'rejected',
        code: 'repayment_exceeds_outstanding',
        metadata: {},
        payloadHash: 'b'.repeat(64),
        receivedAt: new Date().toISOString(),
        processedAt: new Date().toISOString(),
        replayed: false,
      },
      error: null,
    });

    const result = await recordWorkerCreditRepayment({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      draft,
    });

    expect(result).toEqual({
      kind: 'rejected',
      operationId: draft.envelope.operationId,
      code: 'repayment_exceeds_outstanding',
    });
    expect(mocks.rows.get(`worker_credit_repayment:${shopId}:${actorId}`)).toMatchObject({
      state: 'rejected',
      customer: { id: customerId },
    });
  });

  it('refuses offline preparation and does not enqueue a repayment', async () => {
    await expect(
      prepareWorkerCreditRepayment({
        account,
        startupState: 'OFFLINE_READY',
        capabilities,
        session,
        customer: { customerId, name: 'Ada', surname: 'Mokoena' },
        amountCents: '1250',
      }),
    ).rejects.toThrow('repayment_not_ready');
    expect(mocks.reserveSequence).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
