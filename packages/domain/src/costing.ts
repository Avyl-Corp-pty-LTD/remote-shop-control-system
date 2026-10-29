/**
 * Exact, inert inventory-costing model. Fractions are serialized as decimal integer strings so
 * callers can persist or send them through JSON without converting BigInt to floating point.
 * This module has no database, UI, or network dependencies.
 */

export interface ExactFraction {
  readonly numerator: string;
  readonly denominator: string;
}

export type CostCoverage = 'NO_STOCK' | 'UNKNOWN' | 'PARTIAL' | 'COMPLETE';

export interface CostPosition {
  readonly contractVersion: 'luna.wac.v1';
  readonly costedQuantity: ExactFraction;
  readonly valueMinor: ExactFraction;
  readonly uncostedQuantity: ExactFraction;
}

export interface CostReduction {
  readonly position: CostPosition;
  readonly quantity: ExactFraction;
  readonly costedQuantity: ExactFraction;
  readonly uncostedQuantity: ExactFraction;
  /** Null only when all reduced quantity has unknown cost. Zero is a known zero-value cost. */
  readonly valueMinor: ExactFraction | null;
  readonly coverage: CostCoverage;
}

export interface CostSnapshot {
  readonly contractVersion: 'luna.wac.v1';
  readonly quantity: ExactFraction;
  readonly costedQuantity: ExactFraction;
  readonly uncostedQuantity: ExactFraction;
  /** Null represents unknown cost, never zero cost. */
  readonly valueMinor: ExactFraction | null;
  readonly coverage: CostCoverage;
}

export interface RoundedMinorValue {
  readonly roundedMinor: string;
  readonly residualMinor: ExactFraction;
}

export interface CostingVectorFixture {
  readonly contractVersion: string;
  readonly vectors: readonly {
    readonly id: string;
    readonly name: string;
    readonly status: string;
    readonly policyBoundary?: string;
    readonly steps?: readonly Readonly<Record<string, string>>[];
    readonly expected?: Readonly<Record<string, unknown>>;
    readonly reason?: string;
  }[];
}

export class CostingInputError extends RangeError {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CostingInputError';
    this.code = code;
  }
}

const INTEGER = /^-?(?:0|[1-9]\d*)$/u;
const POSITIVE_INTEGER = /^(?:0|[1-9]\d*)$/u;

function asInteger(value: string | bigint, label: string): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value !== 'string' || !INTEGER.test(value)) {
    throw new CostingInputError('INVALID_FRACTION', `${label} must be an exact integer string.`);
  }
  return BigInt(value);
}

function gcd(left: bigint, right: bigint): bigint {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) [a, b] = [b, a % b];
  return a === 0n ? 1n : a;
}

/** Creates a reduced rational value with a positive denominator. */
export function fraction(
  numerator: string | bigint,
  denominator: string | bigint = '1',
): ExactFraction {
  let n = asInteger(numerator, 'Numerator');
  let d = asInteger(denominator, 'Denominator');
  if (d === 0n) throw new CostingInputError('ZERO_DENOMINATOR', 'Denominator cannot be zero.');
  if (d < 0n) {
    n = -n;
    d = -d;
  }
  const divisor = gcd(n, d);
  return Object.freeze({ numerator: String(n / divisor), denominator: String(d / divisor) });
}

function readFraction(value: ExactFraction, label: string): ExactFraction {
  if (value === null || typeof value !== 'object') {
    throw new CostingInputError('INVALID_FRACTION', `${label} must be an exact fraction.`);
  }
  return fraction(value.numerator, value.denominator);
}

function parts(value: ExactFraction): readonly [bigint, bigint] {
  return [BigInt(value.numerator), BigInt(value.denominator)];
}

function add(left: ExactFraction, right: ExactFraction): ExactFraction {
  const [leftN, leftD] = parts(left);
  const [rightN, rightD] = parts(right);
  return fraction(leftN * rightD + rightN * leftD, leftD * rightD);
}

function subtract(left: ExactFraction, right: ExactFraction): ExactFraction {
  const [leftN, leftD] = parts(left);
  const [rightN, rightD] = parts(right);
  return fraction(leftN * rightD - rightN * leftD, leftD * rightD);
}

function multiply(left: ExactFraction, right: ExactFraction): ExactFraction {
  const [leftN, leftD] = parts(left);
  const [rightN, rightD] = parts(right);
  return fraction(leftN * rightN, leftD * rightD);
}

