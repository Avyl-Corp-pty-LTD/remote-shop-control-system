/** Exact reporting boundary helpers. Financial values are canonical integer strings only. */
export type ProfitabilityAvailability =
  | 'NOT_ACTIVATED'
  | 'PARTIAL_COST_COVERAGE'
  | 'AVAILABLE'
  | 'INTEGRITY_ERROR'
  | 'MARGIN_UNDEFINED_ZERO_SALES'
  | 'MARGIN_UNDEFINED_NEGATIVE_SALES';

export interface ProfitabilityResult {
  readonly availability: ProfitabilityAvailability;
  readonly grossProfitCents: string | null;
  readonly grossMarginPercent: string | null;
}

const INTEGER = /^-?(0|[1-9]\d{0,37})$/u;
const MAX_ABS_CENTS = 9_999_999_999_999_999_999_999n;

function exactInteger(value: string, label: string): bigint {
  if (!INTEGER.test(value)) throw new RangeError(`${label} must be a bounded integer string.`);
  const parsed = BigInt(value);
  if (parsed > MAX_ABS_CENTS || parsed < -MAX_ABS_CENTS)
    throw new RangeError(`${label} exceeds the reporting bound.`);
  return parsed;
}

/** PostgreSQL-compatible HALF_EVEN for a signed numerator and positive denominator. */
export function roundProfitabilityHalfEven(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError('Denominator must be positive.');
  const sign = numerator < 0n ? -1n : 1n;
  const absolute = numerator < 0n ? -numerator : numerator;
  const quotient = absolute / denominator;
  const remainder = absolute % denominator;
  const rounded =
    remainder * 2n > denominator || (remainder * 2n === denominator && quotient % 2n === 1n)
      ? quotient + 1n
      : quotient;
  return sign * rounded;
}

/** Gross profit availability is independent of whether a margin percentage is defined. */
export function resolveProfitability(input: {
  readonly activated: boolean;
  readonly coverageComplete: boolean;
  readonly reconciliationPasses: boolean;
  readonly physicalNetSalesCents: string;
  readonly physicalCogsCents: string | null;
}): ProfitabilityResult {
  const sales = exactInteger(input.physicalNetSalesCents, 'Physical net sales');
  if (!input.activated)
    return { availability: 'NOT_ACTIVATED', grossProfitCents: null, grossMarginPercent: null };
  if (!input.reconciliationPasses)
    return { availability: 'INTEGRITY_ERROR', grossProfitCents: null, grossMarginPercent: null };
  if (!input.coverageComplete || input.physicalCogsCents === null)
    return {
      availability: 'PARTIAL_COST_COVERAGE',
      grossProfitCents: null,
      grossMarginPercent: null,
    };
  const cogs = exactInteger(input.physicalCogsCents, 'Physical COGS');
  const grossProfit = sales - cogs;
  if (sales === 0n)
    return {
      availability: 'MARGIN_UNDEFINED_ZERO_SALES',
      grossProfitCents: String(grossProfit),
      grossMarginPercent: null,
    };
  if (sales < 0n)
    return {
      availability: 'MARGIN_UNDEFINED_NEGATIVE_SALES',
      grossProfitCents: String(grossProfit),
      grossMarginPercent: null,
    };
  // Percentage is rounded to 2 decimal places (basis points) by the trusted domain boundary.
  const hundredths = roundProfitabilityHalfEven(grossProfit * 10_000n, sales);
  const negative = hundredths < 0n;
  const absolute = negative ? -hundredths : hundredths;
  const percent = `${negative ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
  return {
    availability: 'AVAILABLE',
    grossProfitCents: String(grossProfit),
    grossMarginPercent: percent,
  };
}
