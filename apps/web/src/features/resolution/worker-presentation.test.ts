import { describe, expect, it } from 'vitest';
import type { DeviceSettlement, DomainSettlement } from '@avyl/sync';
import {
  deriveWorkerHeadline,
  localRecoveryReasonLine,
  operationTypeLabel,
  workerDomainLines,
  workerHeadlineCopy,
  workerModifiers,
  type WorkerHeadlineInput,
  type WorkerHeadlineKey,
} from './worker-presentation';

const P = '50000000-0000-4000-8000-00000000000a';

function settlement(
  cash: DeviceSettlement['cash'],
  inventory: DeviceSettlement['inventory'],
): DeviceSettlement {
  const products = inventory.effect === 'present' ? inventory.products : [];
  return {
    operationId: '50000000-0000-4000-8000-000000000001',
    sessionId: '50000000-0000-4000-8000-000000000002',
    resolutionPolicy: 'accepted',
    deliveryLocalRecovery: false,
    cashUnresolvedPhysical: false,
    inventoryUnresolvedPhysical: false,
    cash,
    inventory,
    referenceMissing: false,
    unverifiedProductIds: [],
    referencePendingIds: [],
    referenceCandidates: [],
    countedByDevice:
      (cash.effect === 'present' && cash.state === 'outstanding') ||
      products.some((p) => p.state === 'outstanding' || p.state === 'reference_pending'),
    anyClearedByResolution:
      (cash.effect === 'present' && cash.state === 'cleared_by_verified_resolution') ||
      products.some((p) => p.state === 'cleared_by_verified_resolution'),
  };
}

const CASH_STATES = [
  'settled_by_movement',
  'cleared_by_verified_resolution',
  'outstanding',
] as const;
const STOCK_STATES: readonly DomainSettlement[] = [...CASH_STATES, 'reference_pending'];

const cashVariants: DeviceSettlement['cash'][] = [
  { effect: 'none' },
  ...CASH_STATES.map((state) => ({ effect: 'present' as const, deltaCents: '500', state })),
];
const inventoryVariants: DeviceSettlement['inventory'][] = [
  { effect: 'none' },
  { effect: 'underivable' },
  ...STOCK_STATES.map((state) => ({
    effect: 'present' as const,
    products: [{ productId: P, state, deltaThousandths: '-1000' }],
  })),
];
const settlements: (DeviceSettlement | null)[] = [
  null,
  ...cashVariants.flatMap((cash) =>
    inventoryVariants.map((inventory) => settlement(cash, inventory)),
  ),
];

/** Hand-written: true iff some domain is present and every present domain is settled by movement. */
function allPresentSettledByMovement(value: DeviceSettlement): boolean {
  const states: string[] = [];
  if (value.cash.effect === 'present') states.push(value.cash.state);
  if (value.inventory.effect === 'underivable') states.push('underivable');
  if (value.inventory.effect === 'present')
    states.push(...value.inventory.products.map((p) => p.state));
  return states.length > 0 && states.every((state) => state === 'settled_by_movement');
}

const LEGAL: readonly Pick<
  WorkerHeadlineInput,
  'deliveryState' | 'businessOutcome' | 'attemptCount'
>[] = [
  { deliveryState: 'QUEUED', businessOutcome: 'NONE', attemptCount: 0 },
  { deliveryState: 'QUEUED', businessOutcome: 'NONE', attemptCount: 2 },
  { deliveryState: 'LEASED', businessOutcome: 'NONE', attemptCount: 1 },
  { deliveryState: 'AWAITING_DEPENDENCIES', businessOutcome: 'NONE', attemptCount: 0 },
  { deliveryState: 'DELIVERED', businessOutcome: 'ACCEPTED', attemptCount: 1 },
  { deliveryState: 'DELIVERED', businessOutcome: 'REJECTED', attemptCount: 1 },
  { deliveryState: 'DELIVERED', businessOutcome: 'NEEDS_ATTENTION', attemptCount: 1 },
  { deliveryState: 'LOCAL_RECOVERY', businessOutcome: 'NONE', attemptCount: 1 },
];

