import {
  ownerOffSessionOperatingExpenseEnvelopeSchema,
  ownerOffSessionOperatingExpenseInputSchema,
  ownerOffSessionOperatingExpenseOutcomeSchema,
  ownerOperatingExpenseEnvelopeSchema,
  ownerOperatingExpenseInputSchema,
  ownerOperatingExpenseOutcomeSchema,
  ownerExpenseCorrectionEnvelopeSchema,
  ownerExpenseCorrectionOutcomeSchema,
  ownerExpenseCorrectionPayloadSchema,
  type OwnerOperatingExpenseEnvelope,
  type OwnerOperatingExpenseInput,
  type OwnerOperatingExpenseOutcome,
  type OwnerOffSessionOperatingExpenseEnvelope,
  type OwnerOffSessionOperatingExpenseInput,
  type OwnerOffSessionOperatingExpenseOutcome,
  type OwnerExpenseCorrectionEnvelope,
  type OwnerExpenseCorrectionOutcome,
  type OwnerExpenseCorrectionPayload,
} from '@avyl/sync-contracts';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { SafeAccountContext } from '../../startup/startup-coordinator';
import type { Database } from '../../data/remote/database.types';

export function createOwnerOperatingExpenseEnvelope(input: {
  account: SafeAccountContext;
  sessionId: string;
  expense: OwnerOperatingExpenseInput;
  operationId?: string;
  expenseId?: string;
  localSequence?: number;
  now?: Date;
}): OwnerOperatingExpenseEnvelope {
  const expense = ownerOperatingExpenseInputSchema.parse(input.expense);
  return ownerOperatingExpenseEnvelopeSchema.parse({
    envelopeVersion: 1,
    operationId: input.operationId ?? crypto.randomUUID(),
    operationType: 'expense.record',
    payloadVersion: 1,
    shopId: input.account.shopId,
    actorId: input.account.userId,
    actorMembershipId: input.account.membershipId,
    deviceId: input.account.deviceId,
    localSequence: input.localSequence ?? Date.now(),
    shopSessionId: input.sessionId,
    clientCreatedAt: (input.now ?? new Date()).toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: { ...expense, expenseId: input.expenseId ?? crypto.randomUUID() },
  });
}

export async function submitOwnerOperatingExpense(
  client: SupabaseClient<Database>,
  envelope: OwnerOperatingExpenseEnvelope,
): Promise<OwnerOperatingExpenseOutcome> {
  const validated = ownerOperatingExpenseEnvelopeSchema.parse(envelope);
  const { data, error } = await client.rpc('owner_record_operating_expense_v1', {
    p_envelope: validated,
  });
  if (error) throw new Error(error.code === '42501' ? 'authorization_denied' : error.message);
  return ownerOperatingExpenseOutcomeSchema.parse(data);
}

export function parseOwnerOperatingExpenseInput(value: unknown): OwnerOperatingExpenseInput {
  return ownerOperatingExpenseInputSchema.parse(value);
}

export function createOwnerOffSessionOperatingExpenseEnvelope(input: {
  account: SafeAccountContext;
  expense: OwnerOffSessionOperatingExpenseInput;
  operationId?: string;
  expenseId?: string;
  localSequence?: number;
  now?: Date;
}): OwnerOffSessionOperatingExpenseEnvelope {
  const expense = ownerOffSessionOperatingExpenseInputSchema.parse(input.expense);
  return ownerOffSessionOperatingExpenseEnvelopeSchema.parse({
    envelopeVersion: 1,
    operationId: input.operationId ?? crypto.randomUUID(),
    operationType: 'owner.expense.record_off_session',
    payloadVersion: 1,
    shopId: input.account.shopId,
    actorId: input.account.userId,
    actorMembershipId: input.account.membershipId,
    deviceId: input.account.deviceId,
    localSequence: input.localSequence ?? Date.now(),
    shopSessionId: null,
    clientCreatedAt: (input.now ?? new Date()).toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: { ...expense, expenseId: input.expenseId ?? crypto.randomUUID() },
  });
}

export async function submitOwnerOffSessionOperatingExpense(
  client: SupabaseClient<Database>,
  envelope: OwnerOffSessionOperatingExpenseEnvelope,
): Promise<OwnerOffSessionOperatingExpenseOutcome> {
  const validated = ownerOffSessionOperatingExpenseEnvelopeSchema.parse(envelope);
  const { data, error } = await client.rpc('owner_record_off_session_expense_v1', {
    p_envelope: validated,
  });
  if (error) throw new Error(error.code === '42501' ? 'authorization_denied' : error.message);
  return ownerOffSessionOperatingExpenseOutcomeSchema.parse(data);
}

export function createOwnerExpenseCorrectionEnvelope(input: {
  account: SafeAccountContext;
  correction: OwnerExpenseCorrectionPayload;
  operationId?: string;
  localSequence?: number;
  now?: Date;
}): OwnerExpenseCorrectionEnvelope {
  const correction = ownerExpenseCorrectionPayloadSchema.parse(input.correction);
  return ownerExpenseCorrectionEnvelopeSchema.parse({
    envelopeVersion: 1,
    operationId: input.operationId ?? crypto.randomUUID(),
    operationType: 'owner.expense.correct',
    payloadVersion: 1,
    shopId: input.account.shopId,
    actorId: input.account.userId,
    actorMembershipId: input.account.membershipId,
    deviceId: input.account.deviceId,
    localSequence: input.localSequence ?? Date.now(),
    shopSessionId: null,
    clientCreatedAt: (input.now ?? new Date()).toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: correction,
  });
}

export async function submitOwnerExpenseCorrection(
  client: SupabaseClient<Database>,
  envelope: OwnerExpenseCorrectionEnvelope,
): Promise<OwnerExpenseCorrectionOutcome> {
  const validated = ownerExpenseCorrectionEnvelopeSchema.parse(envelope);
  const { data, error } = await client.rpc('owner_correct_expense_v1', {
    p_envelope: validated,
  });
  if (error) throw new Error(error.code === '42501' ? 'authorization_denied' : error.message);
  return ownerExpenseCorrectionOutcomeSchema.parse(data);
}
