import { z } from 'zod';
import { saleCreatePayloadV2Schema } from '@avyl/sync-contracts';
import { canonicalizeUuid } from '@avyl/sync';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '../../data/remote/database.types';
import type { ShopLocalDatabase } from '../../data/local/database';
import {
  getInventoryAttempt,
  recordInventoryAttemptTerminal,
  runInventoryAttempt,
} from '../../data/local/inventory-attempts';
import { createSupabaseInventoryRpcPort } from '../../data/remote/inventory-rpc-port';
import { createInventoryOperationTransport } from '../../data/remote/inventory-transport';

const unresolvedOutboxStates = [
  'QUEUED',
  'LEASED',
  'AWAITING_DEPENDENCIES',
  'LOCAL_RECOVERY',
] as const;

/** Count locally unresolved physical Sales for provenance and the pre-count UX gate. */
export async function countLocalUnsyncedPhysicalOperations(
  db: ShopLocalDatabase,
  shopId: string,
  actorId: string,
): Promise<number> {
  const shop = canonicalizeUuid(shopId, 'shopId');
  const actor = canonicalizeUuid(actorId, 'actorId');
  const pending = (
    await Promise.all(
      unresolvedOutboxStates.map((state) =>
        db.outbox.where('[shopId+actorId+deliveryState]').equals([shop, actor, state]).toArray(),
      ),
    )
  ).flat();
  let count = 0;
  for (const operation of pending) {
    if (operation.shopId !== shop || operation.actorId !== actor) continue;
    if (operation.operationType !== 'sale.create' || operation.payloadVersion !== 2) continue;
    const payload = saleCreatePayloadV2Schema.safeParse(operation.payload);
    // An unparseable sale cannot be proven digital, so keep the gate fail-closed.
    if (!payload.success) {
      count += 1;
      continue;
    }
    let physical = false;
    for (const line of payload.data.lines) {
      const product = await db.catalogueProducts.get(line.productId);
      if (!product || product.shopId !== shop || product.kind !== 'digital_service') {
        physical = true;
        break;
      }
    }
    if (physical) count += 1;
  }
  return count;
}

export class PendingLocalPhysicalOperationsError extends Error {
  constructor(readonly count: number) {
    super('Sync pending physical sales before counting stock.');
    this.name = 'PendingLocalPhysicalOperationsError';
  }
}

const uuid = z.string().uuid();
const productSchema = z
  .object({
    productId: uuid,
    name: z.string(),
    unitCode: z.string(),
    unitMaxDecimals: z.number().int().min(0).max(3),
    isActive: z.boolean(),
  })
  .strict();
const scopeSchema = z
  .object({
    products: z.array(productSchema),
    blindContext: z
      .object({
        sessionId: uuid,
        closingAttemptSeq: z.number().int().positive(),
        visibilityGeneration: z.number().int().positive(),
        contextId: uuid,
      })
      .strict(),
  })
  .strict();
export type StockCountScope = z.infer<typeof scopeSchema>;
export type StockCountResult = {
  readonly visibility: 'revealed_post_window';
  readonly countId: string;
  readonly sessionId: string;
  readonly closingAttemptSeq: number;
  readonly visibilityGeneration: number;
  readonly lines: readonly {
    readonly productId: string;
    readonly productName: string;
    readonly unitCode: string;
    readonly unitMaxDecimals: number;
    readonly expectedThousandths: string;
    readonly countedThousandths: string;
    readonly differenceThousandths: string;
  }[];
};

export async function loadStockCountScope(
  client: SupabaseClient<Database>,
  shopId: string,
  sessionId: string,
): Promise<StockCountScope> {
  const { data, error } = await client.rpc('list_count_scope', {
    p_shop_id: shopId,
    p_session_id: sessionId,
  });
  if (error) throw error;
  return scopeSchema.parse(data);
}

export function quantityTextToThousandths(text: string, maxDecimals: number): string | null {
  const value = text.trim();
  if (!value || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value)) return null;
  const fraction = value.split('.')[1] ?? '';
  if (fraction.length > maxDecimals) return null;
  const [whole, decimal = ''] = value.split('.');
  const result = BigInt(whole!) * 1000n + BigInt((decimal + '000').slice(0, 3));
  return result.toString();
}

