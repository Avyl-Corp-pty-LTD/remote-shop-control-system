import {
  ownerFinancialPositionExample,
  ownerFinancialPositionV1Schema,
  type OwnerFinancialPositionV1,
} from '@avyl/sync-contracts';

type Sections = {
  [K in keyof OwnerFinancialPositionV1]?: OwnerFinancialPositionV1[K] extends object
    ? OwnerFinancialPositionV1[K] extends unknown[]
      ? OwnerFinancialPositionV1[K]
      : Partial<OwnerFinancialPositionV1[K]>
    : OwnerFinancialPositionV1[K];
};

/**
 * A contract-valid `owner_financial_position_v1` response based on the accepted Sprint 4C
 * example. Overrides merge per section and the result is parsed by the accepted 4C schema
 * (including its classification/null-amount refinements), so fixtures cannot drift.
 */
export function financialPosition(overrides: Sections = {}): OwnerFinancialPositionV1 {
  const merged = { ...ownerFinancialPositionExample } as Record<string, unknown>;
  for (const [key, value] of Object.entries(overrides)) {
    const current = (ownerFinancialPositionExample as Record<string, unknown>)[key];
    merged[key] =
      value && typeof value === 'object' && !Array.isArray(value) && current
        ? { ...(current as object), ...value }
        : value;
  }
  return ownerFinancialPositionV1Schema.parse(merged);
}
