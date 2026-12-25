import { formatCents, parseRandsToCents } from '@avyl/domain';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * The shop's opening cash: the amount in the till before trading starts. One client path for every
 * screen that offers it (Shop Cash → Movements, and the Owner Home setup).
 *
 * The authority is the server's record_opening_cash_float: Owner-only, one per shop, only while the
 * shop session is OPEN (not trading), and only before any cash movement exists. An empty till is a
 * legitimate start, so zero is valid here (the shared rand parser is positive-only, so it is not used
 * for zero). Nothing in this module decides eligibility: the server does, and its refusals are explained.
 */

const AMOUNT = /^(?:R\s*)?(0|[1-9]\d*)(?:\.(\d{1,2}))?$/u;

export type OpeningCashAmount =
  | { readonly ok: true; readonly cents: string; readonly display: string }
  | { readonly ok: false; readonly message: string };

export function parseOpeningCash(text: string): OpeningCashAmount {
  const trimmed = text.trim();
  if (trimmed === '') {
    return { ok: false, message: 'Enter the cash in the till. Enter 0.00 if the till is empty.' };
  }
  const match = AMOUNT.exec(trimmed);
  if (!match) {
    return {
      ok: false,
      message: 'Enter a rand amount with at most two decimal places, for example 500.00.',
    };
  }
  const exact = BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
  if (exact === 0n) return { ok: true, cents: '0', display: formatCents(0n) };
  try {
    const cents = parseRandsToCents(trimmed);
    return { ok: true, cents: String(cents), display: formatCents(cents) };
  } catch {
    return { ok: false, message: 'That amount is too large. Check it and try again.' };
  }
}

