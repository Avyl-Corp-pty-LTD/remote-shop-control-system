/**
 * Sprint 13.4 projection oracle v1 (design Rev 5 §16.2 CLS-T6, §16.2.1, §17.1 G3).
 *
 * Frozen, test-only copy of the accepted Sprint 13.3 builders in `packages/sync/src/projection.ts`:
 * `selectProjectionRelevantOperations`, `projectionProductReferenceIds`, `buildInventoryProjection`
 * and `buildCashProjection`, together with the helpers they call. It was captured at the G3 handover,
 * before any Phase 3 edit. Its SHA-256 is pinned as `projectionOracle.sha256` in
 * `docs/evidence/sprint-13-4-g3-handover/frozen-contract-manifest.json`.
 *
 * Independence (CLS-T9): this file imports nothing. `canonicalizeUuid` is copied from
 * `identifiers.ts`, and the projection types are structural copies of `projection.ts` / `model.ts`.
 * The accepted builders also accept a raw envelope without `safeInput`, which needs the runtime
 * payload schemas of `@avyl/sync-contracts`. Those cannot be imported here, so the oracle covers the
 * sanitized-input path only (`toSanitizedProjectionInput` always supplies `safeInput`). An operation
 * without `safeInput` throws `OracleUnsupportedInputError`. It is never silently filtered.
 *
 * Authority: the oracle is the expected result only for preserved behaviour (single effective
 * observation, no fault). Multi-subject selection, faults, legacy migration and same-refresh
 * application are decided upstream of these builders and are covered by the independently authored
 * subject scenarios below and by CLS-D1…D5 and CLS-T7.
 *
 * Do not edit. Any change requires a design review entry, a re-captured oracle and a re-issued manifest.
 */

// ---------------------------------------------------------------------------------------------
// Structural types (copied; no imports permitted)
// ---------------------------------------------------------------------------------------------

export type OracleBusinessOutcome = 'NONE' | 'ACCEPTED' | 'REJECTED' | 'NEEDS_ATTENTION';
export type OracleDeliveryState =
  | 'QUEUED'
  | 'LEASED'
  | 'AWAITING_DEPENDENCIES'
  | 'DELIVERED'
  | 'LOCAL_RECOVERY';
export type OracleProductKind = 'physical' | 'digital_service';

export interface OracleEffectiveObservation {
  readonly verifiedDomains: readonly ('inventory' | 'cash')[];
  readonly verifiedProducts: readonly string[];
}
export interface OracleSanitizedInput {
  readonly operationId: string;
  readonly shopId: string;
  readonly shopSessionId: string;
  readonly operationType: 'sale.create' | 'expense.record';
  readonly payloadVersion: 2;
  readonly localSequence: number;
  readonly inventoryLines: readonly {
    readonly productId: string;
    readonly quantityThousandths: string;
  }[];
  readonly cashDeltaCents: string;
  readonly resultCode: string | null;
  readonly observedPhysicalDomains: readonly ('inventory' | 'cash')[];
  readonly resolutionObservation?: OracleEffectiveObservation;
}
export interface OracleOperation {
  readonly envelope: unknown;
  readonly safeInput?: OracleSanitizedInput;
  readonly deliveryState: OracleDeliveryState;
  readonly businessOutcome: OracleBusinessOutcome;
  readonly result?: {
    readonly businessOutcome: Exclude<OracleBusinessOutcome, 'NONE'>;
    readonly resultCode: string;
  };
  readonly observedPhysicalDomains?: readonly ('inventory' | 'cash')[];
  readonly resolutionObservation?: OracleEffectiveObservation;
}
export interface OracleInventoryBase {
  readonly shopId: string;
  readonly items: readonly { readonly productId: string; readonly quantityThousandths: string }[];
  readonly movementOperationIds: readonly string[];
}
export interface OracleCashBase {
  readonly shopId: string;
  readonly sessionId: string | null;
  readonly expectedCents: string | null;
  readonly movementOperationIds: readonly string[];
}
export interface OracleInventoryProjection {
  readonly shopId: string;
  readonly quantitiesThousandths: Readonly<Record<string, string>>;
  readonly unresolvedOperationIds: readonly string[];
}
export interface OracleCashProjection {
  readonly shopId: string;
  readonly sessionId: string | null;
  readonly authoritativeCurrentCashCents: string | null;
  readonly currentCashOverlayCents: string;
  readonly projectedCurrentCashCents: string | null;
  readonly currentUnresolvedCashCents: string;
  readonly historicalUnresolvedCashCents: string;
  readonly historicalUnresolvedCashBySession: Readonly<Record<string, string>>;
  readonly unresolvedOperationIds: readonly string[];
}
type OraclePhysicalResolution =
  | 'pending'
  | 'accepted'
  | 'unresolved_physical'
  | 'settled_nonphysical';

export class OracleMissingProjectionReferenceError extends Error {
  constructor() {
    super('Missing projection product-kind reference.');
    this.name = 'MissingProjectionReferenceError';
  }
}
export class OracleDuplicateProjectionOperationError extends TypeError {
  constructor() {
    super('Duplicate operation ID in projection input.');
    this.name = 'DuplicateProjectionOperationError';
  }
}
export class OracleUnsupportedInputError extends TypeError {
  constructor() {
    super('Projection oracle v1 covers the sanitized-input path only.');
    this.name = 'OracleUnsupportedInputError';
  }
}

// ---------------------------------------------------------------------------------------------
// Frozen builders (accepted Sprint 13.3 source, sanitized-input path)
// ---------------------------------------------------------------------------------------------

const RFC_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
function canonicalizeUuid(value: string, field = 'identifier'): string {
  if (typeof value !== 'string' || !RFC_UUID_PATTERN.test(value))
    throw new TypeError(`${field} must be a valid UUID.`);
  return value.toLowerCase();
}

const compareAscii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function requireSafeInput(operation: OracleOperation): OracleSanitizedInput {
  if (!operation.safeInput) throw new OracleUnsupportedInputError();
  return operation.safeInput;
}
function resolutionVerifiesDomain(
  operation: OracleOperation,
  domain: 'cash' | 'inventory',
): boolean {
  return operation.resolutionObservation?.verifiedDomains.includes(domain) === true;
}
function resolutionVerifiesProduct(operation: OracleOperation, productId: string): boolean {
  return operation.resolutionObservation?.verifiedProducts.includes(productId) === true;
}

