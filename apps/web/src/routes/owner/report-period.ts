/*
 * Shop Reports period rules, mirrored from `private.owner_report_period_v1` so the page can say
 * which business dates a report covers and give the expense register the same bounds without
 * waiting for (or depending on) another reader. Inputs and outputs are business dates
 * (`YYYY-MM-DD` in the shop timezone), so this is calendar arithmetic only: no browser timezone is
 * involved. Ranges are half-open: `from` is included, `toExclusive` is not.
 *
 *   DAY   [anchor, anchor + 1 day)
 *   WEEK  [Monday of the anchor's ISO week, + 7 days)   (Postgres date_trunc('week'))
 *   MONTH [1st of the anchor's month, 1st of the next month)
 *
 * `report-period.test.ts` pins the rules; the equivalence with the SQL function was checked
 * against a migrated database for every day of 2024–2027.
 */

export const REPORT_PERIOD_KINDS = ['DAY', 'WEEK', 'MONTH'] as const;
export type ReportPeriodKind = (typeof REPORT_PERIOD_KINDS)[number];

const businessDatePattern = /^\d{4}-\d{2}-\d{2}$/u;

export function isBusinessDate(value: string | null | undefined): value is string {
  if (!value || !businessDatePattern.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function parseReportPeriodKind(value: string | null | undefined): ReportPeriodKind {
  return value === 'WEEK' || value === 'MONTH' ? value : 'DAY';
}

function toDate(value: string) {
  return new Date(`${value}T00:00:00Z`);
}
function toBusinessDate(value: Date) {
  return value.toISOString().slice(0, 10);
}
function addDays(value: string, days: number) {
  const date = toDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return toBusinessDate(date);
}

export function reportPeriodBounds(
  kind: ReportPeriodKind,
  anchorDate: string,
): { from: string; toExclusive: string } {
  if (kind === 'DAY') return { from: anchorDate, toExclusive: addDays(anchorDate, 1) };
  const anchor = toDate(anchorDate);
  if (kind === 'WEEK') {
    // getUTCDay: Sunday 0 … Saturday 6. ISO weeks start on Monday.
    const from = addDays(anchorDate, -((anchor.getUTCDay() + 6) % 7));
    return { from, toExclusive: addDays(from, 7) };
  }
  const year = anchor.getUTCFullYear();
  const month = anchor.getUTCMonth();
  return {
    from: toBusinessDate(new Date(Date.UTC(year, month, 1))),
    toExclusive: toBusinessDate(new Date(Date.UTC(year, month + 1, 1))),
  };
}

const dayFormat = new Intl.DateTimeFormat('en-ZA', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const monthFormat = new Intl.DateTimeFormat('en-ZA', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

export function formatBusinessDate(value: string) {
  return dayFormat.format(toDate(value));
}

/** What the Owner reads above the reports, e.g. "Mon, 9 Nov 2026 – Sun, 15 Nov 2026". */
export function describeReportPeriod(kind: ReportPeriodKind, anchorDate: string) {
  const { from, toExclusive } = reportPeriodBounds(kind, anchorDate);
  if (kind === 'DAY') return formatBusinessDate(from);
  if (kind === 'MONTH') return monthFormat.format(toDate(from));
  return `${formatBusinessDate(from)} – ${formatBusinessDate(addDays(toExclusive, -1))}`;
}

/** The last business date a half-open range includes. */
export function lastIncludedDate(toExclusive: string) {
  return addDays(toExclusive, -1);
}

export function businessDateToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Johannesburg',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: 'year' | 'month' | 'day') =>
    parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}
