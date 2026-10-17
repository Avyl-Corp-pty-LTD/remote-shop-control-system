import {
  ownerActivityPageSchema,
  ownerAttentionPageSchema,
  ownerCashSummarySchema,
  ownerCreditSummarySchema,
  ownerFreshnessSummarySchema,
  ownerHomeSummarySchema,
  ownerSalesSummarySchema,
  ownerSessionWindowsSchema,
  ownerStockSummarySchema,
  ownerCashVarianceSubjectSchema,
  ownerCashVarianceReviewStateSchema,
  ownerCashVarianceReviewCommandResultSchema,
  type OwnerActivityPage,
  type OwnerAttentionPage,
} from '@avyl/sync-contracts';
import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './database.types';

type Client = SupabaseClient<Database>;
export const ownerClosingContextSchema = z
  .object({
    asOf: z.string().datetime({ offset: true }),
    sessionId: z.string().uuid(),
    state: z.enum(['open', 'active', 'closing', 'closed']),
    closingAttemptSeq: z.number().int().positive().nullable(),
    closingStartedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();
async function parseRpc<T>(
  result: PromiseLike<{ data: unknown; error: { message: string } | null }>,
  schema: { parse(value: unknown): T },
): Promise<T> {
  const { data, error } = await result;
  if (error) throw new Error('Owner information is unavailable.');
  return schema.parse(data);
}

export const ownerDashboardReads = {
  home: (client: Client, shopId: string) =>
    parseRpc(client.rpc('owner_home_summary', { p_shop_id: shopId }), ownerHomeSummarySchema),
  session: (client: Client, shopId: string) =>
    parseRpc(client.rpc('owner_session_windows', { p_shop_id: shopId }), ownerSessionWindowsSchema),
  sales: (
    client: Client,
    shopId: string,
    window: 'TODAY' | '7_TRADING_SESSIONS' | '30_TRADING_SESSIONS',
  ) =>
    parseRpc(
      client.rpc('owner_sales_summary', { p_shop_id: shopId, p_window: window }),
      ownerSalesSummarySchema,
    ),
  freshness: (client: Client, shopId: string) =>
    parseRpc(
      client.rpc('owner_freshness_summary', { p_shop_id: shopId }),
      ownerFreshnessSummarySchema,
    ),
  attention: (
    client: Client,
    shopId: string,
    limit = 50,
    cursor: OwnerAttentionPage['nextCursor'] = null,
  ) =>
    parseRpc(
      client.rpc('owner_attention_page', { p_shop_id: shopId, p_limit: limit, p_cursor: cursor }),
      ownerAttentionPageSchema,
    ),
  activity: (
    client: Client,
    shopId: string,
    limit = 50,
    cursor: OwnerActivityPage['nextCursor'] = null,
  ) =>
    parseRpc(
      client.rpc('owner_activity_page', { p_shop_id: shopId, p_limit: limit, p_cursor: cursor }),
      ownerActivityPageSchema,
    ),
  cash: (client: Client, shopId: string) =>
    parseRpc(client.rpc('owner_cash_summary', { p_shop_id: shopId }), ownerCashSummarySchema),
  stock: (client: Client, shopId: string) =>
    parseRpc(client.rpc('owner_stock_summary', { p_shop_id: shopId }), ownerStockSummarySchema),
  credit: (client: Client, shopId: string) =>
    parseRpc(client.rpc('owner_credit_summary', { p_shop_id: shopId }), ownerCreditSummarySchema),
  closingContext: (client: Client, shopId: string, sessionId: string) =>
    parseRpc(
      client.rpc('owner_closing_context', { p_shop_id: shopId, p_session_id: sessionId }),
      ownerClosingContextSchema,
    ),
  cashVarianceSubject: (client: Client, shopId: string, countId: string) =>
    parseRpc(
      client.rpc('owner_cash_variance_subject', { p_shop_id: shopId, p_cash_count_id: countId }),
      ownerCashVarianceSubjectSchema,
    ),
  cashVarianceReviewState: (client: Client, shopId: string, countId: string) =>
    parseRpc(
      client.rpc('get_cash_variance_review_state', { p_shop_id: shopId, p_cash_count_id: countId }),
      ownerCashVarianceReviewStateSchema,
    ),
};

export function ownerQueryKey<T extends string>(
  shopId: string,
  generation: number,
  module: T,
  params?: unknown,
) {
  return ['owner', shopId, generation, module, params ?? null] as const;
}

const acceptedAsOf = new Map<string, string>();
export function acceptOwnerSnapshot<T extends { asOf: string }>(
  key: readonly unknown[],
  value: T,
  previous: T | undefined,
): T {
  const serialized = JSON.stringify(key);
  const latest = acceptedAsOf.get(serialized) ?? previous?.asOf;
  if (latest && Date.parse(value.asOf) < Date.parse(latest)) {
    if (previous) return previous;
    throw new Error('Owner information is unavailable.');
  }
  acceptedAsOf.set(serialized, value.asOf);
  return value;
}

const receiptTimes = new Map<string, number>();
const acceptedReviewRevision = new Map<string, number>();
const reviewCommandIds = new Map<string, string>();
export function recordOwnerReceipt(
  key: readonly unknown[],
  asOf: string,
  now = performance.now(),
): void {
  const serialized = JSON.stringify(key);
  if (acceptedAsOf.get(serialized) === asOf) receiptTimes.set(serialized, now);
}
export function ownerResponseAge(
  key: readonly unknown[],
  now = performance.now(),
): 'CURRENT' | 'RECENT' | 'STALE' | 'UNKNOWN' {
  const received = receiptTimes.get(JSON.stringify(key));
  if (received === undefined) return 'UNKNOWN';
  const age = Math.max(0, now - received);
  return age <= 60_000 ? 'CURRENT' : age <= 300_000 ? 'RECENT' : 'STALE';
}

export function acceptOwnerReviewState<T extends { revision: number }>(
  key: readonly unknown[],
  value: T,
  previous: T | undefined,
): T {
  const serialized = JSON.stringify(key);
  const latest = acceptedReviewRevision.get(serialized) ?? previous?.revision;
  if (latest !== undefined && value.revision < latest) {
    if (previous) return previous;
    throw new Error('Cash review information is unavailable.');
  }
  acceptedReviewRevision.set(serialized, value.revision);
  return value;
}

export function ownerModulePrefix(shopId: string, generation: number, module: string) {
  return ['owner', shopId, generation, module] as const;
}

export async function invalidateOwnerModules(
  queryClient: { invalidateQueries(options: { queryKey: readonly unknown[] }): Promise<unknown> },
  shopId: string,
  generation: number,
  modules: readonly string[],
) {
  await Promise.all(
    [...new Set(modules)].map((module) =>
      queryClient.invalidateQueries({ queryKey: ownerModulePrefix(shopId, generation, module) }),
    ),
  );
}

function reviewIntentKey(
  shopId: string,
  generation: number,
  countId: string,
  disposition: 'REVIEWED' | 'REOPENED',
  expectedRevision: number,
) {
  return JSON.stringify([shopId, generation, countId, disposition, expectedRevision]);
}

export function isDefinitiveReviewRpcError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: unknown; status?: unknown };
  if (typeof candidate.status === 'number') {
    if (candidate.status >= 400 && candidate.status < 500) return true;
    if (candidate.status >= 500 && candidate.status < 600) return false;
  }
  return typeof candidate.code === 'string' && /^[0-9A-Z]{5}$/u.test(candidate.code);
}

