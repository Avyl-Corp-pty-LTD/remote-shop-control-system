/** Small pure helper proving the domain package has no application dependencies. */
export function isNonEmptyText(value: string): boolean {
  return value.trim().length > 0;
}

export type ShopRole = 'owner' | 'worker';

export interface MembershipRecord {
  readonly id: string;
  readonly shopId: string;
  readonly shopName: string;
  readonly role: ShopRole;
  readonly revokedAt: string | null;
}

export type AccessResolution =
  | { readonly kind: 'owner_ready'; readonly membership: MembershipRecord }
  | { readonly kind: 'worker_ready'; readonly membership: MembershipRecord }
  | { readonly kind: 'no_membership' }
  | { readonly kind: 'revoked'; readonly membership: MembershipRecord }
  | { readonly kind: 'ambiguous' };

/** Resolve from authoritative membership rows; ambiguous active authority fails closed. */
export function resolveAccess(memberships: readonly MembershipRecord[]): AccessResolution {
  const active = memberships.filter((membership) => membership.revokedAt === null);
  if (active.length > 1) return { kind: 'ambiguous' };
  if (active.length === 1) {
    const membership = active[0]!;
    return membership.role === 'owner'
      ? { kind: 'owner_ready', membership }
      : { kind: 'worker_ready', membership };
  }

  const revoked = memberships.find((membership) => membership.revokedAt !== null);
  return revoked ? { kind: 'revoked', membership: revoked } : { kind: 'no_membership' };
}

export type SessionState = 'open' | 'active' | 'closing' | 'closed';

export const SESSION_TRANSITIONS: Readonly<Record<SessionState, readonly SessionState[]>> = {
  open: ['active'],
  active: ['closing'],
  closing: ['active', 'closed'],
  closed: [],
};

export function canTransition(from: SessionState, to: SessionState): boolean {
  return SESSION_TRANSITIONS[from].includes(to);
}

export function nextStates(state: SessionState): readonly SessionState[] {
  return SESSION_TRANSITIONS[state];
}

/** Johannesburg business date for an authoritative ISO timestamp. */
export function businessDateOf(openedAt: string | Date): string {
  const date = openedAt instanceof Date ? openedAt : new Date(openedAt);
  if (Number.isNaN(date.getTime())) throw new RangeError('Invalid opened_at timestamp.');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Johannesburg',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}-${values.month}-${values.day}`;
}

