import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createSupabaseInventoryRpcPort } from './inventory-rpc-port';

function fakeClient(token: string | null): SupabaseClient {
  return {
    supabaseUrl: 'https://example.test/',
    supabaseKey: 'anon-key',
    headers: {},
    rest: {},
    auth: {
      getSession: async () => ({
        data: { session: token ? { access_token: token } : null },
        error: null,
      }),
    },
  } as unknown as SupabaseClient;
}

describe('production inventory RPC port (Sprint 11.4)', () => {
  it('posts the frozen envelope as p_envelope with the session bearer token', async () => {
    const fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ state: 'accepted', code: 'receipt_recorded' }), {
          status: 200,
        }),
    );
    const port = createSupabaseInventoryRpcPort(
      fakeClient('token-1'),
      fetch as unknown as typeof globalThis.fetch,
    );
    const envelope = { operationType: 'purchase.receive', operationId: 'x' };
    const outcome = await port.invoke('purchase_receive', envelope);
    expect(outcome.error).toBeNull();
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://example.test/rest/v1/rpc/purchase_receive');
    expect(JSON.parse(String(init.body))).toEqual({ p_envelope: envelope });
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer token-1');
  });

  it('reports a raised SQLSTATE as a failure, and sends nothing without a session', async () => {
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ code: '42501' }), { status: 403 }),
    );
    const port = createSupabaseInventoryRpcPort(
      fakeClient('token-1'),
      fetch as unknown as typeof globalThis.fetch,
    );
    expect(await port.invoke('purchase_receive', {})).toMatchObject({
      error: { code: '42501', status: 403 },
    });

    const silent = vi.fn();
    const noSession = createSupabaseInventoryRpcPort(
      fakeClient(null),
      silent as unknown as typeof globalThis.fetch,
    );
    expect(await noSession.invoke('purchase_receive', {})).toMatchObject({
      error: { code: 'no_session' },
    });
    expect(silent).not.toHaveBeenCalled();
  });
});
