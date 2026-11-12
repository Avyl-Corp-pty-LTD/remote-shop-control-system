import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  records: new Map<string, { id: string; shopId: string; updatedAt: string; value: unknown }>(),
  status: { value: null as unknown },
  rpc: vi.fn(),
}));

vi.mock('../../data/local/database', () => ({
  localDatabase: {
    syncMetadata: {
      get: async (id: string) => mocks.records.get(id),
      put: async (record: { id: string; shopId: string; updatedAt: string; value: unknown }) => {
        mocks.records.set(record.id, record);
      },
      delete: async (id: string) => {
        mocks.records.delete(id);
      },
    },
  },
}));
vi.mock('../../data/local/auth-context', () => ({
  authContextSchema: {
    safeParse: () => ({
      success: true,
      data: {
        status: 'authenticated',
        operationalState: 'ready',
        userId: '20000000-0000-4000-8000-000000000001',
        generation: 1,
      },
    }),
  },
  liveAuthIdentityMatches: () => true,
  readAuthContext: async () => ({ kind: 'valid', context: {} }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({
    kind: 'ready',
    client: {
      rpc: mocks.rpc,
      from: () => {
        const query = {
          eq: () => query,
          maybeSingle: async () => ({ data: mocks.status.value, error: null }),
        };
        return { select: () => query };
      },
    },
  }),
}));

import {
  prepareOwnerRefundAction,
  readOwnerRefundAction,
  reconcileOwnerRefundAuthorizationDraft,
  submitOwnerRefundAction,
} from './owner-refund-client';

const account = {
  role: 'owner' as const,
  shopId: '10000000-0000-4000-8000-000000000001',
  userId: '20000000-0000-4000-8000-000000000001',
  membershipId: '30000000-0000-4000-8000-000000000001',
  deviceId: '40000000-0000-4000-8000-000000000001',
  authGeneration: 1,
  verifiedAt: '2026-11-03T07:00:00.000Z',
  shopName: 'Test Shop',
};
const session = { id: '50000000-0000-4000-8000-000000000001', state: 'active', stale: false };
const saleId = '70000000-0000-4000-8000-000000000001';
const authId = '60000000-0000-4000-8000-000000000001';
const receivedAt = '2026-11-03T07:00:00.000Z';
const plan = {
  saleId,
  expectedRevision: 1,
  lines: [
    {
      sourceType: 'sale_line',
      sourceLineId: '80000000-0000-4000-8000-000000000001',
      reverseQuantityThousandths: '1000',
      returnDisposition: 'not_returned',
    },
  ],
  tenderInstruction: {
    cashReversalCents: '1200',
    cardReversalCents: '0',
    creditReversalCents: '0',
  },
  reimbursementInstruction: { cashCents: '0', cardCents: '0' },
  stockEffectAck: 'none',
  reasonCode: 'customer_return',
};
const accepted = (operationId: string) => ({
  kind: 'result',
  operationId,
  state: 'accepted',
  code: 'refund_authorized',
  metadata: { entity_refs: [{ type: 'refund_authorization', id: authId }] },
  payloadHash: 'a'.repeat(64),
  receivedAt,
  processedAt: receivedAt,
  replayed: false,
});
const authPreview = (state: 'authorized' | 'cancelled' | 'completed', operationId: string) => ({
  authorizationHistory: [
    {
      authorizationId: authId,
      operationId,
      state,
      authorizedAt: '2026-11-03T07:00:00.000Z',
      expiresAt: '2026-11-04T07:00:00.000Z',
      refundAmountCents: '1200',
    },
  ],
});

describe('Owner refund authorization recovery', () => {
  beforeEach(() => {
    mocks.records.clear();
    mocks.status.value = null;
    mocks.rpc.mockReset();
  });

  async function prepare() {
    return prepareOwnerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      session,
      action: 'sale.refund.authorize',
      targetId: saleId,
      payload: plan,
    });
  }

  it('keeps one operation identity after a lost response and retries the exact envelope after reload', async () => {
    mocks.rpc.mockRejectedValueOnce(new Error('network lost'));
    const first = await prepare();
    expect(
      await submitOwnerRefundAction({
        account,
        startupState: 'ONLINE_READY',
        session,
        draft: first,
      }),
    ).toEqual({ kind: 'uncertain' });
    const reloaded = await readOwnerRefundAction({
      account,
      action: 'sale.refund.authorize',
      targetId: saleId,
    });
    expect(reloaded?.envelope.operationId).toBe(first.envelope.operationId);
    expect(reloaded?.envelope.payload).toEqual(plan);
    const retry = await prepare();
    expect(retry.envelope.operationId).toBe(first.envelope.operationId);
    expect(retry.envelope.payload).toEqual(first.envelope.payload);
    mocks.rpc.mockResolvedValueOnce({ data: accepted(first.envelope.operationId), error: null });
    const outcome = await submitOwnerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      session,
      draft: retry,
    });
    expect(outcome).toMatchObject({
      kind: 'accepted',
      operationId: first.envelope.operationId,
      entityId: authId,
    });
    expect(mocks.rpc).toHaveBeenLastCalledWith('sale_refund_authorize', {
      p_envelope: first.envelope,
    });
  });

  it('does not retire a lost-response draft while authoritative history is still unknown', async () => {
    mocks.rpc.mockRejectedValueOnce(new Error('response lost'));
    const draft = await prepare();
    await submitOwnerRefundAction({ account, startupState: 'ONLINE_READY', session, draft });
    const unresolved = await reconcileOwnerRefundAuthorizationDraft({
      account,
      saleId,
      preview: { authorizationHistory: [] } as never,
    });
    expect(unresolved?.state).toBe('uncertain');
    expect((await prepare()).envelope.operationId).toBe(draft.envelope.operationId);
  });

  it('recovers accepted authorization from canonical operation metadata without another RPC', async () => {
    const draft = await prepare();
    mocks.rpc.mockRejectedValueOnce(new Error('response lost'));
    mocks.status.value = {
      state: 'accepted',
      result_code: 'refund_authorized',
      result_metadata: { entity_refs: [{ type: 'refund_authorization', id: authId }] },
      actor_user_id: account.userId,
      operation_type: 'sale.refund.authorize',
      payload_version: 1,
    };
    const result = await submitOwnerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      session,
      draft: { ...draft, state: 'uncertain' },
    });
    expect(result).toMatchObject({ kind: 'accepted', entityId: authId, recovered: true });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('does not replace a changed uncertain payload with a new operation ID', async () => {
    const draft = await prepare();
    await submitOwnerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      session,
      draft: { ...draft, state: 'uncertain' },
    });
    await expect(
      prepareOwnerRefundAction({
        account,
        startupState: 'ONLINE_READY',
        session,
        action: 'sale.refund.authorize',
        targetId: saleId,
        payload: { ...plan, reasonCode: 'changed_reason' },
      }),
    ).rejects.toThrow('refund_recovery_exists');
  });

  it('recovers the accepted current authorization and refuses duplicate authorization', async () => {
    const draft = await prepare();
    mocks.rpc.mockResolvedValueOnce({ data: accepted(draft.envelope.operationId), error: null });
    const result = await submitOwnerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      session,
      draft,
    });
    expect(result).toMatchObject({ kind: 'accepted', entityId: authId, recovered: false });
    const current = await reconcileOwnerRefundAuthorizationDraft({
      account,
      saleId,
      preview: authPreview('authorized', draft.envelope.operationId) as never,
    });
    expect(current).toMatchObject({ state: 'accepted', entityId: authId });
    await expect(prepare()).rejects.toThrow('refund_authorization_still_resolved');
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it('retires a cancelled authorization draft and allows reauthorization with a new identity', async () => {
    const draft = await prepare();
    mocks.rpc.mockResolvedValueOnce({ data: accepted(draft.envelope.operationId), error: null });
    await submitOwnerRefundAction({ account, startupState: 'ONLINE_READY', session, draft });
    expect(
      await reconcileOwnerRefundAuthorizationDraft({
        account,
        saleId,
        preview: authPreview('cancelled', draft.envelope.operationId) as never,
      }),
    ).toBeNull();
    const next = await prepare();
    expect(next.envelope.operationId).not.toBe(draft.envelope.operationId);
    expect(next.envelope.payload).toEqual(draft.envelope.payload);
  });

  it('retires an uncertain draft when canonical history confirms cancellation', async () => {
    mocks.rpc.mockRejectedValueOnce(new Error('response lost'));
    const draft = await prepare();
    await submitOwnerRefundAction({ account, startupState: 'ONLINE_READY', session, draft });
    expect(
      await reconcileOwnerRefundAuthorizationDraft({
        account,
        saleId,
        preview: authPreview('cancelled', draft.envelope.operationId) as never,
      }),
    ).toBeNull();
    const next = await prepare();
    expect(next.envelope.operationId).not.toBe(draft.envelope.operationId);
    expect(next.envelope.payload).toEqual(draft.envelope.payload);
  });

  it('retires an uncertain draft when canonical history confirms completion', async () => {
    mocks.rpc.mockRejectedValueOnce(new Error('response lost'));
    const draft = await prepare();
    await submitOwnerRefundAction({ account, startupState: 'ONLINE_READY', session, draft });
    expect(
      await reconcileOwnerRefundAuthorizationDraft({
        account,
        saleId,
        preview: authPreview('completed', draft.envelope.operationId) as never,
      }),
    ).toBeNull();
    expect(
      await readOwnerRefundAction({ account, action: 'sale.refund.authorize', targetId: saleId }),
    ).toBeNull();
  });

  it('retires a completed authorization draft conclusively resolved by server history', async () => {
    const draft = await prepare();
    mocks.rpc.mockResolvedValueOnce({ data: accepted(draft.envelope.operationId), error: null });
    await submitOwnerRefundAction({ account, startupState: 'ONLINE_READY', session, draft });
    expect(
      await reconcileOwnerRefundAuthorizationDraft({
        account,
        saleId,
        preview: authPreview('completed', draft.envelope.operationId) as never,
      }),
    ).toBeNull();
    expect(
      await readOwnerRefundAction({ account, action: 'sale.refund.authorize', targetId: saleId }),
    ).toBeNull();
  });
});
