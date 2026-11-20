import { parseRandsToCents } from '@avyl/domain';
import type { OpeningLineCost } from '../../features/inventory/inventory-client';

/**
 * What the Owner says a new product cost, for opening stock after costing is active.
 *
 * There is deliberately no default: the Owner must pick one of three answers for every product that has stock.
 * "Total paid" is the amount paid for the WHOLE quantity (not per unit), "Free" is an explicit R0.00, and
 * "Cost unknown" is a deliberate choice that keeps profit unavailable for those units. A blank amount is never
 * read as zero. Nothing here decides eligibility: the server validates and records the cost with the quantity.
 */
export type OpeningCostChoice = '' | 'known' | 'free' | 'unknown';

export interface OpeningCostDraft {
  readonly choice: OpeningCostChoice;
  /** Total paid for the whole quantity, in rands. Used only when choice is 'known'. */
  readonly amount: string;
  /** Where the cost comes from (an invoice, a receipt, a supplier note). Required for known and free. */
  readonly evidence: string;
}

export const EMPTY_OPENING_COST_DRAFT: OpeningCostDraft = { choice: '', amount: '', evidence: '' };

/** The server stores whole cents in at most eleven digits. */
const MAX_TOTAL_CENTS = 99_999_999_999n;
export const OPENING_EVIDENCE_MAX_LENGTH = 500;

export type OpeningCostResult =
  | { readonly ok: true; readonly cost: OpeningLineCost }
  | { readonly ok: false; readonly message: string };

export function resolveOpeningCost(
  draft: OpeningCostDraft | undefined,
  productName: string,
): OpeningCostResult {
  const choice = draft?.choice ?? '';
  if (choice === '') {
    return {
      ok: false,
      message: `Say what ${productName} cost: the total you paid, Free, or Cost unknown.`,
    };
  }
  if (choice === 'unknown') return { ok: true, cost: { basis: 'unknown' } };
  const evidence = (draft?.evidence ?? '').trim();
  if (evidence === '') {
    return {
      ok: false,
      message:
        choice === 'free'
          ? 'Say why it cost nothing, for example a free sample or a gift.'
          : 'Say where this cost comes from, for example the invoice number.',
    };
  }
  if (evidence.length > OPENING_EVIDENCE_MAX_LENGTH || /\p{Cc}/u.test(evidence)) {
    return { ok: false, message: 'Keep the note under 500 characters, in plain text.' };
  }
  if (choice === 'free') return { ok: true, cost: { basis: 'known_zero', evidence } };
  const amount = (draft?.amount ?? '').trim();
  if (amount === '') {
    return {
      ok: false,
      message: 'Enter the total you paid for all of it. Choose Free if it cost nothing.',
    };
  }
  try {
    const cents = parseRandsToCents(amount);
    if (cents > MAX_TOTAL_CENTS) throw new RangeError('too large');
    return { ok: true, cost: { basis: 'known', totalCostCents: String(cents), evidence } };
  } catch {
    const isZero = /^(?:R\s*)?0+(?:\.0{1,2})?$/u.test(amount);
    return {
      ok: false,
      message: isZero
        ? 'R0.00 is not entered as an amount. Choose Free if it cost nothing.'
        : 'Enter a rand amount above zero with at most two decimal places, for example 250.00.',
    };
  }
}
