import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './database.types';
import { directRpcHeaders } from './direct-rpc-headers';
import { RESOLUTION_COMMAND_TIMEOUT_MS } from './operation-resolution';
import type { RawTransportResult } from '../../features/resolution/outcome';
import type { FrozenTransport, ResolutionOperationType } from '../local/resolution-journal';

// Frozen-envelope transports (design §11.5, F-12, F-15). They send the stored envelope as-is and
// return the raw HTTP status and body; classification happens only in `classifyResolutionOutcome`.
// A direct PostgREST POST is used with an already-resolved token, so nothing between
// `beginResolutionSend` and the submission awaits an auth lookup (R4-N3).

export interface ResolutionTransportAuthorization {
  readonly actorId: string;
  readonly accessToken: string;
}

const RPC_FOR: Record<ResolutionOperationType, string> = {
  'resolution.verify': 'resolution_verify',
  'resolution.acknowledge': 'resolution_acknowledge',
  'resolution.withdraw': 'resolution_withdraw',
  'recovery.claim_submit': 'recovery_claim_submit',
};

/** Resolves the session token before a send begins; null when no session exists. */
export async function resolveResolutionAuthorization(
  client: SupabaseClient<Database>,
): Promise<ResolutionTransportAuthorization | null> {
  const { data, error } = await client.auth.getSession();
  if (error || !data.session?.user.id || !data.session.access_token) return null;
  return { actorId: data.session.user.id, accessToken: data.session.access_token };
}

/**
 * Builds the transport for one send. Preconditions run synchronously; an exception thrown here,
 * before `fetch` is called, is the only proof that a request never left the client.
 */
export function frozenResolutionTransport(
  client: SupabaseClient<Database>,
  authorization: ResolutionTransportAuthorization,
  fetchRequest: typeof fetch = globalThis.fetch.bind(globalThis),
  timeoutMs = RESOLUTION_COMMAND_TIMEOUT_MS,
): FrozenTransport {
  const configuration = client as unknown as {
    readonly supabaseUrl: string;
    readonly supabaseKey: string;
    readonly headers: Record<string, string>;
    readonly rest: { readonly schemaName?: string };
  };
  return (envelope) => {
    const rpc = RPC_FOR[envelope.operationType as ResolutionOperationType];
    if (!rpc) throw new TypeError('Unsupported resolution operation type.');
    const headers = directRpcHeaders(
      {
        supabaseKey: configuration.supabaseKey,
        headers: configuration.headers,
        ...(configuration.rest.schemaName ? { schemaName: configuration.rest.schemaName } : {}),
      },
      authorization.accessToken,
    );
    const body = JSON.stringify({ p_envelope: envelope });
    const url = `${configuration.supabaseUrl.replace(/\/+$/u, '')}/rest/v1/rpc/${rpc}`;
    const signal = AbortSignal.timeout(timeoutMs);
    // From here on the request may have been submitted: every failure is class E.
    const request = fetchRequest(url, { method: 'POST', headers, body, signal });
    const result = (async (): Promise<RawTransportResult> => {
      try {
        const response = await request;
        const bodyText = await response.text();
        return { kind: 'response', httpStatus: response.status, bodyText };
      } catch (error) {
        if (
          error &&
          typeof error === 'object' &&
          'name' in error &&
          (error.name === 'AbortError' || error.name === 'TimeoutError')
        )
          return { kind: 'aborted' };
        return { kind: 'network_error' };
      }
    })();
    return { result };
  };
}
