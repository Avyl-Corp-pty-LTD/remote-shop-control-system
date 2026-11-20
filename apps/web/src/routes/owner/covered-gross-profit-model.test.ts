import { describe, expect, it } from 'vitest';
import type { OwnerCoveredGrossProfit } from '@avyl/sync-contracts';
import { basisPointsToPercent, coveredPanelView } from './covered-gross-profit-model';

const available: OwnerCoveredGrossProfit = {
  availability: 'AVAILABLE',
  scope: 'fully_costed_sales_only',
  salesDataStatus: 'AVAILABLE',
  includedSaleCount: 3,
  excludedSaleCount: 5,
  coveredRevenueCents: '40000',
  coveredCogsCents: '6800',
  coveredGrossProfitCents: '33200',
  coveredMarginPercent: '83.00',
  excludedPhysicalRevenueCents: '72500',
  coverageBasisPoints: '3556',
  excludedReasons: [
    { reason: 'UNKNOWN_COST', saleCount: 4 },
    { reason: 'PARTIAL_COST', saleCount: 1 },
  ],
  disclosure:
    'Gross profit on fully costed physical sales only. Excludes digital services. This is not total shop profit.',
  checks: { 'R-P8': 'PASS', 'R-P9': 'PASS', 'R-P10': 'PASS' },
};

describe('coveredPanelView', () => {
  it('shows the figures with their scope, the excluded revenue and plain-language reasons', () => {
    const view = coveredPanelView(available);
    expect(view.kind).toBe('figures');
    expect(view.title).toBe('Gross profit on fully costed sales');
    expect(view.scope).toMatch(/not your shop’s total gross profit/u);
    expect(view.grossProfitCents).toBe('33200');
    expect(view.excludedRevenueCents).toBe('72500');
    expect(view.coveragePercent).toBe('35.56%');
    expect(view.reasons).toEqual([
      { label: 'The cost of the stock was never recorded', saleCount: 4 },
      { label: 'The cost is known for only part of the stock sold', saleCount: 1 },
    ]);
  });

  it('never titles or words the measure as total profit', () => {
    const view = coveredPanelView(available);
    expect(view.title).not.toMatch(/^(shop|total)?\s*(gross )?profit$/iu);
    expect(JSON.stringify(view)).not.toMatch(/total shop profit(?!\.)/iu);
  });

  it('shows no number when nothing is covered, costing is off, or the figure is withheld', () => {
    const empty = {
      ...available,
      availability: 'NO_COVERED_SALES' as const,
      includedSaleCount: 0,
      coveredRevenueCents: '0',
      coveredCogsCents: '0',
      coveredGrossProfitCents: '0',
      coveredMarginPercent: null,
    };
    expect(coveredPanelView(empty).grossProfitCents).toBeNull();
    const off = coveredPanelView({
      ...available,
      availability: 'NOT_ACTIVATED',
      includedSaleCount: null,
      excludedSaleCount: null,
      coveredRevenueCents: null,
      coveredCogsCents: null,
      coveredGrossProfitCents: null,
      coveredMarginPercent: null,
      excludedPhysicalRevenueCents: null,
      coverageBasisPoints: null,
      excludedReasons: [],
    });
    expect(off.kind).toBe('not_activated');
    expect(off.grossProfitCents).toBeNull();
    const withheld = coveredPanelView({ ...available, availability: 'INTEGRITY_ERROR' });
    expect(withheld.kind).toBe('withheld');
    expect(withheld.grossProfitCents).toBeNull();
    expect(withheld.revenueCents).toBeNull();
    expect(withheld.reasons).toEqual([]);
  });

  it('notes that an in-progress period may change', () => {
    expect(coveredPanelView(available).inProgressNote).toBeNull();
    expect(coveredPanelView({ ...available, salesDataStatus: 'PARTIAL' }).inProgressNote).toMatch(
      /still in progress/u,
    );
  });

  it('formats basis points exactly and never invents a coverage', () => {
    expect(basisPointsToPercent('10000')).toBe('100.00%');
    expect(basisPointsToPercent('5')).toBe('0.05%');
    expect(basisPointsToPercent('0')).toBe('0.00%');
    expect(basisPointsToPercent('3556')).toBe('35.56%');
    expect(basisPointsToPercent(null)).toBeNull();
    expect(basisPointsToPercent('abc')).toBeNull();
    expect(
      coveredPanelView({ ...available, coverageBasisPoints: null }).coveragePercent,
    ).toBeNull();
  });
});
