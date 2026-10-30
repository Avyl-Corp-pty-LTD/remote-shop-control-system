import { formatOwnerMoney } from './owner-formatters';

export function Money({ cents }: { cents: string | null | undefined }) {
  const value = formatOwnerMoney(cents);
  return (
    <span aria-label={value ? `${value}, South African rand` : 'Amount unknown'}>
      {value ?? 'Amount unknown'}
    </span>
  );
}
