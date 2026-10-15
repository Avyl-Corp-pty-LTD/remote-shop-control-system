import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './database.types';
import {
  fetchOwnerExpenseAttentionPage,
  OwnerExpenseAttentionError,
  ownerExpenseAttentionPageSchema,
} from './owner-expense-attention';

const shopId = '10000000-0000-4000-8000-000000000001';
const row = (overrides: Record<string, unknown> = {}) => ({
  operationId: '20000000-0000-4000-8000-000000000001',
  amountCents: '1250',
  categoryCode: 'purchase_transport',
  categoryLabel: 'Purchase transport',
  sessionId: '30000000-0000-4000-8000-000000000001',
  businessDate: '2026-10-12',
  state: 'needs_attention',
  resultCode: 'session_not_active',
  clientCreatedAt: '2026-10-12T08:00:00+00:00',
  receivedAt: '2026-10-12T18:54:24.84562+00:00',
  processedAt: '2026-10-12T18:54:24.84562+00:00',
  ...overrides,
});
const page = (rows: unknown[] = [row()], extra: Record<string, unknown> = {}) => ({
  rows,
  hasMore: false,
  totalCount: String(rows.length),
  nextCursor: null,
  ...extra,
});
const clientReturning = (data: unknown, error: unknown = null) => {
  const rpc = vi.fn().mockResolvedValue({ data, error });
  return { client: { rpc } as unknown as SupabaseClient<Database>, rpc };
};

describe('Owner expense attention contract', () => {
  it('parses a keyset page with exact amounts and a microsecond cursor', () => {
    const parsed = ownerExpenseAttentionPageSchema.parse(
      page([row()], {
        hasMore: true,
        nextCursor: {
          receivedAt: '2026-10-12T18:54:24.84562+00:00',
          operationId: '20000000-0000-4000-8000-000000000001',
        },
      }),
    );
    expect(parsed.rows[0]!.amountCents).toBe('1250');
    expect(parsed.nextCursor?.receivedAt).toBe('2026-10-12T18:54:24.84562+00:00');
  });

  it.each([
    ['an extra payload field', row({ description: 'Other: private note' })],
    ['an actor field', row({ actorId: '40000000-0000-4000-8000-000000000001' })],
    ['a zero amount', row({ amountCents: '0' })],
    ['a non-canonical amount', row({ amountCents: '12.50' })],
    ['an unknown reason', row({ resultCode: 'invalid_payload' })],
    ['a rejected state', row({ state: 'rejected' })],
    ['an unknown category', row({ categoryCode: 'mystery' })],
  ])('refuses a row with %s', (_label, bad) => {
    expect(ownerExpenseAttentionPageSchema.safeParse(page([bad])).success).toBe(false);
  });

  it('requests one page and forwards the keyset cursor exactly as received', async () => {
    const { client, rpc } = clientReturning(page());
    await fetchOwnerExpenseAttentionPage(client, shopId, {
      receivedAt: '2026-10-12T18:54:24.84562+00:00',
      operationId: '20000000-0000-4000-8000-000000000009',
    });
    expect(rpc).toHaveBeenCalledWith('list_owner_expense_attention', {
      p_shop_id: shopId,
      p_limit: 50,
      p_after_received_at: '2026-10-12T18:54:24.84562+00:00',
      p_after_operation_id: '20000000-0000-4000-8000-000000000009',
    });
    const first = clientReturning(page());
    await fetchOwnerExpenseAttentionPage(first.client, shopId);
    expect(first.rpc).toHaveBeenCalledWith('list_owner_expense_attention', {
      p_shop_id: shopId,
      p_limit: 50,
    });
  });

  it('fails closed on a server error or a malformed response', async () => {
    await expect(
      fetchOwnerExpenseAttentionPage(clientReturning(null, { message: 'x' }).client, shopId),
    ).rejects.toBeInstanceOf(OwnerExpenseAttentionError);
    await expect(
      fetchOwnerExpenseAttentionPage(clientReturning({ rows: 'no' }).client, shopId),
    ).rejects.toBeInstanceOf(OwnerExpenseAttentionError);
  });
});
