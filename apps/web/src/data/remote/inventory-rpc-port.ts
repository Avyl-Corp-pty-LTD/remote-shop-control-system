import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './database.types';
import { directRpcHeaders } from './direct-rpc-headers';
import type { InventoryRpcFailure, InventoryRpcPort } from './inventory-transport';

export const INVENTORY_RPC_TIMEOUT_MS = 20_000;

/**
 * Production transport for online inventory operations. The envelope is posted unchanged as `p_envelope`
 * with the signed-in session's bearer token. A missing session is reported as a failure; callers check the
 * session before creating the durable attempt, so no send is attempted without credentials.
 */
export function createSupabaseInventoryRpcPort(
  client: SupabaseClient<Database>,
  fetchRequest: typeof fetch = globalThis.fetch.bind(globalThis),
  timeoutMs = INVENTORY_RPC_TIMEOUT_MS,
): InventoryRpcPort {
  const configuration = client as unknown as {
    readonly supabaseUrl: string;
    readonly supabaseKey: string;
    readonly headers: Record<string, string>;
    readonly rest: { readonly schemaName?: string };
  };
  return {
    async invoke(rpcName, envelope) {
      const { data: sessionData, error: sessionError } = await client.auth.getSession();
      if (sessionError || !sessionData.session?.access_token)
        return { data: null, error: { status: 401, code: 'no_session' } };
      const url = `${configuration.supabaseUrl.replace(/\/+$/u, '')}/rest/v1/rpc/${rpcName}`;
      const headers = directRpcHeaders(
        {
          supabaseKey: configuration.supabaseKey,
          headers: configuration.headers,
          ...(configuration.rest.schemaName ? { schemaName: configuration.rest.schemaName } : {}),
        },
        sessionData.session.access_token,
      );
      const response = await fetchRequest(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ p_envelope: envelope }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const body: unknown = await response.json().catch(() => null);
      if (response.ok) return { data: body, error: null, status: response.status };
      const record =
        typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
      const failure: InventoryRpcFailure = {
        status: response.status,
        ...(typeof record.code === 'string' ? { code: record.code } : {}),
      };
      return { data: null, error: failure, status: response.status };
    },
  };
}