function divide(left: ExactFraction, right: ExactFraction): ExactFraction {
  const [rightN, rightD] = parts(right);
  if (rightN === 0n) throw new CostingInputError('DIVIDE_BY_ZERO', 'Cannot divide by zero.');
  const [leftN, leftD] = parts(left);
  return fraction(leftN * rightD, leftD * rightN);
}

function compare(left: ExactFraction, right: ExactFraction): number {
  const [leftN, leftD] = parts(left);
  const [rightN, rightD] = parts(right);
  const difference = leftN * rightD - rightN * leftD;
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}

function positiveFraction(value: ExactFraction, label: string): ExactFraction {
  const exact = readFraction(value, label);
  if (compare(exact, fraction('0')) <= 0) {
    throw new CostingInputError('NON_POSITIVE_QUANTITY', `${label} must be greater than zero.`);
  }
  return exact;
}

/** Parses a base-10 positive quantity exactly; no product unit precision is discarded. */
export function decimalFraction(value: string): ExactFraction {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value)) {
    throw new CostingInputError(
      'INVALID_QUANTITY',
      'Quantity must be a non-negative decimal string.',
    );
  }
  const [whole, decimal = ''] = value.split('.');
  const denominator = 10n ** BigInt(decimal.length);
  const numerator = BigInt(whole!) * denominator + BigInt(decimal || '0');
  return positiveFraction(fraction(numerator, denominator), 'Quantity');
}

function zero(): ExactFraction {
  return fraction('0');
}

function validatePosition(position: CostPosition): CostPosition {
  if (position?.contractVersion !== 'luna.wac.v1') {
    throw new CostingInputError('UNSUPPORTED_CONTRACT', 'Unsupported costing contract version.');
  }
  const costedQuantity = readFraction(position.costedQuantity, 'Costed quantity');
  const valueMinor = readFraction(position.valueMinor, 'Known inventory value');
  const uncostedQuantity = readFraction(position.uncostedQuantity, 'Uncosted quantity');
  if (
    compare(costedQuantity, zero()) < 0 ||
    compare(uncostedQuantity, zero()) < 0 ||
    compare(valueMinor, zero()) < 0
  ) {
    throw new CostingInputError(
      'NEGATIVE_POSITION',
      'Cost position quantities and value cannot be negative.',
    );
  }
  if (compare(costedQuantity, zero()) === 0 && compare(valueMinor, zero()) !== 0) {
    throw new CostingInputError(
      'VALUE_WITHOUT_COSTED_QUANTITY',
      'Known inventory value requires positive costed quantity.',
    );
  }
  return Object.freeze({
    contractVersion: 'luna.wac.v1',
    costedQuantity,
    valueMinor,
    uncostedQuantity,
  });
}

export function createEmptyCostPosition(): CostPosition {
  return Object.freeze({
    contractVersion: 'luna.wac.v1',
    costedQuantity: zero(),
    valueMinor: zero(),
    uncostedQuantity: zero(),
  });
}

export function totalQuantity(position: CostPosition): ExactFraction {
  const valid = validatePosition(position);
  return add(valid.costedQuantity, valid.uncostedQuantity);
}

export function costCoverage(position: CostPosition): CostCoverage {
  const valid = validatePosition(position);
  const hasKnown = compare(valid.costedQuantity, zero()) > 0;
  const hasUnknown = compare(valid.uncostedQuantity, zero()) > 0;
  if (!hasKnown && !hasUnknown) return 'NO_STOCK';
  if (!hasKnown) return 'UNKNOWN';
  if (hasUnknown) return 'PARTIAL';
  return 'COMPLETE';
}

/** WAC applies only to costed quantity. Unknown quantity is never included as zero-cost stock. */
export function averageCostMinorPerUnit(position: CostPosition): ExactFraction | null {
  const valid = validatePosition(position);
  if (compare(valid.costedQuantity, zero()) === 0) return null;
  return divide(valid.valueMinor, valid.costedQuantity);
}

export function addKnownCost(
  position: CostPosition,
  quantity: ExactFraction,
  valueMinor: string,
): CostPosition {
  if (typeof valueMinor !== 'string' || !POSITIVE_INTEGER.test(valueMinor)) {
    throw new CostingInputError(
      'INVALID_KNOWN_VALUE',
      'Known acquisition value must be non-negative integer minor units.',
    );
  }
  return addKnownExactCost(position, quantity, fraction(valueMinor));
}

