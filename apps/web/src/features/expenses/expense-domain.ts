import { parseRandsToCents } from '@avyl/domain';
import type { ExpenseNoteProblem } from '@avyl/sync-contracts';

export const EXPENSE_MAX_WHOLE_DIGITS = 17;

export type KeypadKey =
  | '0'
  | '1'
  | '2'
  | '3'
  | '4'
  | '5'
  | '6'
  | '7'
  | '8'
  | '9'
  | '.'
  | 'back'
  | 'clear';

/**
 * Pure keypad reducer over the entered text. Exact decimal text only: at most two
 * decimal places, no binary floating point, no leading zero runs.
 */
export function applyKeypadKey(text: string, key: KeypadKey): string {
  if (key === 'clear') return '';
  if (key === 'back') return text.slice(0, -1);
  if (key === '.') {
    if (text.includes('.')) return text;
    return text === '' ? '0.' : `${text}.`;
  }
  const [whole = '', fraction] = text.split('.');
  if (fraction !== undefined) {
    return fraction.length >= 2 ? text : `${text}${key}`;
  }
  if (whole === '0') return key === '0' ? text : key;
  if (whole.length >= EXPENSE_MAX_WHOLE_DIGITS) return text;
  return `${text}${key}`;
}

/** Exact cents for the entered text, or null when it is not a positive valid amount. */
export function amountTextToCents(text: string): bigint | null {
  const trimmed = text.endsWith('.') ? text.slice(0, -1) : text;
  if (trimmed === '') return null;
  try {
    return BigInt(parseRandsToCents(trimmed));
  } catch {
    return null;
  }
}

export function amountTextDisplay(text: string): string {
  if (text === '') return 'R0.00';
  const [whole = '0', fraction] = text.split('.');
  if (fraction === undefined) return `R${whole}`;
  return `R${whole}.${fraction}`;
}

export function expectedCashAfterExpense(
  expectedCashCents: string | null,
  amountCents: string,
): { readonly cents: bigint; readonly negative: boolean } | null {
  if (expectedCashCents === null || !/^-?\d+$/u.test(expectedCashCents)) return null;
  const cents = BigInt(expectedCashCents) - BigInt(amountCents);
  return { cents, negative: cents < 0n };
}

export function noteProblemCopy(problem: ExpenseNoteProblem): string {
  switch (problem) {
    case 'empty':
      return 'Add a short note.';
    case 'too_long':
      return 'Keep the note to 60 characters or fewer.';
    case 'control_or_format':
      return 'Remove symbols or hidden characters from the note.';
    case 'id_like_digits':
      return 'Remove long numbers. Do not enter personal or card details.';
  }
}

/** Plain-language reason for an expense the shop system did not record. */
export function expenseReviewReason(code: string | null): string {
  switch (code) {
    case 'session_not_active':
      return 'The shop was no longer open when this reached the shop system.';
    case 'session_unresolved':
      return 'The shop day for this expense could not be found.';
    case 'actor_membership_revoked':
      return 'Your shop access changed before this reached the shop system.';
    case 'not_authorized':
      return 'This kind of expense could not be recorded from this account.';
    case 'amount_out_of_range':
      return 'The amount could not be recorded.';
    default:
      return 'The shop system could not record this expense.';
  }
}
