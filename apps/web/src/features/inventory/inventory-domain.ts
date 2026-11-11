import {
  containsControlOrFormatCharacter,
  containsIdLikeDigits,
  normalizeExpenseNote,
} from '@avyl/sync-contracts';

/** Pure stock and receiving rules for the Worker and Owner screens. No I/O, no device state. */

export type StockStateCode =
  | 'not_initialized'
  | 'negative_expected'
  | 'out_of_stock'
  | 'low_stock'
  | 'in_stock';

/** Frozen display terminology. Expected stock is never labelled as actual stock. */
export const STOCK_STATE_LABEL: Record<StockStateCode, string> = {
  not_initialized: 'Not initialized',
  negative_expected: 'Negative expected',
  out_of_stock: 'Out of stock',
  low_stock: 'Low stock',
  in_stock: 'In stock',
};

export const EXPECTED_STOCK_CAPTION = 'Expected stock (system record, not counted)';

/** Exact thousandths text to a display string with the unit's decimals, e.g. "2500", 3 → "2.500". */
export function formatThousandths(value: string, decimals: number): string {
  const negative = value.startsWith('-');
  const digits = (negative ? value.slice(1) : value).padStart(4, '0');
  const whole = digits.slice(0, -3).replace(/^0+(?=\d)/u, '');
  const fraction = digits.slice(-3).slice(0, decimals);
  const body = decimals > 0 ? `${whole}.${fraction.padEnd(decimals, '0')}` : whole;
  return `${negative ? '−' : ''}${body}`;
}

/**
 * Parses a typed quantity into exact thousandths. Rejects more decimals than the unit allows, zero-free
 * ambiguity, signs and scientific notation. Returns null for anything that is not an exact quantity.
 */
export function parseQuantityThousandths(text: string, decimals: number): string | null {
  const trimmed = text.trim();
  if (!/^\d{1,11}(\.\d{1,3})?$/u.test(trimmed)) return null;
  const [whole = '0', fraction = ''] = trimmed.split('.');
  if (fraction.length > decimals) return null;
  const value = BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0'));
  if (value > 9_999_999_999_999n) return null;
  return value.toString();
}

export interface ReceivableLine {
  readonly purchaseLineId: string;
  readonly productName: string;
  readonly unitMaxDecimals: number;
  readonly remainingThousandths: string;
}

/**
 * Per-line Received or Short confirmation. Received means exactly the remaining quantity. Short requires an
 * explicit typed quantity, between zero and remaining (zero means nothing arrived on that line, which omits it).
 */
export type LineChoice =
  | { readonly kind: 'received' }
  | { readonly kind: 'short'; readonly text: string };

export type ReceiveLinePlan =
  | { readonly kind: 'include'; readonly purchaseLineId: string; readonly thousandths: string }
  | { readonly kind: 'omit'; readonly purchaseLineId: string }
  | { readonly kind: 'problem'; readonly purchaseLineId: string; readonly message: string };

export function planReceiveLine(
  line: ReceivableLine,
  choice: LineChoice | undefined,
): ReceiveLinePlan {
  if (!choice)
    return {
      kind: 'problem',
      purchaseLineId: line.purchaseLineId,
      message: 'Confirm Received or Short for this line.',
    };
  const remaining = BigInt(line.remainingThousandths);
  if (choice.kind === 'received') {
    return remaining > 0n
      ? { kind: 'include', purchaseLineId: line.purchaseLineId, thousandths: remaining.toString() }
      : {
          kind: 'problem',
          purchaseLineId: line.purchaseLineId,
          message: 'Nothing is left to receive on this line.',
        };
  }
  const parsed = parseQuantityThousandths(choice.text, line.unitMaxDecimals);
  if (parsed === null)
    return {
      kind: 'problem',
      purchaseLineId: line.purchaseLineId,
      message: 'Enter the exact quantity received.',
    };
  const value = BigInt(parsed);
  if (value > remaining)
    return {
      kind: 'problem',
      purchaseLineId: line.purchaseLineId,
      message:
        'More than the amount still expected. Extra quantities cannot be recorded here yet; contact the Owner. Nothing was added to stock.',
    };
  if (value === 0n) return { kind: 'omit', purchaseLineId: line.purchaseLineId };
  return { kind: 'include', purchaseLineId: line.purchaseLineId, thousandths: value.toString() };
}

