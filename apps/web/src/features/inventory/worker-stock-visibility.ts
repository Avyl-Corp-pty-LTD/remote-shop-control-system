export type WorkerStockVisibilityState =
  | 'VISIBLE_CONFIRMED_ACTIVE'
  | 'BLIND_CLOSING'
  | 'REVEALED_POST_WINDOW'
  | 'HIDDEN_UNCONFIRMED';

export interface WorkerStockVisibilityInput {
  readonly online: boolean;
  readonly canonicalReadSucceeded: boolean;
  readonly sessionId: string | null;
  readonly sessionState: 'open' | 'active' | 'closing' | 'closed' | null;
  readonly visibilityGeneration: number | null;
  readonly activeGrant?: {
    readonly sessionId: string;
    readonly visibilityGeneration: number;
  } | null;
  readonly latestClosingAttemptSeq?: number | null;
  readonly postCountAuthorization?: {
    readonly sessionId: string;
    readonly closingAttemptSeq: number;
    readonly visibilityGeneration: number;
    readonly countCommitted: boolean;
    readonly revealReadSucceeded: boolean;
  } | null;
}

/** One authority for every Worker Expected-derived surface. Missing or stale proof fails closed. */
export function workerStockVisibility(
  input: WorkerStockVisibilityInput,
): WorkerStockVisibilityState {
  if (
    !input.online ||
    !input.canonicalReadSucceeded ||
    !input.sessionId ||
    input.visibilityGeneration === null
  )
    return 'HIDDEN_UNCONFIRMED';
  const reveal = input.postCountAuthorization;
  if (
    reveal &&
    reveal.countCommitted &&
    reveal.revealReadSucceeded &&
    reveal.sessionId === input.sessionId &&
    reveal.visibilityGeneration === input.visibilityGeneration &&
    reveal.closingAttemptSeq === input.latestClosingAttemptSeq &&
    (input.sessionState === 'closing' || input.sessionState === 'closed')
  )
    return 'REVEALED_POST_WINDOW';
  if (input.sessionState === 'closing') return 'BLIND_CLOSING';
  if (input.sessionState === 'closed') return 'REVEALED_POST_WINDOW';
  const grant = input.activeGrant;
  if (
    grant &&
    grant.sessionId === input.sessionId &&
    grant.visibilityGeneration === input.visibilityGeneration &&
    (input.sessionState === 'open' || input.sessionState === 'active')
  )
    return 'VISIBLE_CONFIRMED_ACTIVE';
  return 'HIDDEN_UNCONFIRMED';
}

export function mayRenderWorkerExpected(state: WorkerStockVisibilityState): boolean {
  return state === 'VISIBLE_CONFIRMED_ACTIVE' || state === 'REVEALED_POST_WINDOW';
}
