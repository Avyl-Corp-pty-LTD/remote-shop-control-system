import { describe, expect, it } from 'vitest';
import {
  changeText,
  compareFigures,
  exactPercentChange,
  figure,
  figureText,
  headlineMetrics,
  isConfirmedZeroActivity,
  metricFigure,
  creditRepaymentExplanation,
} from './financial-performance-model';
import { financialReport } from '../../test/support/financial-performance-fixtures';

const settled = { currentOpen: false, priorOpen: false };

describe('Figure states follow the Sprint 4B availability', () => {
  it('confirms only AVAILABLE values', () => {
    expect(figure('1250', 'AVAILABLE')).toEqual({
      state: 'CONFIRMED',
      availability: 'AVAILABLE',
      cents: '1250',
      partial: false,
    });
    expect(figureText(figure('1250', 'AVAILABLE'))).toBe('R12.50');
    expect(figureText(figure('0', 'AVAILABLE'))).toBe('R0.00');
    expect(figureText(figure('-725', 'AVAILABLE'))).toBe('-R7.25');
    expect(figureText(figure('123456789012345678901', 'AVAILABLE'))).toBe(
      'R1,234,567,890,123,456,789.01',
    );
  });

  it('shows a PARTIAL value as a partial figure and a PARTIAL null as incomplete', () => {
    expect(figure('900', 'PARTIAL')).toMatchObject({ state: 'INCOMPLETE', partial: true });
    expect(figureText(figure('900', 'PARTIAL'))).toBe('R9.00');
    expect(figure(null, 'PARTIAL')).toMatchObject({ state: 'INCOMPLETE', cents: null });
    expect(figureText(figure(null, 'PARTIAL'))).toBe('Incomplete');
  });

  it('never displays a number, and never R0.00, for unknown, unavailable or integrity errors', () => {
    // The reader returns "0" with UNAVAILABLE credit repayments when no sessions exist.
    expect(figure('0', 'UNAVAILABLE')).toMatchObject({ state: 'UNAVAILABLE', cents: null });
    expect(figureText(figure('0', 'UNAVAILABLE'))).toBe('Unavailable');
    expect(figureText(figure('0', 'UNKNOWN'))).toBe('Unknown');
    expect(figureText(figure('500', 'INTEGRITY_ERROR'))).toBe('Withheld for review');
    expect(figureText(figure(null, 'AVAILABLE'))).toBe('Unavailable');
    expect(figureText(figure('12.50', 'AVAILABLE'))).toBe('Unavailable');
  });
});

describe('Headline metrics map one-to-one onto reader fields', () => {
  it('reads each figure from its own field and availability', () => {
    const report = financialReport();
    expect(metricFigure(report, 'physicalNetSales').cents).toBe(
      report.revenue.physicalNetRecognizedSalesCents,
    );
    expect(metricFigure(report, 'physicalCogs').cents).toBe(report.physicalCogs.amountCents);
    expect(metricFigure(report, 'physicalGrossProfit').cents).toBe(
      report.physicalCogs.grossProfitCents,
    );
    expect(metricFigure(report, 'operatingExpenses').cents).toBe(
      report.operatingExpenses.totalCents,
    );
    expect(metricFigure(report, 'digitalTransactionValue').cents).toBe(
      report.revenue.digitalTransactionValueCents,
    );
  });

  it('keeps digital transaction value out of physical sales and gross profit', () => {
    const report = financialReport({
      revenue: { digitalTransactionValueCents: '999999', digitalOriginalGrossCents: '999999' },
    });
    expect(metricFigure(report, 'physicalNetSales').cents).toBe('10000');
    expect(metricFigure(report, 'physicalGrossProfit').cents).toBe('6000');
    expect(metricFigure(report, 'digitalTransactionValue').cents).toBe('999999');
  });

  it('explains incomplete COGS and unavailable gross profit', () => {
    const report = financialReport({
      physicalCogs: {
        availability: 'PARTIAL',
        amountCents: null,
        grossProfitCents: null,
        grossProfitAvailability: 'PARTIAL',
        requiredCostEventCount: 5,
        coveredCostEventCount: 3,
        missingCostEventCount: 2,
      },
      completeness: { physicalCogs: 'PARTIAL', status: 'PARTIAL' },
    });
    const metrics = Object.fromEntries(headlineMetrics(report).map((m) => [m.id, m]));
    expect(metrics.physicalCogs!.value.state).toBe('INCOMPLETE');
    expect(metrics.physicalCogs!.explanation).toBe(
      'Cost is missing for 2 of 5 stock movements, so cost of goods sold is withheld rather than estimated.',
    );
    expect(metrics.physicalGrossProfit!.value.cents).toBeNull();
    expect(metrics.physicalGrossProfit!.explanation).toMatch(
      /needs a complete cost of goods sold/u,
    );
  });

  it('explains a cost reconciliation failure even when the reader reports COGS as UNKNOWN', () => {
    // Observed on the live reader: a daily R-P1 mismatch yields UNKNOWN availability with a
    // MISMATCH profitability reconciliation.
    const report = financialReport({
      physicalCogs: {
        availability: 'UNKNOWN',
        amountCents: null,
        grossProfitCents: null,
        grossProfitAvailability: 'UNKNOWN',
        reconciliation: 'MISMATCH',
      },
      reconciliation: { profitability: 'MISMATCH' },
      completeness: { status: 'NEEDS_ATTENTION', physicalCogs: 'UNKNOWN' },
    });
    const cogs = headlineMetrics(report).find((m) => m.id === 'physicalCogs')!;
    expect(cogs.explanation).toMatch(/failed reconciliation/u);
  });

  it('explains COGS when inventory costing was not active', () => {
    const report = financialReport({
      physicalCogs: {
        availability: 'UNKNOWN',
        amountCents: null,
        grossProfitCents: null,
        grossProfitAvailability: 'UNKNOWN',
        costActivatedAt: null,
      },
    });
    const cogs = headlineMetrics(report).find((m) => m.id === 'physicalCogs')!;
    expect(figureText(cogs.value)).toBe('Unknown');
    expect(cogs.explanation).toMatch(/costing was not active/u);
  });

  it('explains unavailable credit repayments for a period without sessions', () => {
    const report = financialReport({
      period: { sessionCount: 0 },
      collections: {
        creditRepaymentsCollectedCents: '0',
        creditRepaymentAvailability: 'UNAVAILABLE',
      },
    });
    expect(creditRepaymentExplanation(report)).toMatch(/no trading sessions/u);
  });

  it('recognises confirmed zero activity only when sessions exist', () => {
    const zero = {
      revenue: {
        physicalOriginalGrossCents: '0',
        physicalNetRecognizedSalesCents: '0',
        digitalOriginalGrossCents: '0',
        digitalTransactionValueCents: '0',
      },
      operatingExpenses: { originalCents: '0', totalCents: '0' },
    };
    expect(isConfirmedZeroActivity(financialReport(zero))).toBe(true);
    expect(isConfirmedZeroActivity(financialReport({ ...zero, period: { sessionCount: 0 } }))).toBe(
      false,
    );
    expect(isConfirmedZeroActivity(financialReport())).toBe(false);
  });
});

