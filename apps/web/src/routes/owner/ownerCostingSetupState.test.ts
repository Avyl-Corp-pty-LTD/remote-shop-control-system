import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';
import { CLIENT_UNAVAILABLE, useCostingSetupState } from './ownerCostingSetupState';

afterEach(() => vi.restoreAllMocks());

const statusFor = (state: string, lastRefusalCode: string | null = null) => ({
  state,
  globalRelease: true,
  shopAuthorizationAvailable: true,
  positionCount: 1,
  missingDeclarations: 0,
  negativePositions: 0,
  unresolvedOperations: 0,
  checkpointReady: true,
  reconciliationPending: false,
  sessionConflict: false,
  lastRefusalCode,
  offlineCompleteness: 'OWNER_ATTESTATION_REQUIRED',
});

type Reply = { data: unknown; error: unknown };
function fakeClient(reply: (fn: string, shopId: string) => Reply | Promise<Reply>) {
  return {
    rpc: vi.fn(async (fn: string, args: { p_shop_id: string }) => reply(fn, args.p_shop_id)),
  } as unknown as SupabaseClient<Database>;
}

describe('useCostingSetupState', () => {
  it('never shows the previous shop’s status on the render after a shop switch', async () => {
    const client = fakeClient((fn, shop) => {
      if (shop === 'shop-b') return new Promise<Reply>(() => undefined); // B never answers
      return fn === 'inventory_costing_status_v1'
        ? { data: statusFor('ACTIVE', 'shop_a_refusal'), error: null }
        : { data: [], error: null };
    });
    const { result, rerender } = renderHook(({ shop }) => useCostingSetupState(client, shop), {
      initialProps: { shop: 'shop-a' },
    });
    await waitFor(() => expect(result.current.status?.state).toBe('ACTIVE'));
    rerender({ shop: 'shop-b' });
    // Checked on the very first render with the new shop, before any effect could clear state.
    expect(result.current.status).toBeNull();
    expect(result.current.loadState).toBe('loading');
    expect(result.current.declarationsState).toBe('loading');
  });

  it('reports a missing client as a failure instead of loading forever', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { result } = renderHook(() => useCostingSetupState(null, 'shop-a'));
    await waitFor(() => expect(result.current.loadState).toBe('failed'));
    expect(result.current.statusDiagnostic).toBe(CLIENT_UNAVAILABLE);
    expect(result.current.declarationsState).toBe('failed');
    await expect(result.current.reload()).rejects.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it('keeps a loaded status when only the declarations reader fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const client = fakeClient((fn) =>
      fn === 'inventory_costing_status_v1'
        ? { data: statusFor('NOT_RELEASED'), error: null }
        : { data: null, error: { code: 'PGRST202', message: 'missing' } },
    );
    const { result } = renderHook(() => useCostingSetupState(client, 'shop-a'));
    await waitFor(() => expect(result.current.loadState).toBe('loaded'));
    expect(result.current.status?.state).toBe('NOT_RELEASED');
    expect(result.current.declarationsState).toBe('failed');
    expect(result.current.declarationsDiagnostic).toBe('PGRST202');
    expect(result.current.revisions).toEqual([]);
    expect(warn).toHaveBeenCalledWith(
      '[owner-costing] inventory_costing_declarations_v1 failed: PGRST202',
    );
  });

  it('shows a loaded status even while the declarations read never settles', async () => {
    const client = fakeClient((fn) =>
      fn === 'inventory_costing_status_v1'
        ? { data: statusFor('PREPARING'), error: null }
        : new Promise<Reply>(() => undefined),
    );
    const { result } = renderHook(() => useCostingSetupState(client, 'shop-a'));
    await waitFor(() => expect(result.current.loadState).toBe('loaded'));
    expect(result.current.status?.state).toBe('PREPARING');
    expect(result.current.declarationsState).toBe('loading');
    await expect(result.current.reload()).resolves.toBeUndefined();
    expect(result.current.declarationsState).toBe('loading');
  });

  it('marks declarations as loading again during a refresh so stale revisions cannot be saved over', async () => {
    let declarationsReply: Promise<Reply> | Reply = { data: [], error: null };
    const client = fakeClient((fn) =>
      fn === 'inventory_costing_status_v1'
        ? { data: statusFor('PREPARING'), error: null }
        : declarationsReply,
    );
    const { result } = renderHook(() => useCostingSetupState(client, 'shop-a'));
    await waitFor(() => expect(result.current.declarationsState).toBe('loaded'));
    declarationsReply = new Promise<Reply>(() => undefined);
    await result.current.reload();
    await waitFor(() => expect(result.current.declarationsState).toBe('loading'));
    expect(result.current.loadState).toBe('loaded');
  });

  it('records a status failure code and rejects reload, while declarations still load', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const client = fakeClient((fn) =>
      fn === 'inventory_costing_status_v1'
        ? { data: null, error: { code: '42501', message: 'not_authorized' } }
        : { data: [], error: null },
    );
    const { result } = renderHook(() => useCostingSetupState(client, 'shop-a'));
    await waitFor(() => expect(result.current.loadState).toBe('failed'));
    expect(result.current.statusDiagnostic).toBe('42501');
    expect(result.current.declarationsState).toBe('loaded');
    await expect(result.current.reload()).rejects.toMatchObject({ code: '42501' });
  });
});
