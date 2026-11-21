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
    expect(classifyInventoryRpcError({ code: 'CS001' }, 400)).toEqual({
      kind: 'no_commit',
      code: 'insufficient_stock',
    });
    expect(classifyInventoryRpcError({ code: 'CA001' }, 400)).toEqual({
      kind: 'no_commit',
      code: 'activation_refused',
    });
    expect(classifyInventoryRpcError({ code: 'CV001' }, 400)).toEqual({
      kind: 'no_commit',
      code: 'unsupported_conversion_allocation',
    });
    expect(classifyInventoryRpcError({ code: 'CR001' }, 400)).toEqual({
      kind: 'no_commit',
      code: 'invalid_cumulative_restoration',
    });
    expect(classifyInventoryRpcError({ code: '22003' }, 400)).toEqual({
      kind: 'no_commit',
      code: 'amount_out_of_range',
    });
    expect(classifyInventoryRpcError({ code: 'CA003' }, 400)).toEqual({
      kind: 'no_commit',
      code: 'activation_refused',
    });
    expect(classifyInventoryRpcError({ code: '0A000' }, 400)).toEqual({
      kind: 'no_commit',
      code: 'unsupported_operation',
    });
    expect(classifyInventoryRpcError({ code: '25000' }, 400)).toEqual({
      kind: 'unknown',
      code: 'transaction_state_requires_review',
    });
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

  it('routes unknown-cost resolution to the dedicated canonical writer', async () => {
    const invoke = vi.fn(async () => ({
      data: { state: 'accepted', code: 'cost_resolved' },
      error: null,
    }));
    const envelope = { operationType: 'inventory.cost_resolution', operationId: 'x' };
    await createInventoryOperationTransport({ invoke })(envelope);
    expect(invoke).toHaveBeenCalledWith('inventory_cost_resolve', envelope);
  });

  it('routes procurement and costing operations through their existing RPC contracts', async () => {
    const invoke = vi.fn(async () => ({
      data: { state: 'accepted', code: 'recorded' },
      error: null,
    }));
    const transport = createInventoryOperationTransport({ invoke });
    for (const [operationType, rpcName] of [
      ['purchase.record', 'purchase_record'],
      ['inventory.costing.checkpoint_attest', 'inventory_costing_checkpoint_attest'],
      ['inventory.costing.declaration_save', 'inventory_costing_declaration_save_v1'],
      ['inventory.costing.activate', 'inventory_costing_activate'],
    ] as const) {
      const envelope = { operationType, operationId: 'stable-attempt' };
      expect(await transport(envelope)).toMatchObject({ kind: 'canonical', outcome: 'ACCEPTED' });
      expect(invoke).toHaveBeenLastCalledWith(rpcName, envelope);
    }
  });

  it('routes Owner purchase and costing operations without changing the frozen envelopes', async () => {
    const invoke = vi.fn(async () => ({
      data: { state: 'accepted', code: 'checkpoint_attested' },
      error: null,
    }));
    const transport = createInventoryOperationTransport({ invoke });
    for (const [operationType, rpcName] of [
      ['purchase.record', 'purchase_record'],
      ['inventory.costing.declaration_save', 'inventory_costing_declaration_save_v1'],
      ['inventory.costing.checkpoint_attest', 'inventory_costing_checkpoint_attest'],
      ['inventory.costing.activate', 'inventory_costing_activate'],
    ] as const) {
      const envelope = {
        operationType,
        operationId: crypto.randomUUID(),
        payload: { frozen: true },
      };
      await transport(envelope);
      expect(invoke).toHaveBeenLastCalledWith(rpcName, envelope);
    }
  });

  it('treats an authoritative insufficient-stock result as terminal and visible', () => {
    expect(classifyInventoryRpcResponse({ state: 'rejected', code: 'insufficient_stock' })).toEqual(
      {
        kind: 'canonical',
        outcome: 'REJECTED',
        code: 'insufficient_stock',
      },
    );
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