interface OracleMetadata {
  readonly operationId: string;
  readonly shopId: string;
  readonly shopSessionId: string;
  readonly operationType: string;
  readonly localSequence: number;
}
function metadataOf(operation: OracleOperation): OracleMetadata | null {
  const input = requireSafeInput(operation);
  try {
    if (
      canonicalizeUuid(input.operationId) !== input.operationId ||
      canonicalizeUuid(input.shopId) !== input.shopId ||
      canonicalizeUuid(input.shopSessionId) !== input.shopSessionId ||
      !Number.isSafeInteger(input.localSequence) ||
      input.localSequence < 1
    )
      return null;
    return {
      operationId: input.operationId,
      shopId: input.shopId,
      shopSessionId: input.shopSessionId,
      operationType: input.operationType,
      localSequence: input.localSequence,
    };
  } catch {
    return null;
  }
}
function physicalProductIds(operation: OracleOperation): readonly string[] {
  return [
    ...new Set(
      requireSafeInput(operation).inventoryLines.map((line) =>
        canonicalizeUuid(line.productId, 'productId'),
      ),
    ),
  ].sort(compareAscii);
}
function deriveCashDelta(operation: OracleOperation): string {
  return requireSafeInput(operation).cashDeltaCents;
}
function physicalResolutionPolicy(
  operationType: string,
  outcome: OracleBusinessOutcome,
): OraclePhysicalResolution {
  if (operationType !== 'sale.create' && operationType !== 'expense.record')
    return 'settled_nonphysical';
  if (outcome === 'NONE') return 'pending';
  if (outcome === 'ACCEPTED') return 'accepted';
  if (outcome === 'REJECTED' || outcome === 'NEEDS_ATTENTION') return 'unresolved_physical';
  return 'pending';
}
function derivePhysicalEffects(
  operation: OracleOperation,
  productKinds: ReadonlyMap<string, OracleProductKind>,
): { inventory: { productId: string; deltaThousandths: string }[]; cashDeltaCents: string } | null {
  const input = requireSafeInput(operation);
  const quantities = new Map<string, bigint>();
  for (const line of input.inventoryLines) {
    const productId = canonicalizeUuid(line.productId, 'productId');
    if (!/^([1-9]\d{0,13})$/u.test(line.quantityThousandths)) return null;
    if (!productKinds.has(productId)) throw new OracleMissingProjectionReferenceError();
    if (productKinds.get(productId) !== 'physical') continue;
    quantities.set(productId, (quantities.get(productId) ?? 0n) - BigInt(line.quantityThousandths));
  }
  if (!/^-?(0|[1-9]\d{0,18})$/u.test(input.cashDeltaCents)) return null;
  return {
    inventory: [...quantities.entries()]
      .sort(([a], [b]) => compareAscii(a, b))
      .map(([productId, amount]) => ({ productId, deltaThousandths: amount.toString() })),
    cashDeltaCents: input.cashDeltaCents,
  };
}
function operationIdOf(envelope: unknown): string | null {
  if (!envelope || typeof envelope !== 'object') return null;
  try {
    return canonicalizeUuid(
      String((envelope as Record<string, unknown>).operationId),
      'operationId',
    );
  } catch {
    return null;
  }
}
function operationIdFor(operation: OracleOperation): string | null {
  return metadataOf(operation)?.operationId ?? operationIdOf(operation.envelope);
}
function outcomeOf(operation: OracleOperation): OracleBusinessOutcome {
  return operation.result?.businessOutcome ?? operation.businessOutcome;
}
function ordered(operations: readonly OracleOperation[]): OracleOperation[] {
  const seen = new Set<string>();
  const valid = operations.map((operation) => {
    const id = operationIdFor(operation);
    if (!id) return { operation, id: null };
    if (seen.has(id)) throw new OracleDuplicateProjectionOperationError();
    seen.add(id);
    return { operation, id };
  });
  return valid
    .sort((a, b) => {
      const as = metadataOf(a.operation)?.localSequence ?? Number.MAX_SAFE_INTEGER;
      const bs = metadataOf(b.operation)?.localSequence ?? Number.MAX_SAFE_INTEGER;
      return as - bs || compareAscii(a.id ?? '', b.id ?? '');
    })
    .map(({ operation }) => operation);
}
function isPhysicalUnresolved(operation: OracleOperation): boolean {
  const metadata = metadataOf(operation);
  return (
    physicalResolutionPolicy(String(metadata?.operationType ?? ''), outcomeOf(operation)) ===
    'unresolved_physical'
  );
}

export function oracleSelectProjectionRelevantOperations(
  operations: readonly OracleOperation[],
  previous: {
    readonly inventory: { readonly movementOperationIds: readonly string[] };
    readonly cash: { readonly movementOperationIds: readonly string[] };
  } | null,
  productKinds: ReadonlyMap<string, OracleProductKind> = new Map(),
): readonly OracleOperation[] {
  const inventoryObserved = new Set(previous?.inventory.movementOperationIds ?? []);
  const cashObserved = new Set(previous?.cash.movementOperationIds ?? []);
  return ordered(operations).filter((operation) => {
    const id = operationIdFor(operation);
    if (!id) return false;
    const productIds = physicalProductIds(operation).filter(
      (productId) => !resolutionVerifiesProduct(operation, productId),
    );
    const cashDelta = deriveCashDelta(operation);
    const stored = operation.observedPhysicalDomains ?? [];
    const hasInventoryProof = inventoryObserved.has(id) || stored.includes('inventory');
    const hasCashEffect = cashDelta !== '0';
    const hasCashProof =
      cashObserved.has(id) ||
      stored.includes('cash') ||
      resolutionVerifiesDomain(operation, 'cash');
    const cashUnsettled = hasCashEffect && !hasCashProof;
    if (hasInventoryProof && !cashUnsettled) return false;
    let inventoryUnsettled = false;
    if (productIds.length > 0 && !hasInventoryProof) {
      if (productIds.some((productId) => !productKinds.has(productId))) return true;
      const effects = derivePhysicalEffects(operation, productKinds);
      inventoryUnsettled = (effects?.inventory ?? []).some(
        (effect) => !resolutionVerifiesProduct(operation, effect.productId),
      );
    }
    return inventoryUnsettled || cashUnsettled;
  });
}

