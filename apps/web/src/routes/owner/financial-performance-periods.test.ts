import { describe, expect, it } from 'vitest';
import {
  PERIOD_PRESETS,
  formatPeriod,
  isIsoDate,
  johannesburgBusinessDate,
  periodLength,
  precedingPeriod,
  selectedPeriod,
  selectionFromSearch,
  trendBuckets,
  validateCustomRange,
} from './financial-performance-periods';
import { validateOwnerFinancialPerformancePeriod } from '@avyl/sync-contracts';

const resolve = (id: string, today: string) =>
  PERIOD_PRESETS.find((preset) => preset.id === id)!.resolve(today);

describe('Johannesburg business dates', () => {
  it('uses the shop timezone, not the browser timezone, across midnight', () => {
    // 22:30 UTC on 5 Nov is 00:30 on 6 Nov in Johannesburg (UTC+2, no daylight saving).
    expect(johannesburgBusinessDate(new Date('2026-11-05T22:30:00Z'))).toBe('2026-11-06');
    expect(johannesburgBusinessDate(new Date('2026-11-05T21:59:59Z'))).toBe('2026-11-05');
  });

  it('accepts only real calendar dates', () => {
    expect(isIsoDate('2028-02-29')).toBe(true);
    expect(isIsoDate('2026-02-29')).toBe(false);
    expect(isIsoDate('2026-13-01')).toBe(false);
    expect(isIsoDate('6 Nov 2026')).toBe(false);
  });
});

describe('Reporting period presets', () => {
  const today = '2026-11-06';

  it('resolves every preset to the documented half-open business-date range', () => {
    expect(resolve('today', today)).toEqual({
      fromDate: '2026-11-06',
      toDateExclusive: '2026-11-07',
    });
    expect(resolve('previous-day', today)).toEqual({
      fromDate: '2026-11-05',
      toDateExclusive: '2026-11-06',
    });
    expect(resolve('last-7', today)).toEqual({
      fromDate: '2026-10-30',
      toDateExclusive: '2026-11-06',
    });
    expect(resolve('last-30', today)).toEqual({
      fromDate: '2026-10-07',
      toDateExclusive: '2026-11-06',
    });
    expect(resolve('month-to-date', today)).toEqual({
      fromDate: '2026-11-01',
      toDateExclusive: '2026-11-07',
    });
    expect(resolve('previous-month', today)).toEqual({
      fromDate: '2026-10-01',
      toDateExclusive: '2026-11-01',
    });
  });

  it('handles year and leap-month boundaries', () => {
    expect(resolve('previous-month', '2026-01-15')).toEqual({
      fromDate: '2025-12-01',
      toDateExclusive: '2026-01-01',
    });
    expect(resolve('previous-month', '2028-03-01')).toEqual({
      fromDate: '2028-02-01',
      toDateExclusive: '2028-03-01',
    });
    expect(resolve('today', '2026-12-31')).toEqual({
      fromDate: '2026-12-31',
      toDateExclusive: '2027-01-01',
    });
  });

  it('only produces periods the accepted Sprint 4B period validator accepts', () => {
    for (const today of ['2026-11-06', '2026-01-01', '2028-02-29', '2026-03-31']) {
      for (const preset of PERIOD_PRESETS) {
        const period = preset.resolve(today);
        expect(() => validateOwnerFinancialPerformancePeriod(period, today)).not.toThrow();
        expect(() =>
          validateOwnerFinancialPerformancePeriod(precedingPeriod(period), today),
        ).not.toThrow();
      }
    }
  });

  it('falls back to the default preset for a missing or unknown period parameter', () => {
    const selection = selectionFromSearch(new URLSearchParams('period=forever'), '2026-11-06');
    expect(selection.kind).toBe('preset');
    expect(selectedPeriod(selection)).toEqual(resolve('last-7', '2026-11-06'));
  });
});

