import { describe, expect, it } from 'vitest';
import {
  ownerDashboardViews,
  ownerDestinations,
  ownerSettingsPath,
  ownerSettingsSections,
  searchOwnerEntries,
} from './owner-navigation';

describe('Owner navigation: Home tabs and financial position', () => {
  it('keeps Analytics and Performance in Home tabs, not as duplicate sidebar destinations', () => {
    const paths = ownerDestinations.map((destination) => destination.path);
    expect(paths).not.toContain('/owner/analytics');
    expect(paths).not.toContain('/owner/financial-performance');
  });

  it('keeps the existing four Home tabs on the Home URL', () => {
    expect(ownerDashboardViews.map(({ id, path }) => [id, path])).toEqual([
      ['overview', '/owner'],
      ['analytics', '/owner?view=analytics'],
      ['operations', '/owner?view=operations'],
      ['performance', '/owner?view=performance'],
    ]);
  });

  it('includes Owner Financial Position as a separate destination before Reports', () => {
    const paths = ownerDestinations.map((destination) => destination.path);
    expect(paths).toContain('/owner/financial-position');
    expect(paths.indexOf('/owner/financial-position')).toBe(paths.indexOf('/owner/reports') + 1);
  });

  it('is found by Owner search for financial terms', () => {
    for (const query of ['financial performance', 'gross profit', 'cogs', 'compare periods'])
      expect(searchOwnerEntries(query)[0]).toMatchObject({
        label: 'Performance',
        path: '/owner?view=performance',
        kind: 'Home section',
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

describe('Owner navigation: sidebar order and Account → Settings', () => {
  const paths = ownerDestinations.map((destination) => destination.path);

  it('keeps Catalogue with Stock instead of trailing the rail', () => {
    expect(paths.indexOf('/owner/catalogue')).toBe(paths.indexOf('/owner/stock') + 1);
    expect(paths.at(-1)).toBe('/owner/financial-position');
  });

  it('has no administration destinations in the sidebar', () => {
    expect(paths).not.toContain('/owner/workers');
    expect(paths.some((path) => path.startsWith(ownerSettingsPath))).toBe(false);
  });

  it('offers Shop name then Workers under Settings', () => {
    expect(ownerSettingsSections.map(({ label, path }) => [label, path])).toEqual([
      ['Shop name', '/owner/settings/shop'],
      ['Workers', '/owner/settings/workers'],
    ]);
  });

  it('finds Settings, its sections and Worker management from search', () => {
    expect(searchOwnerEntries('settings')[0]).toMatchObject({
      label: 'Settings',
      path: '/owner/settings',
      kind: 'Settings',
    });
    for (const query of ['workers', 'invite worker', 'staff'])
      expect(searchOwnerEntries(query)[0]).toMatchObject({
        label: 'Workers',
        path: '/owner/settings/workers',
      });
    expect(searchOwnerEntries('rename shop')[0]).toMatchObject({
      label: 'Shop name',
      path: '/owner/settings/shop',
    });
  });
});