export function oracleProjectionProductReferenceIds(
  operations: readonly OracleOperation[],
  previous: { readonly inventory: { readonly movementOperationIds: readonly string[] } } | null,
): readonly string[] {
  const inventoryObserved = new Set(previous?.inventory.movementOperationIds ?? []);
  const ids = new Set<string>();
  for (const operation of ordered(operations)) {
    const id = operationIdFor(operation);
    if (!id) continue;
    if (inventoryObserved.has(id) || operation.observedPhysicalDomains?.includes('inventory'))
      continue;
    for (const productId of physicalProductIds(operation)) {
      if (resolutionVerifiesProduct(operation, productId)) continue;
      ids.add(productId);
    }
  }
  return [...ids].sort(compareAscii);
}

export function oracleBuildInventoryProjection(
  base: OracleInventoryBase,
  operations: readonly OracleOperation[],
  productKinds: ReadonlyMap<string, OracleProductKind> = new Map(),
): OracleInventoryProjection {
  const shopId = canonicalizeUuid(base.shopId, 'base.shopId');
  const quantities = new Map<string, bigint>();
  for (const item of base.items) {
    const productId = canonicalizeUuid(item.productId, 'base.productId');
    if (!/^-?(0|[1-9]\d*)$/u.test(item.quantityThousandths))
      throw new TypeError('Invalid inventory base quantity.');
    quantities.set(productId, BigInt(item.quantityThousandths));
  }
  const observed = new Set(
    base.movementOperationIds.map((id) => canonicalizeUuid(id, 'movementOperationId')),
  );
  const unresolved = new Set<string>();
  for (const local of ordered(operations)) {
    const metadata = metadataOf(local);
    const operationId = operationIdFor(local);
    if (!metadata || metadata.shopId !== shopId || !operationId) continue;
    const inventoryObserved =
      observed.has(operationId) || local.observedPhysicalDomains?.includes('inventory') === true;
    if (inventoryObserved) continue;
    const effects = derivePhysicalEffects(local, productKinds);
    if (!effects) continue;
    const anyInventory = effects.inventory.length > 0;
    for (const effect of effects.inventory) {
      if (resolutionVerifiesProduct(local, effect.productId)) continue;
      quantities.set(
        effect.productId,
        (quantities.get(effect.productId) ?? 0n) + BigInt(effect.deltaThousandths),
      );
    }
    const unresolvedInventory = effects.inventory.some(
      (effect) => !resolutionVerifiesProduct(local, effect.productId),
    );
    if (anyInventory && unresolvedInventory && isPhysicalUnresolved(local))
      unresolved.add(operationId);
  }
  return {
    shopId,
    quantitiesThousandths: Object.fromEntries(
      [...quantities.entries()]
        .sort(([a], [b]) => compareAscii(a, b))
        .map(([id, qty]) => [id, qty.toString()]),
    ),
    unresolvedOperationIds: [...unresolved].sort(compareAscii),
  };
}

export function oracleBuildCashProjection(
  base: OracleCashBase,
  operations: readonly OracleOperation[],
): OracleCashProjection {
  const shopId = canonicalizeUuid(base.shopId, 'base.shopId');
  const sessionId = base.sessionId ? canonicalizeUuid(base.sessionId, 'base.sessionId') : null;
  if (base.expectedCents !== null && !/^-?(0|[1-9]\d*)$/u.test(base.expectedCents))
    throw new TypeError('Invalid cash base amount.');
  const observed = new Set(
    base.movementOperationIds.map((id) => canonicalizeUuid(id, 'movementOperationId')),
  );
  let currentOverlay = 0n;
  let currentUnresolved = 0n;
  let historicalTotal = 0n;
  const historical = new Map<string, bigint>();
  const unresolved = new Set<string>();
  for (const local of ordered(operations)) {
    const metadata = metadataOf(local);
    const operationId = operationIdFor(local);
    if (!metadata || metadata.shopId !== shopId || !operationId) continue;
    const effect = BigInt(deriveCashDelta(local));
    if (effect === 0n) continue;
    if (resolutionVerifiesDomain(local, 'cash')) continue;
    const resolution = physicalResolutionPolicy(metadata.operationType, outcomeOf(local));
    if (observed.has(operationId) || local.observedPhysicalDomains?.includes('cash') === true)
      continue;
    const unresolvedPhysical =
      resolution === 'unresolved_physical' || local.deliveryState === 'LOCAL_RECOVERY';
    const localSession = canonicalizeUuid(metadata.shopSessionId, 'shopSessionId');
    if (sessionId && localSession === sessionId) {
      currentOverlay += effect;
      if (unresolvedPhysical) currentUnresolved += effect;
    } else {
      historicalTotal += effect;
      historical.set(localSession, (historical.get(localSession) ?? 0n) + effect);
    }
    if (unresolvedPhysical || resolution === 'pending' || resolution === 'accepted')
      unresolved.add(operationId);
  }
  return {
    shopId,
    sessionId,
    authoritativeCurrentCashCents: base.expectedCents,
    currentCashOverlayCents: currentOverlay.toString(),
    projectedCurrentCashCents:
      base.expectedCents === null ? null : (BigInt(base.expectedCents) + currentOverlay).toString(),
    currentUnresolvedCashCents: currentUnresolved.toString(),
    historicalUnresolvedCashCents: historicalTotal.toString(),
    historicalUnresolvedCashBySession: Object.fromEntries(
      [...historical.entries()]
        .sort(([a], [b]) => compareAscii(a, b))
        .map(([id, amount]) => [id, amount.toString()]),
    ),
    unresolvedOperationIds: [...unresolved].sort(compareAscii),
  };
}

// ---------------------------------------------------------------------------------------------
// Frozen acceptance scenarios
//
// `canonicalFacts` are server facts: inventory and cash bases with their movement operation ids,
// product kinds, and the verified sets delivered by `worker_resolution_observations`.
// `deviceFacts` are local outbox rows. `expected` holds derived views written by hand from the
// accepted contracts. They are never computed by the oracle or the implementation.
// ---------------------------------------------------------------------------------------------

