import { describe, expect, it } from 'vitest';
import { resolveOpeningCost } from './opening-stock-cost';

describe('resolveOpeningCost', () => {
  it('has no default: an unanswered product is a problem', () => {
    expect(resolveOpeningCost(undefined, 'Soap')).toMatchObject({ ok: false });
    expect(resolveOpeningCost({ choice: '', amount: '5', evidence: 'x' }, 'Soap')).toMatchObject({
      ok: false,
    });
  });

  it('turns a rand total into exact cents with trimmed evidence', () => {
    expect(
      resolveOpeningCost({ choice: 'known', amount: ' R250.5 ', evidence: ' Invoice 1 ' }, 'Soap'),
    ).toEqual({
      ok: true,
      cost: { basis: 'known', totalCostCents: '25050', evidence: 'Invoice 1' },
    });
  });

  it('never reads a blank or zero amount as zero cost', () => {
    for (const amount of ['', '  ', '0', '0.00', 'R0', '00.0']) {
      const result = resolveOpeningCost({ choice: 'known', amount, evidence: 'x' }, 'Soap');
      expect(result.ok).toBe(false);
    }
    expect(
      resolveOpeningCost({ choice: 'known', amount: '0.00', evidence: 'x' }, 'Soap'),
    ).toMatchObject({ message: expect.stringContaining('Choose Free') });
  });

  it('makes zero an explicit choice that needs a reason', () => {
    expect(resolveOpeningCost({ choice: 'free', amount: '', evidence: '' }, 'Soap').ok).toBe(false);
    expect(
      resolveOpeningCost({ choice: 'free', amount: '', evidence: 'Free sample' }, 'Soap'),
    ).toEqual({
      ok: true,
      cost: { basis: 'known_zero', evidence: 'Free sample' },
    });
  });

  it('keeps unknown a deliberate choice that carries no amount or evidence', () => {
    expect(resolveOpeningCost({ choice: 'unknown', amount: '9', evidence: 'x' }, 'Soap')).toEqual({
      ok: true,
      cost: { basis: 'unknown' },
    });
  });

  it('rejects malformed amounts, over-long evidence and control characters', () => {
    const bad = (amount: string, evidence = 'x') =>
      resolveOpeningCost({ choice: 'known', amount, evidence }, 'Soap').ok;
    expect(bad('12.345')).toBe(false);
    expect(bad('-5')).toBe(false);
    expect(bad('abc')).toBe(false);
    expect(bad('1000000000.00')).toBe(false);
    expect(bad('5', 'x'.repeat(501))).toBe(false);
    expect(bad('5', 'bad\u0007note')).toBe(false);
    expect(bad('999999999.99')).toBe(true);
  });
});
