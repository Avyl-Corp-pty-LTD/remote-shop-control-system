import { describe, expect, it } from 'vitest';
import {
  amountTextDisplay,
  amountTextToCents,
  applyKeypadKey,
  expectedCashAfterExpense,
  type KeypadKey,
} from './expense-domain';

const type = (...keys: KeypadKey[]) => keys.reduce((text, key) => applyKeypadKey(text, key), '');

describe('exact expense money', () => {
  it.each([
    ['19.99', 1999n],
    ['0.01', 1n],
    ['5', 500n],
    ['12.5', 1250n],
    ['1000000.00', 100000000n],
    // Beyond 2^53 cents: binary floating point cannot represent these exactly.
    ['90071992547409.93', 9007199254740993n],
    ['92233720368547758.07', 9223372036854775807n],
  ])('parses %s to exact cents', (text, cents) => {
    expect(amountTextToCents(text)).toBe(cents);
  });

  it.each([
    '',
    '0',
    '0.0',
    '0.00',
    '.',
    '-5',
    '1e3',
    '1.234',
    '007',
    '1,5',
    ' ',
    'abc',
    '92233720368547758.08',
    '9223372036854775808',
  ])('refuses %j as an amount', (text) => {
    expect(amountTextToCents(text)).toBeNull();
  });

  it('treats a trailing decimal point as the whole amount typed so far', () => {
    expect(amountTextToCents('7.')).toBe(700n);
  });

  it('computes expected cash after an expense exactly, including negatives and values beyond 2^53', () => {
    expect(expectedCashAfterExpense('10000', '1250')).toEqual({ cents: 8750n, negative: false });
    expect(expectedCashAfterExpense('300', '1250')).toEqual({ cents: -950n, negative: true });
    expect(expectedCashAfterExpense('9007199254740993', '1')).toEqual({
      cents: 9007199254740992n,
      negative: false,
    });
    expect(expectedCashAfterExpense(null, '1')).toBeNull();
    expect(expectedCashAfterExpense('1e3', '1')).toBeNull();
  });
});

describe('keypad reducer', () => {
  it('builds decimal text with at most two decimals and no leading zero runs', () => {
    expect(type('1', '2', '.', '5')).toBe('12.5');
    expect(type('0', '0', '5')).toBe('5');
    expect(type('.', '5')).toBe('0.5');
    expect(type('1', '.', '9', '9', '9')).toBe('1.99');
    expect(type('1', '.', '.', '2')).toBe('1.2');
  });
  it('deletes and clears', () => {
    expect(type('1', '2', 'back')).toBe('1');
    expect(type('1', '2', 'clear')).toBe('');
    expect(type('back')).toBe('');
  });
  it('caps whole digits so the value stays inside the 64-bit cent range', () => {
    expect(type(...(Array(30).fill('9') as KeypadKey[]))).toHaveLength(17);
  });
  it('shows what was typed without inventing digits', () => {
    expect(amountTextDisplay('')).toBe('R0.00');
    expect(amountTextDisplay('12.5')).toBe('R12.5');
    expect(amountTextDisplay('12')).toBe('R12');
  });
});
