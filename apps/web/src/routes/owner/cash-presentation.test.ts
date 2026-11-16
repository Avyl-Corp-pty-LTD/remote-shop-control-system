import { describe, expect, it } from 'vitest';
import {
  cashBasisSourceLabel,
  cashDifference,
  hasNoCashBasis,
  signedMoney,
  tillEffectOfOutflow,
} from './cash-presentation';

describe('Shop Cash presentation', () => {
  it('signs amounts by their effect on expected cash, in symbols and in words', () => {
    expect(signedMoney('9000')).toEqual({
      text: '+R90.00',
      label: 'adds R90.00 to expected cash',
      direction: 'IN',
    });
    expect(signedMoney('-2000')).toEqual({
      text: '−R20.00',
      label: 'removes R20.00 from expected cash',
      direction: 'OUT',
    });
    expect(signedMoney('0')).toEqual({
      text: 'R0.00',
      label: 'no change, R0.00',
      direction: 'NONE',
    });
  });

  it('keeps exact cents beyond floating-point range', () => {
    expect(signedMoney('-900719925474099312').text).toBe('−R9,007,199,254,740,993.12');
  });

  it('turns the reader’s positive cash-refund outflow into its till effect without rounding', () => {
    expect(tillEffectOfOutflow('1500')).toBe('-1500');
    expect(tillEffectOfOutflow('0')).toBe('0');
    expect(tillEffectOfOutflow('-25')).toBe('25');
  });

  it('describes counted-minus-expected as short, over or matching', () => {
    expect(cashDifference('-1000')).toEqual({ kind: 'SHORT', text: 'R10.00 short' });
    expect(cashDifference('250')).toEqual({ kind: 'OVER', text: 'R2.50 over' });
    expect(cashDifference('0')).toEqual({ kind: 'MATCH', text: 'No difference' });
  });

  it('labels every basis source the readers return and never guesses one', () => {
    expect(cashBasisSourceLabel('opening_float')).toBe('Opening float');
    expect(cashBasisSourceLabel('prior_count')).toBe('Previous session’s count');
    expect(cashBasisSourceLabel('carried_uncounted')).toBe('Carried forward, not counted');
    expect(cashBasisSourceLabel('no_basis')).toBe('No basis recorded');
    expect(cashBasisSourceLabel('none')).toBe('No basis');
    expect(cashBasisSourceLabel(null)).toBe('Not established');
    expect(cashBasisSourceLabel('something_new')).toBe('Unknown');
  });

  it('treats NOT_ESTABLISHED and the none/no_basis sources as no opening basis', () => {
    expect(hasNoCashBasis('NOT_ESTABLISHED', null)).toBe(true);
    expect(hasNoCashBasis('EXPECTED_UNKNOWN', 'no_basis')).toBe(true);
    expect(hasNoCashBasis('EXPECTED_UNKNOWN', 'none')).toBe(true);
    expect(hasNoCashBasis('EXPECTED_UNKNOWN', 'carried_uncounted')).toBe(false);
    expect(hasNoCashBasis('ESTABLISHED', 'opening_float')).toBe(false);
  });
});
