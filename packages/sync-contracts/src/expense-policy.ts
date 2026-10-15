/**
 * Sprint 11.3 Worker Expense policy: the client/offline mirror of the SQL
 * authority (`private.expense_worker_violation` and its helpers). The server is
 * authoritative; this module exists for UX and the local enqueue guard only, and
 * parity with the real SQL helpers is verified against the live database.
 */

/** Worker-facing categories, a strict subset of the canonical `expense_categories` table. */
export const WORKER_EXPENSE_CATEGORIES = [
  { code: 'purchase_transport', label: 'Transport' },
  { code: 'supplies', label: 'Supplies' },
  { code: 'repairs_maintenance', label: 'Repairs and maintenance' },
  { code: 'utilities', label: 'Utilities' },
  { code: 'other', label: 'Other' },
] as const;
export type WorkerExpenseCategoryCode = (typeof WORKER_EXPENSE_CATEGORIES)[number]['code'];

export const EXPENSE_NOTE_MAX_LENGTH = 60;
export const EXPENSE_OTHER_PREFIX = 'Other: ';

const WORKER_CATEGORY_CODES: ReadonlySet<string> = new Set(
  WORKER_EXPENSE_CATEGORIES.map((category) => category.code),
);

export function isWorkerExpenseCategory(code: unknown): code is WorkerExpenseCategoryCode {
  return typeof code === 'string' && WORKER_CATEGORY_CODES.has(code);
}

export function workerExpenseCategoryLabel(code: WorkerExpenseCategoryCode): string {
  return WORKER_EXPENSE_CATEGORIES.find((category) => category.code === code)!.label;
}

// Whitespace set shared with `private.normalize_expense_note`. U+FEFF is a format
// character, not whitespace, so it is rejected by the control/format guard below.
const NOTE_WHITESPACE_RUN =
  /[\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/gu;
// Unicode control (Cc) and format (Cf) characters, enumerated to match
// `private.contains_control_or_format` literally.
const CONTROL_OR_FORMAT =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f\u00ad\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb\u{110bd}\u{110cd}\u{13430}-\u{1343f}\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0001}\u{e0020}-\u{e007f}]/u;
// Thirteen or more ASCII digits joined only by single ordinary separators.
const ID_LIKE_DIGIT_RUN = /\d(?:[ \u00a0._/\u2010-\u2014-]?\d){12}/u;

/** Trim and collapse all Unicode whitespace to one ASCII space. */
export function normalizeExpenseNote(raw: string): string {
  return raw.replace(NOTE_WHITESPACE_RUN, ' ').replace(/^ +| +$/gu, '');
}

export function containsControlOrFormatCharacter(value: string): boolean {
  return CONTROL_OR_FORMAT.test(value);
}

/**
 * Thirteen or more digits overall, or in one run joined by ordinary separators. Shared by every
 * free-text field that must never hold an identity number (Worker notes, emergency supplier names).
 */
export function containsIdLikeDigits(value: string): boolean {
  return ID_LIKE_DIGIT_RUN.test(value) || value.replace(/[^0-9]/gu, '').length >= 13;
}

export type ExpenseNoteProblem = 'empty' | 'too_long' | 'control_or_format' | 'id_like_digits';

/**
 * The narrow Worker note guard (defense in depth, not personal-information
 * detection): normalized 1-60 characters, no control/format characters, and
 * fewer than 13 ASCII digits overall.
 */
export function expenseNoteProblem(raw: string): ExpenseNoteProblem | null {
  const note = normalizeExpenseNote(raw);
  if (note.length === 0) return 'empty';
  if (CONTROL_OR_FORMAT.test(note)) return 'control_or_format';
  if (Array.from(note).length > EXPENSE_NOTE_MAX_LENGTH) return 'too_long';
  if (containsIdLikeDigits(note)) return 'id_like_digits';
  return null;
}

/** The frozen description stored at attempt creation; never rebuilt from future UI labels. */
export function workerExpenseCanonicalDescription(
  code: WorkerExpenseCategoryCode,
  note?: string,
): string | null {
  if (code !== 'other') return workerExpenseCategoryLabel(code);
  if (note === undefined || expenseNoteProblem(note) !== null) return null;
  return `${EXPENSE_OTHER_PREFIX}${normalizeExpenseNote(note)}`;
}

export interface WorkerExpenseViolation {
  readonly state: 'REJECTED' | 'NEEDS_ATTENTION';
  readonly code: 'not_authorized' | 'invalid_payload';
}

/**
 * Mirrors `private.expense_worker_violation` for a structurally valid v2
 * payload: payment source, then category, then canonical description.
 */
export function workerExpensePolicyViolation(payload: {
  readonly categoryCode: string;
  readonly description: string;
  readonly paymentSource: string;
}): WorkerExpenseViolation | null {
  if (payload.paymentSource !== 'till_cash') return { state: 'REJECTED', code: 'not_authorized' };
  if (!isWorkerExpenseCategory(payload.categoryCode))
    return { state: 'NEEDS_ATTENTION', code: 'not_authorized' };
  const canonical =
    payload.categoryCode === 'other'
      ? payload.description.startsWith(EXPENSE_OTHER_PREFIX)
        ? workerExpenseCanonicalDescription(
            'other',
            payload.description.slice(EXPENSE_OTHER_PREFIX.length),
          )
        : null
      : workerExpenseCanonicalDescription(payload.categoryCode);
  if (canonical === null || canonical !== payload.description)
    return { state: 'REJECTED', code: 'invalid_payload' };
  return null;
}

export type MembershipProvenanceMode = 'unchecked' | 'checked_when_present' | 'required';

/**
 * Mirrors `private.operation_execution_policy(...)->>'membershipProvenance'`.
 * Only a `required` operation may be submitted for server preservation under a
 * verified historical membership; every other type keeps the client fence.
 */
export function membershipProvenanceMode(
  operationType: string,
  payloadVersion: number,
): MembershipProvenanceMode {
  if (operationType === 'expense.record' && payloadVersion === 1) return 'checked_when_present';
  if (operationType === 'expense.record' && payloadVersion === 2) return 'required';
  return 'unchecked';
}
