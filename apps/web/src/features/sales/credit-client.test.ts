import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startupCapabilities } from '@avyl/sync';
import { createCreditSaleSubmission } from './credit-domain';
import {
  CreditRecoveryClaimConflictError,
  prepareWorkerCreditSale,
  processPendingCreditFences,
  readPendingCreditSale,
  readWorkerCreditPosition,
  readWorkerCreditSaleStatus,
  resolveWorkerCreditSale,
  searchWorkerCreditCustomers,
  recordWorkerCreditSale,
} from './credit-client';

const mocks = vi.hoisted(() => ({
  clientState: null as unknown,
  authContext: vi.fn(),
  reserveSequence: vi.fn(),
  createTransport: vi.fn(),
  submit: vi.fn(),
  resolveRpc: vi.fn(),
  readClaim: vi.fn(),
  transitionClaim: vi.fn(),
  acquireClaim: vi.fn(),
  claims: new Map<string, { kind: 'reservation_request' | 'operation'; id: string }>(),
  pendingFences: new Map<string, { shopId: string; actorId: string; operationId: string }>(),
  activeReservations: new Set<string>(),
  reserveRpc: vi.fn(),
}));

vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => mocks.clientState,
}));

vi.mock('../../data/local/database', () => ({
  localDatabase: { authContexts: { get: (...args: unknown[]) => mocks.authContext(...args) } },
}));

vi.mock('../../data/local/credit-recovery-claim', () => {
  const key = (shopId: string, actorId: string) => `${shopId}:${actorId}`;
  const same = (left: { kind: string; id: string } | null, right: { kind: string; id: string }) =>
    left?.kind === right.kind && left.id === right.id;
  return {
    readCreditRecoveryClaim: (...args: unknown[]) => mocks.readClaim(...args),
    acquireCreditRecoveryClaim: (...args: unknown[]) => mocks.acquireClaim(...args),
    transitionCreditRecoveryClaim: (
      shopId: string,
      actorId: string,
      expected: { kind: string; id: string },
      next: { kind: 'reservation_request' | 'operation'; id: string },
    ) => mocks.transitionClaim(shopId, actorId, expected, next),
    clearCreditRecoveryClaim: async (
      shopId: string,
      actorId: string,
      expected: { kind: string; id: string },
    ) => {
      const scope = key(shopId, actorId);
      const current = mocks.claims.get(scope) ?? null;
      if (!same(current, expected)) return { changed: false, current };
      mocks.claims.delete(scope);
      return { changed: true, current: null };
    },
  };
});

vi.mock('../../data/local/pending-credit-fence', () => ({
  enqueuePendingCreditFence: async (shopId: string, actorId: string, operationId: string) => {
    const key = `${shopId}:${actorId}:${operationId}`;
    const row = { shopId, actorId, operationId };
    mocks.pendingFences.set(key, row);
    return row;
  },
  listPendingCreditFences: async (shopId: string, actorId: string) =>
    [...mocks.pendingFences.values()].filter(
      (row) => row.shopId === shopId && row.actorId === actorId,
    ),
  deletePendingCreditFence: async (shopId: string, actorId: string, operationId: string) =>
    mocks.pendingFences.delete(`${shopId}:${actorId}:${operationId}`),
}));

vi.mock('../../data/local/outbox-repository', () => ({
  reserveOnlineOperationSequence: (...args: unknown[]) => mocks.reserveSequence(...args),
}));

vi.mock('../../data/remote/operation-transport', () => ({
  createSupabaseOnlineCreditSaleTransport: (...args: unknown[]) => mocks.createTransport(...args),
}));

const shopId = '10000000-0000-4000-8000-000000000001';
const actorId = '20000000-0000-4000-8000-000000000001';
const sessionId = '30000000-0000-4000-8000-000000000001';
const membershipId = '40000000-0000-4000-8000-000000000001';
const deviceId = '50000000-0000-4000-8000-000000000001';
const customerId = '60000000-0000-4000-8000-000000000001';
const productId = '70000000-0000-4000-8000-000000000001';
const priceId = '80000000-0000-4000-8000-000000000001';
const serverOperationId = '90000000-0000-4000-8000-000000000101';
const alternateOperationId = '90000000-0000-4000-8000-000000000102';
const operationPointer = (id: string) => ({ kind: 'operation' as const, id });
const requestPointer = (id: string) => ({ kind: 'reservation_request' as const, id });
const samePointer = (
  left: { kind: string; id: string } | null,
  right: { kind: string; id: string },
) => left?.kind === right.kind && left.id === right.id;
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
const capabilities = startupCapabilities('ONLINE_READY', 'worker');
const activeSession = { id: sessionId, state: 'active', stale: false };
const line = {
  productId,
  name: 'Cooking oil',
  unitCode: 'each' as const,
  unitMaxDecimals: 0,
  priceId,
  unitPriceCents: '1200',
  quantityThousandths: '1000',
};

function accepted(operationId: string) {
  return {
    kind: 'outcome',
    outcome: {
      kind: 'result',
      operationId,
      state: 'accepted',
      code: 'sale_recorded',
      metadata: {},
      payloadHash: 'a'.repeat(64),
      receivedAt: '2026-10-11T08:00:00.000Z',
      processedAt: '2026-10-11T08:00:01.000Z',
      replayed: false,
    },
  };
}

