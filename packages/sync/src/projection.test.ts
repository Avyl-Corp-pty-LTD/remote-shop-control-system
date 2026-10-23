import { describe, expect, it } from 'vitest';
import type { OutboxRecord } from './model';
import {
  buildCashProjection,
  buildInventoryProjection,
  derivePhysicalEffects,
  OFFLINE_EXPENSE_REJECTED_CODES,
  OFFLINE_PHYSICAL_NEEDS_ATTENTION_CODES,
  OFFLINE_SALE_REJECTED_CODES,
  physicalProductIds,
  physicalResolutionPolicy,
  projectionProductReferenceIds,
  selectProjectionRelevantOperations,
} from './projection';

const shop = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c1';
const product = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c2';
const op1 = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c3';
const op2 = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c4';
const session = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c5';
const oldSession = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c6';
const kinds = new Map([[product, 'physical' as const]]);
const projectInventory = (
  base: Parameters<typeof buildInventoryProjection>[0],
  rows: Parameters<typeof buildInventoryProjection>[1],
  productKinds: ReadonlyMap<string, 'physical' | 'digital_service'> = kinds,
) => buildInventoryProjection(base, rows, productKinds);

function sale(
  operationId: string,
  sequence: number,
  method: 'cash' | 'card' = 'cash',
  sessionId = session,
): OutboxRecord {
  return {
    id: `${shop}:${operationId}`,
    envelopeVersion: 1,
    operationId,
    operationType: 'sale.create',
    payloadVersion: 2,
    shopId: shop,
    actorId: op1,
    deviceId: op2,
    localSequence: sequence,
    shopSessionId: sessionId,
    clientCreatedAt: '2026-10-09T08:00:00.000Z',
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: {
      saleId: op1,
      lines: [
        {
          lineId: op2,
          productId: product,
          pricingMode: 'fixed',
          quantityThousandths: '1500',
          priceId: op1,
          expectedLineTotalCents: '300',
        },
      ],
      payments: [
        {
          paymentId: op1,
          method,
          amountCents: '300',
          ...(method === 'card' ? { terminalApproved: true } : {}),
        },
      ],
    },
    deliveryState: 'QUEUED',
    businessOutcome: 'NONE',
    leaseOwner: null,
    leaseExpiresAt: null,
    attemptCount: 0,
    nextRetryAt: null,
    lastAttemptAt: null,
    lastTransportClass: null,
    lastTransportMessageCode: null,
    createdAt: '2026-10-09T08:00:00.000Z',
    authorityVerifiedAt: null,
  };
}

const inventory = (ids: string[]) => ({
  shopId: shop,
  items: [{ productId: product, quantityThousandths: '1000' }],
  movementOperationIds: ids,
});
const cash = (ids: string[], activeSession = session, expectedCents = '1000') => ({
  shopId: shop,
  sessionId: activeSession,
  expectedCents,
  movementOperationIds: ids,
});
const result = (
  operationId: string,
  businessOutcome: 'ACCEPTED' | 'NEEDS_ATTENTION' | 'REJECTED',
) => ({
  shopId: shop,
  operationId,
  businessOutcome,
  resultCode: 'test_result',
  replayed: false,
  serverReceivedAt: '2026-10-09T08:01:00.000Z',
  serverProcessedAt: '2026-10-09T08:01:00.000Z',
});