export type ReceiveReview =
  | {
      readonly ok: true;
      readonly lines: readonly { readonly purchaseLineId: string; readonly thousandths: string }[];
    }
  | {
      readonly ok: false;
      readonly problems: readonly { readonly purchaseLineId: string; readonly message: string }[];
    };

/** Every line must be confirmed. At least one line must carry a quantity, or there is nothing to record. */
export function reviewReceive(
  lines: readonly ReceivableLine[],
  choices: Readonly<Record<string, LineChoice>>,
): ReceiveReview {
  const plans = lines.map((line) => planReceiveLine(line, choices[line.purchaseLineId]));
  const problems = plans.flatMap((plan) =>
    plan.kind === 'problem' ? [{ purchaseLineId: plan.purchaseLineId, message: plan.message }] : [],
  );
  if (problems.length > 0) return { ok: false, problems };
  const included = plans.flatMap((plan) =>
    plan.kind === 'include'
      ? [{ purchaseLineId: plan.purchaseLineId, thousandths: plan.thousandths }]
      : [],
  );
  if (included.length === 0)
    return {
      ok: false,
      problems: [{ purchaseLineId: '', message: 'No quantity was marked as received.' }],
    };
  return { ok: true, lines: included };
}

export const EMERGENCY_REASONS = [
  { code: 'urgent_restock', label: 'Urgent restock' },
  { code: 'unexpected_shortage', label: 'Unexpected shortage' },
  { code: 'supplier_unavailable', label: 'Supplier unavailable' },
  { code: 'local_top_up', label: 'Local top-up' },
] as const;
export type EmergencyReason = (typeof EMERGENCY_REASONS)[number]['code'];

export type PaymentSource = 'till_cash' | 'non_till';

/** The paid amount is exact positive whole cents. Cash is never decremented by an unknown amount. */
export function parseCentsText(text: string): string | null {
  const trimmed = text.trim();
  if (!/^[1-9]\d{0,18}$/u.test(trimmed)) return null;
  if (BigInt(trimmed) > 9_223_372_036_854_775_807n) return null;
  return trimmed;
}

export interface EmergencyLineInput {
  readonly productId: string;
  readonly productName: string;
  readonly unitMaxDecimals: number;
  readonly quantityText: string;
  /** Empty means the line cost is unknown (explicit null, never zero). */
  readonly costText: string;
}

export interface EmergencyDraft {
  readonly supplierName: string;
  readonly reason: EmergencyReason | null;
  readonly paymentSource: PaymentSource;
  readonly paymentText: string;
  readonly lines: readonly EmergencyLineInput[];
}

export type EmergencyReview =
  | {
      readonly ok: true;
      readonly lines: readonly {
        readonly productId: string;
        readonly thousandths: string;
        readonly lineCostCents: string | null;
      }[];
      readonly supplierName: string;
      readonly reason: EmergencyReason;
      readonly paymentSource: PaymentSource;
      readonly paymentAmountCents: string;
      readonly costsKnown: boolean;
      readonly tillDecreaseCents: string | null;
    }
  | { readonly ok: false; readonly problems: readonly string[] };

