import { describe, expect, it } from 'vitest';
import { isOfflineEligibleOperation } from '@avyl/sync-contracts';
import matrix from '../../../../supabase/tests/fixtures/expense-policy-matrix.json';

/**
 * TypeScript side of the policy matrix: the real isOfflineEligibleOperation guard
 * against the frozen expected outcomes. The live SQL side of the same fixture is
 * expense-policy-parity.integration.test.ts (real expense_record RPC).
 */
type Cell = Record<string, string | number>;
const expectedFor = (cell: Cell): string => {
  const rule = matrix.rules.find((candidate) =>
    Object.entries(candidate.when).every(([key, value]) => cell[key] === value),
  );
  if (!rule) throw new Error(`No rule for ${JSON.stringify(cell)}`);
  return rule.outcome;
};

describe('expense policy matrix (TypeScript guard)', () => {
  const { category, role, version, source, purchaseId, deps } = matrix.dimensions;
  const cells: Cell[] = [];
  for (const c of category)
    for (const r of role)
      for (const v of version)
        for (const s of source)
          for (const p of purchaseId)
            for (const d of deps)
              cells.push({ category: c, role: r, version: v, source: s, purchaseId: p, deps: d });

  it('covers 256 combinations including all seven canonical categories and an unknown', () => {
    expect(cells).toHaveLength(256);
    expect(new Set(cells.map((cell) => cell.category))).toEqual(
      new Set([
        'purchase_payment',
        'purchase_transport',
        'utilities',
        'repairs_maintenance',
        'supplies',
        'bank_charges',
        'other',
        'mystery',
      ]),
    );
  });

  it('allows offline queueing exactly when the frozen outcome is an accepted v2 expense', () => {
    const disagreements: string[] = [];
    for (const cell of cells) {
      const roleKey = cell.role as 'worker' | 'owner';
      const payload: Record<string, unknown> = {
        expenseId: '4f2ecaa2-90f0-4b77-9f4a-857102ae93c1',
        categoryCode: cell.category,
        description:
          matrix.descriptions[roleKey][cell.category as keyof typeof matrix.descriptions.worker],
        amountCents: '500',
        paymentSource: cell.source,
      };
      if (cell.purchaseId === 'present')
        payload.purchaseId = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c2';
      const eligible = isOfflineEligibleOperation({
        operationType: 'expense.record',
        payloadVersion: Number(cell.version),
        payload,
        dependencyIds: cell.deps === 'non_empty' ? ['4f2ecaa2-90f0-4b77-9f4a-857102ae93c3'] : [],
        role: roleKey,
      });
      const expected = cell.version === 2 && expectedFor(cell) === 'accepted/expense_recorded';
      if (eligible !== expected) disagreements.push(JSON.stringify(cell));
    }
    expect(disagreements).toEqual([]);
  });
});