describe('offline physical projection', () => {
  it('derives exact fractional inventory and cash effects from canonical envelopes', () => {
    expect(derivePhysicalEffects(sale(op1, 1), kinds)).toEqual({
      inventory: [{ productId: product, deltaThousandths: '-1500' }],
      cashDeltaCents: '300',
    });
    expect(derivePhysicalEffects(sale(op1, 1, 'card'), kinds)?.cashDeltaCents).toBe('0');
  });

  it('keeps accepted sale overlay until each domain observes its movement independently', () => {
    const op = sale(op1, 1);
    const accepted = [
      {
        envelope: op,
        deliveryState: 'DELIVERED' as const,
        businessOutcome: 'ACCEPTED' as const,
        result: result(op1, 'ACCEPTED'),
      },
    ];
    expect(projectInventory(inventory([]), accepted).quantitiesThousandths[product]).toBe('-500');
    expect(buildCashProjection(cash([]), accepted).projectedCurrentCashCents).toBe('1300');
    expect(projectInventory(inventory([op1]), accepted).quantitiesThousandths[product]).toBe(
      '1000',
    );
    expect(buildCashProjection(cash([]), accepted).projectedCurrentCashCents).toBe('1300');
    expect(projectInventory(inventory([op1]), accepted).quantitiesThousandths[product]).toBe(
      '1000',
    );
    expect(buildCashProjection(cash([op1]), accepted).projectedCurrentCashCents).toBe('1000');
  });

  it('uses observed movement IDs before result persistence without changing transport truth', () => {
    const op = sale(op1, 1);
    const pending = [
      { envelope: op, deliveryState: 'LEASED' as const, businessOutcome: 'NONE' as const },
    ];
    expect(projectInventory(inventory([op1]), pending).quantitiesThousandths[product]).toBe('1000');
    expect(buildCashProjection(cash([op1]), pending).projectedCurrentCashCents).toBe('1000');
    expect(op.businessOutcome).toBe('NONE');
  });

  it('clears only canonically verified resolution domains and products', () => {
    const op = sale(op1, 1);
    const observation = {
      operationId: op1,
      recordId: op2,
      resolutionSeq: 1,
      classifierVersion: 'rcss.resolution.exposure.v1' as const,
      verifiedDomains: ['inventory'] as const,
      verifiedProducts: [product],
    };
    const partial = [
      {
        envelope: op,
        deliveryState: 'LOCAL_RECOVERY' as const,
        businessOutcome: 'NONE' as const,
        resolutionObservation: observation,
      },
    ];
    expect(projectInventory(inventory([]), partial).quantitiesThousandths[product]).toBe('1000');
    expect(buildCashProjection(cash([]), partial).projectedCurrentCashCents).toBe('1300');
    expect(
      selectProjectionRelevantOperations(partial, {
        inventory: { movementOperationIds: [] },
        cash: { movementOperationIds: [] },
      }),
    ).toHaveLength(1);

    const complete = [
      {
        envelope: op,
        deliveryState: 'LOCAL_RECOVERY' as const,
        businessOutcome: 'NONE' as const,
        resolutionObservation: { ...observation, verifiedDomains: ['inventory', 'cash'] as const },
      },
    ];
    expect(projectInventory(inventory([]), complete).quantitiesThousandths[product]).toBe('1000');
    expect(buildCashProjection(cash([]), complete).projectedCurrentCashCents).toBe('1000');
    expect(
      selectProjectionRelevantOperations(complete, {
        inventory: { movementOperationIds: [] },
        cash: { movementOperationIds: [] },
      }),
    ).toHaveLength(0);
  });

  it('suppresses only observed pending domains before the canonical result arrives', () => {
    const op = sale(op1, 1);
    const pending = [
      { envelope: op, deliveryState: 'QUEUED' as const, businessOutcome: 'NONE' as const },
    ];
    expect(projectInventory(inventory([op1]), pending).quantitiesThousandths[product]).toBe('1000');
    expect(buildCashProjection(cash([]), pending).projectedCurrentCashCents).toBe('1300');
  });

  it('retains Needs Attention, awaiting dependency, and rejected physical effects', () => {
    const op = sale(op1, 1);
    for (const state of ['NEEDS_ATTENTION', 'NONE'] as const) {
      const rows = [
        {
          envelope: op,
          deliveryState:
            state === 'NONE' ? ('AWAITING_DEPENDENCIES' as const) : ('DELIVERED' as const),
          businessOutcome: state,
          ...(state === 'NONE' ? {} : { result: result(op1, state) }),
        },
      ];
      expect(projectInventory(inventory([]), rows).quantitiesThousandths[product]).toBe('-500');
    }
    const rejected = [
      {
        envelope: op,
        deliveryState: 'DELIVERED' as const,
        businessOutcome: 'REJECTED' as const,
        result: result(op1, 'REJECTED'),
      },
    ];
    expect(projectInventory(inventory([]), rejected).quantitiesThousandths[product]).toBe('-500');
    expect(buildCashProjection(cash([]), rejected).projectedCurrentCashCents).toBe('1300');
  });

  it('keeps card sale out of cash and projects expense only to cash', () => {
    const card = sale(op1, 1, 'card');
    expect(
      projectInventory(inventory([]), [
        { envelope: card, deliveryState: 'QUEUED', businessOutcome: 'NONE' },
      ]).quantitiesThousandths[product],
    ).toBe('-500');
    expect(
      buildCashProjection(cash([]), [
        { envelope: card, deliveryState: 'QUEUED', businessOutcome: 'NONE' },
      ]).projectedCurrentCashCents,
    ).toBe('1000');
    const expense = {
      ...card,
      operationId: op2,
      id: `${shop}:${op2}`,
      operationType: 'expense.record',
      payloadVersion: 2,
      payload: {
        expenseId: op1,
        categoryCode: 'supplies',
        description: 'Cleaning',
        amountCents: '151',
        paymentSource: 'till_cash',
      },
    };
    const rows = [
      { envelope: expense, deliveryState: 'QUEUED' as const, businessOutcome: 'NONE' as const },
    ];
    expect(projectInventory(inventory([]), rows).quantitiesThousandths[product]).toBe('1000');
    expect(buildCashProjection(cash([]), rows).projectedCurrentCashCents).toBe('849');
  });

  it('is deterministic and idempotent across repeated and permuted rebases', () => {
    const rows = [sale(op2, 2), sale(op1, 1)].map((envelope) => ({
      envelope,
      deliveryState: 'QUEUED' as const,
      businessOutcome: 'NONE' as const,
    }));
    const expected = projectInventory(inventory([]), rows);
    for (let i = 0; i < 10; i++)
      expect(projectInventory(inventory([]), [...rows].reverse())).toEqual(expected);
    expect(expected.quantitiesThousandths[product]).toBe('-2000');
  });

  it('fails closed for corrupt and unsupported local envelopes', () => {
    const corrupt = {
      ...sale(op1, 1),
      payload: {
        saleId: op2,
        lines: [{ productId: product, quantityThousandths: '900000' }],
        payments: [],
      },
    };
    expect(derivePhysicalEffects(corrupt)).toBeNull();
    expect(
      projectInventory(inventory([]), [
        { envelope: corrupt, deliveryState: 'QUEUED', businessOutcome: 'NONE' },
      ]).quantitiesThousandths[product],
    ).toBe('1000');
  });

  it('keeps historical cash separate across count ambiguity, new sessions, and terminal outcomes', () => {
    const old = sale(op1, 1, 'cash', oldSession);
    const rows = (businessOutcome: 'NONE' | 'NEEDS_ATTENTION' | 'REJECTED') => [
      {
        envelope: old,
        deliveryState: businessOutcome === 'NONE' ? ('QUEUED' as const) : ('DELIVERED' as const),
        businessOutcome,
        ...(businessOutcome === 'NONE' ? {} : { result: result(op1, businessOutcome) }),
      },
    ];
    for (const outcome of ['NONE', 'NEEDS_ATTENTION', 'REJECTED'] as const) {
      const projected = buildCashProjection(cash([]), rows(outcome));
      expect(projected.projectedCurrentCashCents).toBe('1000');
      expect(projected.historicalUnresolvedCashCents).toBe('300');
      expect(projected.historicalUnresolvedCashBySession).toEqual({ [oldSession]: '300' });
    }
    // A physical count may already include this cash or may predate it. Preserve the same
    // honest historical bucket while the newly authoritative session base stays separate.
    expect(buildCashProjection(cash([], session, '1300'), rows('NEEDS_ATTENTION'))).toMatchObject({
      projectedCurrentCashCents: '1300',
      historicalUnresolvedCashCents: '300',
    });
    const sameSession = [
      {
        envelope: sale(op1, 1),
        deliveryState: 'DELIVERED' as const,
        businessOutcome: 'NEEDS_ATTENTION' as const,
        result: result(op1, 'NEEDS_ATTENTION'),
      },
    ];
    expect(buildCashProjection(cash([]), sameSession).projectedCurrentCashCents).toBe('1300');
    expect(buildCashProjection(cash([op1]), sameSession).projectedCurrentCashCents).toBe('1000');
    const expected = buildCashProjection(cash([], session, '1300'), rows('NEEDS_ATTENTION'));
    for (let i = 0; i < 10; i++)
      expect(buildCashProjection(cash([], session, '1300'), rows('NEEDS_ATTENTION'))).toEqual(
        expected,
      );
  });

  it('keeps digital-service sales online-only and never invents inventory for legacy rows', () => {
    const digitalKinds = new Map([[product, 'digital_service' as const]]);
    const op = sale(op1, 1);
    expect(derivePhysicalEffects(op, digitalKinds)).toEqual({
      inventory: [],
      cashDeltaCents: '300',
    });
    expect(
      projectInventory(
        inventory([]),
        [{ envelope: op, deliveryState: 'QUEUED', businessOutcome: 'NONE' }],
        digitalKinds,
      ).quantitiesThousandths[product],
    ).toBe('1000');
    expect(
      buildCashProjection(cash([]), [
        { envelope: op, deliveryState: 'QUEUED', businessOutcome: 'NONE' },
      ]).projectedCurrentCashCents,
    ).toBe('1300');
  });

  it('fails closed on duplicate operation IDs and retains rejected physical events', () => {
    const row = {
      envelope: sale(op1, 1),
      deliveryState: 'QUEUED' as const,
      businessOutcome: 'NONE' as const,
    };
    expect(() => projectInventory(inventory([]), [row, row])).toThrow('Duplicate operation ID');
    for (const code of [
      'quantity_invalid_for_unit',
      'payment_total_mismatch',
      'price_reference_invalid',
      'sale_id_conflict',
      'future_unknown_code',
    ])
      expect(physicalResolutionPolicy('sale.create', 'REJECTED', code)).toBe('unresolved_physical');
    expect(physicalResolutionPolicy('expense.record', 'REJECTED', 'entity_id_conflict')).toBe(
      'unresolved_physical',
    );
    expect(physicalResolutionPolicy('sale.create', 'NEEDS_ATTENTION', 'session_cash_counted')).toBe(
      'unresolved_physical',
    );
    for (const code of OFFLINE_SALE_REJECTED_CODES)
      expect(physicalResolutionPolicy('sale.create', 'REJECTED', code)).toBe('unresolved_physical');
    for (const code of OFFLINE_EXPENSE_REJECTED_CODES)
      expect(physicalResolutionPolicy('expense.record', 'REJECTED', code)).toBe(
        'unresolved_physical',
      );
    for (const code of OFFLINE_PHYSICAL_NEEDS_ATTENTION_CODES)
      expect(physicalResolutionPolicy('sale.create', 'NEEDS_ATTENTION', code)).toBe(
        'unresolved_physical',
      );
    const expense = {
      ...sale(op2, 2),
      operationType: 'expense.record',
      payload: {
        expenseId: op1,
        categoryCode: 'supplies',
        description: 'Cleaning',
        amountCents: '151',
        paymentSource: 'till_cash',
      },
    };
    const rejectedExpense = [
      {
        envelope: expense,
        deliveryState: 'DELIVERED' as const,
        businessOutcome: 'REJECTED' as const,
        result: { ...result(op2, 'REJECTED'), resultCode: 'entity_id_conflict' },
      },
    ];
    expect(buildCashProjection(cash([]), rejectedExpense).projectedCurrentCashCents).toBe('849');
    expect(buildCashProjection(cash([]), rejectedExpense).unresolvedOperationIds).toContain(op2);
  });

  it('excludes observed settled history from pull relevance and retains unresolved physical rows', () => {
    const accepted = sale(op1, 1);
    const rejected = sale(op2, 2);
    const rows = [
      {
        envelope: accepted,
        deliveryState: 'DELIVERED' as const,
        businessOutcome: 'ACCEPTED' as const,
        result: result(op1, 'ACCEPTED'),
      },
      {
        envelope: rejected,
        deliveryState: 'DELIVERED' as const,
        businessOutcome: 'REJECTED' as const,
        result: result(op2, 'REJECTED'),
      },
    ];
    const prior = {
      inventory: { movementOperationIds: [op1] },
      cash: { movementOperationIds: [op1] },
    };
    expect(
      selectProjectionRelevantOperations(rows, prior, kinds).map(
        (row) => (row.envelope as OutboxRecord).operationId,
      ),
    ).toEqual([op2]);
    expect(selectProjectionRelevantOperations(rows, null, kinds)).toHaveLength(2);
  });

  it('does not let more than one server cap of settled history consume pull relevance', () => {
    const history = Array.from({ length: 4100 }, (_, index) => {
      const opId = `4f2ecaa2-90f0-4b77-9f4a-${String(index + 1).padStart(12, '0')}`;
      return {
        envelope: sale(opId, index + 1),
        deliveryState: 'DELIVERED' as const,
        businessOutcome: 'ACCEPTED' as const,
        result: result(opId, 'ACCEPTED'),
        observedPhysicalDomains: ['inventory', 'cash'] as const,
      };
    });
    expect(selectProjectionRelevantOperations(history, null, kinds)).toHaveLength(0);
    const unresolved = history.map((operation) => ({
      ...operation,
      businessOutcome: 'REJECTED' as const,
      result: result((operation.envelope as OutboxRecord).operationId, 'REJECTED'),
      observedPhysicalDomains: [] as const,
    }));
    expect(selectProjectionRelevantOperations(unresolved, null, kinds)).toHaveLength(4100);
  });

  it('excludes fully observed accepted history before checking dormant product references', () => {
    const accepted = {
      envelope: sale(op1, 1),
      deliveryState: 'DELIVERED' as const,
      businessOutcome: 'ACCEPTED' as const,
      result: result(op1, 'ACCEPTED'),
      observedPhysicalDomains: ['inventory', 'cash'] as const,
    };
    expect(selectProjectionRelevantOperations([accepted], null, new Map())).toEqual([]);
    expect(
      selectProjectionRelevantOperations(
        [accepted],
        { inventory: { movementOperationIds: [] }, cash: { movementOperationIds: [] } },
        kinds,
      ),
    ).toEqual([]);
    expect(selectProjectionRelevantOperations([accepted], null, kinds)).toEqual([]);
  });

  it('does not request dormant product or historical session references for settled history', () => {
    const history = Array.from({ length: 4100 }, (_, index) => {
      const suffix = String(index + 1).padStart(12, '0');
      const opId = `4f2ecaa2-90f0-4b77-9f4a-${suffix}`;
      const productId = `5f2ecaa2-90f0-4b77-9f4a-${suffix}`;
      const sessionId = `6f2ecaa2-90f0-4b77-9f4a-${suffix}`;
      const envelope = sale(opId, index + 1, 'cash', sessionId);
      const originalPayload = envelope.payload as { lines: object[]; payments: object[] };
      envelope.payload = {
        ...originalPayload,
        lines: [
          {
            ...originalPayload.lines[0],
            productId,
          },
        ],
      };
      return {
        envelope,
        deliveryState: 'DELIVERED' as const,
        businessOutcome: 'ACCEPTED' as const,
        result: result(opId, 'ACCEPTED'),
        observedPhysicalDomains: ['inventory', 'cash'] as const,
      };
    });
    expect(selectProjectionRelevantOperations(history, null, new Map())).toHaveLength(0);
    const selected = selectProjectionRelevantOperations(history, null, new Map());
    expect(selected).toHaveLength(0);
    expect(projectionProductReferenceIds(selected, null)).toEqual([]);
    const settledSessions = new Set(
      selected.map((row) => (row.envelope as OutboxRecord).shopSessionId),
    );
    expect(settledSessions.size).toBe(0);
    expect(new Set(history.flatMap((row) => physicalProductIds(row.envelope))).size).toBe(4100);
    expect(new Set(history.map((row) => (row.envelope as OutboxRecord).shopSessionId)).size).toBe(
      4100,
    );
  });

  it('retains only the unresolved domain and only requests its required product references', () => {
    const row = {
      envelope: sale(op1, 1),
      deliveryState: 'DELIVERED' as const,
      businessOutcome: 'ACCEPTED' as const,
      result: result(op1, 'ACCEPTED'),
      observedPhysicalDomains: ['inventory'] as const,
    };
    expect(selectProjectionRelevantOperations([row], null, new Map())).toEqual([row]);
    expect(projectionProductReferenceIds([row], null)).toEqual([]);
    const cashUnobserved = selectProjectionRelevantOperations(
      [{ ...row, observedPhysicalDomains: ['cash'] }],
      null,
      new Map(),
    );
    expect(cashUnobserved).toHaveLength(1);
    expect(projectionProductReferenceIds(cashUnobserved, null)).toEqual([product]);
  });

  it('classifies settled card and expense history without requiring dormant sale references', () => {
    const card = {
      envelope: sale(op1, 1, 'card'),
      deliveryState: 'DELIVERED' as const,
      businessOutcome: 'ACCEPTED' as const,
      result: result(op1, 'ACCEPTED'),
      observedPhysicalDomains: ['inventory'] as const,
    };
    const expenseEnvelope = {
      ...sale(op2, 2),
      operationType: 'expense.record' as const,
      payload: {
        expenseId: op1,
        categoryCode: 'supplies',
        description: 'Cleaning',
        amountCents: '151',
        paymentSource: 'till_cash',
      },
    };
    const expense = {
      envelope: expenseEnvelope,
      deliveryState: 'DELIVERED' as const,
      businessOutcome: 'ACCEPTED' as const,
      result: result(op2, 'ACCEPTED'),
      observedPhysicalDomains: ['cash'] as const,
    };
    expect(selectProjectionRelevantOperations([card, expense], null, new Map())).toEqual([]);
  });

  it('keeps unresolved terminal and pending physical inventory work relevant without assuming its kind', () => {
    const base = {
      envelope: sale(op1, 1),
      deliveryState: 'DELIVERED' as const,
      businessOutcome: 'NEEDS_ATTENTION' as const,
      result: { ...result(op1, 'NEEDS_ATTENTION'), resultCode: 'session_not_active' },
    };
    const rejected = {
      ...base,
      envelope: sale(op2, 2),
      result: { ...result(op2, 'REJECTED'), resultCode: 'quantity_invalid_for_unit' },
      businessOutcome: 'REJECTED' as const,
    };
    const needsAttention = {
      ...base,
      envelope: sale('4f2ecaa2-90f0-4b77-9f4a-857102ae93c8', 3),
      result: {
        ...result('4f2ecaa2-90f0-4b77-9f4a-857102ae93c8', 'NEEDS_ATTENTION'),
        resultCode: 'session_not_active',
      },
    };
    const queued = {
      envelope: sale('4f2ecaa2-90f0-4b77-9f4a-857102ae93c9', 4),
      deliveryState: 'QUEUED' as const,
      businessOutcome: 'NONE' as const,
    };
    const unresolvedRows: Parameters<typeof selectProjectionRelevantOperations>[0] = [
      needsAttention,
      rejected,
      queued,
    ];
    for (const unresolved of unresolvedRows)
      expect(selectProjectionRelevantOperations([unresolved], null, new Map())).toHaveLength(1);
    expect(() => derivePhysicalEffects(base.envelope, new Map())).toThrow(
      'Missing projection product-kind reference',
    );
    const digitalCard = {
      envelope: sale(op2, 2, 'card'),
      deliveryState: 'QUEUED' as const,
      businessOutcome: 'NONE' as const,
    };
    expect(
      selectProjectionRelevantOperations(
        [digitalCard],
        null,
        new Map([[product, 'digital_service']]),
      ),
    ).toEqual([]);
  });

  it('projects only the physical line in a mixed legacy sale and preserves cash tender', () => {
    const digitalProduct = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c7';
    const envelope = sale(op1, 1);
    const payload = envelope.payload as {
      lines: Array<Record<string, unknown>>;
      payments: Array<Record<string, unknown>>;
    };
    envelope.payload = {
      ...payload,
      lines: [
        ...payload.lines,
        {
          ...payload.lines[0],
          lineId: oldSession,
          productId: digitalProduct,
          quantityThousandths: '2500',
        },
      ],
    };
    const projection = projectInventory(
      inventory([]),
      [{ envelope, deliveryState: 'QUEUED', businessOutcome: 'NONE' }],
      new Map([
        [product, 'physical'],
        [digitalProduct, 'digital_service'],
      ]),
    );
    expect(projection.quantitiesThousandths).toMatchObject({ [product]: '-500' });
    expect(projection.quantitiesThousandths[digitalProduct]).toBeUndefined();
    expect(
      buildCashProjection(cash([]), [
        { envelope, deliveryState: 'QUEUED', businessOutcome: 'NONE' },
      ]).projectedCurrentCashCents,
    ).toBe('1300');
  });
});

