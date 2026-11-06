import { describe, expect, it } from 'vitest';
import { ownerDestinations, searchOwnerEntries } from './owner-navigation';

describe('Owner navigation: Financial Performance', () => {
  it('is an Owner destination placed before Reports', () => {
    const paths = ownerDestinations.map((destination) => destination.path);
    expect(paths).toContain('/owner/financial-performance');
    expect(paths.indexOf('/owner/financial-performance')).toBe(paths.indexOf('/owner/reports') - 1);
  });

  it('is found by Owner search for financial terms', () => {
    for (const query of ['financial performance', 'gross profit', 'cogs', 'compare periods'])
      expect(searchOwnerEntries(query)[0]).toMatchObject({
        label: 'Financials',
        path: '/owner/financial-performance',
        kind: 'Page',
      });
  });
});
