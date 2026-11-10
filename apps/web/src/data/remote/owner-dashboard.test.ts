import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import {
  acceptOwnerSnapshot,
  acceptOwnerReviewState,
  clearOwnerReviewIntentState,
  ownerQueryKey,
  ownerModulePrefix,
  invalidateOwnerModules,
  isDefinitiveReviewRpcError,
  ownerResponseAge,
  recordOwnerReceipt,
  reviewCashVariance,
  ownerDashboardReads,
} from './owner-dashboard';

describe('Owner query safety', () => {
  beforeEach(() => clearOwnerReviewIntentState());
  it('scopes keys to shop, auth generation, module, and parameters', () => {
    expect(ownerQueryKey('shop', 3, 'sales', '7')).toEqual(['owner', 'shop', 3, 'sales', '7']);
    expect(ownerQueryKey('shop', 4, 'sales', '7')).not.toEqual(
      ownerQueryKey('shop', 3, 'sales', '7'),
    );
  });

  it('invalidates all Attention parameter variants within only the current shop and generation', async () => {
    const client = new QueryClient();
    const variants = [
      ownerQueryKey('shop-prefix', 4, 'attention', { limit: 5 }),
      ownerQueryKey('shop-prefix', 4, 'attention', { limit: 50 }),
      ownerQueryKey('shop-prefix', 4, 'attention', { limit: 50, cursor: 'next' }),
    ];
    const untouched = [
      ownerQueryKey('other-shop', 4, 'attention', { limit: 50 }),
      ownerQueryKey('shop-prefix', 5, 'attention', { limit: 50 }),
      ownerQueryKey('shop-prefix', 4, 'cash', { limit: 50 }),
    ];
    for (const key of [...variants, ...untouched]) client.setQueryData(key, { cached: true });

    await invalidateOwnerModules(client, 'shop-prefix', 4, ['attention']);

    for (const key of variants) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    for (const key of untouched) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
    expect(ownerModulePrefix('shop-prefix', 4, 'attention')).toEqual([
      'owner',
      'shop-prefix',
      4,
      'attention',
    ]);
    client.clear();
  });

  it.each([
    ['42501', { code: '42501' }, true],
    ['22023', { code: '22023' }, true],
    ['P0001', { code: 'P0001' }, true],
    ['PostgREST 4xx', { status: 406, code: 'PGRST116' }, true],
    ['network timeout', new Error('network timeout'), false],
    ['uncertain 5xx', { status: 503, code: 'P0001' }, false],
  ] as const)('classifies %s consistently as definitive=%s', (_label, error, expected) => {
    expect(isDefinitiveReviewRpcError(error)).toBe(expected);
  });

  it('does not let an older asOf snapshot replace accepted data', () => {
    const key = ownerQueryKey('shop-monotonic', 1, 'home');
    const newer = { asOf: '2026-10-16T10:00:00Z', marker: 'new' };
    const older = { asOf: '2026-10-16T09:59:00Z', marker: 'old' };
    expect(acceptOwnerSnapshot(key, newer, undefined)).toBe(newer);
    expect(acceptOwnerSnapshot(key, older, newer)).toBe(newer);
  });

  it('accepts cash review state by monotonic revision within shop, auth generation, and count', () => {
    clearOwnerReviewIntentState();
    const key = ownerQueryKey('shop-review-order', 7, 'cash-review-state', { countId: 'count-a' });
    const revision4: { revision: number; disposition: 'REVIEWED' | 'REOPENED' } = {
      revision: 4,
      disposition: 'REVIEWED',
    };
    const revision3: { revision: number; disposition: 'REVIEWED' | 'REOPENED' } = {
      revision: 3,
      disposition: 'REOPENED',
    };
    expect(acceptOwnerReviewState(key, revision4, undefined)).toBe(revision4);
    expect(acceptOwnerReviewState(key, revision3, revision4)).toBe(revision4);
    expect(
      acceptOwnerReviewState(
        ownerQueryKey('shop-review-order', 8, 'cash-review-state', { countId: 'count-a' }),
        revision3,
        undefined,
      ),
    ).toBe(revision3);
    expect(
      acceptOwnerReviewState(
        ownerQueryKey('shop-review-order', 7, 'cash-review-state', { countId: 'count-b' }),
        revision3,
        undefined,
      ),
    ).toBe(revision3);
  });

  it('reuses a cash review command id after an ambiguous response and discards replay snapshots', async () => {
    const random = vi
      .spyOn(crypto, 'randomUUID')
      .mockReturnValue('d584d78b-3695-4210-aadf-213304c43e4a');
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'network timeout' } })
      .mockResolvedValueOnce({
        data: {
          outcome: 'ACCEPTED',
          code: 'accepted',
          revision: 1,
          current: {
            revision: 1,
            disposition: 'REVIEWED',
            status: 'CLOSED',
            actor_user_id: '5a3e1ad4-5b07-4918-a62a-eaeb4c979590',
            recorded_at: '2026-10-16T10:00:00.000Z',
            supersedes_revision: null,
          },
        },
        error: null,
      });
    const client = { rpc } as never;
    const input = {
      shopId: 'shop',
      generation: 3,
      sessionId: 'session',
      closingAttemptSeq: 4,
      countId: 'count',
      disposition: 'REVIEWED' as const,
      expectedRevision: 0,
    };
    await expect(reviewCashVariance(client, input)).rejects.toThrow('network timeout');
    const result = await reviewCashVariance(client, input);
    expect(rpc.mock.calls[0]?.[1]).toMatchObject({
      p_review_command_id: 'd584d78b-3695-4210-aadf-213304c43e4a',
    });
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({
      p_review_command_id: 'd584d78b-3695-4210-aadf-213304c43e4a',
    });
    expect(result).toEqual({ outcome: 'ACCEPTED', code: 'accepted', revision: 1 });
    expect(result).not.toHaveProperty('current');
    expect(random).toHaveBeenCalledOnce();
    random.mockRestore();
  });

  it.each([
    ['42501', { code: '42501' }, true],
    ['22023', { code: '22023' }, true],
    ['P0001', { code: 'P0001' }, true],
    ['PostgREST 4xx', { status: 406, code: 'PGRST116' }, true],
    ['network timeout', new Error('network timeout'), false],
    ['uncertain 5xx', { status: 503, code: 'P0001' }, false],
  ] as const)(
    '%s command-id behavior follows the shared definitive classifier',
    async (_label, error, definitive) => {
      const random = vi
        .spyOn(crypto, 'randomUUID')
        .mockReturnValueOnce('d584d78b-3695-4210-aadf-213304c43e4a')
        .mockReturnValueOnce('a4a4a4a4-3695-4210-aadf-213304c43e4a');
      const rpc = vi
        .fn()
        .mockResolvedValueOnce({ data: null, error })
        .mockResolvedValueOnce({
          data: { outcome: 'ACCEPTED', code: 'accepted', revision: 1 },
          error: null,
        });
      const input = {
        shopId: `shop-error-${_label}`,
        generation: 9,
        sessionId: 'session',
        closingAttemptSeq: 4,
        countId: `count-error-${_label}`,
        disposition: 'REVIEWED' as const,
        expectedRevision: 0,
      };
      await expect(reviewCashVariance({ rpc } as never, input)).rejects.toBeTruthy();
      await reviewCashVariance({ rpc } as never, input);
      const ids = rpc.mock.calls.map(([, args]) => args.p_review_command_id);
      expect(ids[0]).toBe('d584d78b-3695-4210-aadf-213304c43e4a');
      expect(ids[1] === ids[0]).toBe(!definitive);
      expect(random).toHaveBeenCalledTimes(definitive ? 2 : 1);
      random.mockRestore();
    },
  );

  it('clears a cash review command id after a definitive RPC rejection', async () => {
    const random = vi
      .spyOn(crypto, 'randomUUID')
      .mockReturnValueOnce('d584d78b-3695-4210-aadf-213304c43e4a')
      .mockReturnValueOnce('a4a4a4a4-3695-4210-aadf-213304c43e4a');
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'invalid command' } })
      .mockResolvedValueOnce({
        data: {
          outcome: 'ACCEPTED',
          code: 'accepted',
          revision: 1,
          current: { revision: 1, disposition: 'REVIEWED', status: 'CLOSED' },
        },
        error: null,
      });
    const client = { rpc } as never;
    const input = {
      shopId: 'shop-terminal',
      generation: 3,
      sessionId: 'session',
      closingAttemptSeq: 4,
      countId: 'count-terminal',
      disposition: 'REVIEWED' as const,
      expectedRevision: 0,
    };

    await expect(reviewCashVariance(client, input)).rejects.toThrow('invalid command');
    await reviewCashVariance(client, input);
    expect(rpc.mock.calls.map(([, args]) => args.p_review_command_id)).toEqual([
      'd584d78b-3695-4210-aadf-213304c43e4a',
      'a4a4a4a4-3695-4210-aadf-213304c43e4a',
    ]);
    expect(random).toHaveBeenCalledTimes(2);
    random.mockRestore();
  });

  it.each([
    ['ACCEPTED', 'accepted', 1],
    ['REJECTED', 'disposition_stale', null],
    ['CONFLICT', 'command_id_conflict', null],
  ] as const)(
    '%s parsed terminal data clears its command id for a new deliberate intent',
    async (outcome, code, revision) => {
      const ids = ['d584d78b-3695-4210-aadf-213304c43e4a', 'a4a4a4a4-3695-4210-aadf-213304c43e4a'];
      const random = vi
        .spyOn(crypto, 'randomUUID')
        .mockImplementation(
          () => ids.shift()! as `${string}-${string}-${string}-${string}-${string}`,
        );
      const rpc = vi
        .fn()
        .mockResolvedValueOnce({ data: { outcome, code, revision }, error: null })
        .mockResolvedValueOnce({
          data: { outcome: 'ACCEPTED', code: 'accepted', revision: 2 },
          error: null,
        });
      const client = { rpc } as never;
      const input = {
        shopId: `shop-${outcome}`,
        generation: 8,
        sessionId: 'session',
        closingAttemptSeq: 4,
        countId: `count-${outcome}`,
        disposition: 'REVIEWED' as const,
        expectedRevision: 1,
      };

      await expect(reviewCashVariance(client, input)).resolves.toMatchObject({
        outcome,
        code,
        revision,
      });
      await reviewCashVariance(client, input);
      expect(rpc.mock.calls.map(([, args]) => args.p_review_command_id)).toEqual([
        'd584d78b-3695-4210-aadf-213304c43e4a',
        'a4a4a4a4-3695-4210-aadf-213304c43e4a',
      ]);
      expect(random).toHaveBeenCalledTimes(2);
      random.mockRestore();
    },
  );

  it('uses monotonic receipt-time response age boundaries and starts unknown', () => {
    const key = ownerQueryKey('shop-age', 1, 'activity');
    expect(ownerResponseAge(key, 50_000)).toBe('UNKNOWN');
    const data = { asOf: '2026-10-16T10:00:00Z' };
    acceptOwnerSnapshot(key, data, undefined);
    recordOwnerReceipt(key, data.asOf, 10_000);
    expect(ownerResponseAge(key, 70_000)).toBe('CURRENT');
    expect(ownerResponseAge(key, 70_001)).toBe('RECENT');
    expect(ownerResponseAge(key, 310_001)).toBe('STALE');
  });
});

