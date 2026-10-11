export type TransportFailureClass =
  | 'network'
  | 'timeout'
  | 'rate_limited'
  | 'server'
  | 'auth'
  | 'authorization'
  | 'local_conflict'
  | 'protocol';

export interface ClassifiedTransportFailure {
  readonly failureClass: TransportFailureClass;
  readonly retryable: boolean;
  readonly refreshAuth: boolean;
}

export function classifyTransportFailure(input: {
  readonly status?: number;
  readonly timedOut?: boolean;
  readonly networkFailure?: boolean;
  readonly messageCode?: string;
}): ClassifiedTransportFailure {
  if (input.messageCode === 'local_sequence_conflict')
    return { failureClass: 'local_conflict', retryable: false, refreshAuth: false };
  if (input.timedOut) return { failureClass: 'timeout', retryable: true, refreshAuth: false };
  if (input.networkFailure || input.status === undefined)
    return { failureClass: 'network', retryable: true, refreshAuth: false };
  if (input.status === 401) return { failureClass: 'auth', retryable: false, refreshAuth: true };
  if (input.status === 408) return { failureClass: 'timeout', retryable: true, refreshAuth: false };
  if (input.status === 429)
    return { failureClass: 'rate_limited', retryable: true, refreshAuth: false };
  if (input.status >= 500) return { failureClass: 'server', retryable: true, refreshAuth: false };
  if (input.status === 403)
    return { failureClass: 'authorization', retryable: true, refreshAuth: false };
  // A typed RPC business rejection is a successful structured outcome. An
  // unstructured 4xx is therefore a re-evaluable transport/protocol failure.
  return { failureClass: 'protocol', retryable: true, refreshAuth: false };
}

const BASE_RETRY_MS = 10_000;
const MAX_RETRY_MS = 15 * 60_000;
const PROTOCOL_BASE_RETRY_MS = 60_000;
const PROTOCOL_MAX_RETRY_MS = 60 * 60_000;
const MAX_RETRY_AFTER_MS = 60 * 60_000;

/** Bounded exponential retry delay; randomFraction is injected for deterministic tests. */
export function retryDelayMs(
  attemptCount: number,
  randomFraction = 0.5,
  retryAfterMs?: number,
  failureClass?: TransportFailureClass,
): number {
  if (!Number.isSafeInteger(attemptCount) || attemptCount < 1)
    throw new RangeError('attemptCount must be a positive safe integer.');
  if (!Number.isFinite(randomFraction) || randomFraction < 0 || randomFraction > 1)
    throw new RangeError('randomFraction must be between zero and one.');
  if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs >= 0)
    return Math.min(retryAfterMs, MAX_RETRY_AFTER_MS);
  const protocol = failureClass === 'protocol';
  const cap = protocol ? PROTOCOL_MAX_RETRY_MS : MAX_RETRY_MS;
  const base = protocol ? PROTOCOL_BASE_RETRY_MS : BASE_RETRY_MS;
  const exponential = Math.min(cap, base * 2 ** Math.min(attemptCount - 1, 20));
  return Math.min(cap, Math.round(exponential * (0.75 + randomFraction * 0.5)));
}

export function parseRetryAfter(value: string | null, nowMs: number): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  const date = Date.parse(value);
  return Number.isFinite(date)
    ? Math.max(0, Math.min(date - nowMs, MAX_RETRY_AFTER_MS))
    : undefined;
}
