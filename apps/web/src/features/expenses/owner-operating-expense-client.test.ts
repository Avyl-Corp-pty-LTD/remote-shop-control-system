import { describe, expect, it, vi } from 'vitest';
import {
  createOwnerOffSessionOperatingExpenseEnvelope,
  createOwnerOperatingExpenseEnvelope,
  createOwnerExpenseCorrectionEnvelope,
  submitOwnerOffSessionOperatingExpense,
  submitOwnerExpenseCorrection,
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
  it('creates a stable, sessionless correction envelope with the exact correction intent', () => {
    const input = {
      account,
      correction: {
        originalExpenseId: 'a7000000-0000-4000-8000-000000000010',
        correctionType: 'amount_correction' as const,
        reason: 'Supplier invoice was understated',
        correctedAmountCents: '9223372036854775807',
      },
      operationId: 'a6000000-0000-4000-8000-000000000010',
      localSequence: 110,
      now: new Date('2026-11-02T10:00:00.000Z'),
    };
    const first = createOwnerExpenseCorrectionEnvelope(input);
    const retry = createOwnerExpenseCorrectionEnvelope(input);
    expect(retry).toEqual(first);
    expect(first.operationType).toBe('owner.expense.correct');
    expect(first.shopSessionId).toBeNull();
    expect(first.dependencyIds).toEqual([]);
    expect(
      'correctedAmountCents' in first.payload ? first.payload.correctedAmountCents : null,
    ).toBe('9223372036854775807');
  });

  it('submits a correction through the canonical Owner RPC and validates its operation result', async () => {
    const envelope = createOwnerExpenseCorrectionEnvelope({
      account,
      correction: {
        originalExpenseId: 'a7000000-0000-4000-8000-000000000011',
        correctionType: 'category_correction',
        reason: 'Utilities were classified as rent',
        correctedCategoryCode: 'utilities',
      },
      operationId: 'a6000000-0000-4000-8000-000000000011',
      localSequence: 111,
      now: new Date('2026-11-02T10:00:00.000Z'),
    });
    const response = {
      kind: 'result',
      operationId: envelope.operationId,
      state: 'accepted',
      code: 'expense_corrected',
      metadata: {
        entity_refs: [{ type: 'expense_correction', id: 'a8000000-0000-4000-8000-000000000011' }],
      },
      payloadHash: 'b'.repeat(64),
      receivedAt: '2026-11-02T10:00:00.000Z',
      processedAt: '2026-11-02T10:00:00.000Z',
      replayed: false,
    };
    const rpc = vi.fn().mockResolvedValue({ data: response, error: null });
    await expect(submitOwnerExpenseCorrection({ rpc } as never, envelope)).resolves.toEqual(
      response,
    );
    expect(rpc).toHaveBeenCalledWith('owner_correct_expense_v1', { p_envelope: envelope });
  });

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
