import { describe, expect, it } from 'vitest';
import { resolveProfitability, roundProfitabilityHalfEven } from './profitability.js';

describe('owner profitability exact helpers', () => {
  it('uses HALF_EVEN at both positive and negative ties', () => {
    expect(roundProfitabilityHalfEven(5n, 2n)).toBe(2n);
    expect(roundProfitabilityHalfEven(7n, 2n)).toBe(4n);
    expect(roundProfitabilityHalfEven(-5n, 2n)).toBe(-2n);
    expect(roundProfitabilityHalfEven(-7n, 2n)).toBe(-4n);
  });

  it('preserves UNKNOWN rather than substituting zero', () => {
    expect(
      resolveProfitability({
        activated: true,
        coverageComplete: false,
        reconciliationPasses: true,
        physicalNetSalesCents: '1000',
        physicalCogsCents: null,
      }),
    ).toEqual({
      availability: 'PARTIAL_COST_COVERAGE',
      grossProfitCents: null,
      grossMarginPercent: null,
    });
  });

  it('keeps gross profit available while a zero or negative sales margin is undefined', () => {
    const common = { activated: true, coverageComplete: true, reconciliationPasses: true };
    expect(
      resolveProfitability({ ...common, physicalNetSalesCents: '0', physicalCogsCents: '0' }),
    ).toMatchObject({
      availability: 'MARGIN_UNDEFINED_ZERO_SALES',
      grossProfitCents: '0',
      grossMarginPercent: null,
    });
    expect(
      resolveProfitability({ ...common, physicalNetSalesCents: '-10', physicalCogsCents: '-2' }),
    ).toMatchObject({
      availability: 'MARGIN_UNDEFINED_NEGATIVE_SALES',
      grossProfitCents: '-8',
      grossMarginPercent: null,
    });
  });

  it('uses exact integer arithmetic for positive-sales margin formatting', () => {
    expect(
      resolveProfitability({
        activated: true,
        coverageComplete: true,
        reconciliationPasses: true,
        physicalNetSalesCents: '300',
        physicalCogsCents: '200',
      }),
    ).toEqual({ availability: 'AVAILABLE', grossProfitCents: '100', grossMarginPercent: '33.33' });
  });
});
