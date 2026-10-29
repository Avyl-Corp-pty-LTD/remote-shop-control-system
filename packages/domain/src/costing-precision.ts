import { fraction, type ExactFraction } from './costing.js';

/**
 * Proposed bounded WAC posting arithmetic. This is not wired into inventory writers.
 * Monetary state uses integer micro-minor units; quantities use the existing 0.001 precision.
 */
export const SUBMINOR_PER_MINOR = 1_000_000n;
export const MAX_QUANTITY_MILLI = 999_999_999_999n;
export const MAX_VALUE_SUBMINOR = 99_999_999_999_999_999n;
export const MAX_REPORT_SUBMINOR = 9_999_999_999_999_999_999_999n;

export interface BoundedIssueCost {
  readonly contractVersion: 'luna.wac.bounded.v1-candidate';
  readonly issueCostSubminor: string;
  readonly endingValueSubminor: string;
  /** Exact difference between the proportional amount and this movement's rounded posting. */
  readonly roundingResidualSubminor: ExactFraction;
}

export interface MinorBoundaryValue {
  readonly roundedMinor: string;
  /** Signed micro-minor units retained as diagnostic metadata only. */
  readonly residualSubminor: string;
}

const UNSIGNED_INTEGER = /^(?:0|[1-9]\d*)$/u;

function boundedInteger(value: string, label: string, maximum: bigint): bigint {
  if (typeof value !== 'string' || !UNSIGNED_INTEGER.test(value)) {
    throw new RangeError(`${label} must be a canonical non-negative integer string.`);
  }
  const parsed = BigInt(value);
  if (parsed > maximum) throw new RangeError(`${label} exceeds the declared bounded contract.`);
  return parsed;
}

function roundHalfEven(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  const doubled = remainder * 2n;
  return doubled > denominator || (doubled === denominator && quotient % 2n === 1n)
    ? quotient + 1n
    : quotient;
}

/** Calculate a proportional issue from a complete known-cost pool. */
export function calculateBoundedKnownIssue(
  valueSubminor: string,
  totalQuantityMilli: string,
  issueQuantityMilli: string,
): BoundedIssueCost {
  const value = boundedInteger(valueSubminor, 'Inventory value', MAX_VALUE_SUBMINOR);
  const total = boundedInteger(totalQuantityMilli, 'Total quantity', MAX_QUANTITY_MILLI);
  const issue = boundedInteger(issueQuantityMilli, 'Issue quantity', MAX_QUANTITY_MILLI);
  if (total === 0n || issue === 0n || issue > total) {
    throw new RangeError('Issue quantity must be positive and no greater than available quantity.');
  }

  const exactNumerator = value * issue;
  const posted = roundHalfEven(exactNumerator, total);
  const residualNumerator = exactNumerator - posted * total;
  if (posted > value) throw new RangeError('Rounded issue cost exceeds available inventory value.');

  return Object.freeze({
    contractVersion: 'luna.wac.bounded.v1-candidate',
    issueCostSubminor: String(posted),
    endingValueSubminor: String(value - posted),
    roundingResidualSubminor: fraction(residualNumerator, total),
  });
}

/** Convert a summed micro-minor report amount to currency minor units, retaining the residual. */
export function roundSubminorToMinor(valueSubminor: string): MinorBoundaryValue {
  const value = boundedInteger(valueSubminor, 'Report value', MAX_REPORT_SUBMINOR);
  const rounded = roundHalfEven(value, SUBMINOR_PER_MINOR);
  return Object.freeze({
    roundedMinor: String(rounded),
    residualSubminor: String(value - rounded * SUBMINOR_PER_MINOR),
  });
}