describe('Display-only period comparison', () => {
  const confirmed = (cents: string) => figure(cents, 'AVAILABLE');

  it('reports increases, decreases and no change with exact amounts', () => {
    expect(compareFigures(confirmed('11250'), confirmed('10000'), settled)).toEqual({
      kind: 'INCREASED',
      magnitudeCents: '1250',
      percent: '+12.5%',
      note: null,
    });
    expect(changeText(compareFigures(confirmed('7500'), confirmed('10000'), settled))).toBe(
      'Decreased by R25.00 (−25.0%)',
    );
    expect(compareFigures(confirmed('500'), confirmed('500'), settled)).toMatchObject({
      kind: 'UNCHANGED',
      percent: null,
    });
  });

  it('uses exact integer rounding with no binary floating point', () => {
    expect(exactPercentChange('1', '3')).toBe('−66.7%');
    expect(exactPercentChange('2', '3')).toBe('−33.3%');
    // 0.1 + 0.2 style inputs stay exact: 30000000000000004 vs 30000000000000000.
    expect(exactPercentChange('30000000000000004', '30000000000000000')).toBe('+0.0%');
    expect(exactPercentChange('9007199254740993', '9007199254740992')).toBe('+0.0%');
    expect(exactPercentChange('1005', '1000')).toBe('+0.5%');
    expect(exactPercentChange('995', '1000')).toBe('−0.5%');
  });

  it('never shows a percentage against a zero or negative baseline', () => {
    expect(compareFigures(confirmed('5000'), confirmed('0'), settled)).toEqual({
      kind: 'INCREASED',
      magnitudeCents: '5000',
      percent: null,
      note: 'No percentage: the previous period was zero.',
    });
    expect(compareFigures(confirmed('1000'), confirmed('-2000'), settled)).toMatchObject({
      kind: 'INCREASED',
      magnitudeCents: '3000',
      percent: null,
      note: 'No percentage: the previous period was negative.',
    });
  });

  it('does not compare incomplete, unavailable or open-session figures', () => {
    expect(compareFigures(figure('900', 'PARTIAL'), confirmed('800'), settled)).toMatchObject({
      kind: 'NOT_COMPARABLE',
      magnitudeCents: null,
      percent: null,
    });
    expect(compareFigures(confirmed('900'), figure(null, 'UNKNOWN'), settled)).toMatchObject({
      kind: 'UNAVAILABLE',
      percent: null,
    });
    expect(compareFigures(confirmed('900'), null, settled).kind).toBe('UNAVAILABLE');
    expect(
      compareFigures(confirmed('900'), confirmed('800'), { currentOpen: true, priorOpen: false }),
    ).toMatchObject({
      kind: 'NOT_COMPARABLE',
      note: 'Not comparable: a trading session is still open.',
    });
  });

  it('describes a change without calling it favourable', () => {
    for (const text of [
      changeText(compareFigures(confirmed('2'), confirmed('1'), settled)),
      changeText(compareFigures(confirmed('1'), confirmed('2'), settled)),
    ])
      expect(text).not.toMatch(/better|worse|good|bad|improv/iu);
  });
});
