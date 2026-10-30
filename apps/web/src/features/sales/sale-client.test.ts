import { beforeEach, describe, expect, it, vi } from 'vitest';
import { startupCapabilities } from '@avyl/sync';

const ids = {
  shopId: '10000000-0000-4000-8000-000000000001',
  actorId: '20000000-0000-4000-8000-000000000001',
  sessionId: '30000000-0000-4000-8000-000000000001',
  membershipId: '40000000-0000-4000-8000-000000000001',
  deviceId: '50000000-0000-4000-8000-000000000001',
  productId: '60000000-0000-4000-8000-000000000001',
  priceId: '70000000-0000-4000-8000-000000000001',
};

const mocks = vi.hoisted(() => ({
  enqueueOperation: vi.fn(),
  getActorOperation: vi.fn(),
  getActorResult: vi.fn(),
  readAuthContext: vi.fn(),
  syncUntilBlocked: vi.fn(),
  createTransport: vi.fn(),
  getSupabaseClient: vi.fn(),
  currentActor: '20000000-0000-4000-8000-000000000001' as string | null,
  operation: null as null | Record<string, unknown>,
}));

vi.mock('../../data/local/database', () => ({ localDatabase: {} }));
vi.mock('../../data/local/outbox-repository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/local/outbox-repository')>();
  return {
    ...actual,
    enqueueOperation: (...args: unknown[]) => mocks.enqueueOperation(...args),
    getActorOperation: (...args: unknown[]) => mocks.getActorOperation(...args),
    getActorResult: (...args: unknown[]) => mocks.getActorResult(...args),
  };
});
vi.mock('../../data/local/auth-context', () => ({
  readAuthContext: (...args: unknown[]) => mocks.readAuthContext(...args),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: (...args: unknown[]) => mocks.getSupabaseClient(...args),
}));
vi.mock('../../data/remote/operation-transport', () => ({
  createSupabaseOperationTransport: (...args: unknown[]) => mocks.createTransport(...args),
}));
vi.mock('../../offline/sync-coordinator', () => ({
  syncUntilBlocked: (...args: unknown[]) => mocks.syncUntilBlocked(...args),
}));

import { readWorkerSaleRecovery, readWorkerSaleStatus, recordWorkerSale } from './sale-client';
import { createSaleSubmission, makeSaleCartLine } from './sale-domain';

function sale(method: 'cash' | 'card' = 'cash') {
  const product = {
    id: ids.productId,
    shopId: ids.shopId,
    name: 'Tea',
    kind: 'physical' as const,
    unitCode: 'each',
    unitMaxDecimals: 0,
    pricingMode: 'fixed' as const,
    isActive: true,
    priceId: ids.priceId,
    priceCents: '7300',
    priceEffectiveFrom: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
    fetchedAt: '2026-10-11T08:00:00.000Z',
  };
  return createSaleSubmission(
    [makeSaleCartLine(product)],
    method,
    method === 'card' ? { cardTerminalApproved: true } : {},
  );
}

function account() {
  return {
    userId: ids.actorId,
    shopId: ids.shopId,
    membershipId: ids.membershipId,
    role: 'worker' as const,
    deviceId: ids.deviceId,
    shopName: 'Test Shop',
    verifiedAt: '2026-10-11T08:00:00.000Z',
    authGeneration: 1,
  };
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    account: account(),
    startupState: 'OFFLINE_READY' as const,
    capabilities: startupCapabilities('OFFLINE_READY', 'worker'),
    session: { id: ids.sessionId, state: 'active', stale: true },
    sale: sale(),
    ...overrides,
  };
}

