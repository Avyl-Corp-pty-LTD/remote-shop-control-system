import { describe, expect, it } from 'vitest';
import {
  ownerOffSessionOperatingExpenseEnvelopeSchema,
  ownerOffSessionOperatingExpenseOutcomeSchema,
  ownerOffSessionOperatingExpenseInputSchema,
  ownerOperatingExpenseEnvelopeSchema,
  ownerOperatingExpenseInputSchema,
  ownerOperatingExpenseOutcomeSchema,
} from './owner-operating-expense';

const expense = {
  categoryCode: 'rent',
  amountCents: '15000',
  description: 'Shop rent for November',
  paymentSource: 'non_till',
};
const UUID = '00000000-0000-4000-8000-000000000001';

describe('Owner operating expense contract', () => {
  it('accepts supported operating categories and strict positive-cent amounts', () => {
    expect(ownerOperatingExpenseInputSchema.parse(expense)).toEqual(expense);
    expect(
      ownerOperatingExpenseInputSchema.safeParse({ ...expense, amountCents: '0' }).success,
    ).toBe(false);
    expect(
      ownerOperatingExpenseInputSchema.safeParse({ ...expense, amountCents: '1.5' }).success,
    ).toBe(false);
    expect(
      ownerOperatingExpenseInputSchema.safeParse({ ...expense, categoryCode: 'purchase_payment' })
        .success,
    ).toBe(false);
    expect(
      ownerOperatingExpenseInputSchema.safeParse({ ...expense, purchaseId: UUID }).success,
    ).toBe(false);
  });

  it('accepts only a sessionless, online, non-till off-session operation envelope', () => {
    const envelope = {
      envelopeVersion: 1,
      operationId: UUID,
      operationType: 'owner.expense.record_off_session',
      payloadVersion: 1,
      shopId: UUID,
      actorId: UUID,
      actorMembershipId: UUID,
      deviceId: UUID,
      localSequence: 2,
      shopSessionId: null,
      clientCreatedAt: '2026-11-01T10:00:00.000Z',
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload: { ...expense, expenseId: UUID },
    };
    expect(ownerOffSessionOperatingExpenseEnvelopeSchema.parse(envelope)).toEqual(envelope);
    expect(
      ownerOffSessionOperatingExpenseEnvelopeSchema.safeParse({
        ...envelope,
        shopSessionId: UUID,
      }).success,
    ).toBe(false);
    expect(
      ownerOffSessionOperatingExpenseEnvelopeSchema.safeParse({
        ...envelope,
        dependencyIds: [UUID],
      }).success,
    ).toBe(false);
    expect(
      ownerOffSessionOperatingExpenseEnvelopeSchema.safeParse({
        ...envelope,
        payload: { ...envelope.payload, paymentSource: 'till_cash' },
      }).success,
    ).toBe(false);
    expect(
      ownerOffSessionOperatingExpenseInputSchema.safeParse({
        ...expense,
        paymentSource: 'till_cash',
      }).success,
    ).toBe(false);
  });

  it('requires server accounting date and recording timestamp on accepted results', () => {
    const response = {
      kind: 'result',
      operationId: UUID,
      state: 'accepted',
      code: 'expense_recorded',
      metadata: { entity_refs: [{ type: 'expense', id: UUID }] },
      payloadHash: 'a'.repeat(64),
      receivedAt: '2026-11-01T10:00:00.000Z',
      processedAt: '2026-11-01T10:00:00.000Z',
      replayed: false,
      businessDate: '2026-11-01',
      recordedAt: '2026-11-01T10:00:00.000Z',
      sessionId: null,
      provenance: 'OFF_SESSION_OWNER',
    };
    expect(ownerOffSessionOperatingExpenseOutcomeSchema.parse(response)).toEqual(response);
    expect(
      ownerOffSessionOperatingExpenseOutcomeSchema.safeParse({
        ...response,
        businessDate: undefined,
      }).success,
    ).toBe(false);
  });

  it('requires a strict online expense.record v1 envelope with session and actor attribution', () => {
    const envelope = {
      envelopeVersion: 1,
      operationId: UUID,
      operationType: 'expense.record',
      payloadVersion: 1,
      shopId: UUID,
      actorId: UUID,
      actorMembershipId: UUID,
      deviceId: UUID,
      localSequence: 1,
      shopSessionId: UUID,
      clientCreatedAt: '2026-11-01T10:00:00.000Z',
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload: { ...expense, expenseId: UUID },
    };
    expect(ownerOperatingExpenseEnvelopeSchema.parse(envelope)).toEqual(envelope);
    expect(
      ownerOperatingExpenseEnvelopeSchema.safeParse({ ...envelope, offline: true }).success,
    ).toBe(false);
  });

  it('parses canonical result responses and rejects incomplete responses', () => {
    expect(
      ownerOperatingExpenseOutcomeSchema.parse({
        kind: 'result',
        operationId: UUID,
        state: 'accepted',
        code: 'expense_recorded',
        metadata: { entity_refs: [{ type: 'expense', id: UUID }] },
        payloadHash: 'a'.repeat(64),
        receivedAt: '2026-11-01T10:00:00.000Z',
        processedAt: '2026-11-01T10:00:00.000Z',
        replayed: false,
      }).kind,
    ).toBe('result');
    expect(
      ownerOperatingExpenseOutcomeSchema.safeParse({ kind: 'result', operationId: UUID }).success,
    ).toBe(false);
  });
});