export const ORACLE_IDS = Object.freeze({
  shop: '10000000-0000-4000-8000-000000000001',
  currentSession: '11000000-0000-4000-8000-000000000001',
  historicalSession: '11000000-0000-4000-8000-000000000002',
  productA: '70000000-0000-4000-8000-00000000000a',
  productB: '70000000-0000-4000-8000-00000000000b',
  service: '70000000-0000-4000-8000-00000000000c',
  op1: '40000000-0000-4000-8000-000000000001',
  op2: '40000000-0000-4000-8000-000000000002',
  op3: '40000000-0000-4000-8000-000000000003',
  op4: '40000000-0000-4000-8000-000000000004',
  op5: '40000000-0000-4000-8000-000000000005',
  op6: '40000000-0000-4000-8000-000000000006',
  op7: '40000000-0000-4000-8000-000000000007',
  op8: '40000000-0000-4000-8000-000000000008',
  op9: '40000000-0000-4000-8000-000000000009',
  claim1: '90000000-0000-4000-8000-000000000001',
  claim2: '90000000-0000-4000-8000-000000000002',
  record1: '50000000-0000-4000-8000-000000000001',
  record2: '50000000-0000-4000-8000-000000000002',
  record3: '50000000-0000-4000-8000-000000000003',
  record4: '50000000-0000-4000-8000-000000000004',
  record5: '50000000-0000-4000-8000-000000000005',
});
const I = ORACLE_IDS;

export interface DeviceOperationFact {
  readonly operationId: string;
  readonly operationType: 'sale.create' | 'expense.record';
  readonly localSequence: number;
  readonly sessionId: string;
  readonly lines: readonly { readonly productId: string; readonly quantityThousandths: string }[];
  readonly cashDeltaCents: string;
  readonly deliveryState: OracleDeliveryState;
  readonly businessOutcome: OracleBusinessOutcome;
  readonly observedPhysicalDomains?: readonly ('inventory' | 'cash')[];
  /** Effective verified sets after subject selection (canonical facts delivered to this row). */
  readonly effectiveObservation?: OracleEffectiveObservation;
}
export interface ProjectionOracleScenario {
  readonly id: string;
  readonly contract: string;
  readonly canonicalFacts: {
    readonly inventoryItems: readonly {
      readonly productId: string;
      readonly quantityThousandths: string;
    }[];
    readonly inventoryMovementOperationIds: readonly string[];
    readonly cashSessionId: string | null;
    readonly cashExpectedCents: string | null;
    readonly cashMovementOperationIds: readonly string[];
    readonly productKinds: readonly (readonly [string, OracleProductKind])[];
  };
  readonly deviceFacts: readonly DeviceOperationFact[];
  readonly expected:
    | {
        readonly kind: 'views';
        readonly relevantOperationIds: readonly string[];
        readonly productReferenceIds: readonly string[];
        readonly inventory: Omit<OracleInventoryProjection, 'shopId'>;
        readonly cash: Omit<OracleCashProjection, 'shopId'>;
      }
    | {
        readonly kind: 'throws';
        readonly builder: 'inventory' | 'all';
        readonly errorName: string;
      };
}

/** Builds the sanitized projection operation exactly as `toSanitizedProjectionInput` shapes it. */
export function toOracleOperation(fact: DeviceOperationFact): OracleOperation {
  const domains = [...new Set(fact.observedPhysicalDomains ?? [])].sort();
  const safeInput: OracleSanitizedInput = {
    operationId: fact.operationId,
    shopId: I.shop,
    shopSessionId: fact.sessionId,
    operationType: fact.operationType,
    payloadVersion: 2,
    localSequence: fact.localSequence,
    inventoryLines: fact.lines,
    cashDeltaCents: fact.cashDeltaCents,
    resultCode: null,
    observedPhysicalDomains: domains,
    ...(fact.effectiveObservation ? { resolutionObservation: fact.effectiveObservation } : {}),
  };
  return {
    envelope: {
      operationId: fact.operationId,
      shopId: I.shop,
      shopSessionId: fact.sessionId,
      operationType: fact.operationType,
      localSequence: fact.localSequence,
    },
    safeInput,
    deliveryState: fact.deliveryState,
    businessOutcome: fact.businessOutcome,
    ...(fact.effectiveObservation ? { resolutionObservation: fact.effectiveObservation } : {}),
    ...(domains.length ? { observedPhysicalDomains: domains } : {}),
  };
}

const baseFacts = {
  inventoryItems: [
    { productId: I.productA, quantityThousandths: '10000' },
    { productId: I.productB, quantityThousandths: '5000' },
  ],
  inventoryMovementOperationIds: [],
  cashSessionId: I.currentSession,
  cashExpectedCents: '1000',
  cashMovementOperationIds: [],
  productKinds: [
    [I.productA, 'physical'],
    [I.productB, 'physical'],
    [I.service, 'digital_service'],
  ],
} as const satisfies ProjectionOracleScenario['canonicalFacts'];

const pendingSale: DeviceOperationFact = {
  operationId: I.op1,
  operationType: 'sale.create',
  localSequence: 1,
  sessionId: I.currentSession,
  lines: [{ productId: I.productA, quantityThousandths: '1000' }],
  cashDeltaCents: '500',
  deliveryState: 'QUEUED',
  businessOutcome: 'NONE',
};
const needsAttentionSale: DeviceOperationFact = {
  operationId: I.op3,
  operationType: 'sale.create',
  localSequence: 3,
  sessionId: I.currentSession,
  lines: [{ productId: I.productA, quantityThousandths: '2000' }],
  cashDeltaCents: '300',
  deliveryState: 'DELIVERED',
  businessOutcome: 'NEEDS_ATTENTION',
};
const localRecoveryExpense: DeviceOperationFact = {
  operationId: I.op6,
  operationType: 'expense.record',
  localSequence: 6,
  sessionId: I.currentSession,
  lines: [],
  cashDeltaCents: '-250',
  deliveryState: 'LOCAL_RECOVERY',
  businessOutcome: 'NONE',
};
const historicalRejectedExpense: DeviceOperationFact = {
  operationId: I.op8,
  operationType: 'expense.record',
  localSequence: 8,
  sessionId: I.historicalSession,
  lines: [],
  cashDeltaCents: '-100',
  deliveryState: 'DELIVERED',
  businessOutcome: 'REJECTED',
};
const unchangedInventory = { [I.productA]: '10000', [I.productB]: '5000' };
const noCash = {
  sessionId: I.currentSession,
  authoritativeCurrentCashCents: '1000',
  currentCashOverlayCents: '0',
  projectedCurrentCashCents: '1000',
  currentUnresolvedCashCents: '0',
  historicalUnresolvedCashCents: '0',
  historicalUnresolvedCashBySession: {},
  unresolvedOperationIds: [],
} as const;