export async function reviewCashVariance(
  client: Client,
  input: {
    shopId: string;
    generation: number;
    sessionId: string;
    closingAttemptSeq: number;
    countId: string;
    disposition: 'REVIEWED' | 'REOPENED';
    expectedRevision: number;
  },
) {
  const key = reviewIntentKey(
    input.shopId,
    input.generation,
    input.countId,
    input.disposition,
    input.expectedRevision,
  );
  const commandId = reviewCommandIds.get(key) ?? crypto.randomUUID();
  reviewCommandIds.set(key, commandId);
  const { data, error } = await client.rpc('review_cash_variance', {
    p_shop_id: input.shopId,
    p_session_id: input.sessionId,
    p_closing_attempt_seq: input.closingAttemptSeq,
    p_cash_count_id: input.countId,
    p_disposition: input.disposition,
    p_note: '',
    p_expected_revision: input.expectedRevision,
    p_review_command_id: commandId,
  });
  if (error) {
    if (isDefinitiveReviewRpcError(error)) reviewCommandIds.delete(key);
    throw error;
  }
  const parsed = ownerCashVarianceReviewCommandResultSchema.parse(data);
  reviewCommandIds.delete(key);
  // The command ledger's `current` is an immutable replay snapshot. Never
  // return it as query data or render it as canonical current state.
  return { outcome: parsed.outcome, code: parsed.code, revision: parsed.revision };
}

export function clearOwnerReviewIntentState() {
  reviewCommandIds.clear();
  acceptedReviewRevision.clear();
}
