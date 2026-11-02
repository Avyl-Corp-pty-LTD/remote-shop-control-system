import { z } from 'zod';

export const OWNER_OPERATING_EXPENSE_CATEGORIES = [
  'purchase_transport',
  'utilities',
  'repairs_maintenance',
  'supplies',
  'bank_charges',
  'other',
  'rent',
  'wages',
  'security',
  'communications',
] as const;

export const ownerOperatingExpenseInputSchema = z
  .object({
    categoryCode: z.enum(OWNER_OPERATING_EXPENSE_CATEGORIES),
    amountCents: z
      .string()
      .regex(/^[1-9]\d{0,18}$/u)
      .refine((value) => {
        try {
          return BigInt(value) <= (1n << 63n) - 1n;
        } catch {
          return false;
        }
      }),
    description: z.string().trim().min(1).max(200),
    paymentSource: z.enum(['till_cash', 'non_till']),
  })
  .strict();

export const ownerOperatingExpenseEnvelopeSchema = z
  .object({
    envelopeVersion: z.literal(1),
    operationId: z.string().uuid(),
    operationType: z.literal('expense.record'),
    payloadVersion: z.literal(1),
    shopId: z.string().uuid(),
    actorId: z.string().uuid(),
    deviceId: z.string().uuid(),
    localSequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    shopSessionId: z.string().uuid(),
    clientCreatedAt: z.string().datetime({ offset: true }),
    timezone: z.literal('Africa/Johannesburg'),
    dependencyIds: z.array(z.string().uuid()).max(16),
    payload: ownerOperatingExpenseInputSchema.extend({ expenseId: z.string().uuid() }),
    actorMembershipId: z.string().uuid().optional(),
    clientAppVersion: z.string().max(128).optional(),
  })
  .strict();

export const ownerOperatingExpenseOutcomeSchema = z
  .object({
    kind: z.literal('result'),
    operationId: z.string().uuid(),
    state: z.enum(['awaiting_dependencies', 'accepted', 'rejected', 'needs_attention']),
    code: z.string().min(1),
    metadata: z
      .object({
        entity_refs: z
          .array(z.object({ type: z.string(), id: z.string().uuid() }).strict())
          .optional(),
      })
      .strict(),
    payloadHash: z.string().regex(/^[0-9a-f]{64}$/u),
    receivedAt: z.string().datetime({ offset: true }),
    processedAt: z.string().datetime({ offset: true }),
    replayed: z.boolean(),
  })
  .strict()
  .or(
    z
      .object({
        kind: z.literal('conflict'),
        operationId: z.string().uuid(),
        code: z.literal('operation_id_conflict'),
      })
      .strict(),
  );
export type OwnerOperatingExpenseInput = z.infer<typeof ownerOperatingExpenseInputSchema>;
export type OwnerOperatingExpenseEnvelope = z.infer<typeof ownerOperatingExpenseEnvelopeSchema>;
export type OwnerOperatingExpenseOutcome = z.infer<typeof ownerOperatingExpenseOutcomeSchema>;

export const ownerOffSessionOperatingExpenseInputSchema = ownerOperatingExpenseInputSchema
  .extend({ paymentSource: z.literal('non_till') })
  .strict();

export const ownerOffSessionOperatingExpenseEnvelopeSchema = z
  .object({
    envelopeVersion: z.literal(1),
    operationId: z.string().uuid(),
    operationType: z.literal('owner.expense.record_off_session'),
    payloadVersion: z.literal(1),
    shopId: z.string().uuid(),
    actorId: z.string().uuid(),
    actorMembershipId: z.string().uuid(),
    deviceId: z.string().uuid(),
    localSequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    shopSessionId: z.null(),
    clientCreatedAt: z.string().datetime({ offset: true }),
    timezone: z.literal('Africa/Johannesburg'),
    dependencyIds: z.tuple([]),
    payload: ownerOffSessionOperatingExpenseInputSchema.extend({ expenseId: z.string().uuid() }),
    clientAppVersion: z.string().max(128).optional(),
  })
  .strict();

const offSessionResultBase = {
  kind: z.literal('result'),
  operationId: z.string().uuid(),
  code: z.string().min(1),
  metadata: z
    .object({
      entity_refs: z
        .array(z.object({ type: z.string(), id: z.string().uuid() }).strict())
        .optional(),
    })
    .strict(),
  payloadHash: z.string().regex(/^[0-9a-f]{64}$/u),
  receivedAt: z.string().datetime({ offset: true }),
  processedAt: z.string().datetime({ offset: true }),
  replayed: z.boolean(),
} as const;

