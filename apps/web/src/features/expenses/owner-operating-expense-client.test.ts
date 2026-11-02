import { describe, expect, it, vi } from 'vitest';
import {
  createOwnerOffSessionOperatingExpenseEnvelope,
  createOwnerOperatingExpenseEnvelope,
  submitOwnerOffSessionOperatingExpense,
} from './owner-operating-expense-client';

const account = {
  userId: 'a1000000-0000-4000-8000-000000000001',
  shopId: 'a2000000-0000-4000-8000-000000000001',
  membershipId: 'a3000000-0000-4000-8000-000000000001',
  role: 'owner' as const,
  deviceId: 'a4000000-0000-4000-8000-000000000001',
  shopName: 'Shop A',
  verifiedAt: '2026-11-01T10:00:00.000Z',
  authGeneration: 1,
};

describe('Owner expense envelope', () => {
  it('keeps operation, payload, session and actor identifiers stable for replay', () => {
    const input = {
      account,
      sessionId: 'a5000000-0000-4000-8000-000000000001',
      expense: {
        categoryCode: 'rent' as const,
        amountCents: '15000',
        description: 'November rent',
        paymentSource: 'non_till' as const,
      },
      operationId: 'a6000000-0000-4000-8000-000000000001',
      expenseId: 'a7000000-0000-4000-8000-000000000001',
      localSequence: 42,
      now: new Date('2026-11-01T10:00:00.000Z'),
    };
    const first = createOwnerOperatingExpenseEnvelope(input);
    const retry = createOwnerOperatingExpenseEnvelope(input);
    expect(retry).toEqual(first);
    expect(first.shopSessionId).toBe(input.sessionId);
    expect(first.payload.expenseId).toBe(input.expenseId);
    expect(first.operationId).toBe(input.operationId);
  });

  it('creates a sessionless non-till envelope with empty dependencies and stable replay identity', () => {
    const input = {
      account,
      expense: {
        categoryCode: 'rent' as const,
        amountCents: '15000',
        description: 'November rent',
        paymentSource: 'non_till' as const,
      },
      operationId: 'a6000000-0000-4000-8000-000000000002',
      expenseId: 'a7000000-0000-4000-8000-000000000002',
      localSequence: 43,
      now: new Date('2026-11-01T10:00:00.000Z'),
    };
    const first = createOwnerOffSessionOperatingExpenseEnvelope(input);
    const retry = createOwnerOffSessionOperatingExpenseEnvelope(input);
    expect(retry).toEqual(first);
    expect(first.operationType).toBe('owner.expense.record_off_session');
    expect(first.shopSessionId).toBeNull();
    expect(first.dependencyIds).toEqual([]);
    expect(first.payload.paymentSource).toBe('non_till');
    expect(first.payload.expenseId).toBe(input.expenseId);
  });

  it('submits only through the authenticated Owner off-session RPC and parses server date fields', async () => {
    const envelope = createOwnerOffSessionOperatingExpenseEnvelope({
      account,
      expense: {
        categoryCode: 'rent',
        amountCents: '15000',
        description: 'November rent',
        paymentSource: 'non_till',
      },
      operationId: 'a6000000-0000-4000-8000-000000000003',
      expenseId: 'a7000000-0000-4000-8000-000000000003',
      localSequence: 44,
      now: new Date('2026-11-01T10:00:00.000Z'),
    });
    const response = {
      kind: 'result',
      operationId: envelope.operationId,
      state: 'accepted',
      code: 'expense_recorded',
      metadata: { entity_refs: [{ type: 'expense', id: envelope.payload.expenseId }] },
      payloadHash: 'a'.repeat(64),
      receivedAt: '2026-11-01T10:00:00.000Z',
      processedAt: '2026-11-01T10:00:00.000Z',
      replayed: false,
      businessDate: '2026-11-01',
      recordedAt: '2026-11-01T10:00:00.000Z',
      sessionId: null,
      provenance: 'OFF_SESSION_OWNER',
    };
    const rpc = vi.fn().mockResolvedValue({ data: response, error: null });
    const client = { rpc } as never;
    await expect(submitOwnerOffSessionOperatingExpense(client, envelope)).resolves.toEqual(
      response,
    );
    expect(rpc).toHaveBeenCalledWith('owner_record_off_session_expense_v1', {
      p_envelope: envelope,
    });
  });
});
