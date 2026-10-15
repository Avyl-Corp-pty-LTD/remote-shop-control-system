import {
  expenseRecordPayloadV2Schema,
  isOfflineEligibleOperation,
  saleCreatePayloadV2Schema,
} from '@avyl/sync-contracts';
import { canonicalizeUuid } from './identifiers';
import type { BusinessOutcome, OutboxRecord, OperationResultRecord } from './model';

export const PROJECTION_SCOPE_LIMITS = Object.freeze({
  operationIds: 4096,
  sessionIds: 256,
  productIds: 512,
  catalogueProducts: 2048,
  inventoryBalances: 10000,
  sessions: 257,
});
export interface ProductKindReference {
  readonly productId: string;
  readonly productKind: 'physical' | 'digital_service';
}
export interface InventoryBaseItem {
  readonly productId: string;
  readonly quantityThousandths: string;
}
export interface InventoryBase {
  readonly shopId: string;
  readonly items: readonly InventoryBaseItem[];
  readonly movementOperationIds: readonly string[];
}
export interface CashBase {
  readonly shopId: string;
  readonly sessionId: string | null;
  readonly expectedCents: string | null;
  readonly movementOperationIds: readonly string[];
}
export interface PhysicalEffects {
  readonly inventory: readonly { readonly productId: string; readonly deltaThousandths: string }[];
  readonly cashDeltaCents: string;
}
export class MissingProjectionReferenceError extends Error {
  constructor() {
    super('Missing projection product-kind reference.');
    this.name = 'MissingProjectionReferenceError';
  }
}
export class DuplicateProjectionOperationError extends TypeError {
  constructor() {
    super('Duplicate operation ID in projection input.');
    this.name = 'DuplicateProjectionOperationError';
  }
}
export interface ProjectionOperation {
  readonly envelope: unknown;
  /** Sanitized repository input used across actors; it never contains the business payload. */
  readonly safeInput?: SanitizedProjectionInput;
  readonly deliveryState: OutboxRecord['deliveryState'];
  readonly businessOutcome: BusinessOutcome;
  readonly result?: OperationResultRecord;
  readonly observedPhysicalDomains?: readonly ('inventory' | 'cash')[];
}
export interface SanitizedProjectionInput {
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
}
export interface InventoryProjection {
  readonly shopId: string;
  readonly quantitiesThousandths: Readonly<Record<string, string>>;
  readonly unresolvedOperationIds: readonly string[];
}
export interface CashProjection {
  readonly shopId: string;
  readonly sessionId: string | null;
  readonly authoritativeCurrentCashCents: string | null;
  readonly currentCashOverlayCents: string;
  readonly projectedCurrentCashCents: string | null;
  /**
   * The part of the current overlay that is a synchronized unresolved physical
   * effect (REJECTED / NEEDS_ATTENTION with no canonical movement) in the active
   * session. It is already included in the overlay and is never double counted.
   */
  readonly currentUnresolvedCashCents: string;
  readonly historicalUnresolvedCashCents: string;
  readonly historicalUnresolvedCashBySession: Readonly<Record<string, string>>;
  readonly unresolvedOperationIds: readonly string[];
}
export type PhysicalResolution =
  | 'pending'
  | 'accepted'
  | 'unresolved_physical'
  | 'settled_nonphysical';
export const OFFLINE_SALE_REJECTED_CODES = [
  'invalid_payload',
  'not_authorized',
  'product_not_found',
  'product_not_sellable',
  'line_pricing_mode_mismatch',
  'quantity_invalid_for_unit',
  'price_reference_invalid',
  'line_amount_invalid',
  'amount_out_of_range',
  'payment_total_mismatch',
  'sale_id_conflict',
  'line_id_conflict',
  'payment_id_conflict',
] as const;
export const OFFLINE_EXPENSE_REJECTED_CODES = [
  'invalid_payload',
  'not_authorized',
  'amount_out_of_range',
  'entity_id_conflict',
] as const;
export const OFFLINE_PHYSICAL_NEEDS_ATTENTION_CODES = [
  'session_not_active',
  'session_unresolved',
  'amount_out_of_range',
  'actor_membership_revoked',
  'dependency_failed',
  'session_cash_counted',
  'product_inactive',
  'price_superseded',
  'line_total_mismatch',
  'unsupported_payload_version',
] as const;