/** Stable per attempt, so a retry after an unclear result replays the same request, never a second one. */
export function openingCashAttemptId(shopId: string, sessionId: string, cents: string): string {
  // Kept in origin-scoped persistent browser storage: a retry from another tab or after a reload must send
  // the same request id so the server replays the original record instead of refusing a "second" one.
  const key = `luna-opening-float:${shopId}:${sessionId}:${cents}`;
  try {
    const saved = localStorage.getItem(key);
    if (saved) return saved;
    const id = crypto.randomUUID();
    localStorage.setItem(key, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

export type OpeningCashRefusal =
  | 'already_set'
  | 'not_open_session'
  | 'cash_already_started'
  | 'not_authorised'
  | 'invalid_amount';

export type OpeningCashOutcome =
  | { readonly kind: 'recorded' }
  | { readonly kind: 'refused'; readonly reason: OpeningCashRefusal; readonly message: string }
  | { readonly kind: 'unconfirmed'; readonly message: string };

const REFUSALS: readonly [string, OpeningCashRefusal, string][] = [
  [
    'opening_float_already_initialized',
    'already_set',
    'Opening cash is already set for this shop and cannot be changed. Refresh to see it.',
  ],
  [
    'cash_control_already_initialized',
    'cash_already_started',
    'Cash has already been recorded for this shop (for example a till expense), so opening cash can no longer be set.',
  ],
  [
    'session_not_current',
    'not_open_session',
    'Opening cash can only be set while the shop is open for setup, before trading starts. Refresh and check the shop status.',
  ],
  ['not_authorized', 'not_authorised', 'Only the shop Owner can set opening cash.'],
  [
    'amount_out_of_range',
    'invalid_amount',
    'That amount was not accepted. Enter a rand amount such as 500.00, or 0.00 for an empty till.',
  ],
];

export const OPENING_CASH_UNCONFIRMED =
  'LUNA could not confirm that opening cash was recorded. Check the shop status, then try again: the same amount is safe to retry.';

/**
 * Records the opening cash. An exact replay of an earlier attempt returns the original record, so
 * "recorded" also covers a retry after an unclear result.
 */
export async function recordOpeningCash(
  client: Pick<SupabaseClient, 'rpc'>,
  input: { readonly shopId: string; readonly sessionId: string; readonly cents: string },
): Promise<OpeningCashOutcome> {
  try {
    const { error } = await client.rpc('record_opening_cash_float', {
      p_shop_id: input.shopId,
      p_float_id: openingCashAttemptId(input.shopId, input.sessionId, input.cents),
      p_shop_session_id: input.sessionId,
      p_amount_cents: input.cents,
    });
    if (!error) return { kind: 'recorded' };
    const text = `${error.message ?? ''} ${error.code ?? ''}`;
    for (const [needle, reason, message] of REFUSALS) {
      if (text.includes(needle)) return { kind: 'refused', reason, message };
    }
    if (error.code === '42501') {
      return { kind: 'refused', reason: 'not_authorised', message: REFUSALS[3]![2] };
    }
    return { kind: 'unconfirmed', message: OPENING_CASH_UNCONFIRMED };
  } catch {
    return { kind: 'unconfirmed', message: OPENING_CASH_UNCONFIRMED };
  }
}

// ---------------------------------------------------------------------------
// What the Owner is shown

export type OpeningCashReadiness =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'loaded'; readonly recorded: boolean };

export type OpeningCashSession =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'none' }
  | {
      readonly kind: 'state';
      readonly state: 'OPEN' | 'ACTIVE' | 'CLOSING' | 'CLOSED';
      readonly sessionId: string;
    };

/**
 * Cash activity the Owner's own cash summary already shows. The server refuses opening cash once any cash
 * MOVEMENT exists in the shop (counts do not matter), but no reader reports that for the whole shop, so this
 * only recognises what the current session's summary reveals: a non-zero movement total. It can miss earlier
 * activity, or movements that net to zero; the server's refusal is then the authority and is shown as such.
 * A basis carried from counts is deliberately NOT treated as activity: the server does not refuse for it.
 */
export function cashAlreadyStarted(
  summary:
    | {
        readonly movementTotals?: Readonly<Record<string, string | undefined>> | undefined;
      }
    | null
    | undefined,
): boolean {
  if (!summary) return false;
  return Object.values(summary.movementTotals ?? {}).some((value) => {
    if (typeof value !== 'string') return false;
    try {
      return BigInt(value) !== 0n;
    } catch {
      return false;
    }
  });
}

export const CASH_ALREADY_STARTED_MESSAGE =
  'Cash has already been recorded for this shop (for example a sale or a till expense), so opening cash can no longer be set.';

export type OpeningCashView =
  | { readonly kind: 'checking' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'recorded' }
  | { readonly kind: 'not_allowed'; readonly message: string }
  | { readonly kind: 'ready'; readonly needsSession: boolean };

/**
 * Whether the form is offered. The cash summary showing "Unknown" is never enough: the shop must not
 * already have opening cash (the setup status says so for the whole shop), and the session must be one
 * the server will accept (OPEN, or none yet so a setup session is opened). The server still decides.
 */
export function openingCashView(input: {
  readonly readiness: OpeningCashReadiness;
  readonly session: OpeningCashSession;
  /** True when cash activity is already visible (see cashAlreadyStarted) or the server has said so. */
  readonly cashStarted?: boolean;
}): OpeningCashView {
  const { readiness, session } = input;
  if (readiness.kind === 'failed') return { kind: 'unavailable' };
  if (readiness.kind === 'loading') return { kind: 'checking' };
  if (readiness.recorded) return { kind: 'recorded' };
  if (input.cashStarted) return { kind: 'not_allowed', message: CASH_ALREADY_STARTED_MESSAGE };
  if (session.kind === 'failed') return { kind: 'unavailable' };
  if (session.kind === 'loading') return { kind: 'checking' };
  if (session.kind === 'none') return { kind: 'ready', needsSession: true };
  if (session.state === 'OPEN') return { kind: 'ready', needsSession: false };
  return {
    kind: 'not_allowed',
    message:
      session.state === 'ACTIVE'
        ? 'Trading has started, so opening cash can no longer be set. It can only be set while the shop is open for setup, before trading starts.'
        : 'The shop is closing, so opening cash cannot be set now.',
  };
}
