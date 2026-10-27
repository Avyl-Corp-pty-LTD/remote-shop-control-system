import { describe, expect, it, vi } from 'vitest';
import {
  classifyInventoryRpcError,
  classifyInventoryRpcResponse,
  createInventoryOperationTransport,
} from './inventory-transport';

describe('inventory RPC outcome classification (Sprint 11.4)', () => {
  it('treats a returned committed or refused result as canonical and terminal', () => {
    expect(classifyInventoryRpcResponse({ state: 'accepted', code: 'receipt_recorded' })).toEqual({
      kind: 'canonical',
      outcome: 'ACCEPTED',
      code: 'receipt_recorded',
    });
    expect(
      classifyInventoryRpcResponse([{ state: 'rejected', code: 'quantity_exceeds_remaining' }]),
    ).toEqual({
      kind: 'canonical',
      outcome: 'REJECTED',
      code: 'quantity_exceeds_remaining',
    });
    expect(
      classifyInventoryRpcResponse({ state: 'needs_attention', code: 'session_not_active' }),
    ).toMatchObject({
      outcome: 'NEEDS_ATTENTION',
    });
  });

  it('treats a malformed or unknown-state body as uncertain, never as a commit or as not sent', () => {
    expect(classifyInventoryRpcResponse({ state: 'maybe', code: 'x' }).kind).toBe('unknown');
    expect(classifyInventoryRpcResponse('nonsense').kind).toBe('unknown');
  });

  it('classifies only a proven deterministic SQLSTATE as no-commit', () => {
    expect(classifyInventoryRpcError({ code: '42501' }, 403).kind).toBe('no_commit');
    expect(classifyInventoryRpcError({ code: '23514' }, 400).kind).toBe('no_commit');
  });

  it('keeps transient SQLSTATEs, server errors and transport loss recoverable with the same identity', () => {
    for (const code of ['40P01', '40001', '55P03', '57014', '53300']) {
      expect(classifyInventoryRpcError({ code }, 500).kind).toBe('unknown');
    }
    expect(classifyInventoryRpcError(null, 503).kind).toBe('unknown');
    expect(classifyInventoryRpcError(null, undefined).kind).toBe('unknown');
  });

  it('routes each online operation to its own RPC and sends the frozen envelope unchanged', async () => {
    const invoke = vi.fn(async () => ({
      data: { state: 'accepted', code: 'receipt_recorded' },
      error: null,
    }));
    const transport = createInventoryOperationTransport({ invoke });
    const envelope = { operationType: 'purchase.receive', operationId: 'x' };
    await transport(envelope);
    expect(invoke).toHaveBeenCalledWith('purchase_receive', envelope);
    await transport({ operationType: 'purchase.record_emergency' });
    expect(invoke).toHaveBeenLastCalledWith('purchase_record_emergency', {
      operationType: 'purchase.record_emergency',
    });
  });

  it('routes opening stock through the canonical operation envelope', async () => {
    const invoke = vi.fn(async () => ({
      data: { state: 'accepted', code: 'opening_recorded' },
      error: null,
    }));
    const envelope = { operationType: 'inventory.opening_balance', operationId: 'x' };
    const outcome = await createInventoryOperationTransport({ invoke })(envelope);
    expect(invoke).toHaveBeenCalledWith('inventory_opening_balance', envelope);
    expect(outcome).toMatchObject({ kind: 'canonical', outcome: 'ACCEPTED' });
  });

  it('never sends an unsupported operation type', async () => {
    const invoke = vi.fn();
    const outcome = await createInventoryOperationTransport({ invoke })({
      operationType: 'expense.record',
    });
    expect(outcome).toEqual({ kind: 'no_commit', code: 'unsupported_operation' });
    expect(invoke).not.toHaveBeenCalled();
  });
});