export const PROJECTION_ORACLE_V1_SCENARIOS: readonly ProjectionOracleScenario[] = [
  {
    id: 'PRJ-01 pending device sale stays counted and pending',
    contract: '13.3 §13 (no clearing without proof); C-5 pending policy',
    canonicalFacts: baseFacts,
    deviceFacts: [pendingSale],
    expected: {
      kind: 'views',
      relevantOperationIds: [I.op1],
      productReferenceIds: [I.productA],
      inventory: {
        quantitiesThousandths: { [I.productA]: '9000', [I.productB]: '5000' },
        unresolvedOperationIds: [],
      },
      cash: {
        ...noCash,
        currentCashOverlayCents: '500',
        projectedCurrentCashCents: '1500',
        unresolvedOperationIds: [I.op1],
      },
    },
  },
  {
    id: 'PRJ-02 canonical movement settles both domains',
    contract: 'C-2/C-4/C-6 movement inclusion proof',
    canonicalFacts: {
      ...baseFacts,
      inventoryMovementOperationIds: [I.op2],
      cashMovementOperationIds: [I.op2],
    },
    deviceFacts: [
      {
        ...pendingSale,
        operationId: I.op2,
        localSequence: 2,
        deliveryState: 'DELIVERED',
        businessOutcome: 'ACCEPTED',
      },
    ],
    expected: {
      kind: 'views',
      relevantOperationIds: [],
      productReferenceIds: [],
      inventory: { quantitiesThousandths: unchangedInventory, unresolvedOperationIds: [] },
      cash: noCash,
    },
  },
  {
    id: 'PRJ-03 needs-attention sale without proof stays counted as unresolved physical',
    contract: '13.3 §13; C-5 unresolved_physical',
    canonicalFacts: baseFacts,
    deviceFacts: [needsAttentionSale],
    expected: {
      kind: 'views',
      relevantOperationIds: [I.op3],
      productReferenceIds: [I.productA],
      inventory: {
        quantitiesThousandths: { [I.productA]: '8000', [I.productB]: '5000' },
        unresolvedOperationIds: [I.op3],
      },
      cash: {
        ...noCash,
        currentCashOverlayCents: '300',
        projectedCurrentCashCents: '1300',
        currentUnresolvedCashCents: '300',
        unresolvedOperationIds: [I.op3],
      },
    },
  },
  {
    id: 'PRJ-04 verified effects clear exactly the verified product and cash',
    contract: '13.3 §13 effect removal: verified rows only; goods per product',
    canonicalFacts: baseFacts,
    deviceFacts: [
      {
        operationId: I.op4,
        operationType: 'sale.create',
        localSequence: 4,
        sessionId: I.currentSession,
        lines: [
          { productId: I.productA, quantityThousandths: '1000' },
          { productId: I.productB, quantityThousandths: '1000' },
        ],
        cashDeltaCents: '400',
        deliveryState: 'DELIVERED',
        businessOutcome: 'NEEDS_ATTENTION',
        effectiveObservation: { verifiedDomains: ['cash'], verifiedProducts: [I.productA] },
      },
    ],
    expected: {
      kind: 'views',
      relevantOperationIds: [I.op4],
      productReferenceIds: [I.productB],
      inventory: {
        quantitiesThousandths: { [I.productA]: '10000', [I.productB]: '4000' },
        unresolvedOperationIds: [I.op4],
      },
      cash: noCash,
    },
  },
  {
    id: 'PRJ-05 union of independently verified subjects clears the whole device effect',
    contract:
      '13.4 §9.4 union basis; 13.3 F-10 (operation subject verifies A, claim subject verifies cash)',
    canonicalFacts: baseFacts,
    deviceFacts: [
      {
        operationId: I.op5,
        operationType: 'sale.create',
        localSequence: 5,
        sessionId: I.currentSession,
        lines: [{ productId: I.productA, quantityThousandths: '1000' }],
        cashDeltaCents: '200',
        deliveryState: 'DELIVERED',
        businessOutcome: 'NEEDS_ATTENTION',
        effectiveObservation: {
          verifiedDomains: ['cash', 'inventory'],
          verifiedProducts: [I.productA],
        },
      },
    ],
    expected: {
      kind: 'views',
      relevantOperationIds: [],
      productReferenceIds: [],
      inventory: { quantitiesThousandths: unchangedInventory, unresolvedOperationIds: [] },
      cash: noCash,
    },
  },
  {
    id: 'PRJ-06 LOCAL_RECOVERY (including revoked-actor preservation) keeps cash counted as unresolved',
    contract:
      'C-6 LOCAL_RECOVERY unresolved; 13.4 §8.4 revoked_preservation_unavailable rows stay counted',
    canonicalFacts: baseFacts,
    deviceFacts: [localRecoveryExpense],
    expected: {
      kind: 'views',
      relevantOperationIds: [I.op6],
      productReferenceIds: [],
      inventory: { quantitiesThousandths: unchangedInventory, unresolvedOperationIds: [] },
      cash: {
        ...noCash,
        currentCashOverlayCents: '-250',
        projectedCurrentCashCents: '750',
        currentUnresolvedCashCents: '-250',
        unresolvedOperationIds: [I.op6],
      },
    },
  },
  {
    id: 'PRJ-07 F-16 asymmetry: LOCAL_RECOVERY goods counted, not listed unresolved by the inventory builder',
    contract: 'F-16 preserved exactly (C-4 policy only)',
    canonicalFacts: baseFacts,
    deviceFacts: [
      {
        operationId: I.op7,
        operationType: 'sale.create',
        localSequence: 7,
        sessionId: I.currentSession,
        lines: [{ productId: I.productB, quantityThousandths: '1000' }],
        cashDeltaCents: '0',
        deliveryState: 'LOCAL_RECOVERY',
        businessOutcome: 'NONE',
      },
    ],
    expected: {
      kind: 'views',
      relevantOperationIds: [I.op7],
      productReferenceIds: [I.productB],
      inventory: {
        quantitiesThousandths: { [I.productA]: '10000', [I.productB]: '4000' },
        unresolvedOperationIds: [],
      },
      cash: noCash,
    },
  },
  {
    id: 'PRJ-08 historical-session rejection is reported by session, not in the current overlay',
    contract: 'C-6 current versus historical session',
    canonicalFacts: baseFacts,
    deviceFacts: [historicalRejectedExpense],
    expected: {
      kind: 'views',
      relevantOperationIds: [I.op8],
      productReferenceIds: [],
      inventory: { quantitiesThousandths: unchangedInventory, unresolvedOperationIds: [] },
      cash: {
        ...noCash,
        historicalUnresolvedCashCents: '-100',
        historicalUnresolvedCashBySession: { [I.historicalSession]: '-100' },
        unresolvedOperationIds: [I.op8],
      },
    },
  },
  {
    id: 'PRJ-09 digital service with card tender has no device-projected effect',
    contract:
      'C-3 references requested before kinds; non-physical kinds drop out; zero cash skipped',
    canonicalFacts: baseFacts,
    deviceFacts: [
      {
        operationId: I.op9,
        operationType: 'sale.create',
        localSequence: 9,
        sessionId: I.currentSession,
        lines: [{ productId: I.service, quantityThousandths: '1000' }],
        cashDeltaCents: '0',
        deliveryState: 'DELIVERED',
        businessOutcome: 'NEEDS_ATTENTION',
      },
    ],
    expected: {
      kind: 'views',
      relevantOperationIds: [],
      productReferenceIds: [I.service],
      inventory: { quantitiesThousandths: unchangedInventory, unresolvedOperationIds: [] },
      cash: noCash,
    },
  },
  {
    id: 'PRJ-10 missing product kind fails closed',
    contract: 'C-4 MissingProjectionReferenceError',
    canonicalFacts: { ...baseFacts, productKinds: [[I.productB, 'physical']] },
    deviceFacts: [pendingSale],
    expected: {
      kind: 'throws',
      builder: 'inventory',
      errorName: 'MissingProjectionReferenceError',
    },
  },
  {
    id: 'PRJ-11 offline/replay convergence: mixed set in any input order',
    contract: 'ordering by local sequence; deterministic derivation',
    canonicalFacts: baseFacts,
    deviceFacts: [historicalRejectedExpense, localRecoveryExpense, needsAttentionSale, pendingSale],
    expected: {
      kind: 'views',
      relevantOperationIds: [I.op1, I.op3, I.op6, I.op8],
      productReferenceIds: [I.productA],
      inventory: {
        quantitiesThousandths: { [I.productA]: '7000', [I.productB]: '5000' },
        unresolvedOperationIds: [I.op3],
      },
      cash: {
        ...noCash,
        currentCashOverlayCents: '550',
        projectedCurrentCashCents: '1550',
        currentUnresolvedCashCents: '50',
        historicalUnresolvedCashCents: '-100',
        historicalUnresolvedCashBySession: { [I.historicalSession]: '-100' },
        unresolvedOperationIds: [I.op1, I.op3, I.op6, I.op8],
      },
    },
  },
  {
    id: 'PRJ-12 a replayed duplicate operation id is refused',
    contract: 'DuplicateProjectionOperationError',
    canonicalFacts: baseFacts,
    deviceFacts: [pendingSale, { ...pendingSale, localSequence: 2 }],
    expected: { kind: 'throws', builder: 'all', errorName: 'DuplicateProjectionOperationError' },
  },
];

