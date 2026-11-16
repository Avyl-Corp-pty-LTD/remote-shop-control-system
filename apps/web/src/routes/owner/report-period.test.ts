import { describe, expect, it } from 'vitest';
import {
  businessDateToday,
  describeReportPeriod,
  isBusinessDate,
  lastIncludedDate,
  parseReportPeriodKind,
  reportPeriodBounds,
} from './report-period';

// The same half-open rules as private.owner_report_period_v1 (checked against the database for
// every day of 2024–2027).
describe('Shop Reports period bounds', () => {
  it('a day is the anchor business date only', () => {
    expect(reportPeriodBounds('DAY', '2026-11-15')).toEqual({
      from: '2026-11-15',
      toExclusive: '2026-11-16',
    });
    expect(reportPeriodBounds('DAY', '2026-12-31')).toEqual({
      from: '2026-12-31',
      toExclusive: '2027-01-01',
    });
  });

  it('a week starts on Monday, including when the anchor is a Sunday or crosses a year', () => {
    expect(reportPeriodBounds('WEEK', '2026-11-15')).toEqual({
      from: '2026-11-09',
      toExclusive: '2026-11-16',
    }); // Sunday
    expect(reportPeriodBounds('WEEK', '2026-11-09')).toEqual({
      from: '2026-11-09',
      toExclusive: '2026-11-16',
    }); // Monday
    expect(reportPeriodBounds('WEEK', '2027-01-01')).toEqual({
      from: '2026-12-28',
      toExclusive: '2027-01-04',
    });
  });

  it('a month runs from the 1st to the 1st of the next month, leap years included', () => {
    expect(reportPeriodBounds('MONTH', '2024-02-29')).toEqual({
      from: '2024-02-01',
      toExclusive: '2024-03-01',
    });
    expect(reportPeriodBounds('MONTH', '2026-12-31')).toEqual({
      from: '2026-12-01',
      toExclusive: '2027-01-01',
    });
  });

  it('describes the covered dates for the Owner', () => {
    expect(describeReportPeriod('DAY', '2026-11-15')).toMatch(/15 Nov 2026/u);
    expect(describeReportPeriod('WEEK', '2026-11-15')).toMatch(/9 Nov 2026 – .*15 Nov 2026/u);
    expect(describeReportPeriod('MONTH', '2026-11-15')).toMatch(/November 2026/u);
    expect(lastIncludedDate('2026-12-01')).toBe('2026-11-30');
  });

  it('accepts only real business dates and known period kinds', () => {
    expect(isBusinessDate('2026-02-29')).toBe(false);
    expect(isBusinessDate('2026-13-01')).toBe(false);
    expect(isBusinessDate('2024-02-29')).toBe(true);
    expect(parseReportPeriodKind('WEEK')).toBe('WEEK');
    expect(parseReportPeriodKind('YEAR')).toBe('DAY');
    expect(parseReportPeriodKind(null)).toBe('DAY');
  });

  it("uses the shop's Johannesburg business date, not the browser's", () => {
    // 22:30 UTC on 14 Nov is 00:30 on 15 Nov in Johannesburg (UTC+2).
    expect(businessDateToday(new Date('2026-11-14T22:30:00Z'))).toBe('2026-11-15');
    expect(businessDateToday(new Date('2026-11-14T21:59:00Z'))).toBe('2026-11-14');
  });
});
