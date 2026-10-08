import { z } from 'zod';

const uuid = z.string().uuid();
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  });
const centsText = z.string().regex(/^(0|[1-9]\d*)$/);
const nullableDate = date.nullable();
const eligibility = z.enum([
  'eligible',
  'credit_policy_unconfigured',
  'credit_ban_active',
  'credit_overdue_outstanding',
  'credit_balance_out_of_range',
  'credit_limit_exceeded',
]);

export type CreditEligibilityReason = z.infer<typeof eligibility>;
export const customerCreditPositionSchema = z
  .object({
    ok: z.literal(true),
    shopId: uuid,
    customerId: uuid,
    policyConfigured: z.boolean(),
    effectiveLimitCents: centsText.nullable(),
    outstandingCents: centsText,
    availableHeadroomCents: centsText.nullable(),
    overdueOutstandingCents: centsText,
    hasUnpaidOverdue: z.boolean(),
    openObligationCount: z.number().int().nonnegative(),
    oldestOpenDueOn: nullableDate,
    banActive: z.boolean(),
    banStartedOn: nullableDate,
    banUntilExclusive: nullableDate,
    asOfDate: date,
    eligible: z.boolean(),
    eligibilityReason: eligibility,
  })
  .strict();
export type CustomerCreditPosition = z.infer<typeof customerCreditPositionSchema>;

export const creditObligationSchema = z
  .object({
    obligationId: uuid,
    customerId: uuid,
    kind: z.enum(['sale', 'legacy_known_date', 'legacy_opening_balance']),
    issuedOn: nullableDate,
    dueOn: date,
    originalCents: centsText,
    allocatedCents: centsText,
    remainingCents: centsText,
    isOverdue: z.boolean(),
    isFullyPaid: z.boolean(),
    recordedAt: z.string().datetime({ offset: true }),
    saleId: uuid.nullable(),
  })
  .refine(
    (obligation) =>
      obligation.kind === 'legacy_opening_balance'
        ? obligation.issuedOn === null
        : obligation.issuedOn !== null,
    { message: 'issuedOn must be null only for legacy opening balances', path: ['issuedOn'] },
  )
  .strict();
export type CreditObligation = z.infer<typeof creditObligationSchema>;
export const creditObligationPageSchema = z
  .object({
    ok: z.literal(true),
    asOfDate: date,
    items: z.array(creditObligationSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();
export type CreditObligationPage = z.infer<typeof creditObligationPageSchema>;

export const creditRepaymentSchema = z
  .object({
    repaymentId: uuid,
    customerId: uuid,
    method: z.enum(['cash', 'card']),
    amountCents: centsText,
    allocatedCents: centsText,
    allocationCount: z.number().int().nonnegative(),
    recordedAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type CreditRepayment = z.infer<typeof creditRepaymentSchema>;
export const creditRepaymentPageSchema = z
  .object({
    ok: z.literal(true),
    items: z.array(creditRepaymentSchema),
    nextCursor: z.string().nullable(),
  })
  .strict();
export type CreditRepaymentPage = z.infer<typeof creditRepaymentPageSchema>;
export const creditRepaymentDetailSchema = z
  .object({
    ok: z.literal(true),
    repaymentId: uuid,
    customerId: uuid,
    method: z.enum(['cash', 'card']),
    amountCents: centsText,
    recordedAt: z.string().datetime({ offset: true }),
    allocations: z.array(z.object({ obligationId: uuid, amountCents: centsText }).strict()),
  })
  .strict();
export type CreditRepaymentDetail = z.infer<typeof creditRepaymentDetailSchema>;

export function canExtendCredit(position: CustomerCreditPosition, amountCents: bigint): boolean {
  return (
    amountCents > 0n &&
    position.eligible &&
    position.availableHeadroomCents !== null &&
    amountCents <= BigInt(position.availableHeadroomCents)
  );
}

export const parseCustomerCreditPosition = (value: unknown): CustomerCreditPosition =>
  customerCreditPositionSchema.parse(value);
export const parseCreditObligationPage = (value: unknown): CreditObligationPage =>
  creditObligationPageSchema.parse(value);
export const parseCreditRepaymentPage = (value: unknown): CreditRepaymentPage =>
  creditRepaymentPageSchema.parse(value);
export const parseCreditRepaymentDetail = (value: unknown): CreditRepaymentDetail =>
  creditRepaymentDetailSchema.parse(value);
