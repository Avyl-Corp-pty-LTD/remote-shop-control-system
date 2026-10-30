export function formatOwnerMoney(cents: string | null | undefined): string | null {
  if (cents == null || !/^-?(0|[1-9]\d*)$/.test(cents)) return null;
  const value = BigInt(cents);
  const sign = value < 0n ? '-' : '';
  const absolute = value < 0n ? -value : value;
  const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(
    absolute / 100n,
  );
  return `${sign}R${whole}.${String(absolute % 100n).padStart(2, '0')}`;
}

export function formatOwnerAverage(
  numerator: string | null,
  denominator: number | null,
): string | null {
  if (
    numerator === null ||
    denominator === null ||
    !Number.isInteger(denominator) ||
    denominator < 0
  )
    return null;
  if (denominator === 0) return 'No sales';
  if (!/^-?(0|[1-9]\d*)$/.test(numerator)) return null;
  const n = BigInt(numerator);
  const d = BigInt(denominator);
  const magnitude = n < 0n ? -n : n;
  const rounded = ((magnitude * 2n + d) / (2n * d)) * (n < 0n ? -1n : 1n);
  return formatOwnerMoney(rounded.toString());
}

export function formatOwnerTime(value: string | null | undefined): string {
  if (!value) return 'Time not recorded';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Time not recorded';
  return new Intl.DateTimeFormat('en-ZA', {
    timeZone: 'Africa/Johannesburg',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

export function formatOwnerQuantity(
  thousandths: string | null | undefined,
  unit: string,
): string | null {
  if (thousandths == null || !/^-?(0|[1-9]\d*)$/.test(thousandths)) return null;
  const value = BigInt(thousandths);
  const sign = value < 0n ? '-' : '';
  const absolute = value < 0n ? -value : value;
  const fraction = String(absolute % 1000n)
    .padStart(3, '0')
    .replace(/0+$/, '');
  return `${sign}${absolute / 1000n}${fraction ? `.${fraction}` : ''} ${unit}`;
}

export function formatOwnerInventoryQuantity(
  quantity: string | null | undefined,
  unitMaxDecimals: number,
  unit: string,
): string | null {
  if (
    quantity == null ||
    !Number.isInteger(unitMaxDecimals) ||
    unitMaxDecimals < 0 ||
    unitMaxDecimals > 3
  )
    return null;
  const match = quantity.match(/^(-?)(0|[1-9]\d*)(?:\.(\d{1,3}))?$/u);
  if (!match) return null;
  const [, sign, whole, rawFraction] = match;
  if ((rawFraction?.length ?? 0) > unitMaxDecimals) return null;
  const fraction = rawFraction?.replace(/0+$/u, '') ?? '';
  return `${sign}${whole}${fraction ? `.${fraction}` : ''} ${unit}`;
}
