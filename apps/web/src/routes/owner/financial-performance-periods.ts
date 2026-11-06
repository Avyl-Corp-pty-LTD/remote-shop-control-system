/**
 * Reporting periods for the Owner Financial Performance screen.
 *
 * Every date here is a shop business date in Africa/Johannesburg, written as an ISO calendar date
 * (YYYY-MM-DD). Calendar arithmetic runs on UTC midnights of those dates, so the browser's own
 * timezone and daylight-saving rules never shift a date. Periods are half-open
 * (`fromDate` inclusive, `toDateExclusive` exclusive), exactly as the Sprint 4B reader takes them.
 */
import {
  FINANCIAL_PERFORMANCE_TIMEZONE,
  type OwnerFinancialPerformancePeriodInput,
} from '@avyl/sync-contracts';

/** The Sprint 4B reader rejects periods longer than this many calendar days. */
export const MAX_REPORT_DAYS = 366;
/** Longest period whose trend is drawn day by day; longer periods use calendar months. */
export const MAX_DAILY_TREND_DAYS = 31;

const DAY_MS = 86_400_000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

export type ReportPeriod = OwnerFinancialPerformancePeriodInput;

/** Today's business date in the shop timezone. */
export function johannesburgBusinessDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: FINANCIAL_PERFORMANCE_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const field = (type: 'year' | 'month' | 'day') =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${field('year')}-${field('month')}-${field('day')}`;
}

/** True only for a real calendar date in ISO form (rejects 2026-02-30). */
export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

function toUtc(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

function fromUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return fromUtc(toUtc(date) + days * DAY_MS);
}

/** Whole calendar days between two ISO dates (`to - from`). */
export function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / DAY_MS);
}

function firstOfMonth(date: string): string {
  return `${date.slice(0, 7)}-01`;
}

function addMonths(firstDay: string, months: number): string {
  const [year, month] = firstDay.split('-').map(Number) as [number, number];
  const index = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  return `${String(nextYear).padStart(4, '0')}-${String(nextMonth).padStart(2, '0')}-01`;
}

export function periodLength(period: ReportPeriod): number {
  return daysBetween(period.fromDate, period.toDateExclusive);
}

/** The last business date inside a half-open period. */
export function lastDateOf(period: ReportPeriod): string {
  return addDays(period.toDateExclusive, -1);
}

export type PeriodPresetId =
  | 'today'
  | 'previous-day'
  | 'last-7'
  | 'last-30'
  | 'month-to-date'
  | 'previous-month'
  | 'custom';

export interface PeriodPreset {
  readonly id: Exclude<PeriodPresetId, 'custom'>;
  readonly label: string;
  /** A sentence that says exactly which business dates the preset covers. */
  readonly description: string;
  readonly resolve: (today: string) => ReportPeriod;
}

/**
 * Presets. "Last 7/30 days" are complete business days ending yesterday, so they never mix a
 * still-trading day into a settled comparison; "Today" and "This month" are the live periods.
 */
export const PERIOD_PRESETS: readonly PeriodPreset[] = [
  {
    id: 'today',
    label: 'Today',
    description: 'Today’s business date. Figures change while trading continues.',
    resolve: (today) => ({ fromDate: today, toDateExclusive: addDays(today, 1) }),
  },
  {
    id: 'previous-day',
    label: 'Previous business day',
    description: 'The business date before today.',
    resolve: (today) => ({ fromDate: addDays(today, -1), toDateExclusive: today }),
  },
  {
    id: 'last-7',
    label: 'Last 7 days',
    description: 'The 7 complete business days before today.',
    resolve: (today) => ({ fromDate: addDays(today, -7), toDateExclusive: today }),
  },
  {
    id: 'last-30',
    label: 'Last 30 days',
    description: 'The 30 complete business days before today.',
    resolve: (today) => ({ fromDate: addDays(today, -30), toDateExclusive: today }),
  },
  {
    id: 'month-to-date',
    label: 'This month',
    description: 'From the 1st of this month up to and including today.',
    resolve: (today) => ({ fromDate: firstOfMonth(today), toDateExclusive: addDays(today, 1) }),
  },
  {
    id: 'previous-month',
    label: 'Previous month',
    description: 'Every business date of the previous calendar month.',
    resolve: (today) => {
      const thisMonth = firstOfMonth(today);
      return { fromDate: addMonths(thisMonth, -1), toDateExclusive: thisMonth };
    },
  },
];

export const DEFAULT_PRESET: PeriodPreset['id'] = 'last-7';

export type CustomRangeError =
  | 'MISSING_FROM'
  | 'MISSING_TO'
  | 'INVALID_FROM'
  | 'INVALID_TO'
  | 'END_BEFORE_START'
  | 'FUTURE'
  | 'TOO_LONG';

export const CUSTOM_RANGE_ERROR_COPY: Record<CustomRangeError, string> = {
  MISSING_FROM: 'Enter the first business date of the period.',
  MISSING_TO: 'Enter the last business date of the period.',
  INVALID_FROM: 'The start date is not a real calendar date.',
  INVALID_TO: 'The end date is not a real calendar date.',
  END_BEFORE_START: 'The end date must be on or after the start date.',
  FUTURE: 'The period cannot include a future business date.',
  TOO_LONG: `The period cannot be longer than ${MAX_REPORT_DAYS} days.`,
};

/**
 * Validates an Owner-entered range. `to` is the last business date the Owner wants included
 * (inclusive, as people say it); the result is the half-open period the reader requires.
 */
export function validateCustomRange(
  from: string,
  to: string,
  today: string,
): { ok: true; period: ReportPeriod } | { ok: false; error: CustomRangeError } {
  if (!from) return { ok: false, error: 'MISSING_FROM' };
  if (!to) return { ok: false, error: 'MISSING_TO' };
  if (!isIsoDate(from)) return { ok: false, error: 'INVALID_FROM' };
  if (!isIsoDate(to)) return { ok: false, error: 'INVALID_TO' };
  if (to < from) return { ok: false, error: 'END_BEFORE_START' };
  if (to > today) return { ok: false, error: 'FUTURE' };
  const period = { fromDate: from, toDateExclusive: addDays(to, 1) };
  if (periodLength(period) > MAX_REPORT_DAYS) return { ok: false, error: 'TOO_LONG' };
  return { ok: true, period };
}

export type PeriodSelection =
  | { readonly kind: 'preset'; readonly preset: PeriodPreset; readonly period: ReportPeriod }
  | {
      readonly kind: 'custom';
      readonly from: string;
      readonly to: string;
      readonly result: ReturnType<typeof validateCustomRange>;
    };

/** Reads the selection from the page URL (`?period=` and, for custom, `from`/`to`). */
export function selectionFromSearch(search: URLSearchParams, today: string): PeriodSelection {
  const id = search.get('period');
  if (id === 'custom') {
    const from = search.get('from') ?? '';
    const to = search.get('to') ?? '';
    return { kind: 'custom', from, to, result: validateCustomRange(from, to, today) };
  }
  const preset =
    PERIOD_PRESETS.find((candidate) => candidate.id === id) ??
    PERIOD_PRESETS.find((candidate) => candidate.id === DEFAULT_PRESET)!;
  return { kind: 'preset', preset, period: preset.resolve(today) };
}

export function selectedPeriod(selection: PeriodSelection): ReportPeriod | null {
  if (selection.kind === 'preset') return selection.period;
  return selection.result.ok ? selection.result.period : null;
}

/**
 * The comparison period: the same number of business days immediately before the selected
 * period. It is always a valid reader period because the selected period already is.
 */
export function precedingPeriod(period: ReportPeriod): ReportPeriod {
  const days = periodLength(period);
  return { fromDate: addDays(period.fromDate, -days), toDateExclusive: period.fromDate };
}

export interface TrendBucket {
  readonly period: ReportPeriod;
  /** Short axis label. */
  readonly label: string;
  /** Full label for tables and screen readers. */
  readonly fullLabel: string;
  /** A calendar month that the selected period covers only in part. */
  readonly partialMonth: boolean;
}

const dayLabel = new Intl.DateTimeFormat('en-ZA', {
  day: 'numeric',
  month: 'short',
  timeZone: 'UTC',
});
const fullDateLabel = new Intl.DateTimeFormat('en-ZA', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const monthLabel = new Intl.DateTimeFormat('en-ZA', {
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const rangeDateLabel = new Intl.DateTimeFormat('en-ZA', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

function utcDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`);
}

