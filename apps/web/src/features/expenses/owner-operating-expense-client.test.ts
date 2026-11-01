import { describe, expect, it } from 'vitest';
import { createOwnerOperatingExpenseEnvelope } from './owner-operating-expense-client';

describe('Owner expense envelope', () => {
  it('keeps operation, payload, session and actor identifiers stable for replay', () => {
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
    const input = {
      account,
      sessionId: 'a5000000-0000-4000-8000-000000000001',
      expense: { categoryCode: 'rent' as const, amountCents: '15000', description: 'November rent', paymentSource: 'non_till' as const },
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
});
