import { describe, expect, it } from 'vitest';
import { financialPosition } from './financial-position-fixtures';

describe('Sprint 4C position fixtures', () => {
  it('produce contract-valid reports and merge per section', () => {
    const report = financialPosition({ asOfBusinessDate: '2026-11-04' });
    expect(report.report).toBe('owner_financial_position_v1');
    expect(report.asOfBusinessDate).toBe('2026-11-04');
  });

  it('refuse fixtures that violate the accepted 4C refinements', () => {
    expect(() =>
      financialPosition({
        inventory: { classification: 'INCOMPLETE', carryingValueCents: '100' },
      }),
    ).toThrow();
  });
});