/** design §8.3.3 rules 1–9, written out independently of the implementation. */
function expectedHeadline(input: WorkerHeadlineInput): WorkerHeadlineKey {
  const rules: [boolean, WorkerHeadlineKey][] = [
    [input.integrityAlarm, 'integrity_alarm'],
    [
      input.deliveryState === 'LOCAL_RECOVERY' && !input.envelopeReadable,
      'claim_envelope_unreadable',
    ],
    [
      input.deliveryState === 'LOCAL_RECOVERY' && input.openClaimAttempt === 'SUBMITTED',
      'claim_unconfirmed',
    ],
    [input.deliveryState === 'LOCAL_RECOVERY' && input.claimRegistered, 'claim_submitted'],
    [input.deliveryState === 'LOCAL_RECOVERY', 'local_recovery'],
    [
      input.deliveryState === 'DELIVERED' &&
        input.businessOutcome === 'ACCEPTED' &&
        input.settlement !== null &&
        allPresentSettledByMovement(input.settlement),
      'confirmed_by_shop_records',
    ],
    [input.deliveryState === 'DELIVERED' && input.businessOutcome === 'ACCEPTED', 'accepted'],
    [input.deliveryState === 'DELIVERED' && input.businessOutcome === 'REJECTED', 'rejected'],
    [
      input.deliveryState === 'DELIVERED' && input.businessOutcome === 'NEEDS_ATTENTION',
      'needs_attention',
    ],
    [input.deliveryState === 'AWAITING_DEPENDENCIES', 'awaiting_dependency'],
    [input.deliveryState === 'LEASED' || input.attemptCount > 0, 'pending_check'],
  ];
  return rules.find(([applies]) => applies)?.[1] ?? 'pending_sync';
}

function* allInputs(): Generator<WorkerHeadlineInput> {
  for (const legal of LEGAL)
    for (const value of settlements)
      for (const integrityAlarm of [false, true])
        for (const envelopeReadable of [true, false])
          for (const openClaimAttempt of [null, 'PREPARED', 'SUBMITTED'] as const)
            for (const claimRegistered of [false, true])
              yield {
                ...legal,
                settlement: value,
                integrityAlarm,
                envelopeReadable,
                openClaimAttempt,
                claimRegistered,
              };
}

describe('Worker headline precedence (design §8.3.3)', () => {
  it('P-T2 is exhaustive over delivery × outcome × classifier × fault × claim × journal state', () => {
    let count = 0;
    for (const input of allInputs()) {
      expect(deriveWorkerHeadline(input), JSON.stringify(input)).toBe(expectedHeadline(input));
      count++;
    }
    expect(count).toBe(LEGAL.length * settlements.length * 2 * 2 * 3 * 2);
  });

  it('CLS-T3 "Confirmed by shop records" appears iff ACCEPTED with every present domain settled by movement', () => {
    for (const input of allInputs()) {
      const confirmed = deriveWorkerHeadline(input) === 'confirmed_by_shop_records';
      const allowed =
        !input.integrityAlarm &&
        input.deliveryState === 'DELIVERED' &&
        input.businessOutcome === 'ACCEPTED' &&
        input.settlement !== null &&
        allPresentSettledByMovement(input.settlement);
      expect(confirmed, JSON.stringify(input)).toBe(allowed);
      if (input.businessOutcome !== 'ACCEPTED' || input.deliveryState === 'LOCAL_RECOVERY')
        expect(confirmed).toBe(false);
    }
  });

  it('CLS-T4 card-only and credit sales with every device domain cleared still need Owner review', () => {
    const cleared = settlement(
      { effect: 'none' },
      {
        effect: 'present',
        products: [
          { productId: P, state: 'cleared_by_verified_resolution', deltaThousandths: null },
        ],
      },
    );
    const key = deriveWorkerHeadline({
      deliveryState: 'DELIVERED',
      businessOutcome: 'NEEDS_ATTENTION',
      attemptCount: 1,
      settlement: cleared,
      integrityAlarm: false,
      envelopeReadable: true,
      openClaimAttempt: null,
      claimRegistered: false,
    });
    expect(workerHeadlineCopy[key].label).toBe('Needs Owner review');
    expect(workerModifiers(cleared)).toEqual(['No longer counted on this tablet']);
  });

  it('shows modifiers as chips only, never as a headline', () => {
    const partly = settlement(
      { effect: 'present', deltaCents: '500', state: 'outstanding' },
      {
        effect: 'present',
        products: [
          { productId: P, state: 'cleared_by_verified_resolution', deltaThousandths: null },
        ],
      },
    );
    expect(workerModifiers(partly)).toEqual(['Partly accounted for']);
    expect(workerModifiers(null)).toEqual([]);
    expect(Object.values(workerHeadlineCopy).map((value) => value.label)).not.toContain(
      'Partly accounted for',
    );
  });

  it('never offers an acknowledgement state to the Worker (DQ-4)', () => {
    expect(JSON.stringify(workerHeadlineCopy)).not.toMatch(/acknowledg/i);
  });
});