function addKnownExactCost(
  position: CostPosition,
  quantity: ExactFraction,
  valueMinor: ExactFraction,
): CostPosition {
  const valid = validatePosition(position);
  const addedQuantity = positiveFraction(quantity, 'Acquisition quantity');
  const addedValue = readFraction(valueMinor, 'Known inventory value');
  if (compare(addedValue, zero()) < 0) {
    throw new CostingInputError(
      'NEGATIVE_KNOWN_VALUE',
      'Known inventory value cannot be negative.',
    );
  }
  return validatePosition({
    contractVersion: 'luna.wac.v1',
    costedQuantity: add(valid.costedQuantity, addedQuantity),
    valueMinor: add(valid.valueMinor, addedValue),
    uncostedQuantity: valid.uncostedQuantity,
  });
}

export function addUnknownCost(position: CostPosition, quantity: ExactFraction): CostPosition {
  const valid = validatePosition(position);
  const addedQuantity = positiveFraction(quantity, 'Unknown-cost quantity');
  return validatePosition({
    contractVersion: 'luna.wac.v1',
    costedQuantity: valid.costedQuantity,
    valueMinor: valid.valueMinor,
    uncostedQuantity: add(valid.uncostedQuantity, addedQuantity),
  });
}

/** Opening-balance declarations reuse acquisition arithmetic while preserving caller semantics. */
export function openKnownCost(position: CostPosition, quantity: ExactFraction, valueMinor: string) {
  return addKnownCost(position, quantity, valueMinor);
}

export function openUnknownCost(position: CostPosition, quantity: ExactFraction) {
  return addUnknownCost(position, quantity);
}

/**
 * Candidate physical-return restoration. Call only after canonical disposition confirms goods
 * re-enter sellable stock. A partial return receives the same known/unknown proportions and exact
 * value as the immutable original sale snapshot; this does not authorize refund-driven posting.
 */
export function restoreReturnedCost(
  position: CostPosition,
  snapshot: CostSnapshot,
  returnedQuantity: ExactFraction,
): CostPosition {
  const validSnapshot = validateSnapshot(snapshot);
  const snapshotQuantity = validSnapshot.quantity;
  const returned = positiveFraction(returnedQuantity, 'Returned quantity');
  const snapshotCosted = validSnapshot.costedQuantity;
  const snapshotUncosted = validSnapshot.uncostedQuantity;
  if (
    compare(returned, snapshotQuantity) > 0 ||
    compare(add(snapshotCosted, snapshotUncosted), snapshotQuantity) !== 0
  ) {
    throw new CostingInputError(
      'INVALID_RESTORATION',
      'Return quantity or snapshot allocation is inconsistent.',
    );
  }
  const share = divide(returned, snapshotQuantity);
  const restoredKnown = multiply(snapshotCosted, share);
  const restoredUnknown = multiply(snapshotUncosted, share);
  const restoredValue =
    validSnapshot.valueMinor === null ? null : multiply(validSnapshot.valueMinor, share);
  if (compare(restoredKnown, zero()) === 0) {
    return addUnknownCost(position, restoredUnknown);
  }
  const withKnown = addKnownExactCost(position, restoredKnown, restoredValue ?? zero());
  return compare(restoredUnknown, zero()) === 0
    ? withKnown
    : addUnknownCost(withKnown, restoredUnknown);
}

/**
 * Candidate mixed-cost policy: allocate a reduction pro rata across known and unknown quantities.
 * This preserves the costed/uncosted ratio for fungible stock. It is explicitly not an approved
 * operational posting rule; callers must retain the PARTIAL/UNKNOWN coverage state.
 */
