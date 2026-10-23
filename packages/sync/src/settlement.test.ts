import { describe, expect, it } from 'vitest';
import {
  oracleBuildCashProjection,
  oracleBuildInventoryProjection,
  oracleProjectionProductReferenceIds,
  oracleSelectProjectionRelevantOperations,
  type OracleOperation,
} from './__fixtures__/projection-oracle-v1';
import {
  buildCashProjection,
  buildDeviceProjection,
  buildInventoryProjection,
  projectionProductReferenceIds,
  selectProjectionRelevantOperations,
  type ProjectionOperation,
} from './projection';
import {
  classifyDeviceSettlement,
  readStoredFault,
  selectEffectiveObservation,
  type DeviceSettlement,
} from './settlement';

const shop = '20000000-0000-4000-8000-000000000001';
const current = '21000000-0000-4000-8000-000000000001';
const historical = '21000000-0000-4000-8000-000000000002';
const physicalA = '22000000-0000-4000-8000-00000000000a';
const physicalB = '22000000-0000-4000-8000-00000000000b';
const unknownKind = '22000000-0000-4000-8000-00000000000c';
const service = '22000000-0000-4000-8000-00000000000d';
const kinds = new Map([
  [physicalA, 'physical' as const],
  [physicalB, 'physical' as const],
  [service, 'digital_service' as const],
]);
const opId = (n: number) => `23000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

type Delivery = 'pending' | 'accepted' | 'rejected' | 'needs_attention' | 'local_recovery';
const deliveryFor: Record<
  Delivery,
  Pick<ProjectionOperation, 'deliveryState' | 'businessOutcome'>
> = {
  pending: { deliveryState: 'QUEUED', businessOutcome: 'NONE' },
  accepted: { deliveryState: 'DELIVERED', businessOutcome: 'ACCEPTED' },
  rejected: { deliveryState: 'DELIVERED', businessOutcome: 'REJECTED' },
  needs_attention: { deliveryState: 'DELIVERED', businessOutcome: 'NEEDS_ATTENTION' },
  local_recovery: { deliveryState: 'LOCAL_RECOVERY', businessOutcome: 'NONE' },
};

function operation(spec: {
  n: number;
  type?: 'sale.create' | 'expense.record';
  session?: string;
  lines?: { productId: string; quantityThousandths: string }[];
  cash?: string;
  delivery?: Delivery;
  stored?: ('inventory' | 'cash')[];
  observation?: { verifiedDomains: ('inventory' | 'cash')[]; verifiedProducts: string[] };
}): ProjectionOperation {
  const domains = [...new Set(spec.stored ?? [])].sort();
  const safeInput = {
    operationId: opId(spec.n),
    shopId: shop,
    shopSessionId: spec.session ?? current,
    operationType: spec.type ?? 'sale.create',
    payloadVersion: 2 as const,
    localSequence: spec.n,
    inventoryLines: spec.lines ?? [],
    cashDeltaCents: spec.cash ?? '0',
    resultCode: null,
    observedPhysicalDomains: domains,
    ...(spec.observation ? { resolutionObservation: spec.observation } : {}),
  };
  return {
    envelope: {
      operationId: safeInput.operationId,
      shopId: shop,
      shopSessionId: safeInput.shopSessionId,
      operationType: safeInput.operationType,
      localSequence: spec.n,
    },
    safeInput,
    ...deliveryFor[spec.delivery ?? 'pending'],
    ...(spec.observation ? { resolutionObservation: spec.observation } : {}),
    ...(domains.length ? { observedPhysicalDomains: domains } : {}),
  };
}

describe('CLS-T1 hand-written settlement truth table', () => {
  // Expected values are written here from design §8.3.1 step 2; they are never computed by the classifier.
  const expectedCash: Record<
    'none' | 'movement' | 'stored' | 'verified',
    DeviceSettlement['cash'] extends infer C ? C : never
  > = {
    none: { effect: 'present', deltaCents: '500', state: 'outstanding' },
    movement: { effect: 'present', deltaCents: '500', state: 'settled_by_movement' },
    stored: { effect: 'present', deltaCents: '500', state: 'settled_by_movement' },
    verified: { effect: 'present', deltaCents: '500', state: 'cleared_by_verified_resolution' },
  };
  const expectedFlags: Record<Delivery, [string, boolean, boolean]> = {
    pending: ['pending', false, false],
    accepted: ['accepted', false, false],
    rejected: ['unresolved_physical', true, true],
    needs_attention: ['unresolved_physical', true, true],
    local_recovery: ['pending', true, false],
  };
  type ProductCase = 'verified' | 'unverified' | 'unknown_kind' | 'non_physical';
  const productIdFor: Record<ProductCase, string> = {
    verified: physicalA,
    unverified: physicalB,
    unknown_kind: unknownKind,
    non_physical: service,
  };
  const expectedProductState: Record<ProductCase, string | null> = {
    verified: 'cleared_by_verified_resolution',
    unverified: 'outstanding',
    unknown_kind: 'reference_pending',
    non_physical: null,
  };
  const productCombos: ProductCase[][] = [
    [],
    ['verified'],
    ['unverified'],
    ['unknown_kind'],
    ['non_physical'],
    ['verified', 'unverified'],
    ['unverified', 'unknown_kind'],
    ['verified', 'non_physical'],
  ];
  let n = 0;
  for (const cashCase of ['absent', 'none', 'movement', 'stored', 'verified'] as const)
    for (const inventoryProof of ['none', 'movement', 'stored'] as const)
      for (const combo of productCombos)
        for (const fault of [false, true])
          for (const delivery of Object.keys(deliveryFor) as Delivery[])
            it(`cash=${cashCase} inventoryProof=${inventoryProof} products=${combo.join('+') || '0'} fault=${fault} ${delivery}`, () => {
              n += 1;
              const observation = fault
                ? undefined // a regression fault yields no effective observation (CLS-D1)
                : {
                    verifiedDomains: cashCase === 'verified' ? (['cash'] as const) : ([] as const),
                    verifiedProducts: combo.includes('verified') ? [physicalA] : [],
                  };
              const op = operation({
                n,
                cash: cashCase === 'absent' ? '0' : '500',
                lines: combo.map((c) => ({
                  productId: productIdFor[c],
                  quantityThousandths: '1000',
                })),
                delivery,
                stored: [
                  ...(cashCase === 'stored' ? (['cash'] as const) : []),
                  ...(inventoryProof === 'stored' ? (['inventory'] as const) : []),
                ],
                ...(observation
                  ? {
                      observation: {
                        verifiedDomains: [...observation.verifiedDomains],
                        verifiedProducts: observation.verifiedProducts,
                      },
                    }
                  : {}),
              });
              const settlement = classifyDeviceSettlement(op, {
                inventoryMovementOperationIds: new Set(
                  inventoryProof === 'movement' ? [opId(n)] : [],
                ),
                cashMovementOperationIds: new Set(cashCase === 'movement' ? [opId(n)] : []),
                productKinds: kinds,
              })!;
              // Cash
              const cashExpected =
                cashCase === 'absent'
                  ? { effect: 'none' }
                  : fault && cashCase === 'verified'
                    ? expectedCash.none
                    : expectedCash[cashCase];
              expect(settlement.cash).toEqual(cashExpected);
              // Inventory
              const lineCount = combo.length;
              if (lineCount === 0) expect(settlement.inventory).toEqual({ effect: 'none' });
              else if (inventoryProof !== 'none')
                expect(settlement.inventory).toEqual({
                  effect: 'present',
                  products: combo.map((c) => ({
                    productId: productIdFor[c],
                    state: 'settled_by_movement',
                    deltaThousandths: null,
                  })),
                });
              else {
                const states = combo
                  .map(
                    (c) =>
                      [
                        productIdFor[c],
                        fault && c === 'verified' ? 'outstanding' : expectedProductState[c],
                      ] as const,
                  )
                  .filter(([, state]) => state !== null);
                if (states.length === 0) expect(settlement.inventory).toEqual({ effect: 'none' });
                else
                  expect(
                    settlement.inventory.effect === 'present'
                      ? settlement.inventory.products.map((product) => [
                          product.productId,
                          product.state,
                        ])
                      : settlement.inventory,
                  ).toEqual([...states].sort(([a], [b]) => (a < b ? -1 : 1)));
                expect(settlement.referenceMissing).toBe(combo.includes('unknown_kind'));
              }
              // Flags (F-16 preserved separately)
              const [policy, cashFlag, inventoryFlag] = expectedFlags[delivery];
              expect([
                settlement.resolutionPolicy,
                settlement.cashUnresolvedPhysical,
                settlement.inventoryUnresolvedPhysical,
              ]).toEqual([policy, cashFlag, inventoryFlag]);
            });
});

// ---------------------------------------------------------------------------------------------
// CLS-T6: differential against the independent frozen oracle (preserved behaviour only:
// single-subject or no observation, no fault). Seeded generator plus fixed edge cases.
// ---------------------------------------------------------------------------------------------
function rng(seed: number) {
  let state = seed;
  return () => (state = (state * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
}
function outcomeOf<T>(work: () => T): { value: T } | { error: string } {
  try {
    return { value: work() };
  } catch (error) {
    return { error: (error as Error).name };
  }
}
function generated(seed: number) {
  const random = rng(seed);
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;
  const pool = [physicalA, physicalB, unknownKind, service];
  const operations = Array.from({ length: 1 + Math.floor(random() * 6) }, (_, i) => {
    const sale = random() < 0.75;
    const lines = sale
      ? Array.from({ length: Math.floor(random() * 3) }, () => ({
          productId: pick(pool),
          quantityThousandths: random() < 0.05 ? '0' : String(1 + Math.floor(random() * 3000)),
        }))
      : [];
    const verifiedProducts = lines.filter(() => random() < 0.35).map((line) => line.productId);
    const verifiedDomains = [
      ...(random() < 0.3 ? (['cash'] as const) : []),
      ...(random() < 0.2 ? (['inventory'] as const) : []),
    ];
    return operation({
      n: i + 1,
      type: sale ? 'sale.create' : 'expense.record',
      session: random() < 0.7 ? current : historical,
      lines,
      cash: pick(['0', '300', '-250', '1000']),
      delivery: pick(Object.keys(deliveryFor) as Delivery[]),
      stored: [
        ...(random() < 0.15 ? (['cash'] as const) : []),
        ...(random() < 0.15 ? (['inventory'] as const) : []),
      ],
      ...(random() < 0.6
        ? {
            observation: {
              verifiedDomains: [...verifiedDomains],
              verifiedProducts: [...new Set(verifiedProducts)],
            },
          }
        : {}),
    });
  });
  const ids = operations.map((op) => op.safeInput!.operationId);
  const movementIds = (p: number) => ids.filter(() => random() < p);
  const kindsForRun =
    random() < 0.2
      ? new Map([...kinds].filter(([id]) => id !== pick([physicalA, physicalB])))
      : kinds;
  // CLS-D6 is a correction, not preserved behaviour: a verified product lacking a kind reference is
  // excluded from the oracle comparison and asserted separately with an independent expectation.
  const correctionCase = operations.some((op) =>
    (op.resolutionObservation?.verifiedProducts ?? []).some((id) => !kindsForRun.has(id)),
  );
  return {
    operations,
    correctionCase,
    previous: {
      inventory: { movementOperationIds: movementIds(0.2) },
      cash: { movementOperationIds: movementIds(0.2) },
    },
    kinds: kindsForRun,
    expected: random() < 0.5 ? '1000' : null,
  };
}

describe('CLS-T6 refactored builders equal the frozen oracle for preserved behaviour', () => {
  it('matches on 600 generated operation sets, including thrown errors', () => {
    let compared = 0;
    for (let seed = 1; seed <= Number(process.env.CLS_T6_SEEDS ?? 600); seed += 1) {
      const run = generated(seed);
      if (run.correctionCase) continue;
      compared += 1;
      const asOracle = run.operations as unknown as OracleOperation[];
      const inventoryBase = {
        shopId: shop,
        items: [{ productId: physicalA, quantityThousandths: '5000' }],
        movementOperationIds: run.previous.inventory.movementOperationIds,
      };
      const cashBase = {
        shopId: shop,
        sessionId: current,
        expectedCents: run.expected,
        movementOperationIds: run.previous.cash.movementOperationIds,
      };
      const actual = {
        select: outcomeOf(() =>
          selectProjectionRelevantOperations(run.operations, run.previous, run.kinds).map(
            (op) => op.safeInput!.operationId,
          ),
        ),
        refs: outcomeOf(() => projectionProductReferenceIds(run.operations, run.previous)),
        inventory: outcomeOf(() =>
          buildInventoryProjection(inventoryBase, run.operations, run.kinds),
        ),
        cash: outcomeOf(() => buildCashProjection(cashBase, run.operations)),
      };
      const oracle = {
        select: outcomeOf(() =>
          oracleSelectProjectionRelevantOperations(asOracle, run.previous, run.kinds).map(
            (op) => op.safeInput!.operationId,
          ),
        ),
        refs: outcomeOf(() => oracleProjectionProductReferenceIds(asOracle, run.previous)),
        inventory: outcomeOf(() =>
          oracleBuildInventoryProjection(inventoryBase, asOracle, run.kinds),
        ),
        cash: outcomeOf(() => oracleBuildCashProjection(cashBase, asOracle)),
      };
      expect(actual, `seed ${seed}`).toEqual(oracle);
    }
    expect(compared).toBeGreaterThan(300);
  });

  it('CLS-D6 a verified product needs no kind reference (correction of the pre-refactor throw)', () => {
    // Independently authored expectation: design §8.3.1 clears a verified product before kinds are
    // considered. The frozen oracle throws MissingProjectionReferenceError here (latent 13.3 defect:
    // the next refresh requests references only for unverified products). Not oracle authority.
    const base = { shopId: shop, items: [], movementOperationIds: [] };
    const edge = [
      operation({
        n: 1,
        cash: '0',
        delivery: 'needs_attention',
        lines: [
          { productId: unknownKind, quantityThousandths: '1000' },
          { productId: physicalB, quantityThousandths: '2000' },
        ],
        observation: { verifiedDomains: [], verifiedProducts: [unknownKind] },
      }),
    ];
    expect(() =>
      oracleBuildInventoryProjection(base, edge as unknown as OracleOperation[], kinds),
    ).toThrow();
    expect(
      selectProjectionRelevantOperations(edge, null, kinds).map((op) => op.safeInput!.operationId),
    ).toEqual([opId(1)]);
    expect(buildInventoryProjection(base, edge, kinds)).toEqual({
      shopId: shop,
      quantitiesThousandths: { [physicalB]: '-2000' },
      unresolvedOperationIds: [opId(1)],
    });
    // An unverified product without a reference still fails closed.
    const unverified = [
      operation({
        n: 2,
        cash: '0',
        lines: [{ productId: unknownKind, quantityThousandths: '1000' }],
      }),
    ];
    expect(() => buildInventoryProjection(base, unverified, kinds)).toThrow(
      expect.objectContaining({ name: 'MissingProjectionReferenceError' }),
    );
  });
});

describe('CLS-D1…D5 intentional differences (independently authored expectations)', () => {
  const observation = (
    key: string,
    subjectId: string,
    domains: ('cash' | 'inventory')[],
    products: string[],
    seq = 1,
  ) => ({
    [key]: {
      operationId: opId(1),
      subjectKind: key.split(':')[0],
      subjectId,
      recordId: opId(100 + seq),
      resolutionSeq: seq,
      tier: 'verified',
      classifierVersion: 'rcss.resolution.exposure.v1',
      verifiedDomains: domains,
      verifiedProducts: products,
    },
  });
  const claimId = '24000000-0000-4000-8000-000000000001';
  const both = {
    ...observation(`operation:${opId(1)}`, opId(1), ['inventory'], [physicalA]),
    ...observation(`local_claim:${claimId}`, claimId, ['cash'], []),
  };
  it('CLS-D1 a regression fault on any subject suppresses clearing from every subject', () => {
    const effective = selectEffectiveObservation({
      resolutionObservations: both,
      resolutionObservationFaults: {
        [`local_claim:${claimId}`]: {
          code: 'resolution_regression_observed',
          subjectKind: 'local_claim',
          storedRecordId: null,
          storedSeq: 1,
          incomingRecordId: null,
          incomingSeq: 2,
          firstObservedAt: '2026-10-22T08:00:00.000Z',
        },
      },
    });
    expect(effective).toMatchObject({ source: 'none', verifiedDomains: [], verifiedProducts: [] });
    expect(effective.fault?.code).toBe('resolution_regression_observed');
    const settlement = classifyDeviceSettlement(
      operation({
        n: 1,
        cash: '500',
        lines: [{ productId: physicalA, quantityThousandths: '1000' }],
        delivery: 'needs_attention',
      }),
      {
        inventoryMovementOperationIds: new Set(),
        cashMovementOperationIds: new Set(),
        productKinds: kinds,
      },
    )!;
    expect([
      settlement.cash,
      settlement.countedByDevice,
      settlement.inventoryUnresolvedPhysical,
    ]).toEqual([{ effect: 'present', deltaCents: '500', state: 'outstanding' }, true, true]);
  });
  it("CLS-D2 a conflict fault keeps its subject's frozen stored observation", () => {
    const effective = selectEffectiveObservation({
      resolutionObservations: both,
      resolutionObservationFaults: { [`operation:${opId(1)}`]: 'resolution_observation_conflict' },
    });
    expect([effective.verifiedDomains, effective.verifiedProducts]).toEqual([
      ['cash', 'inventory'],
      [physicalA],
    ]);
    expect(effective.fault?.code).toBe('resolution_observation_conflict');
  });
  it('CLS-D3 a legacy string fault is a regression fault and shows the alarm', () => {
    const effective = selectEffectiveObservation({
      resolutionObservations: both,
      resolutionObservationFault: 'resolution_regression_observed',
    });
    expect(effective).toMatchObject({ source: 'none', verifiedProducts: [] });
    expect(effective.fault?.code).toBe('resolution_regression_observed');
  });
  it('CLS-D4 a legacy single observation contributes only while no keyed observation exists', () => {
    const legacy = {
      operationId: opId(1),
      recordId: opId(200),
      resolutionSeq: 4,
      verifiedDomains: ['cash'],
      verifiedProducts: [],
      classifierVersion: 'rcss.resolution.exposure.v1',
    };
    expect(selectEffectiveObservation({ resolutionObservation: legacy }).verifiedDomains).toEqual([
      'cash',
    ]);
    expect(
      selectEffectiveObservation({
        resolutionObservation: legacy,
        resolutionObservations: observation(
          `operation:${opId(1)}`,
          opId(1),
          ['inventory'],
          [physicalA],
        ),
      }).verifiedDomains,
    ).toEqual(['inventory']);
  });
  it('CLS-D5 movement takes label precedence over verification; the counted cash amount is zero either way', () => {
    const op = operation({
      n: 1,
      cash: '500',
      observation: { verifiedDomains: ['cash'], verifiedProducts: [] },
    });
    const settlement = classifyDeviceSettlement(op, {
      inventoryMovementOperationIds: new Set(),
      cashMovementOperationIds: new Set([opId(1)]),
      productKinds: null,
    })!;
    expect(settlement.cash).toEqual({
      effect: 'present',
      deltaCents: '500',
      state: 'settled_by_movement',
    });
    expect(
      buildCashProjection(
        { shopId: shop, sessionId: current, expectedCents: '0', movementOperationIds: [opId(1)] },
        [op],
      ).currentCashOverlayCents,
    ).toBe('0');
  });
  it('FLT-T5 legacy and malformed fault values read as faults, never healthy; non-v1 classifiers contribute nothing', () => {
    expect(readStoredFault('garbage', 'operation').code).toBe('resolution_regression_observed');
    expect(readStoredFault({ code: 'resolution_observation_conflict' }, 'operation').code).toBe(
      'resolution_regression_observed',
    );
    expect(
      selectEffectiveObservation({
        resolutionObservations: both,
        resolutionObservationFaults: { [`operation:${opId(1)}`]: 42 },
      }).source,
    ).toBe('none');
    expect(
      selectEffectiveObservation({ resolutionObservations: both, resolutionObservationFaults: [] })
        .source,
    ).toBe('none');
    const future = observation(`operation:${opId(1)}`, opId(1), ['cash'], []);
    (future[`operation:${opId(1)}`] as { classifierVersion: string }).classifierVersion =
      'rcss.resolution.exposure.v2';
    expect(selectEffectiveObservation({ resolutionObservations: future })).toMatchObject({
      source: 'none',
      verifiedDomains: [],
    });
    expect(() =>
      selectEffectiveObservation({
        resolutionObservations: { [`operation:${claimId}`]: future[`operation:${opId(1)}`] },
      }),
    ).toThrow(TypeError);
  });
});

// ---------------------------------------------------------------------------------------------
// CLS-T8 (package half): the single-classification projection used by the coordinator equals the
// separately run builders, and the settlements it returns are the classifier's full-context output
// for every operation. The Worker half lives in apps/web/src/offline/projection-settlement.test.ts.
// ---------------------------------------------------------------------------------------------
describe('CLS-T8 buildDeviceProjection agrees with the separate builders', () => {
  it('matches on every generated operation set, including thrown errors and corrections', () => {
    for (let seed = 1; seed <= Number(process.env.CLS_T6_SEEDS ?? 600); seed += 1) {
      const run = generated(seed);
      const inventoryBase = {
        shopId: shop,
        items: [{ productId: physicalA, quantityThousandths: '5000' }],
        movementOperationIds: run.previous.inventory.movementOperationIds,
      };
      const cashBase = {
        shopId: shop,
        sessionId: current,
        expectedCents: run.expected,
        movementOperationIds: run.previous.cash.movementOperationIds,
      };
      const separate = (operations: readonly ProjectionOperation[]) => ({
        inventory: buildInventoryProjection(inventoryBase, operations, run.kinds),
        cash: buildCashProjection(cashBase, operations),
      });
      const strip = (result: ReturnType<typeof buildDeviceProjection>) => ({
        inventory: result.inventory,
        cash: result.cash,
      });
      expect(
        outcomeOf(() =>
          strip(buildDeviceProjection(inventoryBase, cashBase, run.operations, run.kinds)),
        ),
        `seed ${seed}`,
      ).toEqual(outcomeOf(() => separate(run.operations)));
      expect(
        outcomeOf(() =>
          strip(
            buildDeviceProjection(inventoryBase, cashBase, run.operations, run.kinds, {
              selectRelevant: true,
            }),
          ),
        ),
        `seed ${seed} (relevant)`,
      ).toEqual(
        outcomeOf(() =>
          separate(selectProjectionRelevantOperations(run.operations, run.previous, run.kinds)),
        ),
      );
      const full = outcomeOf(
        () => buildDeviceProjection(inventoryBase, cashBase, run.operations, run.kinds).settlements,
      );
      if (!('value' in full)) continue;
      const context = {
        inventoryMovementOperationIds: new Set(run.previous.inventory.movementOperationIds),
        cashMovementOperationIds: new Set(run.previous.cash.movementOperationIds),
        productKinds: run.kinds,
      };
      for (const operation of run.operations)
        expect(full.value.get(operation.safeInput!.operationId) ?? null).toEqual(
          classifyDeviceSettlement(operation, context),
        );
    }
  });
});
