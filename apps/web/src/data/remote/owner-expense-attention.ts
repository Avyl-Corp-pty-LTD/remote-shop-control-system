import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './database.types';

const uuid = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });
const positiveCents = z
  .string()
  .refine((value) => /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= (1n << 63n) - 1n);

/** Canonical zero-effect reasons for an unrecorded till-cash expense attempt. */
export const OWNER_EXPENSE_ATTENTION_REASONS = [
  'session_not_active',
  'session_unresolved',
  'actor_membership_revoked',
  'not_authorized',
  'amount_out_of_range',
] as const;
export type OwnerExpenseAttentionReason = (typeof OWNER_EXPENSE_ATTENTION_REASONS)[number];

const rowSchema = z
  .object({
    operationId: uuid,
    amountCents: positiveCents,
    categoryCode: z.enum([
      'purchase_transport',
      'utilities',
      'repairs_maintenance',
      'supplies',
      'bank_charges',
      'other',
    ]),
    categoryLabel: z.string().min(1).max(60),
    sessionId: uuid,
    businessDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullable(),
    state: z.literal('needs_attention'),
    resultCode: z.enum(OWNER_EXPENSE_ATTENTION_REASONS),
    clientCreatedAt: timestamp,
    receivedAt: timestamp,
    processedAt: timestamp,
  })
  .strict();
export type OwnerExpenseAttentionRow = z.infer<typeof rowSchema>;

const cursorSchema = z.object({ receivedAt: timestamp, operationId: uuid }).strict();
export type OwnerExpenseAttentionCursor = z.infer<typeof cursorSchema>;

export const ownerExpenseAttentionPageSchema = z
  .object({
    rows: z.array(rowSchema).max(100),
    hasMore: z.boolean(),
    totalCount: z.string().regex(/^(0|[1-9]\d{0,18})$/),
    nextCursor: cursorSchema.nullable(),
  })
  .strict();
export type OwnerExpenseAttentionPage = z.infer<typeof ownerExpenseAttentionPageSchema>;

export class OwnerExpenseAttentionError extends Error {
  readonly code = 'OWNER_EXPENSE_ATTENTION_UNAVAILABLE';
  constructor() {
    super('Unrecorded expense attempts could not be loaded.');
    this.name = 'OwnerExpenseAttentionError';
  }
}

/**
 * Reads one keyset page of the Owner "submitted expense attempt not recorded"
 * list. It is read-only and never a ledger: the server derives it from stored
 * canonical operation facts and excludes malformed or REJECTED submissions.
 */
export async function fetchOwnerExpenseAttentionPage(
  client: SupabaseClient<Database>,
  shopId: string,
  cursor: OwnerExpenseAttentionCursor | null = null,
  limit = 50,
): Promise<OwnerExpenseAttentionPage> {
  const { data, error } = await client.rpc('list_owner_expense_attention', {
    p_shop_id: shopId,
    p_limit: limit,
    ...(cursor
      ? { p_after_received_at: cursor.receivedAt, p_after_operation_id: cursor.operationId }
      : {}),
  });
  if (error) throw new OwnerExpenseAttentionError();
  const parsed = ownerExpenseAttentionPageSchema.safeParse(data);
  if (!parsed.success) throw new OwnerExpenseAttentionError();
  return parsed.data;
}
