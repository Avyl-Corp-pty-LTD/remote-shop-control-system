import {
  isOfflineEligibleOperation,
  operationOutcomeSchema,
  saleCreatePayloadV3Schema,
  type OperationEnvelopeV1,
  type OperationOutcome,
} from '@avyl/sync-contracts';
import { canonicalizeUuid } from '@avyl/sync';
import { classifyTransportFailure, parseRetryAfter, type TransportFailureClass } from '@avyl/sync';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './database.types';
import { directRpcHeaders } from './direct-rpc-headers';

export interface RpcFailure {
  readonly status?: number;
  readonly code?: string;
  readonly name?: string;
  readonly message?: string;
  readonly details?: string;
  readonly hint?: string;
  readonly retryAfter?: string | null;
  readonly headers?: { get(name: string): string | null };
}

export interface TransportAuthorization {
  /** Identity read from the same auth session as the access token. */
  readonly actorId: string;
  /** Ephemeral credential resolved before a durable operation lease is acquired. */
  readonly accessToken: string;
}

export interface OperationRpcPort {
  resolveAuthorization(): Promise<TransportAuthorization | null>;
  invoke(
    rpcName: 'create_sale' | 'expense_record',
    envelope: OperationEnvelopeV1,
    authorization: TransportAuthorization,
    signal?: AbortSignal,
  ): Promise<{
    readonly data: unknown;
    readonly error: RpcFailure | null;
    readonly status?: number;
  }>;
}

export const OPERATION_RPC_TIMEOUT_MS = 20_000;
export const OPERATION_LEASE_MS = 60_000;

export type OperationTransportResult =
  | { readonly kind: 'outcome'; readonly outcome: OperationOutcome }
  | {
      readonly kind: 'failure';
      readonly failureClass: TransportFailureClass;
      readonly retryable: boolean;
      readonly retryAfterMs?: number;
      readonly messageCode: string;
    }
  | { readonly kind: 'blocked_actor' }
  | { readonly kind: 'unsupported' };

export interface OperationTransport {
  resolveAuthorization(): Promise<TransportAuthorization | null>;
  submit(
    envelope: OperationEnvelopeV1,
    authorization: TransportAuthorization,
  ): Promise<OperationTransportResult>;
}

function toEnvelope(row: OperationEnvelopeV1): OperationEnvelopeV1 {
  return {
    envelopeVersion: row.envelopeVersion,
    operationId: row.operationId,
    operationType: row.operationType,
    payloadVersion: row.payloadVersion,
    shopId: row.shopId,
    actorId: row.actorId,
    deviceId: row.deviceId,
    localSequence: row.localSequence,
    shopSessionId: row.shopSessionId,
    clientCreatedAt: row.clientCreatedAt,
    timezone: row.timezone,
    dependencyIds: row.dependencyIds,
    payload: row.payload,
    ...(row.actorMembershipId ? { actorMembershipId: row.actorMembershipId } : {}),
    ...(row.clientAppVersion === undefined ? {} : { clientAppVersion: row.clientAppVersion }),
  };
}

function rpcFor(envelope: OperationEnvelopeV1): 'create_sale' | 'expense_record' | undefined {
  if (!isOfflineEligibleOperation(envelope)) return undefined;
  if (envelope.operationType === 'sale.create' && envelope.payloadVersion === 2)
    return 'create_sale';
  if (envelope.operationType === 'expense.record' && envelope.payloadVersion === 2)
    return 'expense_record';
  return undefined;
}

function onlineCreditRpcFor(envelope: OperationEnvelopeV1): 'create_sale' | undefined {
  if (envelope.operationType !== 'sale.create' || envelope.payloadVersion !== 3) return undefined;
  const payload = saleCreatePayloadV3Schema.safeParse(envelope.payload);
  return payload.success && payload.data.payments.some((payment) => payment.method === 'credit')
    ? 'create_sale'
    : undefined;
}