// ---------------------------------------------------------------------------------------------
// Frozen F-10 subject scenarios (accepted 13.3 contract; equal to the 13.4 target behaviour)
//
// These pin behaviour that the accepted Sprint 13.3 source and the frozen 13.4 design agree on.
// The Phase 3 corrections in which the two differ are excluded and listed in the manifest:
// unparseable fault values (FLT-T5), structured fault shape, legacy-fault stickiness (F-11),
// same-refresh application (F-14 / CLS-T7) and the settlement labels (CLS-D5).
// ---------------------------------------------------------------------------------------------

export interface SubjectObservationFact {
  readonly subjectKind: 'operation' | 'local_claim';
  readonly subjectId: string;
  readonly recordId: string;
  readonly resolutionSeq: number;
  readonly tier: 'verified' | 'acknowledged' | 'unresolved';
  readonly verifiedDomains: readonly ('inventory' | 'cash')[];
  readonly verifiedProducts: readonly string[];
}
export type SubjectFaultCode = 'resolution_observation_conflict' | 'resolution_regression_observed';
/** Pre-F-10 single observation without subject identity. */
export interface LegacyObservationFact {
  readonly operationId: string;
  readonly recordId: string;
  readonly resolutionSeq: number;
  readonly verifiedDomains: readonly ('inventory' | 'cash')[];
  readonly verifiedProducts: readonly string[];
  readonly classifierVersion: 'rcss.resolution.exposure.v1';
}

/** Effective verified sets derived from a stored row (projection-input layer). */
export interface SubjectSelectionScenario {
  readonly id: string;
  readonly contract: string;
  readonly storedRow: {
    readonly subjects: readonly SubjectObservationFact[];
    readonly subjectFaults?: Readonly<Record<string, SubjectFaultCode>>;
    readonly legacyObservation?: LegacyObservationFact;
    readonly legacyRegressionFault?: true;
  };
  readonly expected: {
    readonly verifiedDomains: readonly ('inventory' | 'cash')[];
    readonly verifiedProducts: readonly string[];
  };
}

