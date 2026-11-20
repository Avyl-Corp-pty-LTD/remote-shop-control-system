/**
 * View model for the Owner Financial Performance screen.
 *
 * Every figure comes from one field of the validated `owner_financial_performance_v2` response
 * and is displayed only when its own Sprint 4B availability allows it. The screen performs no
 * financial calculation of its own; the only arithmetic is the display-only period comparison,
 * which uses exact BigInt cents.
 */
import type { OwnerFinancialPerformanceV2 } from '@avyl/sync-contracts';
import { formatOwnerMoney } from './owner-formatters';

export type Report = OwnerFinancialPerformanceV2;
export type Availability = Report['completeness']['physicalSales'];

/** The three states the Owner sees (spec §10), derived from the Sprint 4B availability. */
export type FigureState = 'CONFIRMED' | 'INCOMPLETE' | 'UNAVAILABLE';

export interface Figure {
  readonly state: FigureState;
  /** The Sprint 4B availability this state was derived from. */
  readonly availability: Availability;
  /**
   * Cents to display, or null. Non-null only for AVAILABLE values and for PARTIAL values the
   * reader still returns (shown as a partial figure). UNKNOWN, UNAVAILABLE and INTEGRITY_ERROR
   * never display a number, even where the reader returns one (credit repayments return "0"
   * with UNAVAILABLE when there are no sessions).
   */
  readonly cents: string | null;
  /** True when `cents` is a partial figure rather than a confirmed one. */
  readonly partial: boolean;
}

const CENTS = /^-?(0|[1-9]\d*)$/u;

export function figure(cents: string | null, availability: Availability): Figure {
  const valid = cents !== null && CENTS.test(cents);
  if (availability === 'AVAILABLE')
    return valid
      ? { state: 'CONFIRMED', availability, cents, partial: false }
      : { state: 'UNAVAILABLE', availability, cents: null, partial: false };
  if (availability === 'PARTIAL')
    return { state: 'INCOMPLETE', availability, cents: valid ? cents : null, partial: valid };
  return { state: 'UNAVAILABLE', availability, cents: null, partial: false };
}

export const FIGURE_STATE_LABEL: Record<FigureState, string> = {
  CONFIRMED: 'Confirmed',
  INCOMPLETE: 'Incomplete',
  UNAVAILABLE: 'Unavailable',
};

/** Owner wording for each Sprint 4B availability value, shown beside the friendly state. */
export const AVAILABILITY_LABEL: Record<Availability, string> = {
  AVAILABLE: 'Available',
  PARTIAL: 'Partial',
  UNKNOWN: 'Unknown',
  UNAVAILABLE: 'Unavailable',
  INTEGRITY_ERROR: 'Needs review',
};

/** What the Owner sees instead of a number. Unknown is never shown as R0.00. */
export function figureText(value: Figure): string {
  if (value.cents !== null) return formatOwnerMoney(value.cents) ?? 'Amount unavailable';
  if (value.availability === 'INTEGRITY_ERROR') return 'Withheld for review';
  if (value.state === 'INCOMPLETE') return 'Incomplete';
  if (value.availability === 'UNKNOWN') return 'Unknown';
  return 'Unavailable';
}

export type HeadlineMetricId =
  | 'physicalNetSales'
  | 'physicalCogs'
  | 'physicalGrossProfit'
  | 'operatingExpenses'
  | 'digitalTransactionValue';

export type TrendMetricId = Exclude<HeadlineMetricId, 'physicalCogs'>;

export interface HeadlineMetric {
  readonly id: HeadlineMetricId;
  readonly label: string;
  /** The exact Sprint 4B meaning, shown under the figure. */
  readonly definition: string;
  readonly value: Figure;
  /** Why the figure is incomplete or unavailable; null when confirmed. */
  readonly explanation: string | null;
}

export const HEADLINE_METRIC_LABEL: Record<HeadlineMetricId, string> = {
  physicalNetSales: 'Physical net sales',
  physicalCogs: 'Physical cost of goods sold',
  physicalGrossProfit: 'Physical gross profit',
  operatingExpenses: 'Operating expenses',
  digitalTransactionValue: 'Digital transaction value',
};