/** Exact monetary values are integer minor units; no floating point enters parsing. */
export type Cents = bigint & { readonly __brand: 'Cents' };
const MAX_CENTS = 9_223_372_036_854_775_807n;
export function cents(value: bigint): Cents {
  if (value < -MAX_CENTS - 1n || value > MAX_CENTS)
    throw new RangeError('Cents exceed the database integer range.');
  return value as Cents;
}
export function parseRandsToCents(value: string): Cents {
  const match = /^(?:R\s*)?(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) throw new RangeError('Enter a valid rand amount with at most two decimal places.');
  const whole = BigInt(match[1]!);
  const fraction = BigInt((match[2] ?? '').padEnd(2, '0'));
  const amount = whole * 100n + fraction;
  if (amount <= 0n || amount > MAX_CENTS) throw new RangeError('Amount must be positive.');
  return amount as Cents;
}
export function formatCents(value: bigint | number | string | Cents): string {
  let exact: bigint;
  if (typeof value === 'bigint') exact = cents(value);
  else if (typeof value === 'number' && Number.isSafeInteger(value)) exact = cents(BigInt(value));
  else if (typeof value === 'string' && /^-?\d+$/.test(value)) exact = cents(BigInt(value));
  else throw new RangeError('Cents must be an exact integer.');
  const sign = exact < 0n ? '-' : '';
  const absolute = exact < 0n ? -exact : exact;
  return `${sign}R${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

export * from './credit.js';
export * from './costing.js';
export * from './costing-postings.js';
export * from './profitability.js';

export type ProductKind = 'physical' | 'digital_service';
export type PricingMode = 'fixed' | 'entered_at_sale' | 'not_for_sale';
export type UnitCode = 'each' | 'litre' | 'pack' | 'tray' | 'bag';
export interface UnitDefinition {
  readonly code: UnitCode;
  readonly name: string;
  readonly maxDecimals: number;
}
export const UNITS: Readonly<Record<UnitCode, UnitDefinition>> = {
  each: { code: 'each', name: 'Each', maxDecimals: 0 },
  litre: { code: 'litre', name: 'Litre', maxDecimals: 3 },
  pack: { code: 'pack', name: 'Pack', maxDecimals: 0 },
  tray: { code: 'tray', name: 'Tray', maxDecimals: 0 },
  bag: { code: 'bag', name: 'Bag', maxDecimals: 0 },
};
export type QuantityThousandths = bigint & { readonly __brand: 'QuantityThousandths' };
/** Future database quantities use numeric(14,3), represented here as integer thousandths. */
export const QUANTITY_DATABASE_PRECISION = 14;
export const QUANTITY_DATABASE_SCALE = 3;
export function parseQuantity(value: string, unit: UnitDefinition | UnitCode): QuantityThousandths {
  const definition = typeof unit === 'string' ? UNITS[unit] : unit;
  const match = /^(0|[1-9]\d*)(?:\.(\d+))?$/.exec(value.trim());
  if (!match || (match[2]?.length ?? 0) > definition.maxDecimals)
    throw new RangeError(`Quantity supports at most ${definition.maxDecimals} decimal places.`);
  const whole = BigInt(match[1]!);
  const fraction = BigInt((match[2] ?? '').padEnd(3, '0'));
  const result = whole * 1000n + fraction;
  if (result <= 0n || result > 99_999_999_999_999n)
    throw new RangeError('Quantity must be positive.');
  return result as QuantityThousandths;
}
export function formatQuantity(
  value: bigint | QuantityThousandths,
  unit: UnitDefinition | UnitCode,
): string {
  const definition = typeof unit === 'string' ? UNITS[unit] : unit;
  const whole = value / 1000n;
  const fraction = String(value % 1000n)
    .padStart(3, '0')
    .slice(0, definition.maxDecimals)
    .replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}
export function quantityFitsUnit(value: bigint, unit: UnitDefinition | UnitCode): boolean {
  const definition = typeof unit === 'string' ? UNITS[unit] : unit;
  if (value <= 0n || value > 99_999_999_999_999n) return false;
  return value % 10n ** BigInt(QUANTITY_DATABASE_SCALE - definition.maxDecimals) === 0n;
}
export function validateProductName(name: string): string {
  const normalized = name.trim().replace(/\s+/g, ' ');
  if (!normalized || normalized.length > 120)
    throw new RangeError('Product name must be 1 to 120 characters.');
  return normalized;
}
export function productInvariant(kind: ProductKind, unit: UnitCode, mode: PricingMode): boolean {
  return (
    (kind !== 'digital_service' || (unit === 'each' && mode !== 'not_for_sale')) &&
    (kind !== 'physical' || mode === 'fixed' || mode === 'not_for_sale')
  );
}

export type SignedQuantityThousandths = bigint & { readonly __brand: 'SignedQuantityThousandths' };
export function parseSignedQuantityThousandths(value: string): SignedQuantityThousandths {
  if (!/^-?(0|[1-9]\d{0,13})$/.test(value) || value === '-0')
    throw new RangeError('Signed quantity must be an exact integer thousandths string.');
  const exact = BigInt(value);
  if (exact < -99_999_999_999_999n || exact > 99_999_999_999_999n || exact === 0n)
    throw new RangeError('Signed quantity is outside the database range or zero.');
  return exact as SignedQuantityThousandths;
}

export type InventoryMovementType =
  | 'opening_balance'
  | 'receipt'
  | 'conversion_output'
  | 'sale'
  | 'conversion_input'
  | 'write_off';
export const MOVEMENT_SIGN: Readonly<Record<InventoryMovementType, 1 | -1>> = {
  opening_balance: 1,
  receipt: 1,
  conversion_output: 1,
  sale: -1,
  conversion_input: -1,
  write_off: -1,
};
export function sumMovementThousandths(values: readonly bigint[]): bigint {
  return values.reduce((total, value) => total + value, 0n);
}
export function unitCostFromLine(lineCostCents: bigint, quantityThousandths: bigint): bigint {
  if (lineCostCents <= 0n || quantityThousandths <= 0n)
    throw new RangeError('Line cost and quantity must be positive.');
  return (lineCostCents * 1000n + quantityThousandths / 2n) / quantityThousandths;
}
export interface ReceiptFulfilment {
  readonly purchased: bigint;
  readonly received: bigint;
  readonly outstanding: bigint;
  readonly overReceived: bigint;
}
export function receiptFulfilment(purchased: bigint, received: bigint): ReceiptFulfilment {
  if (purchased <= 0n || received < 0n) throw new RangeError('Invalid fulfilment quantities.');
  return {
    purchased,
    received,
    outstanding: purchased > received ? purchased - received : 0n,
    overReceived: received > purchased ? received - purchased : 0n,
  };
}
export function validateConversionShape(
  inputs: readonly {
    readonly productId: string;
    readonly quantity: bigint;
    readonly declaredLoss: bigint;
  }[],
  outputs: readonly { readonly productId: string; readonly quantity: bigint }[],
): boolean {
  if (inputs.length < 1 || inputs.length > 10 || outputs.length < 1 || outputs.length > 10)
    return false;
  const inputIds = new Set(inputs.map((line) => line.productId.toLowerCase()));
  const outputIds = new Set(outputs.map((line) => line.productId.toLowerCase()));
  return (
    inputIds.size === inputs.length &&
    outputIds.size === outputs.length &&
    [...inputIds].every((id) => !outputIds.has(id)) &&
    inputs.every(
      (line) => line.quantity > 0n && line.declaredLoss >= 0n && line.declaredLoss <= line.quantity,
    ) &&
    outputs.every((line) => line.quantity > 0n)
  );
}

export const SALE_MAX_LINES = 100;
export const ENTERED_AT_SALE_QUANTITY_THOUSANDTHS = 1000n;
export const MAX_SALE_AMOUNT_CENTS = 9_223_372_036_854_775_807n;

export interface SaleLineAmountInput {
  readonly quantityThousandths: bigint;
  readonly unitPriceCents: bigint;
}

/** Exact positive half-up rounding: quantity thousandths times cents per unit. */
export function calculateLineTotalCents({
  quantityThousandths,
  unitPriceCents,
}: SaleLineAmountInput): bigint {
  if (quantityThousandths <= 0n || unitPriceCents <= 0n)
    throw new RangeError('Sale quantity and unit price must be positive.');
  const amount = (quantityThousandths * unitPriceCents + 500n) / 1000n;
  if (amount === 0n) throw new RangeError('Sale line rounds to zero cents.');
  if (amount > MAX_SALE_AMOUNT_CENTS) throw new RangeError('Sale amount exceeds database range.');
  return amount;
}

/** Sum positive line totals exactly and reject a total PostgreSQL cannot store. */
export function sumLineTotals(lineTotalsCents: readonly bigint[]): bigint {
  if (lineTotalsCents.length < 1 || lineTotalsCents.length > SALE_MAX_LINES)
    throw new RangeError('A sale must contain 1 to 100 lines.');
  let total = 0n;
  for (const lineTotal of lineTotalsCents) {
    if (lineTotal <= 0n) throw new RangeError('Sale line totals must be positive.');
    total += lineTotal;
    if (total > MAX_SALE_AMOUNT_CENTS) throw new RangeError('Sale amount exceeds database range.');
  }
  return total;
}

export const MAX_CASH_CENTS = 9_223_372_036_854_775_807n;
export type CashMovementType = 'cash_sale' | 'cash_expense' | 'bank_deposit';
export const CASH_MOVEMENT_SIGN: Readonly<Record<CashMovementType, 1 | -1>> = {
  cash_sale: 1,
  cash_expense: -1,
  bank_deposit: -1,
};
function checkedCash(value: bigint): bigint {
  if (value < -MAX_CASH_CENTS - 1n || value > MAX_CASH_CENTS)
    throw new RangeError('Cash amount exceeds PostgreSQL bigint range.');
  return value;
}
export function cashMovementDelta(type: CashMovementType, amountCents: bigint): bigint {
  if (amountCents <= 0n || amountCents > MAX_CASH_CENTS)
    throw new RangeError('Cash movement amount must be positive and in range.');
  return BigInt(CASH_MOVEMENT_SIGN[type]) * amountCents;
}
export function cashVariance(countedCents: bigint, expectedCents: bigint): bigint {
  if (countedCents < 0n || countedCents > MAX_CASH_CENTS) throw new RangeError('Invalid count.');
  return checkedCash(countedCents - expectedCents);
}
export function depositVariance(actualCents: bigint, expectedCents: bigint): bigint {
  if (actualCents <= 0n || actualCents > MAX_CASH_CENTS || expectedCents < 0n)
    throw new RangeError('Invalid deposit amounts.');
  return checkedCash(actualCents - expectedCents);
}
export function bankableAmount(availableCents: bigint, targetCents: bigint): bigint {
  if (targetCents < 0n || targetCents > MAX_CASH_CENTS) throw new RangeError('Invalid target.');
  return checkedCash(availableCents - targetCents) > 0n ? availableCents - targetCents : 0n;
}
export function expectedCash(basisCents: bigint, movementDeltas: readonly bigint[]): bigint {
  return checkedCash(
    movementDeltas.reduce((total, delta) => checkedCash(total + delta), basisCents),
  );
}
export function pendingCashDelta(
  effects: readonly { type: CashMovementType; amountCents: bigint }[],
): bigint {
  return checkedCash(
    effects.reduce(
      (total, effect) => total + cashMovementDelta(effect.type, effect.amountCents),
      0n,
    ),
  );
}
export function localExpectedCash(serverExpectedCents: bigint, pendingDeltaCents: bigint): bigint {
  return checkedCash(serverExpectedCents + pendingDeltaCents);
}
