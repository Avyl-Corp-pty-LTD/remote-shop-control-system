import { describe, expect, it } from 'vitest';
import { repaymentAmountToCents } from './worker-repayment-domain';

describe('repaymentAmountToCents', () => {
  it('converts rands to exact integer cents without floating-point rounding', () => {
    expect(repaymentAmountToCents('1250')).toBe('125000');
    expect(repaymentAmountToCents('12.5')).toBe('1250');
    expect(repaymentAmountToCents('0.01')).toBe('1');
    expect(repaymentAmountToCents('01.00')).toBe('100');
  });

  it.each(['', '0', '0.00', '-1', '1.001', '1e2', '92233720368547758.08'])(
    'rejects invalid or out-of-range amount %s',
    (value) => {
      expect(() => repaymentAmountToCents(value)).toThrow();
    },
  );
});
