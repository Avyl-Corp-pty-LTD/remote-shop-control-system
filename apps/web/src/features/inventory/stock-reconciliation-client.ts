import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { Database } from '../../data/remote/database.types';
import type { ShopLocalDatabase } from '../../data/local/database';
import {
  getInventoryAttempt,
  recordInventoryAttemptTerminal,
  runInventoryAttempt,
} from '../../data/local/inventory-attempts';
import { createSupabaseInventoryRpcPort } from '../../data/remote/inventory-rpc-port';
import { createInventoryOperationTransport } from '../../data/remote/inventory-transport';

const uuid = z.string().uuid();
const unresolvedOperationSchema = z
  .object({
    operationId: uuid,
    operationType: z.literal('sale.create'),
    productId: uuid,
    derivedPhysicalQuantityThousandths: z.string().regex(/^\d+$/u).nullable(),
    quantityProvenanceStatus: z.enum(['parsed', 'unparseable']),
    originalSessionId: uuid,
    observedState: z.enum(['needs_attention', 'awaiting_dependencies', 'rejected']),
    observedResultCode: z.string(),
    currentState: z.enum([
      'claimed',
      'awaiting_dependencies',
      'accepted',
      'rejected',
      'needs_attention',
    ]),
    currentResultCode: z.string().nullable(),
  })
  .strict();
const lineSchema = z
  .object({
    productId: uuid,
    productName: z.string(),
    unitCode: z.string(),
    unitMaxDecimals: z.number().int().min(0).max(3),
    expectedThousandths: z.string().regex(/^-?\d+$/u),
    countedThousandths: z.string().regex(/^-?\d+$/u),
    differenceThousandths: z.string().regex(/^-?\d+$/u),
    state: z.enum([
      'zero_difference',
      'adjusted',
      'not_adjusted',
      'pending_investigation',
      'superseded',
      'pending',
    ]),
    decisionReason: z.string().nullable(),
    unresolvedOperations: z.array(unresolvedOperationSchema),
  })
  .strict();
const countSchema = z
  .object({
    countId: uuid,
    sessionId: uuid,
    closingAttemptSeq: z.number().int().positive(),
    countOrdinal: z.number().int().positive(),
    recordedAt: z.string(),
    lines: z.array(lineSchema),
  })
  .strict();
export type StockReconciliationLine = z.infer<typeof lineSchema>;
export type StockReconciliationCount = z.infer<typeof countSchema>;

export async function loadStockReconciliation(
  client: SupabaseClient<Database>,
  shopId: string,
): Promise<StockReconciliationCount[]> {
  const { data, error } = await client.rpc('list_stock_reconciliation', { p_shop_id: shopId });
  if (error) throw error;
  return z.array(countSchema).parse(data);
}

export async function decideStockReconciliation(input: {
  readonly client: SupabaseClient<Database>;
  readonly db: ShopLocalDatabase;
  readonly shopId: string;
  readonly actorId: string;
  readonly membershipId: string;
  readonly deviceId: string;
  readonly attemptId: string;
  readonly decisionId: string;
  readonly decisionLineId: string;
  readonly count: StockReconciliationCount;
  readonly line: StockReconciliationLine;
  readonly decision: 'approve' | 'reject';
}): Promise<{
  readonly state: 'accepted' | 'rejected' | 'needs_attention' | 'unknown';
  readonly code?: string;
}> {
  if (input.line.state !== 'pending' || input.line.differenceThousandths === '0')
    throw new TypeError('This count line is not available for a decision.');
  const attempt = await runInventoryAttempt(
    input.db,
    {
      shopId: input.shopId,
      actorId: input.actorId,
      attemptId: input.attemptId,
      deviceId: input.deviceId,
      membershipId: input.membershipId,
      shopSessionId: input.count.sessionId,
      operationType: 'stock.reconciliation_decide',
      payloadVersion: 1,
      payload: {
        decisionId: input.decisionId,
        countId: input.count.countId,
        lines: [
          {
            decisionLineId: input.decisionLineId,
            countLineProductId: input.line.productId,
            decision: input.decision,
            seenDifferenceThousandths: input.line.differenceThousandths,
            reasonCode: input.decision === 'approve' ? 'count_confirmed' : 'not_adjusted',
          },
        ],
      },
    },
    createInventoryOperationTransport(createSupabaseInventoryRpcPort(input.client)),
  );
  if (attempt.state !== 'TERMINAL') return { state: 'unknown' };
  if (attempt.terminalOutcome !== 'ACCEPTED')
    return {
      state: attempt.terminalOutcome === 'NEEDS_ATTENTION' ? 'needs_attention' : 'rejected',
      ...(attempt.resultCode ? { code: attempt.resultCode } : {}),
    };
  return { state: 'accepted', ...(attempt.resultCode ? { code: attempt.resultCode } : {}) };
}

export async function recoverStockReconciliation(input: {
  readonly client: SupabaseClient<Database>;
  readonly db: ShopLocalDatabase;
  readonly shopId: string;
  readonly actorId: string;
  readonly attemptId: string;
}): Promise<{
  readonly state: 'accepted' | 'rejected' | 'needs_attention' | 'pending' | 'unknown';
  readonly code?: string;
}> {
  const attempt = await getInventoryAttempt(input.db, {
    shopId: input.shopId,
    actorId: input.actorId,
    attemptId: input.attemptId,
  });
  if (
    !attempt ||
    attempt.operationType !== 'stock.reconciliation_decide' ||
    attempt.state === 'PREPARED'
  )
    return { state: 'unknown' };
  if (attempt.state === 'TERMINAL')
    return {
      state:
        attempt.terminalOutcome === 'ACCEPTED'
          ? 'accepted'
          : attempt.terminalOutcome === 'NEEDS_ATTENTION'
            ? 'needs_attention'
            : 'rejected',
      ...(attempt.resultCode ? { code: attempt.resultCode } : {}),
    };
  const { data, error } = await input.client.rpc('get_stock_reconciliation_status', {
    p_shop_id: input.shopId,
    p_operation_id: attempt.operationId,
  });
  if (error || !data || typeof data !== 'object' || Array.isArray(data))
    return { state: 'pending' };
  const status = data as { state?: unknown; code?: unknown };
  if (status.state === 'pending') return { state: 'pending' };
  if (
    status.state !== 'accepted' &&
    status.state !== 'rejected' &&
    status.state !== 'needs_attention'
  )
    return { state: 'unknown' };
  const terminal =
    status.state === 'accepted'
      ? 'ACCEPTED'
      : status.state === 'needs_attention'
        ? 'NEEDS_ATTENTION'
        : 'REJECTED';
  const code = typeof status.code === 'string' ? status.code : 'unknown';
  await recordInventoryAttemptTerminal(
    input.db,
    {
      shopId: input.shopId,
      actorId: input.actorId,
      attemptId: input.attemptId,
    },
    terminal,
    code,
  );
  return { state: status.state, code };
}
