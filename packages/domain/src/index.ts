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

export type ProductKind = 'physical' | 'digital_service';
export type PricingMode = 'fixed' | 'entered_at_sale';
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
    (kind !== 'digital_service' || unit === 'each') && (kind !== 'physical' || mode === 'fixed')
  );
}