export const ownerOffSessionOperatingExpenseOutcomeSchema = z.union([
  z
    .object({
      ...offSessionResultBase,
      state: z.literal('accepted'),
      businessDate: z.string().date(),
      recordedAt: z.string().datetime({ offset: true }),
      sessionId: z.null(),
      provenance: z.literal('OFF_SESSION_OWNER'),
    })
    .strict(),
  z
    .object({
      ...offSessionResultBase,
      state: z.enum(['awaiting_dependencies', 'rejected', 'needs_attention']),
    })
    .strict(),
  z
    .object({
      kind: z.literal('conflict'),
      operationId: z.string().uuid(),
      code: z.literal('operation_id_conflict'),
    })
    .strict(),
]);

export type OwnerOffSessionOperatingExpenseInput = z.infer<
  typeof ownerOffSessionOperatingExpenseInputSchema
>;
export type OwnerOffSessionOperatingExpenseEnvelope = z.infer<
  typeof ownerOffSessionOperatingExpenseEnvelopeSchema
>;
export type OwnerOffSessionOperatingExpenseOutcome = z.infer<
  typeof ownerOffSessionOperatingExpenseOutcomeSchema
>;

export const OWNER_EXPENSE_CORRECTION_TYPES = [
  'erroneous_reversal',
  'duplicate_reversal',
  'category_correction',
  'amount_correction',
] as const;

const correctionReasonSchema = z.string().trim().min(1).max(200);
const correctedAmountSchema = z
  .string()
  .regex(/^[1-9]\d{0,18}$/u)
  .refine((value) => BigInt(value) <= (1n << 63n) - 1n);

export const ownerExpenseCorrectionPayloadSchema = z.discriminatedUnion('correctionType', [
  z
    .object({
      originalExpenseId: z.string().uuid(),
      correctionType: z.literal('erroneous_reversal'),
      reason: correctionReasonSchema,
    })
    .strict(),
  z
    .object({
      originalExpenseId: z.string().uuid(),
      correctionType: z.literal('duplicate_reversal'),
      reason: correctionReasonSchema,
    })
    .strict(),
  z
    .object({
      originalExpenseId: z.string().uuid(),
      correctionType: z.literal('category_correction'),
      reason: correctionReasonSchema,
      correctedCategoryCode: z.enum(OWNER_OPERATING_EXPENSE_CATEGORIES),
    })
    .strict(),
  z
    .object({
      originalExpenseId: z.string().uuid(),
      correctionType: z.literal('amount_correction'),
      reason: correctionReasonSchema,
      correctedAmountCents: correctedAmountSchema,
    })
    .strict(),
]);

export const ownerExpenseCorrectionEnvelopeSchema = z
  .object({
    envelopeVersion: z.literal(1),
    operationId: z.string().uuid(),
    operationType: z.literal('owner.expense.correct'),
    payloadVersion: z.literal(1),
    shopId: z.string().uuid(),
    actorId: z.string().uuid(),
    actorMembershipId: z.string().uuid(),
    deviceId: z.string().uuid(),
    localSequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    shopSessionId: z.null(),
    clientCreatedAt: z.string().datetime({ offset: true }),
    timezone: z.literal('Africa/Johannesburg'),
    dependencyIds: z.tuple([]),
    payload: ownerExpenseCorrectionPayloadSchema,
    clientAppVersion: z.string().max(128).optional(),
  })
  .strict();

export const ownerExpenseCorrectionOutcomeSchema = z
  .object({
    kind: z.literal('result'),
    operationId: z.string().uuid(),
    state: z.enum(['awaiting_dependencies', 'accepted', 'rejected', 'needs_attention']),
    code: z.string().min(1),
    metadata: z
      .object({
        entity_refs: z
          .array(z.object({ type: z.string(), id: z.string().uuid() }).strict())
          .optional(),
      })
      .strict(),
    payloadHash: z.string().regex(/^[0-9a-f]{64}$/u),
    receivedAt: z.string().datetime({ offset: true }),
    processedAt: z.string().datetime({ offset: true }),
    replayed: z.boolean(),
  })
  .strict()
  .or(
    z
      .object({
        kind: z.literal('conflict'),
        operationId: z.string().uuid(),
        code: z.literal('operation_id_conflict'),
      })
      .strict(),
  );

export type OwnerExpenseCorrectionPayload = z.infer<typeof ownerExpenseCorrectionPayloadSchema>;
export type OwnerExpenseCorrectionEnvelope = z.infer<typeof ownerExpenseCorrectionEnvelopeSchema>;
export type OwnerExpenseCorrectionOutcome = z.infer<typeof ownerExpenseCorrectionOutcomeSchema>;