describe('typed Worker sale client contract', () => {
  beforeEach(() => {
    mocks.currentActor = ids.actorId;
    mocks.operation = {
      deliveryState: 'QUEUED',
      businessOutcome: 'NONE',
      operationId: '80000000-0000-4000-8000-000000000001',
    };
    mocks.enqueueOperation.mockReset().mockImplementation(async (_db, request) => {
      mocks.operation = {
        deliveryState: 'QUEUED',
        businessOutcome: 'NONE',
        operationId: request.operationId,
        payload: request.payload,
        clientCreatedAt: request.clientCreatedAt,
      };
    });
    mocks.getActorOperation.mockReset().mockImplementation(async () => mocks.operation);
    mocks.getActorResult.mockReset().mockResolvedValue(undefined);
    mocks.readAuthContext.mockReset().mockImplementation(async () => ({
      kind: 'valid',
      context: {
        status: 'authenticated',
        operationalState: 'ready',
        userId: mocks.currentActor,
        generation: 1,
      },
    }));
    mocks.syncUntilBlocked.mockReset().mockResolvedValue({ processed: 0, blockReason: 'empty' });
    mocks.createTransport.mockReset().mockReturnValue({});
    mocks.getSupabaseClient.mockReset().mockReturnValue({ kind: 'ready', client: {} });
  });

  it('durably queues an eligible offline cash sale and reports a local save', async () => {
    const submission = sale('cash');
    const result = await recordWorkerSale(input({ sale: submission }));
    expect(result).toEqual({ kind: 'saved_locally' });
    expect(mocks.enqueueOperation).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueOperation.mock.calls[0]![1]).toMatchObject({
      operationType: 'sale.create',
      payloadVersion: 2,
      operationId: submission.operationId,
      clientCreatedAt: submission.clientCreatedAt,
      shopId: ids.shopId,
      actorId: ids.actorId,
      shopSessionId: ids.sessionId,
      payload: submission.payload,
    });
    expect(mocks.syncUntilBlocked).not.toHaveBeenCalled();
  });

  it('queues a terminal-approved offline card sale without creating cash tender', async () => {
    const submission = sale('card');
    const result = await recordWorkerSale(input({ sale: submission }));
    expect(result).toEqual({ kind: 'saved_locally' });
    expect(submission.payload.payments[0]).toMatchObject({
      method: 'card',
      terminalApproved: true,
      amountCents: '7300',
    });
    expect(mocks.enqueueOperation.mock.calls[0]![1].payload.payments[0].method).toBe('card');
    expect(mocks.syncUntilBlocked).not.toHaveBeenCalled();
  });

  it('explains uninitialized physical stock before durable enqueue for cash and approved card', async () => {
    const { OfflineEnqueueDeniedError } = await import('../../data/local/outbox-repository');
    mocks.enqueueOperation.mockRejectedValue(
      new OfflineEnqueueDeniedError('stock_not_initialized_or_contract_unsupported'),
    );
    const cash = await recordWorkerSale(input({ sale: sale('cash') }));
    expect(cash).toMatchObject({
      kind: 'not_saved',
      reason: 'stock_not_initialized',
      discardable: true,
      message: expect.stringContaining('Opening stock has not been set up'),
    });

    const card = await recordWorkerSale(input({ sale: sale('card') }));
    expect(card).toMatchObject({
      kind: 'not_saved',
      reason: 'stock_not_initialized',
      cardApproved: true,
      message: expect.stringContaining('Card approved on the terminal. Sale not recorded'),
    });
    expect(mocks.getActorOperation).toHaveBeenCalledTimes(0);
  });

  it('returns a durable local-save result while ONLINE_READY sync is held unresolved', async () => {
    let finishSync!: (value: { processed: number; blockReason: 'empty' }) => void;
    let syncSettled = false;
    mocks.syncUntilBlocked.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSync = (value) => {
            syncSettled = true;
            resolve(value);
          };
        }),
    );
    const result = await recordWorkerSale(
      input({
        startupState: 'ONLINE_READY',
        capabilities: startupCapabilities('ONLINE_READY', 'worker'),
        session: { id: ids.sessionId, state: 'active', stale: false },
      }),
    );
    expect(result).toEqual({ kind: 'saved_locally' });
    await vi.waitFor(() => expect(mocks.syncUntilBlocked).toHaveBeenCalledTimes(1));
    expect(syncSettled).toBe(false);
    expect(mocks.operation).toMatchObject({ deliveryState: 'QUEUED', businessOutcome: 'NONE' });
    finishSync({ processed: 0, blockReason: 'empty' });
    await vi.waitFor(() => expect(syncSettled).toBe(true));
  });

  it('keeps an online sale saved and pending when the background sync request fails', async () => {
    const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.syncUntilBlocked.mockRejectedValueOnce(new Error('transport unavailable'));
    const submission = sale('cash');
    const result = await recordWorkerSale(
      input({
        sale: submission,
        startupState: 'ONLINE_READY',
        capabilities: startupCapabilities('ONLINE_READY', 'worker'),
        session: { id: ids.sessionId, state: 'active', stale: false },
      }),
    );
    expect(result).toEqual({ kind: 'saved_locally' });
    await vi.waitFor(() => expect(diagnostic).toHaveBeenCalledTimes(1));
    expect(mocks.enqueueOperation).toHaveBeenCalledTimes(1);
    expect(mocks.operation).toMatchObject({ deliveryState: 'QUEUED', businessOutcome: 'NONE' });
    expect(await readWorkerSaleStatus(account(), submission.operationId, 'cash')).toEqual({
      kind: 'saved_locally',
    });
    diagnostic.mockRestore();
  });

  it('saves an ONLINE_READY approved card sale locally before the held sync pass', async () => {
    let finishSync!: (value: { processed: number; blockReason: 'empty' }) => void;
    const submission = sale('card');
    mocks.syncUntilBlocked.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSync = resolve;
        }),
    );
    const result = await recordWorkerSale(
      input({
        sale: submission,
        startupState: 'ONLINE_READY',
        capabilities: startupCapabilities('ONLINE_READY', 'worker'),
        session: { id: ids.sessionId, state: 'active', stale: false },
      }),
    );
    expect(result).toEqual({ kind: 'saved_locally' });
    await vi.waitFor(() => expect(mocks.syncUntilBlocked).toHaveBeenCalledTimes(1));
    expect(mocks.enqueueOperation).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueOperation.mock.calls[0]![1].payload.payments[0]).toMatchObject({
      method: 'card',
      terminalApproved: true,
    });
    expect(mocks.operation).toMatchObject({ deliveryState: 'QUEUED', businessOutcome: 'NONE' });
    finishSync({ processed: 0, blockReason: 'empty' });
  });

  it('upgrades status only after the canonical outbox shows server acceptance or physical review', async () => {
    const submission = sale('cash');
    expect(await readWorkerSaleStatus(account(), submission.operationId, 'cash')).toEqual({
      kind: 'saved_locally',
    });
    mocks.operation = { deliveryState: 'DELIVERED', businessOutcome: 'ACCEPTED' };
    expect(await readWorkerSaleStatus(account(), submission.operationId, 'cash')).toEqual({
      kind: 'accepted',
    });
    mocks.operation = { deliveryState: 'DELIVERED', businessOutcome: 'REJECTED' };
    mocks.getActorResult.mockResolvedValueOnce({ resultCode: 'product_inactive' });
    expect(await readWorkerSaleStatus(account(), submission.operationId, 'cash')).toEqual({
      kind: 'needs_owner_review',
    });
    mocks.getActorResult.mockResolvedValueOnce({ resultCode: 'insufficient_stock' });
    expect(await readWorkerSaleStatus(account(), submission.operationId, 'cash')).toMatchObject({
      kind: 'needs_owner_review',
      message: expect.stringContaining('If cash was received, keep it separate'),
    });
    const cardSubmission = sale('card');
    mocks.getActorResult.mockResolvedValueOnce({ resultCode: 'product_inactive' });
    expect(await readWorkerSaleStatus(account(), cardSubmission.operationId, 'card')).toMatchObject(
      {
        kind: 'needs_owner_review',
        message: expect.stringContaining('Do not process the card payment again.'),
      },
    );
  });

  it('fails closed for CLOSING, CLOSED, and unknown online session state', async () => {
    for (const state of ['closing', 'closed', 'unknown']) {
      const result = await recordWorkerSale(
        input({
          session: { id: ids.sessionId, state, stale: false },
        }),
      );
      expect(result).toMatchObject({ kind: 'not_saved', retrySameSale: true });
      expect((result as { message?: string }).message).toContain('This sale was not recorded.');
    }
    expect(mocks.enqueueOperation).not.toHaveBeenCalled();
    expect(mocks.syncUntilBlocked).not.toHaveBeenCalled();
  });

  it('does not enqueue an approved card sale after the session closes and warns against charging again', async () => {
    const result = await recordWorkerSale(
      input({
        sale: sale('card'),
        session: { id: ids.sessionId, state: 'closing', stale: false },
      }),
    );
    expect(result).toMatchObject({
      kind: 'not_saved',
      reason: 'session_not_active',
      cardApproved: true,
      message: expect.stringContaining('Sale not recorded'),
    });
    expect((result as { message?: string }).message).toContain('Do not process the card again.');
    expect(mocks.enqueueOperation).not.toHaveBeenCalled();
  });

  it('keeps a queued operation attributed to its original Worker after account switch', async () => {
    mocks.enqueueOperation.mockImplementationOnce(async (_db, request) => {
      mocks.operation = {
        operationId: request.operationId,
        actorId: request.actorId,
        deliveryState: 'QUEUED',
        businessOutcome: 'NONE',
      };
      mocks.currentActor = '20000000-0000-4000-8000-000000000002';
    });
    expect(await recordWorkerSale(input({ sale: sale('card') }))).toMatchObject({
      kind: 'account_changed',
      message: expect.stringContaining('Do not process the card payment again.'),
    });
    expect(mocks.enqueueOperation.mock.calls[0]![1].actorId).toBe(ids.actorId);
    expect(mocks.getActorOperation).not.toHaveBeenCalled();
  });

  it('reuses the same semantic envelope values when a local save is retried', async () => {
    const prepared = sale('cash');
    await recordWorkerSale(input({ sale: prepared }));
    await recordWorkerSale(input({ sale: prepared }));
    const first = mocks.enqueueOperation.mock.calls[0]![1];
    const second = mocks.enqueueOperation.mock.calls[1]![1];
    expect(second.operationId).toBe(first.operationId);
    expect(second.clientCreatedAt).toBe(first.clientCreatedAt);
    expect(second.payload).toEqual(first.payload);
    expect(second.payload.lines.map((line: { lineId: string }) => line.lineId)).toEqual(
      first.payload.lines.map((line: { lineId: string }) => line.lineId),
    );
    expect(
      second.payload.payments.map((payment: { paymentId: string }) => payment.paymentId),
    ).toEqual(first.payload.payments.map((payment: { paymentId: string }) => payment.paymentId));
  });

  it('does not report an approved card sale as saved when durable enqueue fails', async () => {
    mocks.operation = null;
    mocks.enqueueOperation.mockRejectedValueOnce(new Error('storage unavailable'));
    const result = await recordWorkerSale(input({ sale: sale('card') }));
    expect(result).toMatchObject({
      kind: 'not_saved',
      reason: 'enqueue_failed',
      cardApproved: true,
      message: expect.stringContaining('Do not process the card again.'),
    });
    expect(result).not.toMatchObject({ kind: 'saved_locally' });
    expect(mocks.syncUntilBlocked).not.toHaveBeenCalled();
  });

  it('does not treat an accepted colliding operation as this sale after an operation ID conflict', async () => {
    const requested = sale('cash');
    mocks.operation = {
      operationId: requested.operationId,
      deliveryState: 'ACCEPTED',
      businessOutcome: 'ACCEPTED',
      payload: { ...requested.payload, totalCents: '1' },
    };
    mocks.enqueueOperation.mockRejectedValueOnce(
      new Error('Operation ID conflict: the stored semantic envelope differs.'),
    );

    const result = await recordWorkerSale(input({ sale: requested }));

    expect(result).toMatchObject({ kind: 'needs_owner_review' });
    expect(result).not.toMatchObject({ kind: 'accepted' });
    expect(mocks.getActorOperation).not.toHaveBeenCalled();
    expect(mocks.syncUntilBlocked).not.toHaveBeenCalled();
  });

  it('keeps recovery in review when a stored operation ID has a different canonical payload', async () => {
    const submission = sale('cash');
    mocks.operation = {
      operationId: submission.operationId,
      shopId: ids.shopId,
      actorId: ids.actorId,
      operationType: 'sale.create',
      payloadVersion: 2,
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
      payload: { ...submission.payload, totalCents: '1' },
    };

    const result = await readWorkerSaleRecovery(account(), submission);

    expect(result).toMatchObject({
      kind: 'needs_owner_review',
      message: expect.stringContaining('does not match this sale draft'),
    });
    expect(result).not.toMatchObject({ kind: 'accepted' });
    expect(mocks.getActorResult).not.toHaveBeenCalled();
    expect(mocks.enqueueOperation).not.toHaveBeenCalled();
  });
});
