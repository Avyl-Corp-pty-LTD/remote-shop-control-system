import { describe, expect, it, vi } from 'vitest';
import {
  refundManagementReaders,
  refundReaderMessage,
  RefundReaderError,
} from './refund-management-readers';

function clientResult(data: unknown, error: { code?: string; message?: string } | null = null) {
  const rpc = vi.fn().mockResolvedValue({ data, error, status: error ? 400 : 200 });
  return { client: { rpc } as never, rpc };
}

describe('refund management readers', () => {
  it('validates the shop-scoped no-policy response instead of inventing an active default', async () => {
    const { client, rpc } = clientResult({ available: false, code: 'policy_not_configured' });
    await expect(
      refundManagementReaders.ownerPolicy(client, '10000000-0000-4000-8000-000000000001'),
    ).resolves.toEqual({ available: false, code: 'policy_not_configured' });
    expect(rpc).toHaveBeenCalledWith('owner_refund_policy_v1', {
      p_shop_id: '10000000-0000-4000-8000-000000000001',
    });
  });

  it('classifies PGRST202 as missing backend capability, not an empty queue', async () => {
    const { client } = clientResult(null, { code: 'PGRST202', message: 'function not found' });
    await expect(
      refundManagementReaders.ownerApprovals(client, '10000000-0000-4000-8000-000000000001'),
    ).rejects.toMatchObject({ code: 'BACKEND_CAPABILITY_MISSING' });
    expect(
      refundReaderMessage(
        new RefundReaderError(
          'BACKEND_CAPABILITY_MISSING',
          'owner_refund_approval_queue_v1:PGRST202',
        ),
        'exceptions',
      ),
    ).toMatch(/not enabled on this connected service/u);
  });

  it('distinguishes access revocation and expired sign-in from empty responses', async () => {
    const denied = clientResult(null, { code: '42501', message: 'not authorized' });
    await expect(
      refundManagementReaders.ownerPolicy(denied.client, '10000000-0000-4000-8000-000000000001'),
    ).rejects.toMatchObject({ code: 'NOT_AUTHORIZED' });
    const expired = clientResult(null, { code: 'PGRST301', message: 'JWT expired' });
    await expect(
      refundManagementReaders.workerPolicy(expired.client, '10000000-0000-4000-8000-000000000001'),
    ).rejects.toMatchObject({ code: 'SIGN_IN_EXPIRED' });
  });

  it('accepts a confirmed empty Worker request list and rejects malformed success data', async () => {
    const empty = clientResult([]);
    await expect(
      refundManagementReaders.workerRequests(empty.client, '10000000-0000-4000-8000-000000000001'),
    ).resolves.toEqual([]);
    const malformed = clientResult({ requests: [] });
    await expect(
      refundManagementReaders.workerRequests(
        malformed.client,
        '10000000-0000-4000-8000-000000000001',
      ),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('accepts the privacy-scoped Worker request shape returned by the live status RPC', async () => {
    const request = {
      requestId: '61000000-0000-4000-8000-000000000001',
      saleId: '61000000-0000-4000-8000-000000000002',
      policyVersion: 2,
      businessDate: '2026-11-10',
      payload: {
        saleId: '61000000-0000-4000-8000-000000000002',
        expectedRevision: 1,
        lines: [
          {
            sourceType: 'sale_line',
            sourceLineId: '61000000-0000-4000-8000-000000000003',
            reverseQuantityThousandths: '1000',
            returnDisposition: 'returned_sellable',
          },
        ],
        tenderInstruction: {
          cashReversalCents: '1000',
          cardReversalCents: '0',
          creditReversalCents: '0',
        },
        reimbursementInstruction: { cashCents: '0', cardCents: '0' },
        stockEffectAck: 'defer_to_count',
        reasonCode: 'customer_return',
      },
      cashAmountCents: '1000',
      escalationCode: 'owner_approval_reason',
      createdAt: '2026-11-10T07:00:00.000Z',
      expiresAt: '2026-11-11T07:00:00.000Z',
      state: 'approved',
    };
    const { client } = clientResult([request]);

    await expect(
      refundManagementReaders.workerRequests(
        client,
        '10000000-0000-4000-8000-000000000001',
      ),
    ).resolves.toEqual([request]);
  });
});