export async function submitStockCount(input: {
  readonly client: SupabaseClient<Database>;
  readonly db: ShopLocalDatabase;
  readonly shopId: string;
  readonly actorId: string;
  readonly membershipId: string;
  readonly deviceId: string;
  readonly sessionId: string;
  readonly attemptId: string;
  readonly countId: string;
  readonly scope: StockCountScope;
  readonly entries: readonly {
    readonly productId: string;
    readonly unitCode: string;
    readonly quantityText: string;
    readonly zeroConfirmed: boolean;
  }[];
}): Promise<{
  readonly state: 'accepted' | 'rejected' | 'needs_attention' | 'unknown';
  readonly code?: string;
  readonly result?: StockCountResult;
}> {
  if (
    input.scope.blindContext.sessionId !== input.sessionId ||
    input.entries.length !== input.scope.products.length
  )
    throw new TypeError('The count draft does not match the current canonical scope.');
  const byId = new Map(input.entries.map((line) => [line.productId, line]));
  const lines = input.scope.products.map((product) => {
    const line = byId.get(product.productId);
    if (!line || line.unitCode !== product.unitCode)
      throw new TypeError('Every scoped product needs a count entry.');
    const marker = line.zeroConfirmed ? 'zero_confirmed' : 'entered';
    const quantity = quantityTextToThousandths(line.quantityText, product.unitMaxDecimals);
    if (
      quantity === null ||
      (quantity === '0' && marker !== 'zero_confirmed') ||
      (quantity !== '0' && marker === 'zero_confirmed')
    )
      throw new TypeError('Enter a valid quantity or confirm physical zero.');
    return {
      productId: product.productId,
      unitCode: product.unitCode,
      entryMarker: marker,
      countedQuantityThousandths: quantity,
    };
  });
  const localUnsyncedPhysicalCount = await countLocalUnsyncedPhysicalOperations(
    input.db,
    input.shopId,
    input.actorId,
  );
  if (localUnsyncedPhysicalCount > 0)
    throw new PendingLocalPhysicalOperationsError(localUnsyncedPhysicalCount);
  const attempt = await runInventoryAttempt(
    input.db,
    {
      shopId: input.shopId,
      actorId: input.actorId,
      attemptId: input.attemptId,
      deviceId: input.deviceId,
      membershipId: input.membershipId,
      shopSessionId: input.sessionId,
      operationType: 'stock.count_submit',
      payloadVersion: 1,
      payload: {
        countId: input.countId,
        closingAttemptSeq: input.scope.blindContext.closingAttemptSeq,
        blindContext: input.scope.blindContext,
        localUnsyncedPhysicalCount,
        lines,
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
  const { data, error } = await input.client.rpc('get_stock_count_result', {
    p_shop_id: input.shopId,
    p_count_id: input.countId,
  });
  if (error) return { state: 'unknown' };
  const parsed = z
    .object({
      visibility: z.literal('revealed_post_window'),
      countId: uuid,
      sessionId: uuid,
      closingAttemptSeq: z.number().int().positive(),
      visibilityGeneration: z.number().int().positive(),
      lines: z.array(
        z
          .object({
            productId: uuid,
            productName: z.string(),
            unitCode: z.string(),
            unitMaxDecimals: z.number().int().min(0).max(3),
            expectedThousandths: z.string(),
            countedThousandths: z.string(),
            differenceThousandths: z.string(),
          })
          .strict(),
      ),
    })
    .strict()
    .safeParse(data);
  if (!parsed.success) return { state: 'unknown' };
  return {
    state: 'accepted',
    ...(attempt.resultCode ? { code: attempt.resultCode } : {}),
    result: parsed.data,
  };
}

export async function recoverStockCount(input: {
  readonly client: SupabaseClient<Database>;
  readonly db: ShopLocalDatabase;
  readonly shopId: string;
  readonly actorId: string;
  readonly attemptId: string;
}): Promise<{
  readonly state: 'accepted' | 'rejected' | 'needs_attention' | 'pending' | 'unknown';
  readonly code?: string;
  readonly result?: StockCountResult;
}> {
  const attempt = await getInventoryAttempt(input.db, {
    shopId: input.shopId,
    actorId: input.actorId,
    attemptId: input.attemptId,
  });
  if (!attempt || attempt.operationType !== 'stock.count_submit' || attempt.state === 'PREPARED')
    return { state: 'unknown' };
  if (attempt.state === 'TERMINAL' && attempt.terminalOutcome !== 'ACCEPTED')
    return {
      state: attempt.terminalOutcome === 'NEEDS_ATTENTION' ? 'needs_attention' : 'rejected',
      ...(attempt.resultCode ? { code: attempt.resultCode } : {}),
    };
  const { data, error } = await input.client.rpc('get_stock_count_submit_status', {
    p_shop_id: input.shopId,
    p_operation_id: attempt.operationId,
  });
  if (error || !data || typeof data !== 'object' || Array.isArray(data))
    return { state: 'pending' };
  const status = data as { state?: unknown; code?: unknown; countId?: unknown };
  if (status.state === 'pending') return { state: 'pending' };
  if (status.state === 'unknown') return { state: 'unknown' };
  if (status.state === 'rejected' || status.state === 'needs_attention') {
    const terminal = status.state === 'rejected' ? 'REJECTED' : 'NEEDS_ATTENTION';
    await recordInventoryAttemptTerminal(
      input.db,
      { shopId: input.shopId, actorId: input.actorId, attemptId: input.attemptId },
      terminal,
      typeof status.code === 'string' ? status.code : 'unknown',
    );
    return {
      state: status.state,
      ...(typeof status.code === 'string' ? { code: status.code } : {}),
    };
  }
  if (status.state !== 'accepted' || typeof status.countId !== 'string')
    return { state: 'pending' };
  const { data: resultData, error: resultError } = await input.client.rpc(
    'get_stock_count_result',
    { p_shop_id: input.shopId, p_count_id: status.countId },
  );
  if (resultError) return { state: 'pending' };
  const result = z
    .object({
      visibility: z.literal('revealed_post_window'),
      countId: uuid,
      sessionId: uuid,
      closingAttemptSeq: z.number().int().positive(),
      visibilityGeneration: z.number().int().positive(),
      lines: z.array(
        z
          .object({
            productId: uuid,
            productName: z.string(),
            unitCode: z.string(),
            unitMaxDecimals: z.number().int().min(0).max(3),
            expectedThousandths: z.string(),
            countedThousandths: z.string(),
            differenceThousandths: z.string(),
          })
          .strict(),
      ),
    })
    .strict()
    .safeParse(resultData);
  if (!result.success) return { state: 'pending' };
  await recordInventoryAttemptTerminal(
    input.db,
    { shopId: input.shopId, actorId: input.actorId, attemptId: input.attemptId },
    'ACCEPTED',
    typeof status.code === 'string' ? status.code : 'stock_count_recorded',
  );
  return {
    state: 'accepted',
    ...(typeof status.code === 'string' ? { code: status.code } : {}),
    result: result.data,
  };
}

export type StockCountJson = Json;