export function reduceCostPosition(position: CostPosition, quantity: ExactFraction): CostReduction {
  const valid = validatePosition(position);
  const removedQuantity = positiveFraction(quantity, 'Reduction quantity');
  const currentQuantity = add(valid.costedQuantity, valid.uncostedQuantity);
  if (compare(removedQuantity, currentQuantity) > 0) {
    throw new CostingInputError(
      'INSUFFICIENT_STOCK',
      'Reduction exceeds available non-negative stock.',
    );
  }

  const share = divide(removedQuantity, currentQuantity);
  const costedQuantity = multiply(valid.costedQuantity, share);
  const uncostedQuantity = multiply(valid.uncostedQuantity, share);
  const valueMinor = multiply(valid.valueMinor, share);
  const nextPosition = validatePosition({
    contractVersion: 'luna.wac.v1',
    costedQuantity: subtract(valid.costedQuantity, costedQuantity),
    valueMinor: subtract(valid.valueMinor, valueMinor),
    uncostedQuantity: subtract(valid.uncostedQuantity, uncostedQuantity),
  });
  const coverage: CostCoverage =
    compare(costedQuantity, zero()) === 0
      ? 'UNKNOWN'
      : compare(uncostedQuantity, zero()) === 0
        ? 'COMPLETE'
        : 'PARTIAL';

  return Object.freeze({
    position: nextPosition,
    quantity: removedQuantity,
    costedQuantity,
    uncostedQuantity,
    valueMinor: compare(costedQuantity, zero()) === 0 ? null : valueMinor,
    coverage,
  });
}

/** Original snapshots remain independent immutable values when a later movement changes stock. */
export function createCostSnapshot(reduction: CostReduction): CostSnapshot {
  return validateSnapshot({
    contractVersion: 'luna.wac.v1',
    quantity: readFraction(reduction.quantity, 'Snapshot quantity'),
    costedQuantity: readFraction(reduction.costedQuantity, 'Snapshot costed quantity'),
    uncostedQuantity: readFraction(reduction.uncostedQuantity, 'Snapshot uncosted quantity'),
    valueMinor:
      reduction.valueMinor === null ? null : readFraction(reduction.valueMinor, 'Snapshot value'),
    coverage: reduction.coverage,
  });
}

function validateSnapshot(snapshot: CostSnapshot): CostSnapshot {
  if (snapshot?.contractVersion !== 'luna.wac.v1') {
    throw new CostingInputError(
      'UNSUPPORTED_SNAPSHOT',
      'Unsupported sale snapshot contract version.',
    );
  }
  const quantity = positiveFraction(snapshot.quantity, 'Snapshot quantity');
  const costedQuantity = readFraction(snapshot.costedQuantity, 'Snapshot costed quantity');
  const uncostedQuantity = readFraction(snapshot.uncostedQuantity, 'Snapshot uncosted quantity');
  const valueMinor =
    snapshot.valueMinor === null ? null : readFraction(snapshot.valueMinor, 'Snapshot value');
  if (
    compare(costedQuantity, zero()) < 0 ||
    compare(uncostedQuantity, zero()) < 0 ||
    compare(add(costedQuantity, uncostedQuantity), quantity) !== 0 ||
    (compare(costedQuantity, zero()) === 0) !== (valueMinor === null) ||
    (valueMinor !== null && compare(valueMinor, zero()) < 0)
  ) {
    throw new CostingInputError(
      'INVALID_SNAPSHOT',
      'Snapshot quantity or cost allocation is inconsistent.',
    );
  }
  const coverage: CostCoverage =
    compare(costedQuantity, zero()) === 0
      ? 'UNKNOWN'
      : compare(uncostedQuantity, zero()) === 0
        ? 'COMPLETE'
        : 'PARTIAL';
  if (snapshot.coverage !== coverage) {
    throw new CostingInputError(
      'INVALID_SNAPSHOT',
      'Snapshot coverage does not match its quantities.',
    );
  }
  return Object.freeze({
    contractVersion: 'luna.wac.v1',
    quantity,
    costedQuantity,
    uncostedQuantity,
    valueMinor,
    coverage,
  });
}

/**
 * Proposed HALF_EVEN output-boundary rounding. The exact residual is returned so callers can
 * account for every sub-minor-unit fraction instead of silently dropping it.
 */
export function roundMinorHalfEven(valueMinor: ExactFraction): RoundedMinorValue {
  const exact = readFraction(valueMinor, 'Value to round');
  const [numerator, denominator] = parts(exact);
  const sign = numerator < 0n ? -1n : 1n;
  const absolute = numerator < 0n ? -numerator : numerator;
  let quotient = absolute / denominator;
  const remainder = absolute % denominator;
  const comparison = remainder * 2n - denominator;
  if (comparison > 0n || (comparison === 0n && quotient % 2n === 1n)) quotient += 1n;
  const rounded = sign * quotient;
  const roundedValue = fraction(rounded);
  return Object.freeze({
    roundedMinor: String(rounded),
    residualMinor: subtract(exact, roundedValue),
  });
}
