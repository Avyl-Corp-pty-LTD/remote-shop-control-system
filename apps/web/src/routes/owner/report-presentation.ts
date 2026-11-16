import type { OwnerProfitabilityReportV1 } from '@avyl/sync-contracts';

/** Presentation helpers for Shop Reports. They format reader values; they never recalculate them. */

export function formatProfitabilityMargin(report: OwnerProfitabilityReportV1) {
  if (report.grossProfit?.availability === 'MARGIN_UNDEFINED_ZERO_SALES')
    return 'Undefined: physical net sales are zero';
  if (report.grossProfit?.availability === 'MARGIN_UNDEFINED_NEGATIVE_SALES')
    return 'Undefined: physical net sales are negative';
  return report.grossProfit?.physicalGrossMarginPercent == null
    ? 'Unavailable'
    : `${report.grossProfit.physicalGrossMarginPercent}%`;
}

/**
 * Report quantities are decimal strings from numeric(14,3) columns (for example "30.000"), not
 * integer thousandths. Trailing zeros are dropped and the product's own unit is kept. `signed`
 * marks a movement, so an increase reads "+3 each".
 */
export function formatReportQuantity(
  value: string | null | undefined,
  unit: string,
  signed = false,
) {
  if (value == null || !/^-?\d+(?:\.\d+)?$/u.test(value)) return 'Unavailable';
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = value.replace('-', '').split('.');
  const trimmed = fraction.replace(/0+$/u, '');
  const magnitude = `${BigInt(whole!).toString()}${trimmed ? `.${trimmed}` : ''}`;
  const zero = magnitude === '0';
  const sign = negative && !zero ? '−' : signed && !zero ? '+' : '';
  return `${sign}${magnitude} ${unit}`;
}
