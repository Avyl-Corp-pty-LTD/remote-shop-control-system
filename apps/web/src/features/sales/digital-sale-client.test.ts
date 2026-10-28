import { describe, expect, it } from 'vitest';
import { makeDigitalSaleAttempt } from './digital-sale-client';

const account = {
  userId: '10000000-0000-4000-8000-000000000001',
  shopId: '20000000-0000-4000-8000-000000000001',
  membershipId: '30000000-0000-4000-8000-000000000001',
  role: 'worker',
  deviceId: '40000000-0000-4000-8000-000000000001',
  shopName: 'Test Shop',
  verifiedAt: '2026-10-28T10:00:00.000Z',
  authGeneration: 1,
} as never;

describe('Digital sale payment envelope', () => {
  it('requires an explicit terminal approval attestation and preserves it in the canonical card payload', () => {
    const input = {
      operationId: '50000000-0000-4000-8000-000000000001',
      productId: '60000000-0000-4000-8000-000000000001',
      amountCents: 2550n,
      account,
      sessionId: '70000000-0000-4000-8000-000000000001',
      localSequence: 1,
      paymentMethod: 'card' as const,
    };
    expect(() => makeDigitalSaleAttempt(input)).toThrow(/external card terminal approved/u);
    const attempt = makeDigitalSaleAttempt({ ...input, cardTerminalApproved: true });
    expect(attempt.envelope.payload).toMatchObject({
      payments: [{ method: 'card', amountCents: '2550', terminalApproved: true }],
    });
  });
});