describe('Sprint 11.3 Worker expense projection', () => {
  const expenseOp = (
    operationId: string,
    sequence: number,
    amountCents = '500',
    sessionId = session,
    source: 'till_cash' | 'non_till' = 'till_cash',
  ): OutboxRecord => ({
    ...sale(operationId, sequence, 'cash', sessionId),
    operationType: 'expense.record',
    payload: {
      expenseId: op1,
      categoryCode: 'supplies',
      description: 'Supplies',
      amountCents,
      paymentSource: source,
    },
  });
  const withOutcome = (
    row: OutboxRecord,
    businessOutcome: 'ACCEPTED' | 'NEEDS_ATTENTION' | 'REJECTED',
    resultCode: string,
  ) => ({
    envelope: { ...row, deliveryState: 'DELIVERED' as const, businessOutcome },
    deliveryState: 'DELIVERED' as const,
    businessOutcome,
    result: { ...result(row.operationId, businessOutcome), resultCode },
  });
  const queued = (row: OutboxRecord) => ({
    envelope: row,
    deliveryState: row.deliveryState,
    businessOutcome: row.businessOutcome,
  });

  it('reduces expected cash once for a queued till-cash expense and keeps it out of the unresolved buckets', () => {
    const projected = buildCashProjection(cash([]), [queued(expenseOp(op1, 1))]);
    expect(projected.projectedCurrentCashCents).toBe('500');
    expect(projected.currentCashOverlayCents).toBe('-500');
    expect(projected.currentUnresolvedCashCents).toBe('0');
    expect(projected.historicalUnresolvedCashCents).toBe('0');
  });

  it('PREPARED has no operation row, so it contributes nothing', () => {
    const projected = buildCashProjection(cash([]), []);
    expect(projected.projectedCurrentCashCents).toBe('1000');
    expect(projected.currentUnresolvedCashCents).toBe('0');
  });

  it('settles an accepted expense by movement observation without double counting', () => {
    const accepted = withOutcome(expenseOp(op1, 1), 'ACCEPTED', 'expense_recorded');
    expect(buildCashProjection(cash([]), [accepted]).projectedCurrentCashCents).toBe('500');
    // The authoritative base already includes the movement (expected 500 after the outflow).
    const settled = buildCashProjection(cash([op1], session, '500'), [accepted]);
    expect(settled.projectedCurrentCashCents).toBe('500');
    expect(settled.currentCashOverlayCents).toBe('0');
  });

  it.each([
    ['NEEDS_ATTENTION', 'session_not_active'],
    ['NEEDS_ATTENTION', 'session_unresolved'],
    ['NEEDS_ATTENTION', 'actor_membership_revoked'],
    ['NEEDS_ATTENTION', 'not_authorized'],
    ['NEEDS_ATTENTION', 'amount_out_of_range'],
    ['REJECTED', 'not_authorized'],
    ['REJECTED', 'invalid_payload'],
  ] as const)(
    'retains the unresolved physical effect for %s / %s on the current session',
    (outcome, code) => {
      const projected = buildCashProjection(cash([]), [
        withOutcome(expenseOp(op1, 1), outcome, code),
      ]);
      expect(projected.projectedCurrentCashCents).toBe('500');
      expect(projected.currentUnresolvedCashCents).toBe('-500');
      expect(projected.historicalUnresolvedCashCents).toBe('0');
      expect(projected.unresolvedOperationIds).toEqual([op1]);
    },
  );

  it('moves a past-session unresolved expense to the historical bucket, never into current cash', () => {
    const projected = buildCashProjection(cash([]), [
      withOutcome(expenseOp(op1, 1, '350', oldSession), 'NEEDS_ATTENTION', 'session_not_active'),
    ]);
    expect(projected.projectedCurrentCashCents).toBe('1000');
    expect(projected.currentUnresolvedCashCents).toBe('0');
    expect(projected.historicalUnresolvedCashCents).toBe('-350');
    expect(projected.historicalUnresolvedCashBySession).toEqual({ [oldSession]: '-350' });
  });

  it('keeps an unresolved effect when membership rotation preserved the row (zero canonical movement)', () => {
    const projected = buildCashProjection(cash([]), [
      withOutcome(expenseOp(op1, 1), 'NEEDS_ATTENTION', 'actor_membership_revoked'),
    ]);
    expect(projected.currentUnresolvedCashCents).toBe('-500');
  });

  it('treats a proof-less LOCAL_RECOVERY expense as retained and unresolved without a server outcome', () => {
    const row = expenseOp(op1, 1);
    const projected = buildCashProjection(cash([]), [
      {
        envelope: { ...row, deliveryState: 'LOCAL_RECOVERY' as const },
        deliveryState: 'LOCAL_RECOVERY' as const,
        businessOutcome: 'NONE' as const,
      },
    ]);
    expect(projected.projectedCurrentCashCents).toBe('500');
    expect(projected.currentUnresolvedCashCents).toBe('-500');
  });

  it('projects a rejected non_till expense as zero cash', () => {
    const projected = buildCashProjection(cash([]), [
      withOutcome(expenseOp(op1, 1, '500', session, 'non_till'), 'REJECTED', 'not_authorized'),
    ]);
    expect(projected.projectedCurrentCashCents).toBe('1000');
    expect(projected.currentUnresolvedCashCents).toBe('0');
  });

  it('shows negative expected cash honestly and never clamps it', () => {
    const projected = buildCashProjection(cash([], session, '300'), [
      queued(expenseOp(op1, 1, '500')),
    ]);
    expect(projected.projectedCurrentCashCents).toBe('-200');
  });

  it('counts a pending and an unresolved expense once each across several rows', () => {
    const projected = buildCashProjection(cash([]), [
      queued(expenseOp(op1, 1, '100')),
      withOutcome(expenseOp(op2, 2, '250'), 'NEEDS_ATTENTION', 'session_not_active'),
    ]);
    expect(projected.projectedCurrentCashCents).toBe('650');
    expect(projected.currentUnresolvedCashCents).toBe('-250');
  });

  it('lists the physical Needs Attention and rejected codes the Worker expense flow can produce', () => {
    for (const code of ['session_unresolved', 'amount_out_of_range', 'actor_membership_revoked'])
      expect(OFFLINE_PHYSICAL_NEEDS_ATTENTION_CODES).toContain(code);
    for (const code of ['not_authorized', 'invalid_payload'])
      expect(OFFLINE_EXPENSE_REJECTED_CODES).toContain(code);
    expect(
      physicalResolutionPolicy('expense.record', 'NEEDS_ATTENTION', 'session_unresolved'),
    ).toBe('unresolved_physical');
  });
});