describe('Custom ranges', () => {
  const today = '2026-11-06';

  it('converts the inclusive end date to the reader’s exclusive end', () => {
    expect(validateCustomRange('2026-10-01', '2026-10-15', today)).toEqual({
      ok: true,
      period: { fromDate: '2026-10-01', toDateExclusive: '2026-10-16' },
    });
    expect(validateCustomRange(today, today, today)).toEqual({
      ok: true,
      period: { fromDate: today, toDateExclusive: '2026-11-07' },
    });
  });

  it('rejects missing, unreal, reversed, future and over-long ranges', () => {
    expect(validateCustomRange('', '2026-10-15', today)).toEqual({
      ok: false,
      error: 'MISSING_FROM',
    });
    expect(validateCustomRange('2026-10-01', '', today)).toEqual({
      ok: false,
      error: 'MISSING_TO',
    });
    expect(validateCustomRange('2026-02-30', '2026-03-01', today)).toEqual({
      ok: false,
      error: 'INVALID_FROM',
    });
    expect(validateCustomRange('2026-10-15', '2026-10-01', today)).toEqual({
      ok: false,
      error: 'END_BEFORE_START',
    });
    expect(validateCustomRange('2026-11-01', '2026-11-07', today)).toEqual({
      ok: false,
      error: 'FUTURE',
    });
    expect(validateCustomRange('2026-11-07', '2026-11-08', today)).toEqual({
      ok: false,
      error: 'FUTURE',
    });
    // 366 inclusive days is the longest accepted span; 367 is refused.
    expect(validateCustomRange('2025-11-05', '2026-11-06', today)).toEqual({
      ok: false,
      error: 'TOO_LONG',
    });
    expect(validateCustomRange('2025-11-06', '2026-11-06', today)).toEqual({
      ok: true,
      period: { fromDate: '2025-11-06', toDateExclusive: '2026-11-07' },
    });
  });

  it('reads a custom range from the URL and keeps an invalid one unrequested', () => {
    const invalid = selectionFromSearch(
      new URLSearchParams('period=custom&from=2026-10-15&to=2026-10-01'),
      today,
    );
    expect(selectedPeriod(invalid)).toBeNull();
    const valid = selectionFromSearch(
      new URLSearchParams('period=custom&from=2026-10-01&to=2026-10-02'),
      today,
    );
    expect(selectedPeriod(valid)).toEqual({
      fromDate: '2026-10-01',
      toDateExclusive: '2026-10-03',
    });
  });
});

describe('Comparison period', () => {
  it('is the same number of business days immediately before', () => {
    expect(precedingPeriod({ fromDate: '2026-10-30', toDateExclusive: '2026-11-06' })).toEqual({
      fromDate: '2026-10-23',
      toDateExclusive: '2026-10-30',
    });
    expect(precedingPeriod({ fromDate: '2026-11-01', toDateExclusive: '2026-11-07' })).toEqual({
      fromDate: '2026-10-26',
      toDateExclusive: '2026-11-01',
    });
    const longest = { fromDate: '2025-11-06', toDateExclusive: '2026-11-07' };
    expect(periodLength(precedingPeriod(longest))).toBe(366);
  });
});

describe('Trend buckets', () => {
  it('has no trend for a single day', () => {
    expect(trendBuckets({ fromDate: '2026-11-06', toDateExclusive: '2026-11-07' })).toEqual([]);
  });

  it('uses one reader period per business date up to 31 days', () => {
    const buckets = trendBuckets({ fromDate: '2026-10-01', toDateExclusive: '2026-11-01' });
    expect(buckets).toHaveLength(31);
    expect(buckets[0]!.period).toEqual({ fromDate: '2026-10-01', toDateExclusive: '2026-10-02' });
    expect(buckets.at(-1)!.period).toEqual({
      fromDate: '2026-10-31',
      toDateExclusive: '2026-11-01',
    });
    expect(buckets.every((bucket) => periodLength(bucket.period) === 1)).toBe(true);
  });

  it('uses clipped calendar months beyond 31 days and marks partial months', () => {
    const buckets = trendBuckets({ fromDate: '2026-08-15', toDateExclusive: '2026-11-07' });
    expect(buckets.map((bucket) => bucket.period)).toEqual([
      { fromDate: '2026-08-15', toDateExclusive: '2026-09-01' },
      { fromDate: '2026-09-01', toDateExclusive: '2026-10-01' },
      { fromDate: '2026-10-01', toDateExclusive: '2026-11-01' },
      { fromDate: '2026-11-01', toDateExclusive: '2026-11-07' },
    ]);
    expect(buckets.map((bucket) => bucket.partialMonth)).toEqual([true, false, false, true]);
  });

  it('never exceeds 13 bucket calls for the longest accepted period, and tiles it exactly', () => {
    const period = { fromDate: '2025-11-06', toDateExclusive: '2026-11-07' };
    const buckets = trendBuckets(period);
    expect(buckets.length).toBeLessThanOrEqual(13);
    expect(buckets[0]!.period.fromDate).toBe(period.fromDate);
    expect(buckets.at(-1)!.period.toDateExclusive).toBe(period.toDateExclusive);
    for (let index = 1; index < buckets.length; index += 1)
      expect(buckets[index]!.period.fromDate).toBe(buckets[index - 1]!.period.toDateExclusive);
  });
});

describe('Period labels', () => {
  it('shows the inclusive last business date, not the exclusive end', () => {
    expect(formatPeriod({ fromDate: '2026-10-30', toDateExclusive: '2026-11-06' })).toBe(
      '30 Oct 2026 – 05 Nov 2026',
    );
    expect(formatPeriod({ fromDate: '2026-11-06', toDateExclusive: '2026-11-07' })).toBe(
      '06 Nov 2026',
    );
  });
});