describe('Worker per-domain lines (design §8.3.2)', () => {
  const name = () => 'Bread';
  const amount = (cents: string) => `R${(Number(cents) / 100).toFixed(2)}`;
  // Hand-written expectations, one per classifier state (CLS-T2).
  const cashLine: Record<(typeof CASH_STATES)[number], [string, string]> = {
    settled_by_movement: [
      "Cash: included in the shop's cash records.",
      "Cash: included in the shop's cash records.",
    ],
    cleared_by_verified_resolution: [
      'Cash: accounted for in shop records after Owner review. This tablet no longer counts it.',
      'Cash: accounted for in shop records after Owner review. This tablet no longer counts it.',
    ],
    outstanding: [
      'Cash: this tablet still counts R5.00 in its till total, pending review.',
      'Cash: recorded; this tablet will match the shop total after the next sync.',
    ],
  };
  const stockLine: Record<DomainSettlement, [string, string]> = {
    settled_by_movement: [
      "Stock for Bread: included in the shop's stock records.",
      "Stock for Bread: included in the shop's stock records.",
    ],
    cleared_by_verified_resolution: [
      'Stock for Bread: accounted for in shop records after Owner review. This tablet no longer counts it.',
      'Stock for Bread: accounted for in shop records after Owner review. This tablet no longer counts it.',
    ],
    outstanding: [
      'Stock for Bread: this tablet still counts it, pending review.',
      'Stock for Bread: recorded; this tablet will match after the next sync.',
    ],
    reference_pending: [
      'Stock for Bread: waiting for product details.',
      'Stock for Bread: waiting for product details.',
    ],
  };

  it('CLS-T2 lines equal the hand-written expectations one-to-one for every combination', () => {
    for (const cash of cashVariants)
      for (const inventory of inventoryVariants)
        for (const accepted of [false, true]) {
          const expected: { domain: 'cash' | 'stock'; text: string }[] = [];
          if (cash.effect === 'present')
            expected.push({ domain: 'cash', text: cashLine[cash.state][accepted ? 1 : 0] });
          if (inventory.effect === 'present')
            for (const product of inventory.products)
              expected.push({ domain: 'stock', text: stockLine[product.state][accepted ? 1 : 0] });
          expect(
            workerDomainLines(settlement(cash, inventory), {
              accepted,
              productName: name,
              formatAmount: amount,
            }),
          ).toEqual(expected);
        }
  });

  it('shows the not-shown line when the classifier returns null', () => {
    expect(
      workerDomainLines(null, { accepted: false, productName: name, formatAmount: amount }),
    ).toEqual([
      {
        domain: 'stock',
        text: 'Stock and cash effects for this kind of entry are not shown on this tablet.',
      },
    ]);
  });

  it('shows a refund (negative) cash amount as a positive figure', () => {
    const lines = workerDomainLines(
      settlement(
        { effect: 'present', deltaCents: '-750', state: 'outstanding' },
        { effect: 'none' },
      ),
      { accepted: false, productName: name, formatAmount: amount },
    );
    expect(lines[0]?.text).toBe(
      'Cash: this tablet still counts R7.50 in its till total, pending review.',
    );
  });
});

describe('Worker labels and reasons', () => {
  it('W-T16 labels every §8.9 operation type and falls back to "Saved entry"', () => {
    expect(
      Object.fromEntries(
        [
          'sale.create',
          'expense.record',
          'credit.repayment.record',
          'bank_deposit.record',
          'purchase.receive',
          'purchase.record_emergency',
          'stock.count_submit',
          'cash.count',
          'inventory.write_off',
          'inventory.convert',
          'sale.correct',
          'something.new',
        ].map((type) => [type, operationTypeLabel(type)]),
      ),
    ).toEqual({
      'sale.create': 'Sale',
      'expense.record': 'Expense',
      'credit.repayment.record': 'Credit repayment',
      'bank_deposit.record': 'Bank deposit',
      'purchase.receive': 'Stock delivery',
      'purchase.record_emergency': 'Emergency purchase',
      'stock.count_submit': 'Stock count',
      'cash.count': 'Cash count',
      'inventory.write_off': 'Stock write-off',
      'inventory.convert': 'Stock conversion',
      'sale.correct': 'Sale correction',
      'something.new': 'Saved entry',
    });
  });

  it('maps §8.4 LOCAL_RECOVERY reason codes', () => {
    expect(localRecoveryReasonLine('membership_provenance_unavailable')).toBe(
      'The account that saved this could not be confirmed.',
    );
    expect(localRecoveryReasonLine('legacy_membership_provenance_missing')).toBe(
      'The account that saved this could not be confirmed.',
    );
    expect(localRecoveryReasonLine('revoked_preservation_unavailable')).toBe(
      'The account that saved this no longer has access.',
    );
    expect(localRecoveryReasonLine('revoked_actor_unavailable_owner_verified')).toBe(
      'The account that saved this no longer has access.',
    );
    expect(localRecoveryReasonLine('local_sequence_conflict')).toBe(
      "This tablet's numbering did not match the server.",
    );
    expect(localRecoveryReasonLine('operation_id_conflict')).toBe(
      'A different entry already uses this number.',
    );
    expect(localRecoveryReasonLine(null)).toBe('AVYL kept this safely for review.');
    expect(localRecoveryReasonLine('anything_else')).toBe('AVYL kept this safely for review.');
  });
});