describe('Owner Operations workforce reader', () => {
  it('calls the shop-scoped RPC and validates display-safe recorded facts', async () => {
    const payload = {
      asOf: '2026-11-10T08:00:00.000Z',
      status: 'AVAILABLE',
      shopId: '10000000-0000-4000-8000-000000000001',
      workers: [
        {
          workerUserId: '20000000-0000-4000-8000-000000000001',
          displayName: 'Local Worker',
          lastSignedInAt: null,
          latestSession: null,
          lastActivityAt: null,
        },
      ],
    };
    const rpc = vi.fn().mockResolvedValue({ data: payload, error: null });
    await expect(
      ownerDashboardReads.operationsWorkforceV1({ rpc } as never, payload.shopId),
    ).resolves.toEqual(payload);
    expect(rpc).toHaveBeenCalledWith('owner_operations_workforce_v1', {
      p_shop_id: payload.shopId,
    });
  });

  it('rejects a workforce response that contains unapproved Auth metadata', async () => {
    const payload = {
      asOf: '2026-11-10T08:00:00.000Z',
      status: 'AVAILABLE',
      shopId: '10000000-0000-4000-8000-000000000001',
      workers: [
        {
          workerUserId: '20000000-0000-4000-8000-000000000001',
          displayName: 'Local Worker',
          lastSignedInAt: null,
          latestSession: null,
          lastActivityAt: null,
          email: 'worker@example.test',
        },
      ],
    };
    const rpc = vi.fn().mockResolvedValue({ data: payload, error: null });
    await expect(
      ownerDashboardReads.operationsWorkforceV1({ rpc } as never, payload.shopId),
    ).rejects.toThrow();
  });
});