const HEADLINE_DEFINITION: Record<HeadlineMetricId, string> = {
  physicalNetSales:
    'Recognised physical product sales: original sales plus signed corrections, less completed refunds.',
  physicalCogs: 'Recorded inventory cost of the physical products sold.',
  physicalGrossProfit: 'Physical net sales less physical cost of goods sold. Excludes digital.',
  operatingExpenses: 'Operating expenses with their corrections. Not deducted from gross profit.',
  digitalTransactionValue: 'Digital service transactions. Not physical revenue; costs unresolved.',
};

export function metricFigure(report: Report, id: HeadlineMetricId): Figure {
  switch (id) {
    case 'physicalNetSales':
      return figure(
        report.revenue.physicalNetRecognizedSalesCents,
        report.completeness.physicalSales,
      );
    case 'physicalCogs':
      return figure(report.physicalCogs.amountCents, report.physicalCogs.availability);
    case 'physicalGrossProfit':
      return figure(
        report.physicalCogs.grossProfitCents,
        report.physicalCogs.grossProfitAvailability,
      );
    case 'operatingExpenses':
      return figure(report.operatingExpenses.totalCents, report.operatingExpenses.availability);
    case 'digitalTransactionValue':
      return figure(report.revenue.digitalTransactionValueCents, report.completeness.digitalSales);
  }
}

function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

function salesExplanation(availability: Availability): string | null {
  if (availability === 'PARTIAL')
    return 'Some sales in this period are still being processed or have unresolved records. The amount shown is what is confirmed so far.';
  if (availability === 'INTEGRITY_ERROR')
    return 'Sale totals do not reconcile with their sale lines, so sales are withheld until the records are reviewed.';
  if (availability === 'AVAILABLE') return null;
  return 'Sales could not be established for this period.';
}

function cogsExplanation(report: Report): string | null {
  const cogs = report.physicalCogs;
  if (cogs.availability === 'AVAILABLE') return null;
  // A source reconciliation failure can surface as UNKNOWN availability (the daily source then
  // returns no COGS), so the reconciliation state is checked before the availability label.
  if (
    cogs.availability === 'INTEGRITY_ERROR' ||
    cogs.reconciliation === 'MISMATCH' ||
    report.reconciliation.profitability === 'MISMATCH'
  )
    return 'Inventory cost records failed reconciliation, so cost of goods sold is withheld until they are reviewed.';
  if (cogs.availability === 'UNKNOWN')
    return cogs.costActivatedAt === null
      ? 'Inventory costing was not active for this period, so the cost of goods sold cannot be established.'
      : 'The cost of goods sold cannot be established for this period.';
  if (cogs.missingCostEventCount > 0)
    return `Cost is missing for ${cogs.missingCostEventCount} of ${plural(cogs.requiredCostEventCount, 'stock movement')}, so cost of goods sold is withheld rather than estimated.`;
  return 'Inventory cost coverage is incomplete for part of this period, so cost of goods sold is withheld rather than estimated.';
}

function grossProfitExplanation(report: Report): string | null {
  const availability = report.physicalCogs.grossProfitAvailability;
  if (availability === 'AVAILABLE') return null;
  if (report.completeness.physicalSales === 'INTEGRITY_ERROR')
    return 'Gross profit is withheld because sale totals failed reconciliation.';
  if (report.physicalCogs.availability !== 'AVAILABLE')
    return 'Gross profit needs a complete cost of goods sold, which is not available for this period.';
  if (report.completeness.physicalSales === 'PARTIAL')
    return 'Gross profit needs complete physical sales, and some sales are still unresolved.';
  return 'Gross profit cannot be established for this period.';
}

function expensesExplanation(report: Report): string | null {
  const expenses = report.operatingExpenses;
  if (expenses.availability === 'AVAILABLE') return null;
  if (expenses.availability === 'INTEGRITY_ERROR')
    return 'Expense correction records need review, so expense totals are withheld.';
  if (expenses.sessionDateMismatchCount > 0)
    return `${plural(expenses.sessionDateMismatchCount, 'expense')} recorded in a session ${expenses.sessionDateMismatchCount === 1 ? 'has' : 'have'} a different business date from the session. ${expenses.sessionDateMismatchCount === 1 ? 'It is' : 'They are'} included by the session date and flagged for review.`;
  return 'Operating expenses are incomplete for this period.';
}