function responseError(error: RpcFailure, nowMs: number): OperationTransportResult {
  const localSequenceConflict =
    error.status === 409 && error.code === '23505' && error.message === 'local_sequence_conflict';
  if (error.status === 401)
    return {
      kind: 'failure',
      failureClass: 'auth',
      retryable: true,
      messageCode: 'auth_reverification_required',
    };
  if (error.code === '42501')
    return {
      kind: 'failure',
      failureClass: 'authorization',
      retryable: false,
      messageCode: 'authorization_denied',
    };
  if (error.code === 'CA003' || error.code === '0A000')
    return {
      kind: 'failure',
      failureClass: 'protocol',
      retryable: false,
      messageCode: error.code === 'CA003' ? 'activation_refused' : 'unsupported_operation',
    };
  if (error.code === '25000')
    return {
      kind: 'failure',
      failureClass: 'server',
      retryable: false,
      messageCode: 'database_outcome_requires_review',
    };
  const costingIntegrityCodes: Readonly<Record<string, string>> = {
    CS001: 'insufficient_stock',
    CV001: 'unsupported_conversion_allocation',
    CR001: 'invalid_cumulative_restoration',
    '22003': 'amount_out_of_range',
  };
  if (error.code && costingIntegrityCodes[error.code])
    return {
      kind: 'failure',
      failureClass: 'protocol',
      retryable: false,
      messageCode: costingIntegrityCodes[error.code]!,
    };
  if (error.code === '55P03')
    return {
      kind: 'failure',
      failureClass: 'server',
      retryable: true,
      messageCode: 'transient_lock_conflict',
    };
  const status = error.status;
  const classified = classifyTransportFailure({
    ...(status === undefined ? {} : { status }),
    ...(status === undefined ? { networkFailure: true } : {}),
    ...(localSequenceConflict ? { messageCode: 'local_sequence_conflict' } : {}),
    timedOut:
      error.name === 'AbortError' || error.code === 'ETIMEDOUT' || error.code === 'ECONNABORTED',
  });
  const retryAfter = error.retryAfter ?? error.headers?.get('Retry-After') ?? null;
  const retryAfterMs = parseRetryAfter(retryAfter, nowMs);
  return {
    kind: 'failure',
    failureClass: classified.failureClass,
    retryable: classified.retryable || classified.refreshAuth,
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    messageCode: localSequenceConflict
      ? 'local_sequence_conflict'
      : error.name === 'AbortError' || error.code === 'ETIMEDOUT' || error.code === 'ECONNABORTED'
        ? 'request_timeout'
        : /^[a-z][a-z0-9_]{0,63}$/u.test(error.code ?? '')
          ? error.code!
          : `http_${status ?? 'network'}`,
  };
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (('name' in error && error.name === 'AbortError') ||
      ('code' in error && (error.code === 'ETIMEDOUT' || error.code === 'ECONNABORTED')))
  );
}

function createOperationTransportWithRoute(
  port: OperationRpcPort,
  now: () => number = Date.now,
  timeoutMs = OPERATION_RPC_TIMEOUT_MS,
  routeFor: (
    envelope: OperationEnvelopeV1,
  ) => 'create_sale' | 'expense_record' | undefined = rpcFor,
): OperationTransport {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1)
    throw new RangeError('timeoutMs must be a positive integer.');
  const invoke = async (
    rpcName: 'create_sale' | 'expense_record',
    envelope: OperationEnvelopeV1,
    authorization: TransportAuthorization,
  ): Promise<{
    readonly response: {
      readonly data: unknown;
      readonly error: RpcFailure | null;
      readonly status?: number;
    };
    readonly timedOut: boolean;
  }> => {
    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const response = await port.invoke(rpcName, envelope, authorization, controller.signal);
      return { response, timedOut };
    } finally {
      clearTimeout(timeout);
    }
  };
  return {
    resolveAuthorization: () => port.resolveAuthorization(),
    async submit(input, authorization) {
      const envelope = toEnvelope(input);
      const rpcName = routeFor(envelope);
      if (!rpcName) return { kind: 'unsupported' };
      try {
        if (
          canonicalizeUuid(authorization.actorId, 'authorization.actorId') !==
          canonicalizeUuid(envelope.actorId, 'envelope.actorId')
        )
          return { kind: 'blocked_actor' };
      } catch {
        return { kind: 'blocked_actor' };
      }
      let response: {
        readonly data: unknown;
        readonly error: RpcFailure | null;
        readonly status?: number;
      };
      try {
        const result = await invoke(rpcName, envelope, authorization);
        if (result.timedOut) {
          return {
            kind: 'failure',
            failureClass: 'timeout',
            retryable: true,
            messageCode: 'request_timeout',
          };
        }
        response = result.response;
      } catch (error) {
        const timeout = isAbortError(error);
        const result = classifyTransportFailure({ timedOut: timeout, networkFailure: !timeout });
        return {
          kind: 'failure',
          failureClass: result.failureClass,
          retryable: result.retryable,
          messageCode: timeout ? 'request_timeout' : 'network_error',
        };
      }
      if (response.error)
        return responseError(
          {
            ...response.error,
            ...(response.error.status === undefined && response.status !== undefined
              ? { status: response.status }
              : {}),
          },
          now(),
        );
      const rawOutcome = Array.isArray(response.data)
        ? response.data.length === 1
          ? response.data[0]
          : undefined
        : response.data;
      const parsed = operationOutcomeSchema.safeParse(rawOutcome);
      if (!parsed.success)
        return {
          kind: 'failure',
          failureClass: 'protocol',
          retryable: true,
          messageCode: 'invalid_rpc_response',
        };
      if (
        canonicalizeUuid(parsed.data.operationId, 'response.operationId') !== envelope.operationId
      )
        return {
          kind: 'failure',
          failureClass: 'protocol',
          retryable: true,
          messageCode: 'response_operation_mismatch',
        };
      return { kind: 'outcome', outcome: parsed.data };
    },
  };
}

