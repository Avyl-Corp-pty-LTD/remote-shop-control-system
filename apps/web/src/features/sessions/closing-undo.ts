import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { Database } from '../../data/remote/database.types';
import type { ShopLocalDatabase } from '../../data/local/database';

type Client = SupabaseClient<Database>;

const statusSchema = z
  .object({
    contractVersion: z.literal(1),
    sessionId: z.string().uuid(),
    state: z.enum(['open', 'active', 'closing', 'closed']),
    closingAttemptSeq: z.number().int().positive().nullable(),
    canUndo: z.boolean(),
    refusalCode: z.string().nullable(),
  })
  .strict();
export type ClosingStatus = z.infer<typeof statusSchema>;

const undoSchema = z
  .object({
    contractVersion: z.literal(1),
    result: z.enum(['undone', 'replayed']),
    sessionId: z.string().uuid(),
    state: z.literal('active'),
    closingAttemptSeq: z.number().int().positive(),
  })
  .strict();
export type ClosingUndoResult = z.infer<typeof undoSchema>;

/** The server's stable refusal codes, in words a Worker can act on. Nothing here shows a stock or cash figure. */
const REFUSALS: Readonly<Record<string, string>> = {
  closing_has_stock_count:
    'A stock count has already been recorded for this closing, so it can no longer be undone.',
  closing_has_cash_count:
    'A cash count has already been recorded for this closing, so it can no longer be undone.',
  closing_has_custody:
    'A bank deposit request or handover exists for this session. Cancel the request before handover, or carry on with closing.',
  closing_has_unresolved_operations:
    'Some saved work for this session is still being checked. Wait for it to finish, or ask the Owner.',
  closing_completed: 'This shop session is already closed, so closing cannot be undone.',
  not_closing: 'The shop is not in closing mode.',
  attempt_stale: 'The closing status changed. Refresh and try again.',
  illegal_transition: 'The closing status changed. Refresh and try again.',
  not_authorized: 'You cannot undo closing for this shop.',
  local_unsent_count:
    'A count is saved on this tablet and its result is not confirmed. Check its status first.',
};

export function closingUndoRefusalText(code: string | null | undefined): string {
  return (code && REFUSALS[code]) || 'Closing could not be undone. Refresh and try again.';
}

export async function readClosingStatus(client: Client, sessionId: string): Promise<ClosingStatus> {
  const { data, error } = await client.rpc('worker_closing_status_v1', { p_session_id: sessionId });
  if (error) throw error;
  return statusSchema.parse(data);
}

export type UndoOutcome =
  | { readonly kind: 'undone'; readonly replayed: boolean }
  | { readonly kind: 'refused'; readonly code: string }
  /** The request may or may not have reached the server. Trading stays disabled until it is read back. */
  | { readonly kind: 'uncertain' };

/** Returns only what the server confirmed. Anything the server did not answer is `uncertain`, never success. */
export async function undoClosing(
  client: Client,
  sessionId: string,
  closingAttemptSeq: number,
): Promise<UndoOutcome> {
  let response;
  try {
    response = await client.rpc('worker_undo_closing_v1', {
      p_session_id: sessionId,
      p_expected_closing_attempt_seq: closingAttemptSeq,
    });
  } catch {
    return { kind: 'uncertain' };
  }
  if (response.error) {
    const code = typeof response.error.message === 'string' ? response.error.message : '';
    const refusal = Object.keys(REFUSALS).find((known) => code.includes(known));
    // A PostgREST failure without a stable server code (network, timeout, gateway) is not a refusal.
    return refusal ? { kind: 'refused', code: refusal } : { kind: 'uncertain' };
  }
  const parsed = undoSchema.safeParse(response.data);
  return parsed.success
    ? { kind: 'undone', replayed: parsed.data.result === 'replayed' }
    : { kind: 'uncertain' };
}

/** A count that this tablet has prepared or submitted but the server has not yet confirmed or rejected. */
export async function hasUnconfirmedLocalCount(
  db: ShopLocalDatabase,
  shopId: string,
  actorId: string,
  sessionId: string,
): Promise<boolean> {
  const rows = await db.inventoryOperationAttempts
    .filter(
      (row) =>
        row.shopId === shopId &&
        row.actorId === actorId &&
        row.shopSessionId === sessionId &&
        (row.operationType === 'stock.count_submit' || row.operationType === 'cash.count') &&
        (row.state === 'PREPARED' || row.state === 'SUBMITTED'),
    )
    .toArray();
  return rows.length > 0;
}
