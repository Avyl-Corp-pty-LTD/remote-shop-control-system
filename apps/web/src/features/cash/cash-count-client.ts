import { z } from 'zod';
import { canonicalizeUuid } from '@avyl/sync';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';
import type { ShopLocalDatabase } from '../../data/local/database';
import { getInventoryAttempt, runInventoryAttempt } from '../../data/local/inventory-attempts';
import { createSupabaseInventoryRpcPort } from '../../data/remote/inventory-rpc-port';
import { createInventoryOperationTransport } from '../../data/remote/inventory-transport';

const uuid = z.string().uuid();
export const localPhysicalOperationAttestationSchema = z
  .object({
    queued: z.number().int().min(0).max(10_000),
    leased: z.number().int().min(0).max(10_000),
    awaitingDependencies: z.number().int().min(0).max(10_000),
    needsAttention: z.number().int().min(0).max(10_000),
    rejected: z.number().int().min(0).max(10_000),
    localRecovery: z.number().int().min(0).max(10_000),
  })
  .strict();
export const cashContextSchema = z
  .object({
    sessionId: uuid,
    closingAttemptSeq: z.number().int().positive(),
    visibilityGeneration: z.number().int().positive(),
    contextId: uuid,
  })
  .strict();
export const cashVisibilitySchema = z
  .object({
    state: z.string(),
    closingAttemptSeq: z.number().int().positive().optional(),
    visibilityGeneration: z.number().int().positive().optional(),
    contextId: uuid.optional(),
    countId: uuid.optional(),
    leaseSeconds: z.number().positive().max(60),
  })
  .passthrough();
export const cashResultSchema = z
  .object({
    visibility: z.enum(['revealed_post_count', 'blind']),
    sessionId: uuid.optional(),
    closingAttemptSeq: z.number().int().positive().optional(),
    countId: uuid.optional(),
    expectedCents: z.string().nullable().optional(),
    countedCents: z.string().nullable().optional(),
    varianceCents: z.string().nullable().optional(),
    retainedTargetCents: z.string().nullable().optional(),
    retainedCents: z.string().nullable().optional(),
    expectedDepositCents: z.string().nullable().optional(),
    basisClass: z.string().optional(),
  })
  .passthrough();
export type CashVisibility = z.infer<typeof cashVisibilitySchema>;
export type CashCountResult = z.infer<typeof cashResultSchema>;

export interface CashVisibilityLease {
  readonly shopId: string;
  readonly sessionId: string;
  readonly value: CashVisibility;
  readonly verifiedAtMonotonic: number;
}

/** A local clock can withdraw an old server grant, but it cannot create or renew one. */
export function currentCashVisibilityLease(
  lease: CashVisibilityLease | null,
  shopId: string | undefined,
  sessionId: string | undefined,
  nowMonotonic: number,
): CashVisibility | null {
  if (
    !lease ||
    lease.shopId !== shopId ||
    lease.sessionId !== sessionId ||
    !Number.isFinite(nowMonotonic) ||
    nowMonotonic < lease.verifiedAtMonotonic ||
    nowMonotonic - lease.verifiedAtMonotonic >= lease.value.leaseSeconds * 1000
  )
    return null;
  return lease.value;
}

export function cashTextToCents(text: string): string | null {
  const value = text.trim();
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]{1,2})?$/u.test(value)) return null;
  const [whole = '', fraction = ''] = value.split('.');
  const cents = BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2));
  return cents <= 9223372036854775807n ? cents.toString() : null;
}

/** Device-local provenance for current-session physical Sale and expense work. */
export async function countLocalPendingCashOperations(
  db: ShopLocalDatabase,
  shopId: string,
  sessionId: string,
) {
  const rows = await db.outbox.where('shopId').equals(shopId).toArray();
  const result = {
    queued: 0,
    leased: 0,
    awaitingDependencies: 0,
    needsAttention: 0,
    rejected: 0,
    localRecovery: 0,
  };
  for (const row of rows) {
    if (
      row.shopSessionId !== sessionId ||
      !['sale.create', 'expense.record'].includes(row.operationType)
    )
      continue;
    if (row.deliveryState === 'QUEUED') result.queued++;
    else if (row.deliveryState === 'LEASED') result.leased++;
    else if (row.deliveryState === 'AWAITING_DEPENDENCIES') result.awaitingDependencies++;
    else if (row.deliveryState === 'LOCAL_RECOVERY') result.localRecovery++;
    else if (row.deliveryState === 'DELIVERED' && row.businessOutcome === 'NEEDS_ATTENTION')
      result.needsAttention++;
    else if (row.deliveryState === 'DELIVERED' && row.businessOutcome === 'REJECTED')
      result.rejected++;
  }
  return localPhysicalOperationAttestationSchema.parse(result);
}

export async function loadCashVisibility(
  client: SupabaseClient<Database>,
  shopId: string,
  sessionId: string,
) {
  const { data, error } = await client.rpc('get_cash_visibility_state', {
    p_shop_id: shopId,
    p_session_id: sessionId,
  });
  if (error) throw error;
  return cashVisibilitySchema.parse(data);
}

export async function loadCashContext(
  client: SupabaseClient<Database>,
  shopId: string,
  sessionId: string,
) {
  const { data, error } = await client.rpc('get_cash_count_context', {
    p_shop_id: shopId,
    p_session_id: sessionId,
  });
  if (error) throw error;
  return cashContextSchema.parse(data);
}