export function formatBusinessDate(date: string): string {
  return rangeDateLabel.format(utcDate(date));
}

/** "1 Nov 2026" or "1 Nov 2026 – 7 Nov 2026", with the exclusive end converted back. */
export function formatPeriod(period: ReportPeriod): string {
  const last = lastDateOf(period);
  return period.fromDate === last
    ? formatBusinessDate(period.fromDate)
    : `${formatBusinessDate(period.fromDate)} – ${formatBusinessDate(last)}`;
}

export function formatDayCount(days: number): string {
  return `${days} ${days === 1 ? 'day' : 'days'}`;
}

/**
 * Bounded trend buckets, each one an independent reader period: one per business date up to
 * {@link MAX_DAILY_TREND_DAYS} days, otherwise one per calendar month (at most 13 for the
 * 366-day reader limit). A single-day period has no trend.
 */
export function trendBuckets(period: ReportPeriod): TrendBucket[] {
  const days = periodLength(period);
  if (days <= 1) return [];
  if (days <= MAX_DAILY_TREND_DAYS) {
    return Array.from({ length: days }, (_, index) => {
      const date = addDays(period.fromDate, index);
      return {
        period: { fromDate: date, toDateExclusive: addDays(date, 1) },
        label: dayLabel.format(utcDate(date)),
        fullLabel: fullDateLabel.format(utcDate(date)),
        partialMonth: false,
      };
    });
  }
  const buckets: TrendBucket[] = [];
  let monthStart = firstOfMonth(period.fromDate);
  while (monthStart < period.toDateExclusive) {
    const monthEnd = addMonths(monthStart, 1);
    const from = monthStart < period.fromDate ? period.fromDate : monthStart;
    const to = monthEnd > period.toDateExclusive ? period.toDateExclusive : monthEnd;
    const bucket = { fromDate: from, toDateExclusive: to };
    const partialMonth = from !== monthStart || to !== monthEnd;
    buckets.push({
      period: bucket,
      label: monthLabel.format(utcDate(monthStart)),
      fullLabel: partialMonth
        ? `${formatPeriod(bucket)} (part of ${monthLabel.format(utcDate(monthStart))})`
        : monthLabel.format(utcDate(monthStart)),
      partialMonth,
    });
    monthStart = monthEnd;
  }
  return buckets;
}