/** Review of an emergency purchase. Stock is recorded whether or not each cost is known; known costs must reconcile. */
export function reviewEmergency(draft: EmergencyDraft): EmergencyReview {
  const problems: string[] = [];
  const supplierName = normalizeExpenseNote(draft.supplierName);
  if (supplierName.length < 1 || Array.from(supplierName).length > 120)
    problems.push('Enter the supplier name (up to 120 characters).');
  else if (containsControlOrFormatCharacter(supplierName))
    problems.push('Remove symbols or hidden characters from the supplier name.');
  else if (containsIdLikeDigits(supplierName))
    problems.push(
      'Remove long numbers from the supplier name. Do not enter personal or card details.',
    );
  if (draft.reason === null) problems.push('Choose one reason.');
  if (draft.lines.length === 0) problems.push('Add at least one product.');
  const lines: { productId: string; thousandths: string; lineCostCents: string | null }[] = [];
  for (const line of draft.lines) {
    const quantity = parseQuantityThousandths(line.quantityText, line.unitMaxDecimals);
    if (quantity === null || BigInt(quantity) === 0n)
      problems.push(`Enter the exact quantity for ${line.productName}.`);
    let cost: string | null = null;
    if (line.costText.trim() !== '') {
      cost = parseCentsText(line.costText);
      if (cost === null)
        problems.push(
          `Enter the recorded cost for ${line.productName} in whole cents, or leave it empty if unknown.`,
        );
    }
    if (quantity !== null)
      lines.push({ productId: line.productId, thousandths: quantity, lineCostCents: cost });
  }
  const paymentAmountCents = parseCentsText(draft.paymentText);
  if (paymentAmountCents === null) problems.push('Enter the amount paid in whole cents.');
  const costsKnown = draft.lines.every((line) => line.costText.trim() !== '');
  if (costsKnown && paymentAmountCents !== null) {
    const sum = lines.reduce((total, line) => total + BigInt(line.lineCostCents ?? '0'), 0n);
    if (sum !== BigInt(paymentAmountCents))
      problems.push(
        'The recorded line costs do not add up to the amount paid. Check them before recording.',
      );
  }
  if (problems.length > 0 || draft.reason === null || paymentAmountCents === null)
    return { ok: false, problems };
  return {
    ok: true,
    lines,
    supplierName,
    reason: draft.reason,
    paymentSource: draft.paymentSource,
    paymentAmountCents,
    costsKnown,
    tillDecreaseCents: draft.paymentSource === 'till_cash' ? paymentAmountCents : null,
  };
}

/** Explicit statement shown before final confirmation. */
export function tillCashStatement(
  review: { readonly paymentSource: PaymentSource; readonly paymentAmountCents: string },
  formatCents: (cents: string) => string,
): string {
  return review.paymentSource === 'till_cash'
    ? `Till cash will decrease by ${formatCents(review.paymentAmountCents)}.`
    : 'No till cash will change.';
}

/** Same priority as the server: not initialized, negative, out of stock, low (only when configured), in stock. */
export function stockStateFor(row: {
  readonly isInitialized: boolean;
  readonly expectedQuantityThousandths: string;
  readonly lowStockThresholdThousandths: string | null;
}): StockStateCode {
  const expected = BigInt(row.expectedQuantityThousandths);
  if (!row.isInitialized) return 'not_initialized';
  if (expected < 0n) return 'negative_expected';
  if (expected === 0n) return 'out_of_stock';
  if (
    row.lowStockThresholdThousandths !== null &&
    expected <= BigInt(row.lowStockThresholdThousandths)
  )
    return 'low_stock';
  return 'in_stock';
}

/** Plain-language copy for refusals. Raw codes are never shown to the Worker. */
export const REFUSAL_COPY: Readonly<Record<string, string>> = {
  quantity_exceeds_remaining: 'That is more than still expected. Nothing was added to stock.',
  inventory_not_initialized:
    'This product has no opening stock yet. Ask the Owner to record it first.',
  purchase_not_found: 'This delivery is no longer open for receiving.',
  purchase_payment_amount_mismatch:
    'The line costs do not add up to the amount paid. Nothing was recorded.',
  amount_out_of_range: 'The amount is too large. Nothing was recorded.',
  not_authorized: 'You are not allowed to record this. Nothing was recorded.',
  session_not_active: 'The shop session is not active. Nothing was recorded.',
  session_not_current: 'The shop session changed. Nothing was recorded.',
  entity_id_conflict: 'This was already recorded with different details. Nothing new was recorded.',
};

export function refusalCopy(code: string): string {
  return REFUSAL_COPY[code] ?? 'This was not recorded. Check the details and try again.';
}
