import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { Database, Json } from '../../data/remote/database.types';

type Client = SupabaseClient<Database>;

/**
 * Client for public.worker_sales_history_v1 (migration 20261119120000): the Worker's read-only,
 * shop-wide Past Sales history. The server authorizes every page, applies every filter and returns
 * authoritative totals; this module only validates the contract and maps errors to plain codes.
 */

export const WORKER_SALES_HISTORY_PAGE_SIZE = 25;
export const WORKER_SALES_HISTORY_MAX_PAGE_SIZE = 50;

export type WorkerSalesTender = 'cash' | 'card' | 'credit';
export type WorkerSalesKind = 'physical' | 'digital';

export interface WorkerSalesHistoryFilters {
  /** Shop calendar day, inclusive (YYYY-MM-DD). */
  readonly fromDate?: string;
  /** Shop calendar day, inclusive (YYYY-MM-DD). */
  readonly toDate?: string;
  readonly method?: WorkerSalesTender;
  /** Matched case-insensitively against any line's product name, on the server. */
  readonly item?: string;
  /** Prefix of the sale reference (the sale id), at least four characters. */
  readonly reference?: string;
  readonly kind?: WorkerSalesKind;
}

const uuid = z.string().uuid();
const isoTimestamp = z.string().refine((value) => !Number.isNaN(Date.parse(value)), {
  message: 'timestamp',
});
const cents = z.string().regex(/^[1-9][0-9]{0,18}$/u);
const quantity = z.string().regex(/^[0-9]{1,11}\.[0-9]{3}$/u);

const lineSchema = z
  .object({
    name: z.string().min(1).max(120),
    quantity,
    unitCode: z.string().min(1).max(40),
  })
  .strict();

export const workerSalesHistoryRowSchema = z
  .object({
    saleId: uuid,
    reference: uuid,
    recordedAt: isoTimestamp,
    totalCents: cents,
    kind: z.enum(['physical', 'digital', 'mixed']),
    tenders: z
      .array(z.enum(['cash', 'card', 'credit']))
      .min(1)
      .max(3),
    lines: z.array(lineSchema).min(1).max(100),
    changedAfterSale: z.boolean(),
  })
  .strict();

const cursorSchema = z
  .object({
    v: z.literal(1),
    asOf: isoTimestamp,
    recordedAt: isoTimestamp,
    saleId: uuid,
    fingerprint: z.string().regex(/^[0-9a-f]{32}$/u),
  })
  .strict();

const nullableText = z.string().nullable();
export const workerSalesHistoryPageSchema = z
  .object({
    contractVersion: z.literal(1),
    asOf: isoTimestamp,
    filters: z
      .object({
        fromDate: nullableText,
        toDate: nullableText,
        method: z.enum(['cash', 'card', 'credit']).nullable(),
        item: nullableText,
        reference: nullableText,
        kind: z.enum(['physical', 'digital']).nullable(),
      })
      .strict(),
    rows: z.array(workerSalesHistoryRowSchema).max(WORKER_SALES_HISTORY_MAX_PAGE_SIZE),
    hasMore: z.boolean(),
    nextCursor: cursorSchema.nullable(),
  })
  .strict()
  .refine((page) => page.hasMore === (page.nextCursor !== null), { message: 'cursor' });

export type WorkerSalesHistoryRow = z.infer<typeof workerSalesHistoryRowSchema>;
export type WorkerSalesHistoryPage = z.infer<typeof workerSalesHistoryPageSchema>;
export type WorkerSalesHistoryCursor = NonNullable<WorkerSalesHistoryPage['nextCursor']>;

export type WorkerSalesHistoryErrorCode =
  | 'not_authorized'
  | 'invalid_filter'
  | 'stale_cursor'
  | 'unavailable'
  | 'invalid_response';

export class WorkerSalesHistoryError extends Error {
  constructor(readonly code: WorkerSalesHistoryErrorCode) {
    super(code);
    this.name = 'WorkerSalesHistoryError';
  }
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const { message } = error as { message: unknown };
    if (typeof message === 'string') return message;
  }
  return '';
}

function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : '';
}

/** PostgREST returns plain `{ code, message }` objects, so both shapes are read. */
export function classifyWorkerSalesHistoryError(error: unknown): WorkerSalesHistoryErrorCode {
  const message = errorText(error);
  const code = errorCode(error);
  if (code === '42501' || message.includes('not_authorized')) return 'not_authorized';
  if (message.includes('cursor_filter_mismatch') || message.includes('invalid_cursor'))
    return 'stale_cursor';
  if (message.includes('invalid_filter') || message.includes('invalid_limit'))
    return 'invalid_filter';
  return 'unavailable';
}

/** Drops empty values so the server receives only the filters the Worker actually set. */
export function workerSalesHistoryFilterPayload(
  filters: WorkerSalesHistoryFilters,
): Record<string, string> {
  const payload: Record<string, string> = {};
  for (const [key, value] of Object.entries(filters) as [string, string | undefined][]) {
    const trimmed = value?.trim();
    if (trimmed) payload[key] = trimmed;
  }
  return payload;
}

export async function readWorkerSalesHistory(
  client: Client,
  input: {
    readonly shopId: string;
    readonly filters: WorkerSalesHistoryFilters;
    readonly cursor?: WorkerSalesHistoryCursor | null;
    readonly limit?: number;
  },
): Promise<WorkerSalesHistoryPage> {
  const { data, error } = await client.rpc('worker_sales_history_v1', {
    p_shop_id: input.shopId,
    p_filters: workerSalesHistoryFilterPayload(input.filters) as Json,
    p_limit: input.limit ?? WORKER_SALES_HISTORY_PAGE_SIZE,
    ...(input.cursor ? { p_cursor: input.cursor as unknown as Json } : {}),
  });
  if (error) throw new WorkerSalesHistoryError(classifyWorkerSalesHistoryError(error));
  const parsed = workerSalesHistoryPageSchema.safeParse(data);
  if (!parsed.success) throw new WorkerSalesHistoryError('invalid_response');
  return parsed.data;
}

/** Display reference: the first eight characters of the canonical sale id, upper-cased. */
export function shortSaleReference(reference: string): string {
  return reference.slice(0, 8).toUpperCase();
}

export const workerTenderLabel: Record<WorkerSalesTender, string> = {
  cash: 'Cash',
  card: 'Card',
  credit: 'Credit',
};

export function workerTenderSummary(tenders: readonly WorkerSalesTender[]): string {
  return tenders.map((tender) => workerTenderLabel[tender]).join(' + ');
}

/** "2 × Bread, 1 × Paraffin, +3 more" with exact quantities and no client arithmetic on money. */
export function workerSaleItemSummary(lines: WorkerSalesHistoryRow['lines'], visible = 2): string {
  const shown = lines
    .slice(0, visible)
    .map((line) => `${formatQuantity(line.quantity)} × ${line.name}`);
  const rest = lines.length - shown.length;
  return rest > 0 ? `${shown.join(', ')}, +${rest} more` : shown.join(', ');
}

/** "1.000" → "1", "0.500" → "0.5": trims only trailing zeros of the exact decimal text. */
export function formatQuantity(value: string): string {
  return value.replace(/\.?0+$/u, '') || '0';
}
