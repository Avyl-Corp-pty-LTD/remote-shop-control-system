import { operationOutcomeSchema } from '@avyl/sync-contracts';

/**
 * Raw result of one send, captured by the frozen-envelope transport before any interpretation
 * (design §11.5). `response` means the transport reached the REST endpoint and read a body.
 */
export type RawTransportResult =
  | {
      readonly kind: 'response';
      readonly httpStatus: number;
      readonly bodyText: string;
    }
  | { readonly kind: 'network_error' }
  | { readonly kind: 'aborted' };

export type SendClass = 'A' | 'B1' | 'B2' | 'C' | 'D' | 'E';
export type SendProvenance =
  | 'database'
  | 'transport'
  | 'gateway'
  | 'postgrest'
  | 'session'
  | 'client'
  | 'unknown';
export type SendSignal =
  | 'concurrent_state_changed'
  | 'cancelled_or_timed_out'
  | 'lock_wait_timeout'
  | 'request_timeout'
  | 'network_unknown'
  | 'gateway_unavailable'
  | 'postgrest_error'
  | 'session_expired'
  | 'missing_sqlstate'
  | 'untrusted_sqlstate'
  | 'response_unreadable';

export interface SendEvidence {
  readonly sendClass: SendClass;
  /** Outcome code (A/B1), 'operation_id_conflict' (B2) or SQLSTATE (C/D/E when trusted). */
  readonly code: string | null;
  /** Trusted raise-site message (C/D) only. */
  readonly message: string | null;
  readonly provenance: SendProvenance;
  readonly httpStatus: number | null;
  /** Specific cause for D and E; null for A, B and C. */
  readonly signal: SendSignal | null;
  readonly outcome: null | {
    readonly operationId: string;
    readonly state: 'accepted' | 'rejected' | 'needs_attention';
    readonly code: string;
    readonly payloadHash: string;
    readonly metadata: unknown;
    readonly replayed: boolean;
    readonly entityId: string | null;
  };
}

/** RC-4 retry signal (13.3j `…20261102190000…:26`). */
export const RC4_MESSAGE = 'resolution_concurrent_canonical_state_changed';

/**
 * Class C allow-list keyed by SQLSTATE and raise-site message (design §8.5.3). Every other
 * combination is class E. Adding a site requires a design review entry naming the raise site.
 */
export const ROLLBACK_ALLOW_LIST: Readonly<Record<string, readonly string[]>> = Object.freeze({
  '42501': ['not_authorized', 'actor_mismatch'],
  '22023': [
    'invalid_envelope',
    'payload_too_large',
    'operation_type_mismatch',
    'unsupported_operation_type',
    'payload_version_unsupported',
  ],
  '23514': [
    'resolution_record_pre_finish_invalid',
    'resolution_record_commit_invalid',
    'resolution_record_link_missing',
  ],
});

const SQLSTATE = /^[0-9A-Z]{5}$/u;

function e(
  signal: SendSignal,
  provenance: SendProvenance,
  httpStatus: number | null,
  code: string | null = null,
): SendEvidence {
  return { sendClass: 'E', code, message: null, provenance, httpStatus, signal, outcome: null };
}

interface PostgrestErrorBody {
  readonly code: string | null;
  readonly message: string | null;
}

/** PostgREST error object: code, message, details, hint — each a string or null (§8.5.2 rule 3). */
function postgrestErrorBody(bodyText: string): PostgrestErrorBody | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const body = parsed as Record<string, unknown>;
  for (const key of ['code', 'message', 'details', 'hint'])
    if (!(key in body) || (body[key] !== null && typeof body[key] !== 'string')) return null;
  return { code: body.code as string | null, message: body.message as string | null };
}

/**
 * Classifies one send (design §8.5.1). Only a 2xx outcome bound to the frozen operation id is
 * canonical, and only a trusted database error at an allow-listed raise site proves rollback.
 * Everything else is unknown (E): the send may have committed.
 */
export function classifyResolutionOutcome(
  raw: RawTransportResult,
  frozenOperationId: string,
): SendEvidence {
  if (raw.kind === 'network_error') return e('network_unknown', 'transport', null);
  if (raw.kind === 'aborted') return e('request_timeout', 'transport', null);
  const status = raw.httpStatus;
  if (status >= 200 && status < 300) {
    let body: unknown;
    try {
      body = JSON.parse(raw.bodyText);
    } catch {
      return e('response_unreadable', 'unknown', status);
    }
    const parsed = operationOutcomeSchema.safeParse(Array.isArray(body) ? body[0] : body);
    if (!parsed.success || parsed.data.operationId !== frozenOperationId)
      return e('response_unreadable', 'unknown', status);
    const outcome = parsed.data;
    if (outcome.kind === 'conflict')
      return {
        sendClass: 'B2',
        code: 'operation_id_conflict',
        message: null,
        provenance: 'database',
        httpStatus: status,
        signal: null,
        outcome: null,
      };
    if (outcome.state === 'awaiting_dependencies')
      return e('response_unreadable', 'unknown', status);
    const entityId = outcome.metadata.entity_refs?.[0]?.id ?? null;
    return {
      sendClass: outcome.state === 'accepted' ? 'A' : 'B1',
      code: outcome.code,
      message: null,
      provenance: 'database',
      httpStatus: status,
      signal: null,
      outcome: {
        operationId: outcome.operationId,
        state: outcome.state,
        code: outcome.code,
        payloadHash: outcome.payloadHash,
        metadata: outcome.metadata,
        replayed: outcome.replayed,
        entityId,
      },
    };
  }
  if (status === 401) return e('session_expired', 'session', status);
  if (status === 502 || status === 503 || status === 504)
    return e('gateway_unavailable', 'gateway', status);
  const error = postgrestErrorBody(raw.bodyText);
  if (!error)
    return e(status === 403 ? 'postgrest_error' : 'gateway_unavailable', 'gateway', status);
  if (!error.code) return e('missing_sqlstate', 'unknown', status);
  if (error.code.startsWith('PGRST')) return e('postgrest_error', 'postgrest', status, error.code);
  if (!SQLSTATE.test(error.code)) return e('missing_sqlstate', 'unknown', status);
  // A trusted database error. Its SQLSTATE proves only that this send's transaction rolled back.
  if (error.code === '40001' && error.message === RC4_MESSAGE)
    return {
      sendClass: 'D',
      code: '40001',
      message: RC4_MESSAGE,
      provenance: 'database',
      httpStatus: status,
      signal: 'concurrent_state_changed',
      outcome: null,
    };
  if (error.message !== null && ROLLBACK_ALLOW_LIST[error.code]?.includes(error.message))
    return {
      sendClass: 'C',
      code: error.code,
      message: error.message,
      provenance: 'database',
      httpStatus: status,
      signal: null,
      outcome: null,
    };
  if (error.code === '57014') return e('cancelled_or_timed_out', 'database', status, error.code);
  if (error.code === '55P03') return e('lock_wait_timeout', 'database', status, error.code);
  return e('untrusted_sqlstate', 'database', status, error.code);
}