export function createOperationTransport(
  port: OperationRpcPort,
  now: () => number = Date.now,
  timeoutMs = OPERATION_RPC_TIMEOUT_MS,
): OperationTransport {
  return createOperationTransportWithRoute(port, now, timeoutMs, rpcFor);
}

/** Separate online-only entry point; v3 never becomes claimable by the offline sync lane. */
export function createOnlineCreditSaleTransport(
  port: OperationRpcPort,
  now: () => number = Date.now,
  timeoutMs = OPERATION_RPC_TIMEOUT_MS,
): OperationTransport {
  return createOperationTransportWithRoute(port, now, timeoutMs, onlineCreditRpcFor);
}

/** Browser adapter bound to the repository's typed Supabase client. */
function createSupabaseTransport(
  client: SupabaseClient<Database>,
  fetchRequest: typeof fetch = globalThis.fetch.bind(globalThis),
  timeoutMs = OPERATION_RPC_TIMEOUT_MS,
  routeFor: (
    envelope: OperationEnvelopeV1,
  ) => 'create_sale' | 'expense_record' | undefined = rpcFor,
): OperationTransport {
  // SupabaseClient's `fetch` is deliberately auth-bound: in supabase-js 2.86 it
  // calls `_getAccessToken()` for every request, which calls auth.getSession().
  // Operation RPCs instead use the already-resolved token on a direct
  // PostgREST request, so nothing in the attempt can start another auth lookup.
  const configuration = client as unknown as {
    readonly supabaseUrl: string;
    readonly supabaseKey: string;
    readonly headers: Record<string, string>;
    readonly rest: { readonly schemaName?: string };
  };
  return createOperationTransportWithRoute(
    {
      async resolveAuthorization() {
        const { data, error } = await client.auth.getSession();
        if (error) throw error;
        const session = data.session;
        if (!session?.user.id || !session.access_token) return null;
        return { actorId: session.user.id, accessToken: session.access_token };
      },
      async invoke(rpcName, envelope, authorization, signal) {
        const url = `${configuration.supabaseUrl.replace(/\/+$/u, '')}/rest/v1/rpc/${rpcName}`;
        const headers = directRpcHeaders(
          {
            supabaseKey: configuration.supabaseKey,
            headers: configuration.headers,
            ...(configuration.rest.schemaName ? { schemaName: configuration.rest.schemaName } : {}),
          },
          authorization.accessToken,
        );
        const response = await fetchRequest(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ p_envelope: envelope }),
          ...(signal ? { signal } : {}),
        });
        let data: unknown = null;
        try {
          data = await response.json();
        } catch {
          // Preserve the real HTTP status below. Invalid/missing success JSON is
          // classified by the normal response-schema guard.
        }
        if (response.ok) return { data, error: null, status: response.status };
        const body =
          typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
        const stringField = (key: string) =>
          typeof body[key] === 'string' ? (body[key] as string) : undefined;
        const code = stringField('code');
        const message = stringField('message');
        const details = stringField('details');
        const hint = stringField('hint');
        return {
          data: null,
          status: response.status,
          error: {
            status: response.status,
            ...(code === undefined ? {} : { code }),
            ...(message === undefined ? {} : { message }),
            ...(details === undefined ? {} : { details }),
            ...(hint === undefined ? {} : { hint }),
            headers: response.headers,
          },
        };
      },
    },
    Date.now,
    timeoutMs,
    routeFor,
  );
}

export function createSupabaseOperationTransport(
  client: SupabaseClient<Database>,
  fetchRequest: typeof fetch = globalThis.fetch.bind(globalThis),
  timeoutMs = OPERATION_RPC_TIMEOUT_MS,
): OperationTransport {
  return createSupabaseTransport(client, fetchRequest, timeoutMs, rpcFor);
}

export function createSupabaseOnlineCreditSaleTransport(
  client: SupabaseClient<Database>,
  fetchRequest: typeof fetch = globalThis.fetch.bind(globalThis),
  timeoutMs = OPERATION_RPC_TIMEOUT_MS,
): OperationTransport {
  return createSupabaseTransport(client, fetchRequest, timeoutMs, onlineCreditRpcFor);
}
