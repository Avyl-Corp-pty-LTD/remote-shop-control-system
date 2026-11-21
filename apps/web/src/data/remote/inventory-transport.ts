import type { InventoryTransportOutcome } from '../local/inventory-attempts';

/** Online inventory and stock-count operation RPCs. Routing is by operation type only. */
export const INVENTORY_RPC_NAMES = {
  'purchase.record': 'purchase_record',
  'purchase.receive': 'purchase_receive',
  'purchase.record_emergency': 'purchase_record_emergency',
  'stock.count_submit': 'stock_count_submit',
  'cash.count': 'cash_count',
  'stock.reconciliation_decide': 'stock_reconciliation_decide',
  'inventory.opening_balance': 'inventory_opening_balance',
  'inventory.stock_receive': 'inventory_stock_receive',
  'inventory.cost_resolution': 'inventory_cost_resolve',
  'inventory.costing.checkpoint_attest': 'inventory_costing_checkpoint_attest',
  'inventory.costing.declaration_save': 'inventory_costing_declaration_save_v1',
  'inventory.costing.activate': 'inventory_costing_activate',
} as const;

export interface InventoryRpcFailure {
  readonly status?: number;
  readonly code?: string;
  readonly message?: string;
}

export interface InventoryRpcPort {
  invoke(
    rpcName: (typeof INVENTORY_RPC_NAMES)[keyof typeof INVENTORY_RPC_NAMES],
    envelope: Record<string, unknown>,
  ): Promise<{
    readonly data: unknown;
    readonly error: InventoryRpcFailure | null;
    readonly status?: number;
  }>;
}

/** SQLSTATEs that prove the server rolled the attempt back deterministically (no commit). */
const DETERMINISTIC_NO_COMMIT_SQLSTATES = new Set([
  'CS001',
  'CA001',
  '42501',
  '22023',
  '23514',
  'P0001',
  'P0002',
  'PGRST202',
  'PGRST204',
  // Explicit server refusals and unsupported contracts terminate this frozen attempt.
  'CA003',
  '0A000',
  // Costing contract refusals are deterministic: repeating the same frozen request cannot
  // make unsupported allocation, invalid restoration or an out-of-range amount valid.
  'CV001',
  'CR001',
  '22003',
]);

/**
 * SQLSTATEs and transport conditions where the outcome is uncertain or transient: the identity stays
 * recoverable and nothing is re-minted. Anything unrecognized is treated as uncertain, never as "not sent".
 */
const UNCERTAIN_SQLSTATE_PREFIXES = ['40', '53', '08', '57', '55'];

const COMMITTED_STATES = new Set(['accepted', 'rejected', 'needs_attention']);

/** A returned canonical result (committed or refused by the server) is terminal. */
export function classifyInventoryRpcResponse(data: unknown): InventoryTransportOutcome {
  const body = Array.isArray(data) ? data[0] : data;
  if (typeof body !== 'object' || body === null)
    return { kind: 'unknown', code: 'malformed_response' };
  const record = body as { state?: unknown; code?: unknown };
  if (
    typeof record.state !== 'string' ||
    typeof record.code !== 'string' ||
    !COMMITTED_STATES.has(record.state)
  )
    return { kind: 'unknown', code: 'malformed_response' };
  if (record.state === 'accepted')
    return { kind: 'canonical', outcome: 'ACCEPTED', code: record.code };
  if (record.state === 'rejected')
    return { kind: 'canonical', outcome: 'REJECTED', code: record.code };
  return { kind: 'canonical', outcome: 'NEEDS_ATTENTION', code: record.code };
}

/** A raised error is classified by its SQLSTATE. Only a proven deterministic refusal is a no-commit. */
export function classifyInventoryRpcError(
  error: InventoryRpcFailure | null,
  status?: number,
): InventoryTransportOutcome {
  const code = error?.code ?? '';
  if (code && DETERMINISTIC_NO_COMMIT_SQLSTATES.has(code))
    return {
      kind: 'no_commit',
      code:
        code === 'CS001'
          ? 'insufficient_stock'
          : code === 'CA001'
            ? 'activation_refused'
            : code === 'CV001'
              ? 'unsupported_conversion_allocation'
              : code === 'CR001'
                ? 'invalid_cumulative_restoration'
                : code === '22003'
                  ? 'amount_out_of_range'
                  : code === 'CA003'
                    ? 'activation_refused'
                    : code === '0A000'
                      ? 'unsupported_operation'
                      : 'raised_no_commit',
    };
  // The activation routine requires READ COMMITTED. A 25000 response is an SQL transaction
  // failure, not a committed operation result; keep the same attempt unresolved for operator review.
  if (code === '25000') return { kind: 'unknown', code: 'transaction_state_requires_review' };
  if (code && UNCERTAIN_SQLSTATE_PREFIXES.some((prefix) => code.startsWith(prefix)))
    return { kind: 'unknown', code: 'transient_or_uncertain' };
  if (status === undefined || status >= 500 || status === 0)
    return { kind: 'unknown', code: 'transport_outcome_unknown' };
  return { kind: 'unknown', code: 'transport_outcome_unknown' };
}

/** Builds the transport used by runInventoryAttempt. The envelope is sent exactly as frozen. */
export function createInventoryOperationTransport(port: InventoryRpcPort) {
  return async (envelope: Record<string, unknown>): Promise<InventoryTransportOutcome> => {
    const operationType = envelope.operationType;
    if (
      operationType !== 'purchase.record' &&
      operationType !== 'purchase.receive' &&
      operationType !== 'purchase.record_emergency' &&
      operationType !== 'stock.count_submit' &&
      operationType !== 'cash.count' &&
      operationType !== 'stock.reconciliation_decide' &&
      operationType !== 'inventory.opening_balance' &&
      operationType !== 'inventory.stock_receive' &&
      operationType !== 'inventory.cost_resolution' &&
      operationType !== 'inventory.costing.checkpoint_attest' &&
      operationType !== 'inventory.costing.declaration_save' &&
      operationType !== 'inventory.costing.activate'
    )
      return { kind: 'no_commit', code: 'unsupported_operation' };
    const { data, error, status } = await port.invoke(INVENTORY_RPC_NAMES[operationType], envelope);
    if (error) return classifyInventoryRpcError(error, status);
    return classifyInventoryRpcResponse(data);
  };
}
