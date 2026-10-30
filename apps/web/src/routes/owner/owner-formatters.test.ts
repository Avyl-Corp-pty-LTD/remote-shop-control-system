import { describe, expect, it } from 'vitest';
import {
  formatOwnerAverage,
  formatOwnerInventoryQuantity,
  formatOwnerMoney,
  formatOwnerQuantity,
  formatOwnerTime,
} from './owner-formatters';

describe('Owner exact formatters', () => {
  it('groups exact Rand cents, including large and negative values', () => {
    expect(formatOwnerMoney('421000')).toBe('R4,210.00');
    expect(formatOwnerMoney('-1200')).toBe('-R12.00');
    expect(formatOwnerMoney('9007199254740993')).toBe('R90,071,992,547,409.93');
    expect(formatOwnerMoney('-0')).toBe('R0.00');
    expect(formatOwnerMoney('12.5')).toBeNull();
    expect(formatOwnerMoney(null)).toBeNull();
  });

  it('rounds only the canonical average numerator and denominator half up', () => {
    expect(formatOwnerAverage('125', 2)).toBe('R0.63');
    expect(formatOwnerAverage('1', 3)).toBe('R0.00');
    expect(formatOwnerAverage('2', 3)).toBe('R0.01');
    expect(formatOwnerAverage('-125', 2)).toBe('-R0.63');
    expect(formatOwnerAverage('500', 0)).toBe('No sales');
    expect(formatOwnerAverage(null, 1)).toBeNull();
  });

  it('formats quantities without floating point and timestamps in Johannesburg', () => {
    expect(formatOwnerQuantity('1001', 'kg')).toBe('1.001 kg');
    expect(formatOwnerTime('2026-10-16T08:00:00.000Z')).toContain('10:00');
  });

  it('formats serialized valuation quantities at their product unit precision', () => {
    expect(formatOwnerInventoryQuantity('9', 0, 'each')).toBe('9 each');
    expect(formatOwnerInventoryQuantity('1.250', 3, 'litre')).toBe('1.25 litre');
    expect(formatOwnerInventoryQuantity('1.25', 1, 'litre')).toBeNull();
    expect(formatOwnerInventoryQuantity('1.', 3, 'litre')).toBeNull();
  });
});
