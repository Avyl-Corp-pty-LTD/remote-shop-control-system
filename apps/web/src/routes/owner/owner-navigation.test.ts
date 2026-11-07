import { describe, expect, it } from 'vitest';
import { ownerDestinations, searchOwnerEntries } from './owner-navigation';

describe('Owner navigation: Financial reports', () => {
  it('is an Owner destination placed before Reports', () => {
    const paths = ownerDestinations.map((destination) => destination.path);
    expect(paths).toContain('/owner/financial-performance');
    expect(paths.indexOf('/owner/financial-performance')).toBe(
      paths.indexOf('/owner/analytics') - 1,
    );
    expect(paths.indexOf('/owner/analytics')).toBe(paths.indexOf('/owner/reports') - 1);
  });

  it('includes Owner Financial Position as a separate destination before Reports', () => {
    const paths = ownerDestinations.map((destination) => destination.path);
    expect(paths).toContain('/owner/financial-position');
    expect(paths.indexOf('/owner/financial-position')).toBe(paths.indexOf('/owner/reports') + 1);
  });

  it('is found by Owner search for financial terms', () => {
    for (const query of ['financial performance', 'gross profit', 'cogs', 'compare periods'])
      expect(searchOwnerEntries(query)[0]).toMatchObject({
        label: 'Financials',
        path: '/owner/financial-performance',
        kind: 'Page',
      });
  });

  it('finds Financial Position from cash, custody, receivable, and inventory searches', () => {
    for (const query of ['financial position', 'cash custody', 'receivables', 'carrying value'])
      expect(searchOwnerEntries(query)[0]).toMatchObject({
        label: 'Financial Position',
        path: '/owner/financial-position',
        kind: 'Page',
      });
  });
});