export function headlineMetrics(report: Report): HeadlineMetric[] {
  const explanation: Record<HeadlineMetricId, string | null> = {
    physicalNetSales: salesExplanation(report.completeness.physicalSales),
    physicalCogs: cogsExplanation(report),
    physicalGrossProfit: grossProfitExplanation(report),
    operatingExpenses: expensesExplanation(report),
    digitalTransactionValue: salesExplanation(report.completeness.digitalSales),
  };
  return (Object.keys(HEADLINE_METRIC_LABEL) as HeadlineMetricId[]).map((id) => ({
    id,
    label: HEADLINE_METRIC_LABEL[id],
    definition: HEADLINE_DEFINITION[id],
    value: metricFigure(report, id),
    explanation: explanation[id],
  }));
}

export function inventoryLossExplanation(report: Report): string | null {
  const availability = report.inventoryLosses.availability;
  if (availability === 'AVAILABLE') return null;
  if (availability === 'UNKNOWN')
    return 'Inventory costing was not active for this period, so losses cannot be valued.';
  return 'Loss cost coverage is partial for part of this period, so loss values are withheld.';
}

export function tenderExplanation(report: Report): string | null {
  const availability = report.collections.tenderQuality;
  if (availability === 'AVAILABLE') return null;
  if (availability === 'INTEGRITY_ERROR')
    return 'Sale tender reconciliation needs review, so the payment split is withheld.';
  return 'Some sales have unallocated or still-processing payment records, so the payment split is incomplete.';
}

export function creditRepaymentExplanation(report: Report): string | null {
  const availability = report.collections.creditRepaymentAvailability;
  if (availability === 'AVAILABLE') return null;
  if (availability === 'INTEGRITY_ERROR')
    return 'Customer credit balances failed reconciliation, so repayment collections are withheld until reviewed.';
  if (availability === 'PARTIAL') return 'Credit records are incomplete for part of this period.';
  if (report.period.sessionCount === 0)
    return 'There were no trading sessions in this period, so credit repayment collections cannot be confirmed.';
  return 'Credit repayment collections could not be confirmed for this period.';
}

/** One row of the completeness table, in the reader's own component order. */
export interface CompletenessRow {
  readonly component: string;
  readonly availability: Availability;
}

export function completenessRows(report: Report): CompletenessRow[] {
  const c = report.completeness;
  return [
    { component: 'Physical sales', availability: c.physicalSales },
    { component: 'Physical cost of goods sold', availability: c.physicalCogs },
    {
      component: 'Physical gross profit',
      availability: report.physicalCogs.grossProfitAvailability,
    },
    { component: 'Operating expenses', availability: c.operatingExpenses },
    { component: 'Inventory losses', availability: c.inventoryLosses },
    { component: 'Digital transactions', availability: c.digitalSales },
    { component: 'Payment split', availability: c.collections },
    { component: 'Credit repayments', availability: c.creditRepayments },
  ];
}

export type OverallStatus = Report['completeness']['status'];

export const OVERALL_STATUS_COPY: Record<OverallStatus, { title: string; body: string }> = {
  OK: {
    title: 'Complete',
    body: 'Every figure in this period is supported by complete records.',
  },
  PARTIAL: {
    title: 'Partly complete',
    body: 'Some figures are incomplete or unavailable. Each one is marked and explained below.',
  },
  INCOMPLETE: {
    title: 'Trading still open',
    body: 'A trading session in this period is still open, so figures will change.',
  },
  NEEDS_ATTENTION: {
    title: 'Needs review',
    body: 'Some source records failed reconciliation. Affected figures are withheld until they are reviewed.',
  },
  UNAVAILABLE: {
    title: 'Unavailable',
    body: 'The figures for this period could not be established.',
  },
};

/** Sessions exist and every confirmed headline figure is exactly zero. */
export function isConfirmedZeroActivity(report: Report): boolean {
  if (report.period.sessionCount === 0) return false;
  const ids: HeadlineMetricId[] = [
    'physicalNetSales',
    'operatingExpenses',
    'digitalTransactionValue',
  ];
  return ids.every((id) => {
    const value = metricFigure(report, id);
    return value.state === 'CONFIRMED' && value.cents !== null && BigInt(value.cents) === 0n;
  });
}