/** Canonical deliveries merged into the device row (merge layer). */
export interface SubjectMergeScenario {
  readonly id: string;
  readonly contract: string;
  readonly initialLegacyObservation?: LegacyObservationFact;
  readonly binding?: 'active' | 'revoked' | 'other_actor_row';
  readonly deliveries: readonly (readonly SubjectObservationFact[])[];
  readonly expected:
    | {
        readonly kind: 'stored';
        /** Per-delivery alarm codes, in delivery order; null when the observation was accepted or ignored. */
        readonly alarms: readonly (readonly (string | null)[])[];
        readonly stored: Readonly<
          Record<string, { readonly resolutionSeq: number; readonly recordId: string }>
        >;
        readonly faults: Readonly<Record<string, SubjectFaultCode>>;
        readonly legacyRetained: boolean;
      }
    | { readonly kind: 'refused'; readonly reason: 'scope' | 'schema' };
}

const opKey = `operation:${I.op1}`;
const claimKey = `local_claim:${I.claim1}`;
const opSubject = (
  seq: number,
  recordId: string,
  products: readonly string[] = [I.productA],
  domains: readonly ('inventory' | 'cash')[] = ['inventory'],
): SubjectObservationFact => ({
  subjectKind: 'operation',
  subjectId: I.op1,
  recordId,
  resolutionSeq: seq,
  tier: 'verified',
  verifiedDomains: domains,
  verifiedProducts: products,
});
const claimSubject = (
  seq: number,
  recordId: string,
  domains: readonly ('inventory' | 'cash')[] = ['cash'],
  products: readonly string[] = [],
): SubjectObservationFact => ({
  subjectKind: 'local_claim',
  subjectId: I.claim1,
  recordId,
  resolutionSeq: seq,
  tier: 'verified',
  verifiedDomains: domains,
  verifiedProducts: products,
});

export const SUBJECT_SELECTION_V1_SCENARIOS: readonly SubjectSelectionScenario[] = [
  {
    id: 'SEL-01 operation and claim subjects sharing an operationId are unioned',
    contract: '13.3n F-10; 13.4 §9.4 client contract 6; §8.3.1 step 1 rule 4',
    storedRow: { subjects: [opSubject(1, I.record1), claimSubject(1, I.record2)] },
    expected: { verifiedDomains: ['cash', 'inventory'], verifiedProducts: [I.productA] },
  },
  {
    id: 'SEL-02 the same product verified by both subjects clears once',
    contract: '13.4 §9.4 clearing is set membership',
    storedRow: {
      subjects: [opSubject(3, I.record1), claimSubject(1, I.record2, ['inventory'], [I.productA])],
    },
    expected: { verifiedDomains: ['inventory'], verifiedProducts: [I.productA] },
  },
  {
    id: 'SEL-03 a regression fault on any subject suppresses clearing from every subject',
    contract: '13.3 §13 M6; 13.4 §9.3 no bypass; FLT-T10 / CLS-D1',
    storedRow: {
      subjects: [opSubject(1, I.record1), claimSubject(1, I.record2)],
      subjectFaults: { [claimKey]: 'resolution_regression_observed' },
    },
    expected: { verifiedDomains: [], verifiedProducts: [] },
  },
  {
    id: "SEL-04 a conflict fault freezes only that subject's stored observation",
    contract: '13.3 §13 M4 keep stored; 13.4 §9.3; CLS-D2',
    storedRow: {
      subjects: [opSubject(1, I.record1), claimSubject(1, I.record2)],
      subjectFaults: { [opKey]: 'resolution_observation_conflict' },
    },
    expected: { verifiedDomains: ['cash', 'inventory'], verifiedProducts: [I.productA] },
  },
  {
    id: 'SEL-05 a legacy regression fault string suppresses clearing',
    contract: '13.4 §9.3 legacy compatibility; CLS-D3',
    storedRow: { subjects: [opSubject(1, I.record1)], legacyRegressionFault: true },
    expected: { verifiedDomains: [], verifiedProducts: [] },
  },
  {
    id: 'SEL-06 a legacy single observation contributes only while no keyed observation exists',
    contract: '13.4 §8.3.1 step 1 rule 3',
    storedRow: {
      subjects: [],
      legacyObservation: {
        operationId: I.op1,
        recordId: I.record1,
        resolutionSeq: 1,
        verifiedDomains: ['cash'],
        verifiedProducts: [],
        classifierVersion: 'rcss.resolution.exposure.v1',
      },
    },
    expected: { verifiedDomains: ['cash'], verifiedProducts: [] },
  },
  {
    id: 'SEL-07 a legacy single observation is never unioned with keyed observations',
    contract: '13.4 §9.4 client contract 5',
    storedRow: {
      subjects: [opSubject(1, I.record1)],
      legacyObservation: {
        operationId: I.op1,
        recordId: I.record5,
        resolutionSeq: 1,
        verifiedDomains: ['cash'],
        verifiedProducts: [],
        classifierVersion: 'rcss.resolution.exposure.v1',
      },
    },
    expected: { verifiedDomains: ['inventory'], verifiedProducts: [I.productA] },
  },
  {
    id: 'SEL-08 unresolved tiers (unknown / integrity exposure, acknowledgement) clear nothing',
    contract:
      '13.3 §3.4 + L-04: unknown/integrity never verify; §13 acknowledged/unresolved never clear',
    storedRow: {
      subjects: [
        {
          subjectKind: 'operation',
          subjectId: I.op1,
          recordId: I.record1,
          resolutionSeq: 2,
          tier: 'acknowledged',
          verifiedDomains: [],
          verifiedProducts: [],
        },
        {
          subjectKind: 'local_claim',
          subjectId: I.claim1,
          recordId: I.record2,
          resolutionSeq: 1,
          tier: 'unresolved',
          verifiedDomains: [],
          verifiedProducts: [],
        },
      ],
    },
    expected: { verifiedDomains: [], verifiedProducts: [] },
  },
];

