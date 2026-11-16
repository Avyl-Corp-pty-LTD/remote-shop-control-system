import { formatOwnerMoney } from './owner-formatters';

/*
 * Presentation helpers for Shop Cash. They only relabel what the cash readers return: no amount
 * here is calculated from other amounts. Cents are exact integer strings, so sign handling uses
 * BigInt and never floating point.
 */

export type CashBasisSource =
  | 'opening_float'
  | 'prior_count'
  | 'carried_uncounted'
  | 'none'
  | 'no_basis';

export const CASH_BASIS_SOURCE_COPY: Record<CashBasisSource, string> = {
  opening_float: 'Opening float',
  prior_count: 'Previous session’s count',
  carried_uncounted: 'Carried forward, not counted',
  none: 'No basis',
  no_basis: 'No basis recorded',
};

export function cashBasisSourceLabel(source: string | null | undefined): string {
  if (source == null) return 'Not established';
  return CASH_BASIS_SOURCE_COPY[source as CashBasisSource] ?? 'Unknown';
}

/** True when the reader says no opening basis exists (rather than a basis of unknown amount). */
export function hasNoCashBasis(
  basisState: string | undefined,
  basisSource: string | null | undefined,
) {
  return basisState === 'NOT_ESTABLISHED' || basisSource === 'none' || basisSource === 'no_basis';
}

export const SESSION_STATE_COPY: Record<'OPEN' | 'ACTIVE' | 'CLOSING' | 'CLOSED', string> = {
  OPEN: 'Open',
  ACTIVE: 'Trading',
  CLOSING: 'Closing',
  CLOSED: 'Closed',
};

export type Direction = 'IN' | 'OUT' | 'NONE';

/** The direction of a signed cents value. */
export function centsDirection(cents: string): Direction {
  const value = BigInt(cents);
  return value > 0n ? 'IN' : value < 0n ? 'OUT' : 'NONE';
}

/** The reader reports cash refunds paid as a positive outflow; this is its effect on the till. */
export function tillEffectOfOutflow(cents: string): string {
  return (-BigInt(cents)).toString();
}

/**
 * A signed amount for reading aloud and on screen: "+R55.50", "−R35.50" or "R0.00". The sign
 * carries the direction; the label says it in words so colour and symbols are never the only cue.
 */
export function signedMoney(cents: string): { text: string; label: string; direction: Direction } {
  const value = BigInt(cents);
  const magnitude = value < 0n ? -value : value;
  const amount = formatOwnerMoney(magnitude.toString()) ?? 'Amount unknown';
  if (value > 0n)
    return { text: `+${amount}`, label: `adds ${amount} to expected cash`, direction: 'IN' };
  if (value < 0n)
    return { text: `−${amount}`, label: `removes ${amount} from expected cash`, direction: 'OUT' };
  return { text: amount, label: `no change, ${amount}`, direction: 'NONE' };
}

/** Counted minus expected, in words: short, over or matching. */
export function cashDifference(varianceCents: string): {
  kind: 'SHORT' | 'OVER' | 'MATCH';
  text: string;
} {
  const value = BigInt(varianceCents);
  const magnitude = value < 0n ? -value : value;
  const amount = formatOwnerMoney(magnitude.toString()) ?? 'amount unknown';
  if (value < 0n) return { kind: 'SHORT', text: `${amount} short` };
  if (value > 0n) return { kind: 'OVER', text: `${amount} over` };
  return { kind: 'MATCH', text: 'No difference' };
}