export type ChangeKind = 'INCREASED' | 'DECREASED' | 'UNCHANGED' | 'NOT_COMPARABLE' | 'UNAVAILABLE';

export interface Change {
  readonly kind: ChangeKind;
  /** Absolute difference in cents (always non-negative), when comparable. */
  readonly magnitudeCents: string | null;
  /** Signed percentage with one decimal, only for a positive confirmed baseline. */
  readonly percent: string | null;
  /** Why the change or its percentage is not shown. */
  readonly note: string | null;
}

function absolute(value: bigint): bigint {
  return value < 0n ? -value : value;
}

/** Signed percentage to one decimal place, rounded half away from zero, in exact integers. */
export function exactPercentChange(currentCents: string, priorCents: string): string | null {
  const current = BigInt(currentCents);
  const prior = BigInt(priorCents);
  if (prior <= 0n) return null;
  const delta = current - prior;
  const tenths = (absolute(delta) * 1000n * 2n + prior) / (2n * prior);
  const sign = delta > 0n ? '+' : delta < 0n ? '−' : '';
  return `${sign}${tenths / 10n}.${tenths % 10n}%`;
}

export interface ComparisonContext {
  /** The period has an open trading session (Sprint 4B `period.status = INCOMPLETE`). */
  readonly currentOpen: boolean;
  readonly priorOpen: boolean;
}

/**
 * Display-only comparison of one metric between the selected and preceding periods. Only two
 * confirmed figures from settled-or-closed periods are compared; percentages need a positive
 * previous value.
 */
export function compareFigures(
  current: Figure | null,
  prior: Figure | null,
  context: ComparisonContext,
): Change {
  const none = { magnitudeCents: null, percent: null };
  if (!current || !prior)
    return { kind: 'UNAVAILABLE', ...none, note: 'The comparison period is not available.' };
  if (current.state === 'UNAVAILABLE' || prior.state === 'UNAVAILABLE')
    return {
      kind: 'UNAVAILABLE',
      ...none,
      note:
        current.state === 'UNAVAILABLE'
          ? 'This period’s figure is unavailable.'
          : 'The previous period’s figure is unavailable.',
    };
  if (current.state === 'INCOMPLETE' || prior.state === 'INCOMPLETE')
    return {
      kind: 'NOT_COMPARABLE',
      ...none,
      note:
        current.state === 'INCOMPLETE'
          ? 'Not comparable: this period’s figure is incomplete.'
          : 'Not comparable: the previous period’s figure is incomplete.',
    };
  if (context.currentOpen || context.priorOpen)
    return {
      kind: 'NOT_COMPARABLE',
      ...none,
      note: 'Not comparable: a trading session is still open.',
    };
  const delta = BigInt(current.cents!) - BigInt(prior.cents!);
  const kind: ChangeKind = delta > 0n ? 'INCREASED' : delta < 0n ? 'DECREASED' : 'UNCHANGED';
  const percent = exactPercentChange(current.cents!, prior.cents!);
  return {
    kind,
    magnitudeCents: absolute(delta).toString(),
    percent: kind === 'UNCHANGED' ? null : percent,
    note:
      kind !== 'UNCHANGED' && percent === null
        ? BigInt(prior.cents!) === 0n
          ? 'No percentage: the previous period was zero.'
          : 'No percentage: the previous period was negative.'
        : null,
  };
}

/** One sentence for a change, for cards and screen readers. Never says good or bad. */
export function changeText(change: Change): string {
  const amount = change.magnitudeCents === null ? null : formatOwnerMoney(change.magnitudeCents);
  switch (change.kind) {
    case 'INCREASED':
      return `Increased by ${amount}${change.percent ? ` (${change.percent})` : ''}`;
    case 'DECREASED':
      return `Decreased by ${amount}${change.percent ? ` (${change.percent})` : ''}`;
    case 'UNCHANGED':
      return 'Unchanged';
    case 'NOT_COMPARABLE':
      return 'Not comparable';
    case 'UNAVAILABLE':
      return 'Comparison unavailable';
  }
}