export const SUBJECT_MERGE_V1_SCENARIOS: readonly SubjectMergeScenario[] = [
  {
    id: 'MRG-01 operation and claim subjects at sequence 1 are stored separately without a fault',
    contract: '13.3n F-10; OBS-T1',
    deliveries: [[opSubject(1, I.record1), claimSubject(1, I.record2)]],
    expected: {
      kind: 'stored',
      alarms: [[null, null]],
      stored: {
        [opKey]: { resolutionSeq: 1, recordId: I.record1 },
        [claimKey]: { resolutionSeq: 1, recordId: I.record2 },
      },
      faults: {},
      legacyRetained: false,
    },
  },
  {
    id: 'MRG-02 independent subject sequences are never compared',
    contract: '13.4 §9.4 client contract 3; OBS-T2 / J-T34',
    deliveries: [[opSubject(3, I.record1), claimSubject(1, I.record2)]],
    expected: {
      kind: 'stored',
      alarms: [[null, null]],
      stored: {
        [opKey]: { resolutionSeq: 3, recordId: I.record1 },
        [claimKey]: { resolutionSeq: 1, recordId: I.record2 },
      },
      faults: {},
      legacyRetained: false,
    },
  },
  {
    id: 'MRG-03 repeated delivery of the same batch is idempotent (offline replay convergence)',
    contract: '13.3 §13 M3',
    deliveries: [
      [opSubject(1, I.record1), claimSubject(1, I.record2)],
      [opSubject(1, I.record1), claimSubject(1, I.record2)],
    ],
    expected: {
      kind: 'stored',
      alarms: [
        [null, null],
        [null, null],
      ],
      stored: {
        [opKey]: { resolutionSeq: 1, recordId: I.record1 },
        [claimKey]: { resolutionSeq: 1, recordId: I.record2 },
      },
      faults: {},
      legacyRetained: false,
    },
  },
  {
    id: 'MRG-04 out-of-order delivery converges on the higher sequence',
    contract: '13.3 §13 M2/M5',
    deliveries: [[opSubject(2, I.record3, [I.productA, I.productB])], [opSubject(1, I.record1)]],
    expected: {
      kind: 'stored',
      alarms: [[null], [null]],
      stored: { [opKey]: { resolutionSeq: 2, recordId: I.record3 } },
      faults: {},
      legacyRetained: false,
    },
  },
  {
    id: 'MRG-05 a genuine same-subject conflict faults only that subject',
    contract: '13.3 §13 M4; OBS-T3; FLT-T1',
    deliveries: [
      [opSubject(1, I.record1), claimSubject(1, I.record2)],
      [opSubject(1, I.record3)],
      [claimSubject(2, I.record4, ['cash', 'inventory'], [I.productB])],
    ],
    expected: {
      kind: 'stored',
      alarms: [[null, null], ['resolution_observation_conflict'], [null]],
      stored: {
        [opKey]: { resolutionSeq: 1, recordId: I.record1 },
        [claimKey]: { resolutionSeq: 2, recordId: I.record4 },
      },
      faults: { [opKey]: 'resolution_observation_conflict' },
      legacyRetained: false,
    },
  },
  {
    id: 'MRG-06 a regression fault is sticky: a later superset is not merged',
    contract: '13.3 §13 M6; 13.4 §9.3 merge rejection; FLT-T2 / FLT-T4',
    deliveries: [
      [opSubject(1, I.record1)],
      [opSubject(2, I.record3, [], [])],
      [opSubject(3, I.record4, [I.productA, I.productB])],
    ],
    expected: {
      kind: 'stored',
      alarms: [[null], ['resolution_regression_observed'], ['resolution_observation_faulted']],
      stored: { [opKey]: { resolutionSeq: 1, recordId: I.record1 } },
      faults: { [opKey]: 'resolution_regression_observed' },
      legacyRetained: false,
    },
  },
  {
    id: 'MRG-07 a legacy observation with the same record identity is re-keyed to the operation subject',
    contract: '13.4 §9.4 client contract 5; CLS-D4a / OBS-T6',
    initialLegacyObservation: {
      operationId: I.op1,
      recordId: I.record1,
      resolutionSeq: 1,
      verifiedDomains: ['inventory'],
      verifiedProducts: [I.productA],
      classifierVersion: 'rcss.resolution.exposure.v1',
    },
    deliveries: [[opSubject(1, I.record1)]],
    expected: {
      kind: 'stored',
      alarms: [[null]],
      stored: { [opKey]: { resolutionSeq: 1, recordId: I.record1 } },
      faults: {},
      legacyRetained: false,
    },
  },
  {
    id: 'MRG-08 a legacy observation without matching identity is discarded with no fault',
    contract: '13.4 §9.4 client contract 5; CLS-D4b',
    initialLegacyObservation: {
      operationId: I.op1,
      recordId: I.record5,
      resolutionSeq: 4,
      verifiedDomains: ['cash'],
      verifiedProducts: [],
      classifierVersion: 'rcss.resolution.exposure.v1',
    },
    deliveries: [[claimSubject(1, I.record2)]],
    expected: {
      kind: 'stored',
      alarms: [[null]],
      stored: { [claimKey]: { resolutionSeq: 1, recordId: I.record2 } },
      faults: {},
      legacyRetained: false,
    },
  },
  {
    id: 'MRG-09 revoked Worker authority stores nothing',
    contract: '13.3 §8 scope: active Worker binding on the named device only',
    binding: 'revoked',
    deliveries: [[opSubject(1, I.record1)]],
    expected: { kind: 'refused', reason: 'scope' },
  },
  {
    id: "MRG-10 another actor's row is out of scope and unchanged",
    contract: '13.3 §8 own operations only',
    binding: 'other_actor_row',
    deliveries: [[opSubject(1, I.record1)]],
    expected: {
      kind: 'stored',
      alarms: [['resolution_observation_out_of_scope']],
      stored: {},
      faults: {},
      legacyRetained: false,
    },
  },
  {
    id: 'MRG-11 a non-device domain (unknown / integrity) is refused by the accepted schema',
    contract: '13.3 workerResolutionObservationSchema: verifiedDomains ⊆ {cash, inventory}',
    // Deliberately outside the accepted type: the server never emits it and the client must refuse it.
    deliveries: [[{ ...opSubject(1, I.record1), verifiedDomains: ['integrity' as never] }]],
    expected: { kind: 'refused', reason: 'schema' },
  },
];