export async function loadCashResult(
  client: SupabaseClient<Database>,
  shopId: string,
  sessionId: string,
) {
  const { data, error } = await client.rpc('get_cash_count_result', {
    p_shop_id: shopId,
    p_session_id: sessionId,
  });
  if (error) throw error;
  return cashResultSchema.parse(data);
}

export async function submitCashCount(input: {
  client: SupabaseClient<Database>;
  db: ShopLocalDatabase;
  shopId: string;
  actorId: string;
  membershipId: string;
  deviceId: string;
  sessionId: string;
  attemptId: string;
  context: z.infer<typeof cashContextSchema>;
  countedCents: string;
}) {
  const localPhysicalOperationAttestation = await countLocalPendingCashOperations(
    input.db,
    input.shopId,
    input.sessionId,
  );
  const pending =
    localPhysicalOperationAttestation.queued +
    localPhysicalOperationAttestation.leased +
    localPhysicalOperationAttestation.awaitingDependencies;
  if (pending > 0) throw new Error('Sync pending cash work before counting.');
  const prior = await getInventoryAttempt(input.db, {
    shopId: input.shopId,
    actorId: input.actorId,
    attemptId: input.attemptId,
  });
  const countId =
    typeof prior?.envelope.payload === 'object' && prior.envelope.payload !== null
      ? ((prior.envelope.payload as { countId?: string }).countId ?? crypto.randomUUID())
      : crypto.randomUUID();
  const payload = (prior?.envelope.payload as Record<string, unknown> | undefined) ?? {
    countId,
    countedCents: input.countedCents,
    blindContext: input.context,
    localPhysicalOperationAttestation,
  };
  const attempt = await runInventoryAttempt(
    input.db,
    {
      shopId: canonicalizeUuid(input.shopId, 'shopId'),
      actorId: canonicalizeUuid(input.actorId, 'actorId'),
      attemptId: input.attemptId,
      deviceId: input.deviceId,
      membershipId: input.membershipId,
      shopSessionId: input.sessionId,
      operationType: 'cash.count',
      payloadVersion: 2,
      payload,
    },
    createInventoryOperationTransport(createSupabaseInventoryRpcPort(input.client)),
  );
  if (attempt.state !== 'TERMINAL')
    return { state: 'unknown' as const, attemptId: input.attemptId };
  if (attempt.terminalOutcome !== 'ACCEPTED')
    return { state: 'rejected' as const, code: attempt.resultCode ?? 'count_not_accepted' };
  try {
    return {
      state: 'accepted' as const,
      result: await loadCashResult(input.client, input.shopId, input.sessionId),
    };
  } catch {
    return { state: 'unknown' as const, attemptId: input.attemptId };
  }
}

export async function recoverCashCount(input: {
  client: SupabaseClient<Database>;
  db: ShopLocalDatabase;
  shopId: string;
  actorId: string;
  attemptId: string;
}) {
  const attempt = await getInventoryAttempt(input.db, {
    shopId: input.shopId,
    actorId: input.actorId,
    attemptId: input.attemptId,
  });
  if (!attempt) return { state: 'unknown' as const };
  if (attempt.state === 'TERMINAL' && attempt.terminalOutcome !== 'ACCEPTED')
    return { state: 'rejected' as const, code: attempt.resultCode ?? 'count_not_accepted' };
  if (attempt.state !== 'TERMINAL') {
    const { data, error } = await input.client.rpc('get_cash_count_submit_status', {
      p_shop_id: input.shopId,
      p_operation_id: attempt.operationId,
    });
    if (error || !data || typeof data !== 'object') return { state: 'unknown' as const };
    const status = data as { state?: string; code?: string };
    if (status.state === 'pending' || status.state === 'unknown')
      return { state: 'pending' as const };
    if (status.state === 'accepted') {
      const { recordInventoryAttemptTerminal } =
        await import('../../data/local/inventory-attempts');
      await recordInventoryAttemptTerminal(
        input.db,
        { shopId: attempt.shopId, actorId: attempt.actorId, attemptId: attempt.attemptId },
        'ACCEPTED',
        status.code ?? 'cash_counted',
      );
    } else if (status.state === 'rejected' || status.state === 'needs_attention') {
      const { recordInventoryAttemptTerminal } =
        await import('../../data/local/inventory-attempts');
      await recordInventoryAttemptTerminal(
        input.db,
        { shopId: attempt.shopId, actorId: attempt.actorId, attemptId: attempt.attemptId },
        status.state === 'rejected' ? 'REJECTED' : 'NEEDS_ATTENTION',
        status.code ?? 'count_not_accepted',
      );
      return { state: 'rejected' as const, code: status.code };
    } else return { state: 'unknown' as const };
  }
  try {
    return {
      state: 'accepted' as const,
      result: await loadCashResult(input.client, input.shopId, attempt.shopSessionId),
    };
  } catch {
    return { state: 'unknown' as const };
  }
}

/** Reads the canonical close result after an uncertain close response; it never resubmits a close. */
export async function recoverSessionClose(input: {
  client: SupabaseClient<Database>;
  shopId: string;
  sessionId: string;
}) {
  const { data, error } = await input.client.rpc('get_session_close_result', {
    p_shop_id: input.shopId,
    p_session_id: input.sessionId,
  });
  if (error || !data || typeof data !== 'object' || !('closeId' in data))
    return { state: 'unknown' as const };
  return { state: 'closed' as const, result: data as Record<string, unknown> };
}
