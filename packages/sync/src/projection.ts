import { canonicalizeUuid } from './identifiers';
import {
  canonicalOperation,
  compareAscii,
  metadataOf,
  MissingProjectionReferenceError,
  operationIdFor,
  ordered,
  type CashBase,
  type CashProjection,
  type InventoryBase,
  type InventoryProjection,
  type ProductKindReference,
  type ProjectionOperation,
} from './projection-primitives';
import { classifyDeviceSettlement, type DeviceSettlement } from './settlement';

// Device projection builders (C-2, C-3, C-4, C-6). Since Sprint 13.4 Phase 3 every verification,
// settlement and unresolved-physical decision comes from `classifyDeviceSettlement` (design
// §8.3.1); the builders only aggregate. Preserved behaviour is pinned by the frozen oracle
// (packages/sync/src/__fixtures__/projection-oracle-v1.ts, CLS-T6).

export {
  DuplicateProjectionOperationError,
  MissingProjectionReferenceError,
  OFFLINE_EXPENSE_REJECTED_CODES,
  OFFLINE_PHYSICAL_NEEDS_ATTENTION_CODES,
  OFFLINE_SALE_REJECTED_CODES,
  derivePhysicalEffects,
  deriveCashDelta,
  physicalProductIds,
  physicalResolutionPolicy,
  type CashBase,
  type CashProjection,
  type InventoryBase,
  type InventoryBaseItem,
  type InventoryProjection,
  type PhysicalEffects,
  type PhysicalResolution,
  type ProductKindReference,
  type ProjectionOperation,
  type SanitizedProjectionInput,
} from './projection-primitives';

export const PROJECTION_SCOPE_LIMITS = Object.freeze({
  operationIds: 4096,
  sessionIds: 256,
  productIds: 512,
  catalogueProducts: 2048,
  inventoryBalances: 10000,
  sessions: 257,
});

const NO_IDS: ReadonlySet<string> = new Set();

function isRelevant(settlement: DeviceSettlement): boolean {
  const cashUnsettled =
    settlement.cash.effect === 'present' && settlement.cash.state === 'outstanding';
  const products = settlement.inventory.effect === 'present' ? settlement.inventory.products : [];
  // Durable domain proof is checked before product reference coverage. Settled history
  // must never be resurrected by dormant or missing catalogue references.
  if (products.every((product) => product.state === 'settled_by_movement') && products.length > 0)
    return cashUnsettled;
  const unverified = products.filter(
    (product) => product.state !== 'cleared_by_verified_resolution',
  );
  // Missing references keep the operation in scope so the pull can request the minimum
  // references; projection fails closed if the authoritative response omits one.
  if (settlement.referencePendingIds.length > 0) return true;
  if (settlement.referenceMissing && settlement.unverifiedProductIds.length > 0)
    throw new MissingProjectionReferenceError();
  const inventoryUnsettled = unverified.some((product) => product.state === 'outstanding');
  return inventoryUnsettled || cashUnsettled;
}

/** Logical relevance is independent of durable outbox/result retention and transport replay. */
export function selectProjectionRelevantOperations(
  operations: readonly ProjectionOperation[],
  previous: {
    readonly inventory: { readonly movementOperationIds: readonly string[] };
    readonly cash: { readonly movementOperationIds: readonly string[] };
  } | null,
  productKinds: ReadonlyMap<string, ProductKindReference['productKind']> = new Map(),
): readonly ProjectionOperation[] {
  const context = {
    inventoryMovementOperationIds: new Set(previous?.inventory.movementOperationIds ?? []),
    cashMovementOperationIds: new Set(previous?.cash.movementOperationIds ?? []),
    productKinds,
  };
  return ordered(operations).filter((operation) => {
    const settlement = classifyDeviceSettlement(operation, context);
    return settlement !== null && isRelevant(settlement);
  });
}

/** Product references are requested only for an unsettled inventory domain (C-3). */
export function projectionProductReferenceIds(
  operations: readonly ProjectionOperation[],
  previous: {
    readonly inventory: { readonly movementOperationIds: readonly string[] };
  } | null,
): readonly string[] {
  const context = {
    inventoryMovementOperationIds: new Set(previous?.inventory.movementOperationIds ?? []),
    cashMovementOperationIds: NO_IDS,
    productKinds: null,
  };
  const ids = new Set<string>();
  for (const operation of ordered(operations))
    for (const productId of classifyDeviceSettlement(operation, context)?.referenceCandidates ?? [])
      ids.add(productId);
  return [...ids].sort(compareAscii);
}

function inShop(local: ProjectionOperation, shopId: string): boolean {
  const metadata = metadataOf(local);
  const envelope = local.safeInput ? null : canonicalOperation(local.envelope);
  return Boolean(
    (metadata || envelope) &&
    (metadata?.shopId ?? envelope?.shopId) === shopId &&
    operationIdFor(local),
  );
}

type Classify = (operation: ProjectionOperation) => DeviceSettlement | null;

function movementIds(ids: readonly string[]): ReadonlySet<string> {
  return new Set(ids.map((id) => canonicalizeUuid(id, 'movementOperationId')));
}

export function buildInventoryProjection(
  base: InventoryBase,
  operations: readonly ProjectionOperation[],
  productKinds: ReadonlyMap<string, ProductKindReference['productKind']> = new Map(),
): InventoryProjection {
  const context = {
    inventoryMovementOperationIds: movementIds(base.movementOperationIds),
    cashMovementOperationIds: NO_IDS,
    productKinds,
  };
  return inventoryFromSettlements(base, operations, (local) =>
    classifyDeviceSettlement(local, context),
  );
}

