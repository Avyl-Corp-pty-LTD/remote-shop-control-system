/** Rand text ("12.50", "12") to whole cents as a digit string, or null when it is not an amount. */
export function randsToCents(text: string): string | null {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/u.exec(text.trim());
  if (!match) return null;
  const cents = `${match[1]}${(match[2] ?? '').padEnd(2, '0')}`.replace(/^0+(?=\d)/u, '');
  return cents;
}
