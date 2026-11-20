import type { OwnerCoveredGrossProfit } from '@avyl/sync-contracts';

/**
 * View model for "Gross profit on fully costed sales" (decision D6).
 *
 * This is a measure of the sales whose cost is fully recorded. It is never the shop's gross profit and is never
 * shown as such: the scope is stated beside every figure, the excluded revenue is disclosed, and when the
 * measure is withheld or empty no number is shown. The screen performs no financial calculation: every figure is
 * a field of the validated report; this module only chooses wording and formats basis points as a percentage.
 */
export const COVERED_PANEL_TITLE = 'Gross profit on fully costed sales';

export const COVERED_REASON_LABEL: Record<
  OwnerCoveredGrossProfit['excludedReasons'][number]['reason'],
  string
> = {
  REQUIRED_MOVEMENT_MISSING: 'A stock movement for the sale is missing',
  MOVEMENT_COST_ENTRY_MISSING: 'No cost was recorded for a stock movement',
  PRE_ACTIVATION_EVENT: 'Sold before costing started',
  UNKNOWN_COST: 'The cost of the stock was never recorded',
  PARTIAL_COST: 'The cost is known for only part of the stock sold',
  REFUND_ORIGINAL_COST_UNKNOWN: 'A refund of a sale whose cost was never recorded',
  REFUND_RESTORATION_COST_UNKNOWN: 'Returned stock has no recorded cost',
};

export type CoveredPanelKind =
  | 'figures'
  | 'no_covered_sales'
  | 'not_activated'
  | 'no_sessions'
  | 'withheld';

export interface CoveredPanelView {
  readonly kind: CoveredPanelKind;
  readonly title: string;
  /** One sentence naming exactly what the figures cover. Always shown. */
  readonly scope: string;
  readonly message: string | null;
  readonly includedSales: number | null;
  readonly excludedSales: number | null;
  readonly revenueCents: string | null;
  readonly cogsCents: string | null;
  readonly grossProfitCents: string | null;
  readonly marginPercent: string | null;
  readonly excludedRevenueCents: string | null;
  /** "35.56%" of net physical sales value that is covered, or null when it is not meaningful. */
  readonly coveragePercent: string | null;
  readonly reasons: readonly { readonly label: string; readonly saleCount: number }[];
  /** Shown when the figures may still change because the period's sales data is incomplete. */
  readonly inProgressNote: string | null;
}

/** Basis points (0 to 10000, as digits) to "12.34%". Formatting only. */
export function basisPointsToPercent(value: string | null): string | null {
  if (value === null || !/^\d{1,5}$/u.test(value)) return null;
  const padded = value.padStart(3, '0');
  return `${padded.slice(0, -2).replace(/^0+(?=\d)/u, '')}.${padded.slice(-2)}%`;
}

const SCOPE =
  'Only sales whose stock cost is fully recorded are counted. A sale with any unrecorded cost is left out completely. This is not your shop’s total gross profit.';

export function coveredPanelView(covered: OwnerCoveredGrossProfit): CoveredPanelView {
  const base = {
    title: COVERED_PANEL_TITLE,
    scope: SCOPE,
    includedSales: covered.includedSaleCount,
    excludedSales: covered.excludedSaleCount,
    revenueCents: covered.coveredRevenueCents,
    cogsCents: covered.coveredCogsCents,
    grossProfitCents: covered.coveredGrossProfitCents,
    marginPercent:
      covered.coveredMarginPercent === null ? null : `${covered.coveredMarginPercent}%`,
    excludedRevenueCents: covered.excludedPhysicalRevenueCents,
    coveragePercent: basisPointsToPercent(covered.coverageBasisPoints),
    reasons: covered.excludedReasons.map((item) => ({
      label: COVERED_REASON_LABEL[item.reason],
      saleCount: item.saleCount,
    })),
    inProgressNote:
      covered.salesDataStatus !== undefined &&
      covered.salesDataStatus !== null &&
      covered.salesDataStatus !== 'AVAILABLE'
        ? 'Sales for this period are still in progress, so these figures may change.'
        : null,
  };
  const none = {
    ...base,
    includedSales: null,
    excludedSales: null,
    revenueCents: null,
    cogsCents: null,
    grossProfitCents: null,
    marginPercent: null,
    excludedRevenueCents: null,
    coveragePercent: null,
    reasons: [],
  };
  switch (covered.availability) {
    case 'AVAILABLE':
      return { ...base, kind: 'figures', message: null };
    case 'NO_COVERED_SALES':
      return {
        ...base,
        kind: 'no_covered_sales',
        message:
          'None of this period’s sales have a fully recorded cost yet, so there is no gross profit to show here.',
        grossProfitCents: null,
        marginPercent: null,
      };
    case 'NOT_ACTIVATED':
      return {
        ...none,
        kind: 'not_activated',
        message: 'Costing is not active, so no sale has a recorded cost.',
      };
    case 'NO_SESSIONS_IN_PERIOD':
      return { ...none, kind: 'no_sessions', message: 'There was no trading in this period.' };
    case 'INTEGRITY_ERROR':
      return {
        ...none,
        kind: 'withheld',
        message:
          'This figure is withheld because the period’s cost records did not reconcile. Nothing is shown rather than a figure that might be wrong.',
      };
  }
}