const compareAscii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function canonicalOperation(envelope: unknown): OutboxRecord | null {
  if (!envelope || typeof envelope !== 'object') return null;
  const row = envelope as Partial<OutboxRecord>;
  if (!isOfflineEligibleOperation(row as OutboxRecord)) return null;
  try {
    if (canonicalizeUuid(String(row.shopId), 'shopId') !== row.shopId) return null;
    canonicalizeUuid(String(row.operationId), 'operationId');
    canonicalizeUuid(String(row.shopSessionId), 'shopSessionId');
  } catch {
    return null;
  }
  return row as OutboxRecord;
}

interface ProjectionMetadata {
  readonly operationId: string;
  readonly shopId: string;
  readonly shopSessionId: string;
  readonly operationType: string;
  readonly localSequence: number;
}
function metadataOf(operation: ProjectionOperation): ProjectionMetadata | null {
  if (operation.safeInput) {
    const input = operation.safeInput;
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
  const envelope = canonicalOperation(operation.envelope);
  return envelope
    ? {
        operationId: envelope.operationId,
        shopId: envelope.shopId,
        shopSessionId: envelope.shopSessionId,
        operationType: envelope.operationType,
        localSequence: envelope.localSequence,
      }
    : null;
}

export function physicalProductIds(envelope: unknown): readonly string[] {
  if (
    envelope &&
    typeof envelope === 'object' &&
    'safeInput' in envelope &&
    (envelope as ProjectionOperation).safeInput
  )
    return [
      ...new Set(
        (envelope as ProjectionOperation).safeInput!.inventoryLines.map((line) =>
          canonicalizeUuid(line.productId, 'productId'),
        ),
      ),
    ].sort(compareAscii);
  const operation = canonicalOperation(envelope);
  if (!operation || operation.operationType !== 'sale.create' || operation.payloadVersion !== 2)
    return [];
  const parsed = saleCreatePayloadV2Schema.safeParse(operation.payload);
  return parsed.success
    ? [
        ...new Set(parsed.data.lines.map((line) => canonicalizeUuid(line.productId, 'productId'))),
      ].sort(compareAscii)
    : [];
}

/** Cash can be classified without catalogue references, including when inventory is already settled. */
export function deriveCashDelta(envelope: unknown): string | null {
  if (
    envelope &&
    typeof envelope === 'object' &&
    'safeInput' in envelope &&
    (envelope as ProjectionOperation).safeInput
  )
    return (envelope as ProjectionOperation).safeInput!.cashDeltaCents;
  const operation = canonicalOperation(envelope);
  if (!operation) return null;
  if (operation.operationType === 'sale.create' && operation.payloadVersion === 2) {
    const parsed = saleCreatePayloadV2Schema.safeParse(operation.payload);
    if (!parsed.success) return null;
    return parsed.data.payments
      .filter((payment) => payment.method === 'cash')
      .reduce((sum, payment) => sum + BigInt(payment.amountCents), 0n)
      .toString();
  }
  if (operation.operationType === 'expense.record' && operation.payloadVersion === 2) {
    const parsed = expenseRecordPayloadV2Schema.safeParse(operation.payload);
    if (!parsed.success) return null;
    return parsed.data.paymentSource === 'till_cash'
      ? (-BigInt(parsed.data.amountCents)).toString()
      : '0';
  }
  return null;
}

/** Explicit result policy: unknown terminal codes for physical offline work retain physical truth. */
export function physicalResolutionPolicy(
  operationType: string,
  outcome: BusinessOutcome,
  resultCode: string | null,
): PhysicalResolution {
  if (operationType !== 'sale.create' && operationType !== 'expense.record')
    return 'settled_nonphysical';
  if (outcome === 'NONE') return 'pending';
  if (outcome === 'ACCEPTED') return 'accepted';
  if (outcome === 'REJECTED' || outcome === 'NEEDS_ATTENTION') {
    // All currently reachable codes retain; unknown future codes also fail safe.
    void resultCode;
    return 'unresolved_physical';
  }
  return 'pending';
}

/** Derive canonical effects. Product kind is immutable server reference data, never a name/price inference. */
export function derivePhysicalEffects(
  envelope: unknown,
  productKinds: ReadonlyMap<string, ProductKindReference['productKind']> = new Map(),
): PhysicalEffects | null {
  if (
    envelope &&
    typeof envelope === 'object' &&
    'safeInput' in envelope &&
    (envelope as ProjectionOperation).safeInput
  ) {
    const input = (envelope as ProjectionOperation).safeInput!;
    const quantities = new Map<string, bigint>();
    for (const line of input.inventoryLines) {
      const productId = canonicalizeUuid(line.productId, 'productId');
      if (!/^([1-9]\d{0,13})$/u.test(line.quantityThousandths)) return null;
      if (!productKinds.has(productId)) throw new MissingProjectionReferenceError();
      if (productKinds.get(productId) !== 'physical') continue;
      quantities.set(
        productId,
        (quantities.get(productId) ?? 0n) - BigInt(line.quantityThousandths),
      );
    }
    if (!/^-?(0|[1-9]\d{0,18})$/u.test(input.cashDeltaCents)) return null;
    return {
      inventory: [...quantities.entries()]
        .sort(([a], [b]) => compareAscii(a, b))
        .map(([productId, amount]) => ({ productId, deltaThousandths: amount.toString() })),
      cashDeltaCents: input.cashDeltaCents,
    };
  }
  const operation = canonicalOperation(envelope);
  if (!operation) return null;
  if (operation.operationType === 'sale.create' && operation.payloadVersion === 2) {
    const parsed = saleCreatePayloadV2Schema.safeParse(operation.payload);
    if (!parsed.success) return null;
    const quantities = new Map<string, bigint>();
    const missingReference = parsed.data.lines.some(
      (line) => !productKinds.has(canonicalizeUuid(line.productId, 'productId')),
    );
    if (missingReference) throw new MissingProjectionReferenceError();
    for (const line of parsed.data.lines) {
      const productId = canonicalizeUuid(line.productId, 'productId');
      if (productKinds.get(productId) !== 'physical') continue;
      quantities.set(
        productId,
        (quantities.get(productId) ?? 0n) - BigInt(line.quantityThousandths),
      );
    }
    const cash = BigInt(deriveCashDelta(operation) ?? '0');
    return {
      inventory: [...quantities.entries()]
        .sort(([a], [b]) => compareAscii(a, b))
        .map(([productId, amount]) => ({ productId, deltaThousandths: amount.toString() })),
      cashDeltaCents: cash.toString(),
    };
  }
  if (operation.operationType === 'expense.record' && operation.payloadVersion === 2) {
    const parsed = expenseRecordPayloadV2Schema.safeParse(operation.payload);
    if (!parsed.success) return null;
    return {
      inventory: [],
      cashDeltaCents: deriveCashDelta(operation) ?? '0',
    };
  }
  return null;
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
function operationIdFor(operation: ProjectionOperation): string | null {
  return metadataOf(operation)?.operationId ?? operationIdOf(operation.envelope);
}
function outcomeOf(operation: ProjectionOperation): BusinessOutcome {
  return operation.result?.businessOutcome ?? operation.businessOutcome;
}
function resultCodeOf(operation: ProjectionOperation): string | null {
  return operation.safeInput?.resultCode ?? operation.result?.resultCode ?? null;
}
function ordered(operations: readonly ProjectionOperation[]): ProjectionOperation[] {
  const seen = new Set<string>();
  const valid = operations.map((operation) => {
    const id = operationIdFor(operation);
    if (!id) return { operation, id: null };
    if (seen.has(id)) throw new DuplicateProjectionOperationError();
    seen.add(id);
    return { operation, id };
  });
  return valid
    .sort((a, b) => {
      const ae = metadataOf(a.operation);
      const be = metadataOf(b.operation);
      const as = ae?.localSequence ?? Number.MAX_SAFE_INTEGER;
      const bs = be?.localSequence ?? Number.MAX_SAFE_INTEGER;
      return as - bs || compareAscii(a.id ?? '', b.id ?? '');
    })
    .map(({ operation }) => operation);
}
function isObserved(observed: ReadonlySet<string>, operationId: string): boolean {
  return observed.has(operationId);
}
function isPhysicalUnresolved(operation: ProjectionOperation): boolean {
  const metadata = metadataOf(operation);
  return (
    physicalResolutionPolicy(
      String(metadata?.operationType ?? ''),
      outcomeOf(operation),
      resultCodeOf(operation),
    ) === 'unresolved_physical'
  );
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
  const inventoryObserved = new Set(previous?.inventory.movementOperationIds ?? []);
  const cashObserved = new Set(previous?.cash.movementOperationIds ?? []);
  return ordered(operations).filter((operation) => {
    const id = operationIdFor(operation);
    if (!id) return false;
    const productIds = physicalProductIds(operation.safeInput ? operation : operation.envelope);
    const cashDelta = deriveCashDelta(operation.safeInput ? operation : operation.envelope);
    if (cashDelta === null) return false;
    const stored = operation.observedPhysicalDomains ?? [];
    const hasInventoryProof = inventoryObserved.has(id) || stored.includes('inventory');
    const hasCashEffect = cashDelta !== '0';
    const hasCashProof = cashObserved.has(id) || stored.includes('cash');

    // Durable domain proof is checked before product reference coverage. Settled history
    // must never be resurrected by dormant or missing catalogue references.
    const cashUnsettled = hasCashEffect && !hasCashProof;
    if (hasInventoryProof && !cashUnsettled) return false;

    let inventoryUnsettled = false;
    if (productIds.length > 0 && !hasInventoryProof) {
      // Missing references remain in scope so the pull can request the minimum references;
      // projection will fail closed if the authoritative response omits one.
      if (productIds.some((productId) => !productKinds.has(productId))) return true;
      const effects = derivePhysicalEffects(
        operation.safeInput ? operation : operation.envelope,
        productKinds,
      );
      inventoryUnsettled = (effects?.inventory.length ?? 0) > 0;
    }
    return inventoryUnsettled || cashUnsettled;
  });
}

/** Product references are requested only for an unsettled inventory domain. */
export function projectionProductReferenceIds(
  operations: readonly ProjectionOperation[],
  previous: {
    readonly inventory: { readonly movementOperationIds: readonly string[] };
  } | null,
): readonly string[] {
  const inventoryObserved = new Set(previous?.inventory.movementOperationIds ?? []);
  const ids = new Set<string>();
  for (const operation of ordered(operations)) {
    const id = operationIdFor(operation);
    if (!id) continue;
    if (inventoryObserved.has(id) || operation.observedPhysicalDomains?.includes('inventory'))
      continue;
    for (const productId of physicalProductIds(
      operation.safeInput ? operation : operation.envelope,
    ))
      ids.add(productId);
  }
  return [...ids].sort(compareAscii);
}

export function buildInventoryProjection(
  base: InventoryBase,
  operations: readonly ProjectionOperation[],
  productKinds: ReadonlyMap<string, ProductKindReference['productKind']> = new Map(),
): InventoryProjection {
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
    const envelope = local.safeInput ? null : canonicalOperation(local.envelope);
    const operationId = operationIdFor(local);
    if (
      (!metadata && !envelope) ||
      (metadata?.shopId ?? envelope?.shopId) !== shopId ||
      !operationId
    )
      continue;
    const inventoryObserved =
      isObserved(observed, operationId) ||
      local.observedPhysicalDomains?.includes('inventory') === true;
    if (inventoryObserved) continue;
    const effects = derivePhysicalEffects(local.safeInput ? local : envelope, productKinds);
    if (!effects) continue;
    const anyInventory = effects.inventory.length > 0;
    for (const effect of effects.inventory)
      quantities.set(
        effect.productId,
        (quantities.get(effect.productId) ?? 0n) + BigInt(effect.deltaThousandths),
      );
    if (anyInventory && isPhysicalUnresolved(local)) unresolved.add(operationId);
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
    const envelope = local.safeInput ? null : canonicalOperation(local.envelope);
    const operationId = operationIdFor(local);
    if (
      (!metadata && !envelope) ||
      (metadata?.shopId ?? envelope?.shopId) !== shopId ||
      !operationId
    )
      continue;
    const effect = BigInt(deriveCashDelta(local.safeInput ? local : envelope) ?? '0');
    if (effect === 0n) continue;
    const outcome = outcomeOf(local);
    const resolution = physicalResolutionPolicy(
      metadata?.operationType ?? envelope!.operationType,
      outcome,
      resultCodeOf(local),
    );
    // Domain membership proves inclusion even when a local terminal result is stale or unresolved.
    if (
      isObserved(observed, operationId) ||
      local.observedPhysicalDomains?.includes('cash') === true
    )
      continue;
    // A LOCAL_RECOVERY row (for example proof-less provenance) keeps its physical effect and
    // is unresolved by definition even though the server returned no outcome.
    const unresolvedPhysical =
      resolution === 'unresolved_physical' || local.deliveryState === 'LOCAL_RECOVERY';
    const localSession = canonicalizeUuid(
      metadata?.shopSessionId ?? envelope!.shopSessionId,
      'shopSessionId',
    );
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
