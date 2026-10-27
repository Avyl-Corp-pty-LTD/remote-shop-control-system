const MAX_CREDIT_CENTS = (1n << 63n) - 1n;

/** Parses a South African rand amount into PostgreSQL bigint cents without floats. */
export function repaymentAmountToCents(raw: string): string {
  const value = raw.trim();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/u.exec(value);
  if (!match) throw new RangeError('Enter an amount with no more than two decimal places.');

  const whole = BigInt(match[1]!);
  const fraction = BigInt((match[2] ?? '').padEnd(2, '0') || '0');
  const cents = whole * 100n + fraction;
  if (cents <= 0n || cents > MAX_CREDIT_CENTS)
    throw new RangeError('Enter a repayment greater than zero and within the supported range.');
  return cents.toString();
}

export function repaymentAmountProblem(raw: string): string | null {
  try {
    repaymentAmountToCents(raw);
    return null;
  } catch {
    return 'Enter a repayment greater than R0.00 with up to two decimal places.';
  }
}

export function repaymentResultMessage(code: string): string {
  switch (code) {
    case 'repayment_exceeds_outstanding':
      return 'The amount is more than the remaining debt. Keep the cash aside and ask the Owner to check the balance.';
    case 'customer_unavailable':
      return 'This customer is no longer available in this shop. Keep the cash aside and ask the Owner for help.';
    case 'session_not_active':
      return 'The shop session is no longer active. This repayment was not recorded. Keep the cash aside and ask the Owner for help.';
    case 'not_authorized':
      return 'Your shop access could not be confirmed. This repayment was not recorded. Keep the cash aside and ask the Owner for help.';
    case 'invalid_amount':
    case 'amount_out_of_range':
      return 'The amount was rejected. Keep the cash aside and ask the Owner to check it before continuing.';
    default:
      return 'The repayment was rejected. Keep the cash aside and ask the Owner to check it before continuing.';
  }
}