function inventoryFromSettlements(
  base: InventoryBase,
  operations: readonly ProjectionOperation[],
  classify: Classify,
): InventoryProjection {
  const shopId = canonicalizeUuid(base.shopId, 'base.shopId');
  const quantities = new Map<string, bigint>();
  for (const item of base.items) {
    const productId = canonicalizeUuid(item.productId, 'base.productId');
    if (!/^-?(0|[1-9]\d*)$/u.test(item.quantityThousandths))
      throw new TypeError('Invalid inventory base quantity.');
    quantities.set(productId, BigInt(item.quantityThousandths));
  }
  const unresolved = new Set<string>();
  for (const local of ordered(operations)) {
    if (!inShop(local, shopId)) continue;
    const settlement = classify(local);
    if (!settlement || settlement.inventory.effect !== 'present') continue;
    const products = settlement.inventory.products;
    if (products.every((product) => product.state === 'settled_by_movement')) continue;
    if (settlement.referenceMissing) throw new MissingProjectionReferenceError();
    for (const product of products) {
      if (product.state !== 'outstanding' || product.deltaThousandths === null) continue;
      quantities.set(
        product.productId,
        (quantities.get(product.productId) ?? 0n) + BigInt(product.deltaThousandths),
      );
    }
    if (
      products.some((product) => product.state === 'outstanding') &&
      settlement.inventoryUnresolvedPhysical
    )
      unresolved.add(settlement.operationId);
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

export function buildCashProjection(
  base: CashBase,
  operations: readonly ProjectionOperation[],
): CashProjection {
  const context = {
    inventoryMovementOperationIds: NO_IDS,
    cashMovementOperationIds: movementIds(base.movementOperationIds),
    productKinds: null,
  };
  return cashFromSettlements(base, operations, (local) => classifyDeviceSettlement(local, context));
}

function cashFromSettlements(
  base: CashBase,
  operations: readonly ProjectionOperation[],
  classify: Classify,
): CashProjection {
  const shopId = canonicalizeUuid(base.shopId, 'base.shopId');
  const sessionId = base.sessionId ? canonicalizeUuid(base.sessionId, 'base.sessionId') : null;
  if (base.expectedCents !== null && !/^-?(0|[1-9]\d*)$/u.test(base.expectedCents))
    throw new TypeError('Invalid cash base amount.');
  let currentOverlay = 0n;
  let currentUnresolved = 0n;
  let historicalTotal = 0n;
  const historical = new Map<string, bigint>();
  const unresolved = new Set<string>();
  for (const local of ordered(operations)) {
    if (!inShop(local, shopId)) continue;
    const settlement = classify(local);
    // Movement or domain membership proves inclusion even when a local terminal result is
    // stale; verified cash is accounted for in shop records. Neither is counted here.
    if (
      !settlement ||
      settlement.cash.effect !== 'present' ||
      settlement.cash.state !== 'outstanding'
    )
      continue;
    const effect = BigInt(settlement.cash.deltaCents);
    const localSession = canonicalizeUuid(settlement.sessionId, 'shopSessionId');
    if (sessionId && localSession === sessionId) {
      currentOverlay += effect;
      // A LOCAL_RECOVERY row keeps its physical effect and is unresolved by definition (F-16).
      if (settlement.cashUnresolvedPhysical) currentUnresolved += effect;
    } else {
      historicalTotal += effect;
      historical.set(localSession, (historical.get(localSession) ?? 0n) + effect);
    }
    if (
      settlement.cashUnresolvedPhysical ||
      settlement.resolutionPolicy === 'pending' ||
      settlement.resolutionPolicy === 'accepted'
    )
      unresolved.add(settlement.operationId);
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

export interface DeviceProjection {
  readonly inventory: InventoryProjection;
  readonly cash: CashProjection;
  /** Every classified operation, keyed by operation id: the instances the builders consumed. */
  readonly settlements: ReadonlyMap<string, DeviceSettlement>;
}

/**
 * One classification per operation with the full context (design §8.3.1 C-9, CLS-T8): relevance,
 * both builders and the Worker detail read the same `DeviceSettlement` instance. The classifier's
 * cash and inventory decisions are independent, so this equals the two builders run separately.
 * With `selectRelevant`, operations are filtered exactly as `selectProjectionRelevantOperations`.
 */
export function buildDeviceProjection(
  inventoryBase: InventoryBase,
  cashBase: CashBase,
  operations: readonly ProjectionOperation[],
  productKinds: ReadonlyMap<string, ProductKindReference['productKind']>,
  options: { readonly selectRelevant: boolean } = { selectRelevant: false },
): DeviceProjection {
  const context = {
    inventoryMovementOperationIds: movementIds(inventoryBase.movementOperationIds),
    cashMovementOperationIds: movementIds(cashBase.movementOperationIds),
    productKinds,
  };
  const settlements = new Map<string, DeviceSettlement>();
  const byOperation = new Map<ProjectionOperation, DeviceSettlement | null>();
  for (const operation of ordered(operations)) {
    const settlement = classifyDeviceSettlement(operation, context);
    byOperation.set(operation, settlement);
    if (settlement) settlements.set(settlement.operationId, settlement);
  }
  const consumed = options.selectRelevant
    ? [...byOperation].flatMap(([operation, settlement]) =>
        settlement !== null && isRelevant(settlement) ? [operation] : [],
      )
    : operations;
  const classify: Classify = (operation) => byOperation.get(operation) ?? null;
  return {
    inventory: inventoryFromSettlements(inventoryBase, consumed, classify),
    cash: cashFromSettlements(cashBase, consumed, classify),
    settlements,
  };
}