describe('Worker credit client', () => {
  beforeEach(() => {
    mocks.claims.clear();
    mocks.pendingFences.clear();
    mocks.activeReservations.clear();
    mocks.readClaim
      .mockReset()
      .mockImplementation(
        async (shopId: string, actorId: string) => mocks.claims.get(`${shopId}:${actorId}`) ?? null,
      );
    mocks.acquireClaim
      .mockReset()
      .mockImplementation(
        async (
          shopId: string,
          actorId: string,
          candidate: { kind: 'reservation_request' | 'operation'; id: string },
        ) => {
          const scope = `${shopId}:${actorId}`;
          const current = mocks.claims.get(scope);
          if (current)
            return samePointer(current, candidate)
              ? { kind: 'acquired' as const, pointer: current }
              : { kind: 'conflict' as const, pointer: current };
          mocks.claims.set(scope, candidate);
          return { kind: 'acquired' as const, pointer: candidate };
        },
      );
    mocks.transitionClaim
      .mockReset()
      .mockImplementation(
        async (
          shop: string,
          actor: string,
          expected: { kind: string; id: string },
          next: { kind: 'reservation_request' | 'operation'; id: string },
        ) => {
          const scope = `${shop}:${actor}`;
          const current = mocks.claims.get(scope) ?? null;
          if (samePointer(current, next)) return { changed: true, current, alreadyCurrent: true };
          if (!samePointer(current, expected))
            return { changed: false, current, alreadyCurrent: false };
          mocks.claims.set(scope, next);
          return { changed: true, current: next, alreadyCurrent: false };
        },
      );
    mocks.resolveRpc.mockReset().mockImplementation(async (args: { p_operation_id: string }) => {
      mocks.activeReservations.delete(args.p_operation_id);
      return {
        data: {
          kind: 'result',
          operationId: args.p_operation_id,
          state: 'rejected',
          code: 'client_abandoned',
          metadata: {},
          payloadHash: 'a'.repeat(64),
          receivedAt: '2026-10-11T08:00:00.000Z',
          processedAt: '2026-10-11T08:00:01.000Z',
          replayed: false,
        },
        error: null,
      };
    });
    mocks.reserveRpc.mockReset().mockImplementation(async () => {
      mocks.activeReservations.add(serverOperationId);
      return {
        data: {
          kind: 'reserved',
          operationId: serverOperationId,
          replayed: false,
        },
        error: null,
      };
    });
    mocks.authContext.mockReset().mockResolvedValue({
      id: 'current',
      schemaVersion: 1,
      userId: actorId,
      status: 'authenticated',
      generation: account.authGeneration,
      operationalState: 'ready',
    });
    mocks.reserveSequence.mockReset().mockResolvedValue(9);
    mocks.submit.mockReset();
    mocks.createTransport.mockReset().mockReturnValue({
      resolveAuthorization: async () => ({ actorId, accessToken: 'test-token' }),
      submit: (...args: unknown[]) => mocks.submit(...args),
    });
    mocks.clientState = {
      kind: 'ready',
      client: {
        auth: { getSession: async () => ({ data: { session: null }, error: null }) },
        rpc: (name: string, ...args: unknown[]) =>
          name === 'reserve_credit_sale_operation'
            ? mocks.reserveRpc(...args)
            : name === 'resolve_credit_sale'
              ? mocks.resolveRpc(...args)
              : Promise.resolve({ data: null, error: { message: 'unexpected RPC' } }),
      },
    };
  });

  afterEach(() => mocks.claims.clear());

  it('searches only bounded, shop-scoped Worker-safe customer fields', async () => {
    const rows = [
      {
        customer_id: customerId,
        name: 'Amina',
        surname: 'Dube',
        phone_e164: '+27111222333',
      },
      {
        customer_id: customerId,
        name: 'Amina',
        surname: 'Dube',
        phone_e164: '+27111222333',
      },
    ];
    const rpc = vi.fn(async () => ({ data: rows, error: null }));
    const client = { rpc };
    mocks.clientState = { kind: 'ready', client };

    await expect(searchWorkerCreditCustomers(shopId, 'Amina')).resolves.toEqual([
      { customerId, name: 'Amina', surname: 'Dube', phone: '+27111222333' },
    ]);
    expect(rpc).toHaveBeenCalledWith('search_worker_credit_customers', {
      p_shop_id: shopId,
      p_search: 'Amina',
    });
  });

  it('uses the server credit position without computing eligibility locally', async () => {
    const result = {
      ok: true,
      shopId,
      customerId,
      policyConfigured: true,
      effectiveLimitCents: '20000',
      outstandingCents: '5000',
      availableHeadroomCents: '15000',
      overdueOutstandingCents: '0',
      hasUnpaidOverdue: false,
      openObligationCount: 1,
      oldestOpenDueOn: null,
      banActive: false,
      banStartedOn: null,
      banUntilExclusive: null,
      asOfDate: '2026-10-11',
      eligible: true,
      eligibilityReason: 'eligible',
    };
    const rpc = vi.fn(async () => ({ data: result, error: null }));
    mocks.clientState = { kind: 'ready', client: { rpc } };

    await expect(readWorkerCreditPosition(shopId, customerId)).resolves.toEqual(result);
    expect(rpc).toHaveBeenCalledWith('get_customer_credit_position', {
      p_shop_id: shopId,
      p_customer_id: customerId,
    });
  });

  it('requires ONLINE_READY, reserves the operation before its device sequence, and creates no outbox item', async () => {
    const sale = createCreditSaleSubmission([line], customerId, 1200n);
    await expect(
      prepareWorkerCreditSale({
        account,
        startupState: 'OFFLINE_READY',
        capabilities: startupCapabilities('OFFLINE_READY', 'worker'),
        session: activeSession,
        submission: sale,
      }),
    ).rejects.toThrow('Credit could not be checked.');
    expect(mocks.reserveSequence).not.toHaveBeenCalled();

    const prepared = await prepareWorkerCreditSale({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session: activeSession,
      submission: sale,
    });
    expect(mocks.reserveSequence).toHaveBeenCalledTimes(1);
    expect(mocks.reserveRpc).toHaveBeenCalledWith({
      p_shop_id: shopId,
      p_reservation_request_id: sale.reservationRequestId,
      p_operation_type: 'sale.create',
      p_payload_version: 3,
    });
    expect(mocks.reserveRpc.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.reserveSequence.mock.invocationCallOrder[0]!,
    );
    expect(prepared.envelope.localSequence).toBe(9);
    expect(prepared.operationId).toBe(serverOperationId);
    expect(prepared.operationId).not.toBe(sale.reservationRequestId);
    expect(prepared.envelope.payloadVersion).toBe(3);
    expect(prepared.envelope.payload).toEqual(sale.payload);
    expect(prepared.envelope.shopSessionId).toBe(sessionId);
  });

  it('rejects a losing same-actor prepare before the server reservation or sequence allocation', async () => {
    const active = requestPointer('90000000-0000-4000-8000-000000000112');
    mocks.claims.set(`${shopId}:${actorId}`, active);
    const sale = createCreditSaleSubmission([line], customerId, 1200n);

    await expect(
      prepareWorkerCreditSale({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session: activeSession,
        submission: sale,
      }),
    ).rejects.toBeInstanceOf(CreditRecoveryClaimConflictError);
    expect(mocks.reserveRpc).not.toHaveBeenCalled();
    expect(mocks.reserveSequence).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(active);
  });

  it('converges in prepare when a transition conflict now has the same operation as primary', async () => {
    const sale = createCreditSaleSubmission([line], customerId, 1200n);
    const operation = operationPointer(serverOperationId);
    const staleTransitionView = operationPointer(alternateOperationId);
    mocks.transitionClaim.mockImplementationOnce(async () => {
      mocks.claims.set(`${shopId}:${actorId}`, operation);
      return { changed: false, current: staleTransitionView };
    });

    await expect(
      prepareWorkerCreditSale({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session: activeSession,
        submission: sale,
      }),
    ).rejects.toMatchObject({
      name: 'CreditPreparationResolutionError',
      result: { kind: 'credit_status_unknown' },
    });
    expect(mocks.resolveRpc).not.toHaveBeenCalled();
    expect(mocks.reserveSequence).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operation);
    expect(mocks.activeReservations).toContain(serverOperationId);
    expect(mocks.pendingFences.has(`${shopId}:${actorId}:${serverOperationId}`)).toBe(false);
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('allows exactly one of two same-actor concurrent prepares to reserve and allocate sequence', async () => {
    const makeSubmission = () => createCreditSaleSubmission([line], customerId, 1200n);
    const results = await Promise.allSettled(
      [makeSubmission(), makeSubmission()].map((submission) =>
        prepareWorkerCreditSale({
          account,
          startupState: 'ONLINE_READY',
          capabilities,
          session: activeSession,
          submission,
        }),
      ),
    );

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    expect(mocks.reserveRpc).toHaveBeenCalledTimes(1);
    expect(mocks.reserveSequence).toHaveBeenCalledTimes(1);
    expect(mocks.claims.size).toBe(1);
    expect([...mocks.claims.values()][0]?.kind).toBe('operation');
  });

  it('submits the immutable credit envelope directly and persists only an opaque status pointer', async () => {
    const sale = createCreditSaleSubmission([line], customerId, 1200n, {
      createId: (() => {
        let id = 0;
        return () => `90000000-0000-4000-8000-${String(++id).padStart(12, '0')}`;
      })(),
      createdAt: () => '2026-10-11T08:00:00.000Z',
    });
    const prepared = await prepareWorkerCreditSale({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session: activeSession,
      submission: sale,
    });
    mocks.submit.mockImplementation(async (envelope: unknown) => {
      expect(envelope).toEqual(prepared.envelope);
      expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(
        operationPointer(prepared.operationId),
      );
      return accepted(prepared.operationId);
    });

    await expect(
      recordWorkerCreditSale({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session: activeSession,
        submission: prepared,
      }),
    ).resolves.toEqual({ kind: 'accepted' });
    expect(mocks.submit).toHaveBeenCalledTimes(1);
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toBeUndefined();
    expect(JSON.stringify([...mocks.claims.values()])).not.toContain(customerId);
    expect(JSON.stringify([...mocks.claims.values()])).not.toContain('1200');
  });

  it('keeps the owned reservation pointer when actor gating blocks the send', async () => {
    const sale = createCreditSaleSubmission([line], customerId, 1200n);
    const prepared = await prepareWorkerCreditSale({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session: activeSession,
      submission: sale,
    });
    mocks.submit.mockResolvedValue({ kind: 'blocked_actor' });

    await expect(
      recordWorkerCreditSale({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session: activeSession,
        submission: prepared,
      }),
    ).resolves.toMatchObject({ kind: 'not_saved', retrySameSale: false });
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(
      operationPointer(prepared.operationId),
    );
    expect(mocks.submit).toHaveBeenCalledTimes(1);
  });

  it('retries the same prepared operation without allocating another local sequence', async () => {
    const sale = createCreditSaleSubmission([line], customerId, 1200n);
    const prepared = await prepareWorkerCreditSale({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session: activeSession,
      submission: sale,
    });
    mocks.submit.mockResolvedValue({
      kind: 'failure',
      failureClass: 'network',
      retryable: true,
      messageCode: 'http_network',
    });
    const submission = {
      account,
      startupState: 'ONLINE_READY' as const,
      capabilities,
      session: activeSession,
      submission: prepared,
    };

    await expect(recordWorkerCreditSale(submission)).resolves.toMatchObject({
      kind: 'credit_status_unknown',
    });
    await expect(recordWorkerCreditSale(submission)).resolves.toMatchObject({
      kind: 'credit_status_unknown',
    });
    expect(mocks.reserveSequence).toHaveBeenCalledTimes(1);
    expect(mocks.submit).toHaveBeenCalledTimes(2);
    expect(mocks.submit.mock.calls[0]?.[0]).toEqual(prepared.envelope);
    expect(mocks.submit.mock.calls[1]?.[0]).toEqual(prepared.envelope);
  });

  it.each(['', '12.50', '-100', '1e3', 'abc', ' 100 '])(
    'rejects malformed server money text %j before a position reaches rendering',
    async (amount) => {
      const rpc = vi.fn(async () => ({
        data: {
          ok: true,
          shopId,
          customerId,
          policyConfigured: true,
          effectiveLimitCents: '20000',
          outstandingCents: amount,
          availableHeadroomCents: amount,
          overdueOutstandingCents: '0',
          hasUnpaidOverdue: false,
          openObligationCount: 0,
          oldestOpenDueOn: null,
          banActive: false,
          banStartedOn: null,
          banUntilExclusive: null,
          asOfDate: '2026-10-11',
          eligible: true,
          eligibilityReason: 'eligible',
        },
        error: null,
      }));
      mocks.clientState = { kind: 'ready', client: { rpc } };

      await expect(readWorkerCreditPosition(shopId, customerId)).rejects.toThrow(
        'Credit could not be checked.',
      );
    },
  );

  it('releases the active pointer for a terminal Owner-review result', async () => {
    const sale = createCreditSaleSubmission([line], customerId, 1200n);
    const prepared = await prepareWorkerCreditSale({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session: activeSession,
      submission: sale,
    });
    mocks.submit.mockResolvedValue({
      kind: 'outcome',
      outcome: {
        kind: 'result',
        operationId: prepared.operationId,
        state: 'needs_attention',
        code: 'inventory_invariant_failed',
        metadata: {},
        payloadHash: 'a'.repeat(64),
        receivedAt: '2026-10-11T08:00:00.000Z',
        processedAt: '2026-10-11T08:00:01.000Z',
        replayed: false,
      },
    });

    await expect(
      recordWorkerCreditSale({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session: activeSession,
        submission: prepared,
      }),
    ).resolves.toMatchObject({ kind: 'needs_owner_review' });
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toBeUndefined();
  });

  it('releases a reloaded pointer after canonical terminal Owner review', async () => {
    const operationId = '90000000-0000-4000-8000-000000000097';
    mocks.claims.set(`${shopId}:${actorId}`, operationPointer(operationId));
    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn(async () => ({
        data: {
          state: 'needs_attention',
          result_code: 'inventory_invariant_failed',
          actor_user_id: actorId,
          operation_type: 'sale.create',
          payload_version: 3,
        },
        error: null,
      })),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    mocks.clientState = {
      kind: 'ready',
      client: { from: vi.fn(() => query) },
    };

    await expect(
      readWorkerCreditSaleStatus(account, operationPointer(operationId)),
    ).resolves.toMatchObject({
      kind: 'needs_owner_review',
    });
    expect(query.maybeSingle).toHaveBeenCalledTimes(1);
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toBeUndefined();
  });

  it('does not replay a reservation token when its durable claim is already absent', async () => {
    const pointer = requestPointer('90000000-0000-4000-8000-000000000120');
    await expect(readWorkerCreditSaleStatus(account, pointer)).resolves.toEqual({
      kind: 'credit_recovery_unavailable',
      message:
        'This credit sale can no longer be recovered from this screen. Return to the active credit sale or ask the Owner to check it.',
    });
    expect(mocks.reserveRpc).not.toHaveBeenCalled();
    expect(mocks.resolveRpc).not.toHaveBeenCalled();
  });

  it('does not import a legacy bare operation pointer into a primary claim', async () => {
    const key = `avyl-credit-sale-status:${shopId}:${actorId}`;
    localStorage.setItem(key, JSON.stringify(operationPointer(serverOperationId)));

    await expect(readPendingCreditSale(shopId, actorId)).resolves.toBeNull();

    expect(mocks.acquireClaim).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toBeUndefined();
    localStorage.removeItem(key);
  });

  it('converges from the request token to the already-owned matching operation claim', async () => {
    const requestId = '90000000-0000-4000-8000-000000000127';
    mocks.claims.set(`${shopId}:${actorId}`, operationPointer(serverOperationId));
    const queryForMatch = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn(async () => ({
        data: {
          actor_user_id: actorId,
          operation_type: 'sale.create',
          payload_version: 3,
          reservation_request_id: requestId,
        },
        error: null,
      })),
    };
    const queryForStatus = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn(async () => ({
        data: {
          state: 'accepted',
          result_code: 'sale_recorded',
          actor_user_id: actorId,
          operation_type: 'sale.create',
          payload_version: 3,
          reservation_request_id: requestId,
        },
        error: null,
      })),
    };
    for (const query of [queryForMatch, queryForStatus]) {
      query.select.mockReturnValue(query);
      query.eq.mockReturnValue(query);
    }
    mocks.clientState = {
      kind: 'ready',
      client: {
        from: vi
          .fn()
          .mockReturnValueOnce(queryForMatch)
          .mockReturnValueOnce(queryForStatus)
          .mockReturnValueOnce(queryForMatch),
      },
    };

    await expect(readWorkerCreditSaleStatus(account, requestPointer(requestId))).resolves.toEqual({
      kind: 'accepted',
    });
    expect(mocks.reserveRpc).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toBeUndefined();
  });

  it('returns recovery unavailable without adopting an operation when its durable claim is absent', async () => {
    await expect(
      resolveWorkerCreditSale(account, operationPointer(serverOperationId)),
    ).resolves.toMatchObject({ kind: 'credit_recovery_unavailable' });
    expect(mocks.acquireClaim).not.toHaveBeenCalled();
    expect(mocks.resolveRpc).not.toHaveBeenCalled();
    expect(mocks.reserveRpc).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toBeUndefined();
    expect(mocks.pendingFences.has(`${shopId}:${actorId}:${serverOperationId}`)).toBe(false);
    expect(mocks.reserveSequence).not.toHaveBeenCalled();
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('does not adopt an operation pointer when a different primary claim exists', async () => {
    const winner = operationPointer(alternateOperationId);
    mocks.claims.set(`${shopId}:${actorId}`, winner);

    await expect(
      resolveWorkerCreditSale(account, operationPointer(serverOperationId)),
    ).resolves.toMatchObject({ kind: 'credit_recovery_unavailable' });

    expect(mocks.acquireClaim).not.toHaveBeenCalled();
    expect(mocks.resolveRpc).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(winner);
    expect(mocks.pendingFences.has(`${shopId}:${actorId}:${serverOperationId}`)).toBe(false);
  });

  it('converges an operation pointer only when its exact operation is already primary', async () => {
    const operation = operationPointer(serverOperationId);
    mocks.claims.set(`${shopId}:${actorId}`, operation);

    await expect(resolveWorkerCreditSale(account, operation)).resolves.toMatchObject({
      kind: 'credit_status_unknown',
    });

    expect(mocks.acquireClaim).not.toHaveBeenCalled();
    expect(mocks.resolveRpc).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operation);
    expect(mocks.pendingFences.has(`${shopId}:${actorId}:${serverOperationId}`)).toBe(false);
  });

  it('does not reacquire an operation pointer when its exact claim disappears between authority reads', async () => {
    const operation = operationPointer(serverOperationId);
    mocks.claims.set(`${shopId}:${actorId}`, operation);
    mocks.activeReservations.add(serverOperationId);
    mocks.readClaim
      .mockImplementationOnce(async () => operation)
      .mockImplementationOnce(async () => {
        // A competing tab clears the exact durable claim after the initial
        // authority check and before transition-conflict recovery rereads it.
        mocks.claims.delete(`${shopId}:${actorId}`);
        return null;
      });

    await expect(resolveWorkerCreditSale(account, operation)).resolves.toMatchObject({
      kind: 'credit_recovery_unavailable',
    });

    expect(mocks.readClaim).toHaveBeenCalledTimes(2);
    expect(mocks.acquireClaim).not.toHaveBeenCalled();
    expect(mocks.resolveRpc).not.toHaveBeenCalled();
    expect(mocks.claims.has(`${shopId}:${actorId}`)).toBe(false);
    expect(mocks.pendingFences.has(`${shopId}:${actorId}:${serverOperationId}`)).toBe(false);
    expect(mocks.activeReservations).toContain(serverOperationId);
    expect(mocks.reserveSequence).not.toHaveBeenCalled();
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('reacquires an operation claim without fencing when the request claim disappears before CAS', async () => {
    const pointer = requestPointer('90000000-0000-4000-8000-000000000121');
    mocks.claims.set(`${shopId}:${actorId}`, pointer);
    mocks.transitionClaim.mockImplementationOnce(async () => {
      mocks.claims.delete(`${shopId}:${actorId}`);
      return { changed: false, current: null };
    });

    await expect(readWorkerCreditSaleStatus(account, pointer)).resolves.toMatchObject({
      kind: 'credit_status_unknown',
    });
    expect(mocks.resolveRpc).not.toHaveBeenCalled();
    expect(mocks.activeReservations).toContain(serverOperationId);
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operationPointer(serverOperationId));
  });

  it('fences a status reservation after a different claim wins without overwriting it', async () => {
    const pointer = requestPointer('90000000-0000-4000-8000-000000000122');
    const winner = operationPointer(alternateOperationId);
    mocks.claims.set(`${shopId}:${actorId}`, pointer);
    mocks.transitionClaim.mockImplementationOnce(async () => {
      mocks.claims.set(`${shopId}:${actorId}`, winner);
      return { changed: false, current: winner };
    });

    await expect(readWorkerCreditSaleStatus(account, pointer)).resolves.toMatchObject({
      kind: 'credit_not_recorded',
    });
    expect(mocks.resolveRpc).toHaveBeenCalledWith({
      p_shop_id: shopId,
      p_operation_id: serverOperationId,
    });
    expect(mocks.activeReservations.size).toBe(0);
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(winner);
  });

  it('converges when status CAS reports that the same operation already owns the claim', async () => {
    const pointer = requestPointer('90000000-0000-4000-8000-000000000123');
    const operation = operationPointer(serverOperationId);
    mocks.claims.set(`${shopId}:${actorId}`, pointer);
    mocks.transitionClaim.mockImplementationOnce(async () => {
      mocks.claims.set(`${shopId}:${actorId}`, operation);
      return { changed: false, current: operation };
    });

    await expect(readWorkerCreditSaleStatus(account, pointer)).resolves.toMatchObject({
      kind: 'credit_status_unknown',
    });
    expect(mocks.resolveRpc).not.toHaveBeenCalled();
    expect(mocks.activeReservations).toContain(serverOperationId);
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operation);
    expect(mocks.pendingFences.size).toBe(0);
  });

  it('does not Resolve when request-to-operation CAS succeeds idempotently on the same primary', async () => {
    const pointer = requestPointer('90000000-0000-4000-8000-000000000131');
    const operation = operationPointer(serverOperationId);
    mocks.claims.set(`${shopId}:${actorId}`, pointer);
    mocks.activeReservations.add(serverOperationId);
    mocks.transitionClaim.mockImplementationOnce(async () => {
      mocks.claims.set(`${shopId}:${actorId}`, operation);
      return { changed: true, current: operation, alreadyCurrent: true };
    });

    await expect(resolveWorkerCreditSale(account, pointer)).resolves.toMatchObject({
      kind: 'credit_status_unknown',
    });

    expect(mocks.resolveRpc).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operation);
    expect(mocks.pendingFences.has(`${shopId}:${actorId}:${serverOperationId}`)).toBe(false);
    expect(mocks.activeReservations).toContain(serverOperationId);
    expect(mocks.reserveSequence).not.toHaveBeenCalled();
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it.each([
    [
      'status',
      (pointer: ReturnType<typeof requestPointer>) => readWorkerCreditSaleStatus(account, pointer),
    ],
    [
      'Resolve',
      (pointer: ReturnType<typeof requestPointer>) => resolveWorkerCreditSale(account, pointer),
    ],
  ])(
    'does not fence when transition-conflict recovery finds the same operation in the durable claim (%s)',
    async (_path, recover) => {
      const pointer = requestPointer('90000000-0000-4000-8000-000000000129');
      const operation = operationPointer(serverOperationId);
      const staleTransitionView = operationPointer(alternateOperationId);
      mocks.claims.set(`${shopId}:${actorId}`, pointer);
      mocks.activeReservations.add(serverOperationId);
      mocks.transitionClaim.mockImplementationOnce(async () => {
        // Model a durable same-operation claim that became visible after the
        // transition response's stale/current pointer was assembled.
        mocks.claims.set(`${shopId}:${actorId}`, operation);
        return { changed: false, current: staleTransitionView };
      });

      await expect(recover(pointer)).resolves.toMatchObject({ kind: 'credit_status_unknown' });

      expect(mocks.resolveRpc).not.toHaveBeenCalled();
      expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operation);
      expect(mocks.pendingFences.has(`${shopId}:${actorId}:${serverOperationId}`)).toBe(false);
      expect(mocks.activeReservations).toContain(serverOperationId);
      expect(mocks.reserveSequence).not.toHaveBeenCalled();
      expect(mocks.submit).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'status',
      (pointer: ReturnType<typeof requestPointer>) => readWorkerCreditSaleStatus(account, pointer),
    ],
    [
      'Resolve',
      (pointer: ReturnType<typeof requestPointer>) => resolveWorkerCreditSale(account, pointer),
    ],
  ])(
    'converges without fencing when an empty-slot reacquisition loses to the same operation (%s)',
    async (_path, recover) => {
      const pointer = requestPointer('90000000-0000-4000-8000-000000000130');
      const operation = operationPointer(serverOperationId);
      mocks.claims.set(`${shopId}:${actorId}`, pointer);
      mocks.activeReservations.add(serverOperationId);
      mocks.transitionClaim.mockImplementationOnce(async () => {
        mocks.claims.delete(`${shopId}:${actorId}`);
        return { changed: false, current: null };
      });
      mocks.acquireClaim.mockImplementationOnce(async () => {
        mocks.claims.set(`${shopId}:${actorId}`, operation);
        return { kind: 'conflict', pointer: operation };
      });

      await expect(recover(pointer)).resolves.toMatchObject({ kind: 'credit_status_unknown' });

      expect(mocks.resolveRpc).not.toHaveBeenCalled();
      expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operation);
      expect(mocks.pendingFences.has(`${shopId}:${actorId}:${serverOperationId}`)).toBe(false);
      expect(mocks.activeReservations).toContain(serverOperationId);
      expect(mocks.reserveSequence).not.toHaveBeenCalled();
      expect(mocks.submit).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'status',
      (pointer: ReturnType<typeof requestPointer>) => readWorkerCreditSaleStatus(account, pointer),
    ],
    [
      'Resolve',
      (pointer: ReturnType<typeof requestPointer>) => resolveWorkerCreditSale(account, pointer),
    ],
  ])(
    'persists the losing reservation when %s sees an empty claim then loses reacquisition',
    async (_path, recover) => {
      const pointer = requestPointer('90000000-0000-4000-8000-000000000128');
      const winner = operationPointer(alternateOperationId);
      mocks.claims.set(`${shopId}:${actorId}`, pointer);
      mocks.activeReservations.add(serverOperationId);
      mocks.resolveRpc.mockRejectedValue(new TypeError('network unavailable'));
      mocks.transitionClaim.mockImplementationOnce(async () => {
        mocks.claims.delete(`${shopId}:${actorId}`);
        return { changed: false, current: null };
      });
      mocks.acquireClaim.mockImplementationOnce(async () => {
        mocks.claims.set(`${shopId}:${actorId}`, winner);
        return { kind: 'conflict', pointer: winner };
      });

      await expect(recover(pointer)).resolves.toMatchObject({
        kind: 'credit_status_unknown',
        message: 'Another credit sale is already being checked on this account.',
      });

      expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(winner);
      expect(mocks.pendingFences.get(`${shopId}:${actorId}:${serverOperationId}`)).toBeDefined();
      expect(mocks.activeReservations).toContain(serverOperationId);
      expect(mocks.reserveSequence).not.toHaveBeenCalled();
      expect(mocks.submit).not.toHaveBeenCalled();
    },
  );

  it('fences a Resolve reservation on CAS conflict while preserving the winning claim', async () => {
    const pointer = requestPointer('90000000-0000-4000-8000-000000000124');
    const winner = operationPointer(alternateOperationId);
    mocks.claims.set(`${shopId}:${actorId}`, pointer);
    mocks.transitionClaim.mockImplementationOnce(async () => {
      mocks.claims.set(`${shopId}:${actorId}`, winner);
      return { changed: false, current: winner };
    });

    await expect(resolveWorkerCreditSale(account, pointer)).resolves.toMatchObject({
      kind: 'credit_not_recorded',
    });
    expect(mocks.resolveRpc).toHaveBeenCalledWith({
      p_shop_id: shopId,
      p_operation_id: serverOperationId,
    });
    expect(mocks.activeReservations.size).toBe(0);
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(winner);
  });

  it('reacquires an operation claim without fencing when Resolve loses its request claim before CAS', async () => {
    const pointer = requestPointer('90000000-0000-4000-8000-000000000125');
    mocks.claims.set(`${shopId}:${actorId}`, pointer);
    mocks.transitionClaim.mockImplementationOnce(async () => {
      mocks.claims.delete(`${shopId}:${actorId}`);
      return { changed: false, current: null };
    });

    await expect(resolveWorkerCreditSale(account, pointer)).resolves.toMatchObject({
      kind: 'credit_status_unknown',
    });
    expect(mocks.resolveRpc).not.toHaveBeenCalled();
    expect(mocks.activeReservations).toContain(serverOperationId);
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operationPointer(serverOperationId));
  });

  it('persists cleanup ownership when prepare loses to an occupied claim and fencing stays unknown', async () => {
    const sale = createCreditSaleSubmission([line], customerId, 1200n);
    const winner = operationPointer(alternateOperationId);
    mocks.transitionClaim.mockImplementationOnce(async () => {
      mocks.claims.set(`${shopId}:${actorId}`, winner);
      return { changed: false, current: winner };
    });
    mocks.resolveRpc.mockRejectedValue(new TypeError('network unavailable'));

    await expect(
      prepareWorkerCreditSale({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session: activeSession,
        submission: sale,
      }),
    ).rejects.toBeInstanceOf(CreditRecoveryClaimConflictError);

    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(winner);
    expect(mocks.pendingFences.get(`${shopId}:${actorId}:${serverOperationId}`)).toBeDefined();
    expect(mocks.activeReservations).toContain(serverOperationId);
    expect(mocks.reserveSequence).not.toHaveBeenCalled();
  });

  it('persists cleanup ownership when status loses to an occupied claim and fencing stays unknown', async () => {
    const pointer = requestPointer('90000000-0000-4000-8000-000000000126');
    const winner = operationPointer(alternateOperationId);
    mocks.claims.set(`${shopId}:${actorId}`, pointer);
    mocks.transitionClaim.mockImplementationOnce(async () => {
      mocks.claims.set(`${shopId}:${actorId}`, winner);
      return { changed: false, current: winner };
    });
    mocks.resolveRpc.mockRejectedValue(new TypeError('network unavailable'));

    await expect(readWorkerCreditSaleStatus(account, pointer)).resolves.toMatchObject({
      kind: 'credit_status_unknown',
    });
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(winner);
    expect(mocks.pendingFences.get(`${shopId}:${actorId}:${serverOperationId}`)).toBeDefined();
    expect(mocks.activeReservations).toContain(serverOperationId);
  });

  it('persists cleanup ownership when Resolve loses to an occupied claim and fencing stays unknown', async () => {
    const pointer = requestPointer('90000000-0000-4000-8000-000000000127');
    const winner = operationPointer(alternateOperationId);
    mocks.claims.set(`${shopId}:${actorId}`, pointer);
    mocks.transitionClaim.mockImplementationOnce(async () => {
      mocks.claims.set(`${shopId}:${actorId}`, winner);
      return { changed: false, current: winner };
    });
    mocks.resolveRpc.mockRejectedValue(new TypeError('network unavailable'));

    await expect(resolveWorkerCreditSale(account, pointer)).resolves.toMatchObject({
      kind: 'credit_status_unknown',
    });
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(winner);
    expect(mocks.pendingFences.get(`${shopId}:${actorId}:${serverOperationId}`)).toBeDefined();
    expect(mocks.activeReservations).toContain(serverOperationId);
  });

  it('represents a prepared unresolved operation when record loses its claim before submit', async () => {
    const sale = createCreditSaleSubmission([line], customerId, 1200n);
    const prepared = await prepareWorkerCreditSale({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session: activeSession,
      submission: sale,
    });
    const winner = operationPointer(alternateOperationId);
    mocks.claims.set(`${shopId}:${actorId}`, winner);
    mocks.resolveRpc.mockRejectedValue(new TypeError('network unavailable'));
    const sequenceCalls = mocks.reserveSequence.mock.calls.length;

    await expect(
      recordWorkerCreditSale({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session: activeSession,
        submission: prepared,
      }),
    ).rejects.toBeInstanceOf(CreditRecoveryClaimConflictError);

    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(winner);
    expect(mocks.pendingFences.get(`${shopId}:${actorId}:${prepared.operationId}`)).toBeDefined();
    expect(mocks.activeReservations).toContain(prepared.operationId);
    expect(mocks.reserveSequence).toHaveBeenCalledTimes(sequenceCalls);
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('later cleans a pending fence without changing the primary claim', async () => {
    const winner = operationPointer(alternateOperationId);
    mocks.claims.set(`${shopId}:${actorId}`, winner);
    mocks.pendingFences.set(`${shopId}:${actorId}:${serverOperationId}`, {
      shopId,
      actorId,
      operationId: serverOperationId,
    });

    await expect(processPendingCreditFences(account)).resolves.toEqual({ cleared: 1, retained: 0 });
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(winner);
    expect(mocks.pendingFences.size).toBe(0);
    expect(mocks.activeReservations).not.toContain(serverOperationId);
  });

  it('drops a stale pending fence when its operation becomes the primary claim', async () => {
    const primary = operationPointer(serverOperationId);
    mocks.claims.set(`${shopId}:${actorId}`, primary);
    mocks.pendingFences.set(`${shopId}:${actorId}:${serverOperationId}`, {
      shopId,
      actorId,
      operationId: serverOperationId,
    });

    await expect(processPendingCreditFences(account)).resolves.toEqual({ cleared: 1, retained: 0 });

    expect(mocks.resolveRpc).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(primary);
    expect(mocks.pendingFences.has(`${shopId}:${actorId}:${serverOperationId}`)).toBe(false);
  });

  it('retains a pending fence when cleanup has an unknown network outcome', async () => {
    mocks.pendingFences.set(`${shopId}:${actorId}:${serverOperationId}`, {
      shopId,
      actorId,
      operationId: serverOperationId,
    });
    mocks.resolveRpc.mockRejectedValue(new TypeError('network unavailable'));

    await expect(processPendingCreditFences(account)).resolves.toEqual({ cleared: 0, retained: 1 });
    expect(mocks.pendingFences.size).toBe(1);
    expect(mocks.reserveSequence).not.toHaveBeenCalled();
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('retains a pending fence when the original actor is no longer authenticated', async () => {
    mocks.pendingFences.set(`${shopId}:${actorId}:${serverOperationId}`, {
      shopId,
      actorId,
      operationId: serverOperationId,
    });
    mocks.authContext.mockResolvedValueOnce({
      id: 'current',
      schemaVersion: 1,
      userId: alternateOperationId,
      status: 'authenticated',
      generation: account.authGeneration + 1,
      operationalState: 'ready',
    });

    await expect(processPendingCreditFences(account)).resolves.toEqual({ cleared: 0, retained: 0 });
    expect(mocks.pendingFences.size).toBe(1);
    expect(mocks.resolveRpc).not.toHaveBeenCalled();
  });

  it('preserves Actor A pending cleanup through logout and B, then resumes it for A', async () => {
    mocks.pendingFences.set(`${shopId}:${actorId}:${serverOperationId}`, {
      shopId,
      actorId,
      operationId: serverOperationId,
    });
    const accountB = {
      ...account,
      userId: '20000000-0000-4000-8000-000000000002',
      authGeneration: account.authGeneration + 1,
    };
    mocks.authContext
      .mockResolvedValueOnce({
        id: 'current',
        schemaVersion: 1,
        userId: null,
        status: 'signed_out',
        generation: account.authGeneration + 1,
        operationalState: 'unready',
      })
      .mockResolvedValueOnce({
        id: 'current',
        schemaVersion: 1,
        userId: accountB.userId,
        status: 'authenticated',
        generation: accountB.authGeneration,
        operationalState: 'ready',
      })
      .mockResolvedValueOnce({
        id: 'current',
        schemaVersion: 1,
        userId: actorId,
        status: 'authenticated',
        generation: account.authGeneration,
        operationalState: 'ready',
      });

    await expect(processPendingCreditFences(account)).resolves.toEqual({ cleared: 0, retained: 0 });
    expect(mocks.pendingFences.size).toBe(1);
    expect(mocks.resolveRpc).not.toHaveBeenCalled();

    await expect(processPendingCreditFences(accountB)).resolves.toEqual({
      cleared: 0,
      retained: 0,
    });
    expect(mocks.pendingFences.size).toBe(1);
    expect(mocks.resolveRpc).not.toHaveBeenCalled();

    await expect(processPendingCreditFences(account)).resolves.toEqual({ cleared: 1, retained: 0 });
    expect(mocks.pendingFences.size).toBe(0);
    expect(mocks.resolveRpc).toHaveBeenCalledWith({
      p_shop_id: shopId,
      p_operation_id: serverOperationId,
    });
  });

  it('retains a pending fence when canonical cleanup is denied by current authority', async () => {
    mocks.pendingFences.set(`${shopId}:${actorId}:${serverOperationId}`, {
      shopId,
      actorId,
      operationId: serverOperationId,
    });
    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn(async () => ({ data: null, error: null })),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    const rpc = vi.fn(async () => ({ data: null, error: { code: '42501', status: 403 } }));
    mocks.clientState = { kind: 'ready', client: { from: vi.fn(() => query), rpc } };

    await expect(processPendingCreditFences(account)).resolves.toEqual({ cleared: 0, retained: 1 });
    expect(rpc).toHaveBeenCalledWith('resolve_credit_sale', {
      p_shop_id: shopId,
      p_operation_id: serverOperationId,
    });
    expect(mocks.pendingFences.size).toBe(1);
  });

  it('observes accepted canonical truth and removes only its cleanup marker without resolving', async () => {
    mocks.pendingFences.set(`${shopId}:${actorId}:${serverOperationId}`, {
      shopId,
      actorId,
      operationId: serverOperationId,
    });
    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn(async () => ({
        data: {
          state: 'accepted',
          result_code: 'sale_recorded',
          actor_user_id: actorId,
          operation_type: 'sale.create',
          payload_version: 3,
        },
        error: null,
      })),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    mocks.clientState = {
      kind: 'ready',
      client: { from: vi.fn(() => query), rpc: mocks.resolveRpc },
    };

    await expect(processPendingCreditFences(account)).resolves.toEqual({ cleared: 1, retained: 0 });
    expect(mocks.resolveRpc).not.toHaveBeenCalled();
    expect(mocks.pendingFences.size).toBe(0);
  });

  it.each([
    ['rejected', 'reservation_expired'],
    ['needs_attention', 'inventory_invariant_failed'],
  ])('clears only after observing terminal %s/%s truth', async (state, code) => {
    mocks.pendingFences.set(`${shopId}:${actorId}:${serverOperationId}`, {
      shopId,
      actorId,
      operationId: serverOperationId,
    });
    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn(async () => ({
        data: {
          state,
          result_code: code,
          actor_user_id: actorId,
          operation_type: 'sale.create',
          payload_version: 3,
        },
        error: null,
      })),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    mocks.clientState = {
      kind: 'ready',
      client: { from: vi.fn(() => query), rpc: mocks.resolveRpc },
    };

    await expect(processPendingCreditFences(account)).resolves.toEqual({ cleared: 1, retained: 0 });
    expect(mocks.resolveRpc).not.toHaveBeenCalled();
    expect(mocks.pendingFences.size).toBe(0);
  });

  it('observes reservation expiry through Resolve and releases its exact pending marker', async () => {
    mocks.pendingFences.set(`${shopId}:${actorId}:${serverOperationId}`, {
      shopId,
      actorId,
      operationId: serverOperationId,
    });
    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn(async () => ({
        data: {
          state: 'reserved',
          result_code: null,
          actor_user_id: actorId,
          operation_type: 'sale.create',
          payload_version: 3,
        },
        error: null,
      })),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    mocks.resolveRpc.mockResolvedValueOnce({
      data: {
        kind: 'result',
        operationId: serverOperationId,
        state: 'rejected',
        code: 'reservation_expired',
        metadata: {},
        payloadHash: 'a'.repeat(64),
        receivedAt: '2026-10-11T08:00:00.000Z',
        processedAt: '2026-10-12T08:00:00.000Z',
        replayed: false,
      },
      error: null,
    });
    mocks.clientState = {
      kind: 'ready',
      client: { from: vi.fn(() => query), rpc: mocks.resolveRpc },
    };

    await expect(processPendingCreditFences(account)).resolves.toEqual({ cleared: 1, retained: 0 });
    expect(mocks.resolveRpc).toHaveBeenCalledWith('resolve_credit_sale', {
      p_shop_id: shopId,
      p_operation_id: serverOperationId,
    });
    expect(mocks.pendingFences.size).toBe(0);
  });

  it('tolerates two tabs processing the same pending cleanup concurrently', async () => {
    mocks.pendingFences.set(`${shopId}:${actorId}:${serverOperationId}`, {
      shopId,
      actorId,
      operationId: serverOperationId,
    });

    const results = await Promise.all([
      processPendingCreditFences(account),
      processPendingCreditFences(account),
    ]);
    expect(results.reduce((total, result) => total + result.cleared, 0)).toBe(1);
    expect(mocks.pendingFences.size).toBe(0);
    expect(mocks.reserveSequence).not.toHaveBeenCalled();
    expect(mocks.submit).not.toHaveBeenCalled();
  });

  it('keeps five occupied-slot failures represented and cleans them later', async () => {
    const operations = Array.from(
      { length: 5 },
      (_, index) => `90000000-0000-4000-8000-${String(index + 201).padStart(12, '0')}`,
    );
    let reserveIndex = 0;
    mocks.reserveRpc.mockImplementation(async () => {
      const operationId = operations[reserveIndex++]!;
      mocks.activeReservations.add(operationId);
      return { data: { kind: 'reserved', operationId, replayed: false }, error: null };
    });
    mocks.resolveRpc.mockRejectedValue(new TypeError('network unavailable'));
    const winner = operationPointer(alternateOperationId);

    for (let index = 0; index < operations.length; index += 1) {
      const pointer = requestPointer(
        `90000000-0000-4000-8000-${String(index + 301).padStart(12, '0')}`,
      );
      mocks.claims.set(`${shopId}:${actorId}`, pointer);
      mocks.transitionClaim.mockImplementationOnce(async () => {
        mocks.claims.set(`${shopId}:${actorId}`, winner);
        return { changed: false, current: winner };
      });
      await readWorkerCreditSaleStatus(account, pointer);
    }

    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(winner);
    expect(mocks.pendingFences.size).toBe(5);
    expect(mocks.activeReservations.size).toBe(5);
    expect([...mocks.pendingFences.values()].map((entry) => entry.operationId).sort()).toEqual(
      [...operations].sort(),
    );

    mocks.resolveRpc.mockImplementation(async (args: { p_operation_id: string }) => {
      mocks.activeReservations.delete(args.p_operation_id);
      return {
        data: {
          kind: 'result',
          operationId: args.p_operation_id,
          state: 'rejected',
          code: 'client_abandoned',
          metadata: {},
          payloadHash: 'a'.repeat(64),
          receivedAt: '2026-10-11T08:00:00.000Z',
          processedAt: '2026-10-11T08:00:01.000Z',
          replayed: false,
        },
        error: null,
      };
    });
    await expect(processPendingCreditFences(account)).resolves.toEqual({ cleared: 5, retained: 0 });
    expect(mocks.pendingFences.size).toBe(0);
    expect(mocks.activeReservations.size).toBe(0);
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(winner);
  });

  it('retries a transient prepare cleanup fence and terminalizes the unclaimed reservation', async () => {
    const sale = createCreditSaleSubmission([line], customerId, 1200n);
    const winner = operationPointer(alternateOperationId);
    mocks.transitionClaim.mockImplementationOnce(async () => {
      mocks.claims.set(`${shopId}:${actorId}`, winner);
      return { changed: false, current: winner };
    });
    mocks.resolveRpc
      .mockRejectedValueOnce(new TypeError('network unavailable'))
      .mockImplementationOnce(async (args: { p_operation_id: string }) => {
        mocks.activeReservations.delete(args.p_operation_id);
        return {
          data: {
            kind: 'result',
            operationId: args.p_operation_id,
            state: 'rejected',
            code: 'client_abandoned',
            metadata: {},
            payloadHash: 'a'.repeat(64),
            receivedAt: '2026-10-11T08:00:00.000Z',
            processedAt: '2026-10-11T08:00:01.000Z',
            replayed: false,
          },
          error: null,
        };
      });

    await expect(
      prepareWorkerCreditSale({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session: activeSession,
        submission: sale,
      }),
    ).rejects.toMatchObject({ name: 'CreditPreparationResolutionError' });
    expect(mocks.resolveRpc).toHaveBeenCalledTimes(2);
    expect(mocks.reserveRpc).toHaveBeenCalledTimes(1);
    expect(mocks.reserveSequence).not.toHaveBeenCalled();
    expect(mocks.activeReservations.size).toBe(0);
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(winner);
  });

  it('reacquires the operation claim after status transition conflict without fencing it', async () => {
    const pointer = requestPointer('90000000-0000-4000-8000-000000000126');
    mocks.claims.set(`${shopId}:${actorId}`, pointer);
    mocks.transitionClaim.mockImplementationOnce(async () => {
      mocks.claims.delete(`${shopId}:${actorId}`);
      return { changed: false, current: null };
    });
    await expect(readWorkerCreditSaleStatus(account, pointer)).resolves.toMatchObject({
      kind: 'credit_status_unknown',
    });
    expect(mocks.resolveRpc).not.toHaveBeenCalled();
    expect(mocks.activeReservations).toContain(serverOperationId);
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operationPointer(serverOperationId));
  });

  it('stops at a nonretryable fence denial and preserves the winning claim without false success', async () => {
    const sale = createCreditSaleSubmission([line], customerId, 1200n);
    const winner = operationPointer(alternateOperationId);
    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn(async () => {
        mocks.activeReservations.delete(serverOperationId);
        return {
          data: {
            state: 'rejected',
            result_code: 'client_abandoned',
            actor_user_id: actorId,
            operation_type: 'sale.create',
            payload_version: 3,
          },
          error: null,
        };
      }),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    (mocks.clientState as { client: { from: unknown } }).client.from = vi.fn(() => query);
    mocks.transitionClaim.mockImplementationOnce(async () => {
      mocks.claims.set(`${shopId}:${actorId}`, winner);
      return { changed: false, current: winner };
    });
    mocks.resolveRpc.mockRejectedValueOnce({ status: 403, code: '42501' });

    await expect(
      prepareWorkerCreditSale({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session: activeSession,
        submission: sale,
      }),
    ).rejects.toMatchObject({ name: 'CreditPreparationResolutionError' });
    expect(mocks.resolveRpc).toHaveBeenCalledTimes(1);
    expect(mocks.activeReservations.size).toBe(0);
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(winner);
    expect(mocks.claims.get(`${shopId}:${actorId}`)).not.toEqual(
      operationPointer(serverOperationId),
    );
  });

  it('terminalizes five repeated prepare transition conflicts without consuming quota', async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      mocks.claims.clear();
      const sale = createCreditSaleSubmission([line], customerId, 1200n);
      const winner = operationPointer(alternateOperationId);
      mocks.transitionClaim.mockImplementationOnce(async () => {
        mocks.claims.set(`${shopId}:${actorId}`, winner);
        return { changed: false, current: winner };
      });
      await expect(
        prepareWorkerCreditSale({
          account,
          startupState: 'ONLINE_READY',
          capabilities,
          session: activeSession,
          submission: sale,
        }),
      ).rejects.toMatchObject({ name: 'CreditPreparationResolutionError' });
      expect(mocks.activeReservations.size).toBe(0);
      expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(winner);
    }
    expect(mocks.reserveRpc).toHaveBeenCalledTimes(5);
    expect(mocks.resolveRpc).toHaveBeenCalledTimes(5);
    expect(mocks.activeReservations.size).toBe(0);
  });

  it('expires an unused reservation during status recovery and reports not recorded', async () => {
    const operationId = '90000000-0000-4000-8000-000000000099';
    const reservationRequestId = '90000000-0000-4000-8000-000000000100';
    const query = {
      select: vi.fn(),
      eq: vi.fn(),
      maybeSingle: vi.fn(async () => ({
        data: {
          state: 'reserved',
          result_code: null,
          actor_user_id: actorId,
          operation_type: 'sale.create',
          payload_version: 3,
          reservation_request_id: reservationRequestId,
        },
        error: null,
      })),
    };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    const rpc = vi.fn(async () => ({
      data: {
        kind: 'result',
        operationId,
        state: 'rejected',
        code: 'reservation_expired',
        metadata: {},
        payloadHash: 'a'.repeat(64),
        receivedAt: '2026-10-11T08:00:00.000Z',
        processedAt: '2026-10-12T08:00:00.000Z',
        replayed: false,
      },
      error: null,
    }));
    mocks.clientState = { kind: 'ready', client: { from: vi.fn(() => query), rpc } };
    mocks.claims.set(`${shopId}:${actorId}`, operationPointer(operationId));

    await expect(
      readWorkerCreditSaleStatus(account, operationPointer(operationId)),
    ).resolves.toMatchObject({
      kind: 'credit_not_recorded',
    });
    expect(rpc).toHaveBeenCalledWith('reserve_credit_sale_operation', {
      p_shop_id: shopId,
      p_reservation_request_id: reservationRequestId,
      p_operation_type: 'sale.create',
      p_payload_version: 3,
    });
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toBeUndefined();
  });

  it('preserves a same-operation primary claim when Resolve cannot safely fence it', async () => {
    const operationId = '90000000-0000-4000-8000-000000000096';
    mocks.claims.set(`${shopId}:${actorId}`, operationPointer(operationId));
    const rpc = vi.fn(async () => ({ data: null, error: { message: 'network unavailable' } }));
    mocks.clientState = { kind: 'ready', client: { rpc } };

    await expect(
      resolveWorkerCreditSale(account, operationPointer(operationId)),
    ).resolves.toMatchObject({ kind: 'credit_status_unknown' });
    expect(rpc).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operationPointer(operationId));
  });

  it('keeps an unresolved pointer after a generic operation conflict', async () => {
    const operationId = '90000000-0000-4000-8000-000000000094';
    mocks.claims.set(`${shopId}:${actorId}`, operationPointer(operationId));
    const rpc = vi.fn(async () => ({
      data: { kind: 'conflict', operationId, code: 'operation_id_conflict' },
      error: null,
    }));
    mocks.clientState = { kind: 'ready', client: { rpc } };

    await expect(
      resolveWorkerCreditSale(account, operationPointer(operationId)),
    ).resolves.toMatchObject({
      kind: 'credit_status_unknown',
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operationPointer(operationId));
  });

  it.each([
    [
      'session_not_active',
      'This credit sale was not recorded. Sales are paused because the shop is no longer open.',
    ],
    [
      'product_inactive',
      'This credit sale was not recorded. The product is no longer available. Start a new sale and remove or replace it.',
    ],
    [
      'price_superseded',
      'This credit sale was not recorded. Product pricing changed. Start a new sale and review the current price before trying again.',
    ],
    [
      'line_total_mismatch',
      'This credit sale was not recorded because the totals changed. Start a new sale and review the totals before trying again.',
    ],
  ])('uses not-recorded Worker copy for %s', async (code, message) => {
    const sale = createCreditSaleSubmission([line], customerId, 1200n);
    const prepared = await prepareWorkerCreditSale({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session: activeSession,
      submission: sale,
    });
    mocks.submit.mockResolvedValue({
      kind: 'outcome',
      outcome: {
        kind: 'result',
        operationId: prepared.operationId,
        state: 'needs_attention',
        code,
        metadata: {},
        payloadHash: 'a'.repeat(64),
        receivedAt: '2026-10-11T08:00:00.000Z',
        processedAt: '2026-10-11T08:00:01.000Z',
        replayed: false,
      },
    });

    await expect(
      recordWorkerCreditSale({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session: activeSession,
        submission: prepared,
      }),
    ).resolves.toEqual({ kind: 'credit_not_recorded', message });
  });

  it('does not fence an unresolved operation that remains the primary recovery claim', async () => {
    const operationId = '90000000-0000-4000-8000-000000000099';
    mocks.claims.set(`${shopId}:${actorId}`, operationPointer(operationId));
    const rpc = vi.fn(async () => ({
      data: {
        kind: 'result',
        operationId,
        state: 'rejected',
        code: 'client_abandoned',
        metadata: {},
        payloadHash: 'a'.repeat(64),
        receivedAt: '2026-10-11T08:00:00.000Z',
        processedAt: '2026-10-11T08:00:01.000Z',
        replayed: false,
      },
      error: null,
    }));
    mocks.clientState = { kind: 'ready', client: { rpc } };

    await expect(
      resolveWorkerCreditSale(account, operationPointer(operationId)),
    ).resolves.toMatchObject({
      kind: 'credit_status_unknown',
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operationPointer(operationId));
    expect(mocks.pendingFences.has(`${shopId}:${actorId}:${operationId}`)).toBe(false);
  });

  it('replays the same reservation request after response loss and resolves without sequence use', async () => {
    const sale = createCreditSaleSubmission([line], customerId, 1200n);
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'network unavailable' } })
      .mockResolvedValueOnce({
        data: { kind: 'reserved', operationId: serverOperationId, replayed: true },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          kind: 'result',
          operationId: serverOperationId,
          state: 'rejected',
          code: 'client_abandoned',
          metadata: {},
          payloadHash: 'a'.repeat(64),
          receivedAt: '2026-10-11T08:00:00.000Z',
          processedAt: '2026-10-11T08:00:01.000Z',
          replayed: false,
        },
        error: null,
      });
    mocks.clientState = { kind: 'ready', client: { rpc } };

    await expect(
      prepareWorkerCreditSale({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session: activeSession,
        submission: sale,
      }),
    ).rejects.toMatchObject({ name: 'CreditPreparationResolutionError' });
    expect(mocks.reserveSequence).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(
      requestPointer(sale.reservationRequestId),
    );
    expect(rpc).toHaveBeenCalledWith('reserve_credit_sale_operation', {
      p_shop_id: shopId,
      p_reservation_request_id: sale.reservationRequestId,
      p_operation_type: 'sale.create',
      p_payload_version: 3,
    });
    await expect(
      resolveWorkerCreditSale(account, requestPointer(sale.reservationRequestId)),
    ).resolves.toMatchObject({ kind: 'credit_status_unknown' });
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({
      p_reservation_request_id: sale.reservationRequestId,
    });
    expect(mocks.reserveSequence).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operationPointer(serverOperationId));
    expect(rpc).not.toHaveBeenCalledWith('resolve_credit_sale', expect.anything());
  });

  it('keeps a known server reservation recoverable when local sequence allocation fails', async () => {
    const sale = createCreditSaleSubmission([line], customerId, 1200n);
    mocks.reserveSequence.mockRejectedValueOnce(new Error('local sequence unavailable'));
    await expect(
      prepareWorkerCreditSale({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session: activeSession,
        submission: sale,
      }),
    ).rejects.toThrow('local sequence unavailable');
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operationPointer(serverOperationId));
    const rpc = vi.fn(async () => ({
      data: {
        kind: 'result',
        operationId: serverOperationId,
        state: 'rejected',
        code: 'client_abandoned',
        metadata: {},
        payloadHash: 'a'.repeat(64),
        receivedAt: '2026-10-11T08:00:00.000Z',
        processedAt: '2026-10-11T08:00:01.000Z',
        replayed: false,
      },
      error: null,
    }));
    mocks.clientState = { kind: 'ready', client: { rpc } };
    await expect(
      resolveWorkerCreditSale(account, operationPointer(serverOperationId)),
    ).resolves.toMatchObject({ kind: 'credit_status_unknown' });
    expect(rpc).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operationPointer(serverOperationId));
    expect(mocks.activeReservations).toContain(serverOperationId);
  });

  it('clears an unsubmitted pointer after a privacy-safe reservation conflict', async () => {
    const sale = createCreditSaleSubmission([line], customerId, 1200n);
    const rpc = vi.fn(async () => ({
      data: { kind: 'quota_exceeded', code: 'credit_recovery_limit' },
      error: null,
    }));
    mocks.clientState = { kind: 'ready', client: { rpc } };

    await expect(
      prepareWorkerCreditSale({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session: activeSession,
        submission: sale,
      }),
    ).rejects.toMatchObject({ name: 'CreditPreparationConflictError' });
    expect(mocks.reserveSequence).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toBeUndefined();
  });

  it('keeps Actor A recovery private when the live actor is B', async () => {
    const operationId = '90000000-0000-4000-8000-000000000098';
    mocks.claims.set(`${shopId}:${actorId}`, operationPointer(operationId));
    mocks.authContext.mockResolvedValue({
      id: 'current',
      schemaVersion: 1,
      userId: '20000000-0000-4000-8000-000000000002',
      status: 'authenticated',
      generation: account.authGeneration + 1,
      operationalState: 'ready',
    });
    const rpc = vi.fn(async () => ({
      data: { kind: 'conflict', operationId, code: 'operation_id_conflict' },
      error: null,
    }));
    mocks.clientState = {
      kind: 'ready',
      client: {
        rpc,
        from: vi.fn(() => {
          throw new Error('Actor B cannot read Actor A operation status');
        }),
      },
    };

    await expect(resolveWorkerCreditSale(account, operationPointer(operationId))).resolves.toEqual({
      kind: 'account_changed',
      message:
        'Account changed before this credit sale could be confirmed. Return to the original account to check this sale.',
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(operationPointer(operationId));
    await expect(
      readWorkerCreditSaleStatus(account, operationPointer(operationId)),
    ).resolves.toEqual({
      kind: 'account_changed',
      message:
        'Account changed before this credit sale could be confirmed. Return to the original account to check this sale.',
    });
    const pendingRequestId = '90000000-0000-4000-8000-000000000093';
    const request = requestPointer(pendingRequestId);
    mocks.claims.set(`${shopId}:${actorId}`, request);
    await expect(resolveWorkerCreditSale(account, request)).resolves.toMatchObject({
      kind: 'account_changed',
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(request);
  });

  it('returns non-committal account_changed when the actor changes during submit', async () => {
    const sale = createCreditSaleSubmission([line], customerId, 1200n);
    const prepared = await prepareWorkerCreditSale({
      account,
      startupState: 'ONLINE_READY',
      capabilities,
      session: activeSession,
      submission: sale,
    });
    const otherActor = {
      id: 'current',
      schemaVersion: 1,
      userId: '20000000-0000-4000-8000-000000000002',
      status: 'authenticated',
      generation: account.authGeneration + 1,
      operationalState: 'ready',
    };
    mocks.authContext
      .mockResolvedValueOnce({
        id: 'current',
        schemaVersion: 1,
        userId: actorId,
        status: 'authenticated',
        generation: account.authGeneration,
        operationalState: 'ready',
      })
      .mockResolvedValueOnce(otherActor);
    mocks.submit.mockResolvedValue({
      kind: 'failure',
      failureClass: 'network',
      retryable: true,
      messageCode: 'http_network',
    });

    await expect(
      recordWorkerCreditSale({
        account,
        startupState: 'ONLINE_READY',
        capabilities,
        session: activeSession,
        submission: prepared,
      }),
    ).resolves.toEqual({
      kind: 'account_changed',
      message:
        'Account changed before this credit sale could be confirmed. Return to the original account to check this sale.',
    });
    expect(mocks.claims.get(`${shopId}:${actorId}`)).toEqual(
      operationPointer(prepared.operationId),
    );
    expect(JSON.stringify([...mocks.claims.values()])).not.toMatch(/saved|recorded|completed/iu);
  });
});
