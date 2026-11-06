import { describe, expect, it } from 'vitest';
import {
  ownerFinancialPositionExample,
  ownerFinancialPositionV1Schema,
} from './owner-financial-position';

describe('ownerFinancialPositionV1Schema', () => {
  it('accepts an example with unavailable and incomplete amounts kept null', () => {
    expect(ownerFinancialPositionV1Schema.parse(ownerFinancialPositionExample)).toEqual(
      ownerFinancialPositionExample,
    );
  });

  it('rejects a fabricated zero carrying value for unavailable inventory', () => {
    expect(() =>
      ownerFinancialPositionV1Schema.parse({
        ...ownerFinancialPositionExample,
        inventory: { ...ownerFinancialPositionExample.inventory, carryingValueCents: '0' },
      }),
    ).toThrow();
  });

  it('rejects an overall confirmed position when any component is unavailable', () => {
    expect(() =>
      ownerFinancialPositionV1Schema.parse({
        ...ownerFinancialPositionExample,
        completeness: { classification: 'CONFIRMED', reasons: [] },
      }),
    ).toThrow();
  });

  it('does not accept a known-cost subtotal as the complete inventory total', () => {
    expect(() =>
      ownerFinancialPositionV1Schema.parse({
        ...ownerFinancialPositionExample,
        inventory: {
          ...ownerFinancialPositionExample.inventory,
          classification: 'INCOMPLETE',
          reasons: ['Some stock has unknown cost.'],
          knownCostSubtotalCents: '4200',
          carryingValueCents: '4200',
          historicalValuationSupported: true,
        },
      }),
    ).toThrow();
  });
});
