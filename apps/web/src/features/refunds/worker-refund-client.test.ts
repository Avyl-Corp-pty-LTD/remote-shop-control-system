import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  prepareWorkerRefundAction,
  submitWorkerRefundAction,
  prepareWorkerRefundAuthorization,
  submitWorkerRefundAuthorization,
} from './worker-refund-client';

const shopId = '10000000-0000-4000-8000-000000000001';
const actorId = '20000000-0000-4000-8000-000000000001';
const membershipId = '30000000-0000-4000-8000-000000000001';
const deviceId = '40000000-0000-4000-8000-000000000001';
const sessionId = '50000000-0000-4000-8000-000000000001';
const authorizationId = '60000000-0000-4000-8000-000000000001';
const attemptId = '70000000-0000-4000-8000-000000000001';

const mocks = vi.hoisted(() => ({
  rows: new Map<string, unknown>(),
  put: vi.fn(),
  get: vi.fn(),
  reserveSequence: vi.fn(),
  rpc: vi.fn(),
  maybeSingle: vi.fn(),
}));

vi.mock('../../data/local/database', () => ({
  localDatabase: {
    syncMetadata: {
      put: (...args: unknown[]) => mocks.put(...args),
      get: (...args: unknown[]) => mocks.get(...args),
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
      from: () => {
        const query = {
          select: () => query,
          eq: () => query,
          maybeSingle: (...args: unknown[]) => mocks.maybeSingle(...args),
        };
        return query;
      },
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
  verifiedAt: '2026-11-03T08:00:00.000Z',
  authGeneration: 3,
};
const session = { id: sessionId, state: 'active', stale: false };
const capabilities = { canCreateOfflineOperation: true } as never;

function accepted(operationId: string, code: string, entityId?: string) {
  return {
    kind: 'result',
    operationId,
    state: 'accepted',
    code,
    metadata: entityId ? { entity_refs: [{ type: 'refund_attempt', id: entityId }] } : {},
    payloadHash: 'a'.repeat(64),
    receivedAt: new Date().toISOString(),
    processedAt: new Date().toISOString(),
    replayed: false,
  };
}

describe('Worker refund operation client', () => {
  beforeEach(() => {
    mocks.rows.clear();
    mocks.put
      .mockReset()
      .mockImplementation(async (row: { id: string; value: unknown }) =>
        mocks.rows.set(row.id, row.value),
      );
    mocks.get
      .mockReset()
      .mockImplementation(async (id: string) =>
        mocks.rows.has(id) ? { value: mocks.rows.get(id) } : undefined,
      );
    mocks.reserveSequence.mockReset().mockResolvedValue(17);
    mocks.rpc.mockReset();
    mocks.maybeSingle.mockReset().mockResolvedValue({ data: null, error: null });
  });

  it('freezes the exact attempt command and uses only the canonical start RPC', async () => {
    const draft = await prepareWorkerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      authorizationId,
      method: 'cash',
      amountCents: '1250',
    });
    mocks.rpc.mockResolvedValue({
      data: accepted(draft.envelope.operationId, 'refund_attempt_started', attemptId),
      error: null,
    });
    const result = await submitWorkerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      draft,
    });

    expect(draft.envelope).toMatchObject({
      operationType: 'sale.refund.attempt_start',
      shopId,
      actorId,
      actorMembershipId: membershipId,
      deviceId,
      localSequence: 17,
      shopSessionId: sessionId,
      payload: { authorizationId, method: 'cash', expectedAmountCents: '1250' },
    });
    expect(mocks.rpc).toHaveBeenCalledWith('sale_refund_attempt_start', {
      p_envelope: draft.envelope,
    });
    expect(result).toMatchObject({
      kind: 'accepted',
      code: 'refund_attempt_started',
      attemptId,
      recovered: false,
    });
  });

  it('recovers an accepted attempt start after a lost response without issuing a second command', async () => {
    const draft = await prepareWorkerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      authorizationId,
      method: 'card',
      amountCents: '2500',
    });
    mocks.rpc.mockRejectedValue(new Error('network timeout'));
    mocks.maybeSingle.mockResolvedValue({
      data: {
        state: 'accepted',
        result_code: 'refund_attempt_started',
        actor_user_id: actorId,
        operation_type: draft.command,
        payload_version: 1,
      },
      error: null,
    });
    const result = await submitWorkerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      draft,
    });

    expect(result).toMatchObject({ kind: 'accepted', recovered: true, attemptId: null });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(
      mocks.rows.get(`worker_refund_action:${shopId}:${actorId}:${authorizationId}:card`),
    ).toMatchObject({ state: 'accepted' });
  });

  it('binds a report to the existing attempt and exact accepted outcome', async () => {
    const draft = await prepareWorkerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      authorizationId,
      method: 'cash',
      amountCents: '1250',
      attemptId,
      outcome: 'uncertain',
    });
    mocks.rpc.mockResolvedValue({
      data: accepted(draft.envelope.operationId, 'refund_attempt_reported'),
      error: null,
    });
    await submitWorkerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      draft,
    });

    expect(mocks.rpc).toHaveBeenCalledWith('sale_refund_attempt_report', {
      p_envelope: expect.objectContaining({ payload: { attemptId, outcome: 'uncertain' } }),
    });
  });

  it('carries an optional trimmed payout reference on the outcome report only', async () => {
    const draft = await prepareWorkerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      authorizationId,
      method: 'cash',
      amountCents: '1250',
      attemptId,
      outcome: 'executed',
      externalReference: '  EFT-2026-0042  ',
    });
    expect(draft.envelope.payload).toEqual({
      attemptId,
      outcome: 'executed',
      externalReference: 'EFT-2026-0042',
    });
    mocks.rpc.mockResolvedValue({
      data: accepted(draft.envelope.operationId, 'refund_attempt_reported'),
      error: null,
    });
    await submitWorkerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      draft,
    });
    expect(mocks.rpc).toHaveBeenCalledWith('sale_refund_attempt_report', {
      p_envelope: expect.objectContaining({
        payload: { attemptId, outcome: 'executed', externalReference: 'EFT-2026-0042' },
      }),
    });
  });

  it('omits a blank reference and refuses an over-long one or one on a start', async () => {
    await expect(
      prepareWorkerRefundAction({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session,
        authorizationId,
        method: 'cash',
        amountCents: '1250',
        attemptId,
        outcome: 'not_executed',
        externalReference: 'x'.repeat(121),
      }),
    ).rejects.toThrow('refund_reference_invalid');
    await expect(
      prepareWorkerRefundAction({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session,
        authorizationId,
        method: 'cash',
        amountCents: '1250',
        externalReference: 'REF-1',
      }),
    ).rejects.toThrow('refund_attempt_start_invalid');
    const draft = await prepareWorkerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      authorizationId,
      method: 'cash',
      amountCents: '1250',
      attemptId,
      outcome: 'not_executed',
      externalReference: '   ',
    });
    expect(draft.envelope.payload).toEqual({ attemptId, outcome: 'not_executed' });
  });

  it('does not replace an unresolved report with a changed outcome payload', async () => {
    const draft = await prepareWorkerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      authorizationId,
      method: 'cash',
      amountCents: '1250',
      attemptId,
      outcome: 'uncertain',
    });
    await expect(
      prepareWorkerRefundAction({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session,
        authorizationId,
        method: 'cash',
        amountCents: '1250',
        attemptId,
        outcome: 'executed',
      }),
    ).rejects.toThrow('refund_recovery_exists');
    expect(mocks.reserveSequence).toHaveBeenCalledTimes(1);
    expect(draft.envelope.payload).toEqual({ attemptId, outcome: 'uncertain' });
  });

  it('submits a stable Worker authorization through the canonical policy-enforced RPC', async () => {
    const saleId = '80000000-0000-4000-8000-000000000001';
    const payload = {
      saleId,
      expectedRevision: 3,
      lines: [
        {
          sourceType: 'sale_line',
          sourceLineId: '90000000-0000-4000-8000-000000000001',
          reverseQuantityThousandths: '1000',
          returnDisposition: 'not_returned',
        },
      ],
      tenderInstruction: {
        cashReversalCents: '1250',
        cardReversalCents: '0',
        creditReversalCents: '0',
      },
      reimbursementInstruction: { cashCents: '0', cardCents: '0' },
      stockEffectAck: 'none',
      reasonCode: 'customer_return',
    };
    const draft = await prepareWorkerRefundAuthorization({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      saleId,
      payload,
    });
    mocks.rpc.mockResolvedValue({
      data: accepted(draft.envelope.operationId, 'refund_authorized'),
      error: null,
    });
    const result = await submitWorkerRefundAuthorization({
      account,
      startupState: 'ONLINE_READY',
      draft,
    });
    expect(draft.envelope).toMatchObject({
      operationType: 'sale.refund.authorize',
      shopId,
      actorId,
      actorMembershipId: membershipId,
      deviceId,
      localSequence: 17,
      shopSessionId: sessionId,
      payload,
    });
    expect(mocks.rpc).toHaveBeenCalledWith('sale_refund_authorize', { p_envelope: draft.envelope });
    expect(result).toMatchObject({ kind: 'accepted', code: 'refund_authorized', recovered: false });
    expect(
      mocks.rows.get(`worker_refund_authorization:${shopId}:${actorId}:${saleId}`),
    ).toMatchObject({ state: 'accepted' });
  });

  it('resubmits the same approved exception with a fresh operation identity', async () => {
    const saleId = '80000000-0000-4000-8000-000000000003';
    const payload = {
      saleId,
      expectedRevision: 0,
      lines: [
        {
          sourceType: 'sale_line',
          sourceLineId: '90000000-0000-4000-8000-000000000003',
          reverseQuantityThousandths: '1000',
          returnDisposition: 'not_returned',
        },
      ],
      tenderInstruction: {
        cashReversalCents: '500',
        cardReversalCents: '0',
        creditReversalCents: '0',
      },
      reimbursementInstruction: { cashCents: '0', cardCents: '0' },
      stockEffectAck: 'none',
      reasonCode: 'outside_policy',
    };
    const firstDraft = await prepareWorkerRefundAuthorization({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      saleId,
      payload,
    });
    mocks.rpc.mockResolvedValueOnce({
      data: accepted(firstDraft.envelope.operationId, 'refund_approval_pending'),
      error: null,
    });
    const pending = await submitWorkerRefundAuthorization({
      account,
      startupState: 'ONLINE_READY',
      draft: firstDraft,
    });
    expect(pending).toMatchObject({ kind: 'accepted', code: 'refund_approval_pending' });
    expect(
      mocks.rows.get(`worker_refund_authorization:${shopId}:${actorId}:${saleId}`),
    ).toMatchObject({ state: 'awaiting_approval' });

    const approvedDraft = await prepareWorkerRefundAuthorization({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      saleId,
      payload,
    });
    expect(approvedDraft.envelope.operationId).not.toBe(firstDraft.envelope.operationId);
    mocks.rpc.mockResolvedValueOnce({
      data: accepted(approvedDraft.envelope.operationId, 'refund_authorized'),
      error: null,
    });
    const authorized = await submitWorkerRefundAuthorization({
      account,
      startupState: 'ONLINE_READY',
      draft: approvedDraft,
    });
    expect(authorized).toMatchObject({ kind: 'accepted', code: 'refund_authorized' });
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.reserveSequence).toHaveBeenCalledTimes(2);
  });

  it('reuses the same authorization identity after an uncertain network result', async () => {
    const saleId = '80000000-0000-4000-8000-000000000002';
    const payload = {
      saleId,
      expectedRevision: 0,
      lines: [
        {
          sourceType: 'sale_line',
          sourceLineId: '90000000-0000-4000-8000-000000000002',
          reverseQuantityThousandths: '1000',
          returnDisposition: 'not_returned',
        },
      ],
      tenderInstruction: {
        cashReversalCents: '500',
        cardReversalCents: '0',
        creditReversalCents: '0',
      },
      reimbursementInstruction: { cashCents: '0', cardCents: '0' },
      stockEffectAck: 'none',
      reasonCode: 'customer_return',
    };
    const draft = await prepareWorkerRefundAuthorization({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      saleId,
      payload,
    });
    mocks.rpc.mockRejectedValueOnce(new Error('network timeout')).mockResolvedValueOnce({
      data: accepted(draft.envelope.operationId, 'refund_authorized'),
      error: null,
    });
    const first = await submitWorkerRefundAuthorization({
      account,
      startupState: 'ONLINE_READY',
      draft,
    });
    const retry = await prepareWorkerRefundAuthorization({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      saleId,
      payload,
    });
    const second = await submitWorkerRefundAuthorization({
      account,
      startupState: 'ONLINE_READY',
      draft: retry,
    });
    expect(first.kind).toBe('uncertain');
    expect(retry.envelope.operationId).toBe(draft.envelope.operationId);
    expect(second).toMatchObject({ kind: 'accepted', code: 'refund_authorized' });
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.reserveSequence).toHaveBeenCalledTimes(1);
  });

  it('finalizes an executed cash refund through the canonical finalizer without creating a payout attempt', async () => {
    const draft = await prepareWorkerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      authorizationId,
      method: 'cash',
      amountCents: '0',
      taskAction: 'finalize',
    });
    mocks.rpc.mockResolvedValue({
      data: accepted(draft.envelope.operationId, 'refund_completed'),
      error: null,
    });
    const result = await submitWorkerRefundAction({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session,
      draft,
    });

    expect(draft.envelope).toMatchObject({
      operationType: 'sale.refund.finalize',
      shopId,
      actorId,
      actorMembershipId: membershipId,
      payload: { authorizationId },
    });
    expect(mocks.rpc).toHaveBeenCalledWith('sale_refund_finalize', { p_envelope: draft.envelope });
    expect(result).toMatchObject({ kind: 'accepted', code: 'refund_completed' });
    expect(mocks.reserveSequence).toHaveBeenCalledTimes(1);
  });
});
