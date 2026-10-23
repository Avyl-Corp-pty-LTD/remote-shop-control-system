import { z } from 'zod';
import type { EffectiveResolutionObservation } from './model';
import {
  deriveCashDelta,
  derivePhysicalEffects,
  MissingProjectionReferenceError,
  metadataOf,
  operationIdFor,
  outcomeOf,
  physicalProductIds,
  physicalResolutionPolicy,
  resultCodeOf,
  type ProductKindReference,
  type ProjectionOperation,
} from './projection-primitives';

// Shared pure settlement classifier (design §8.3.1, RV-03, DD-8, DD-19). Every projection consumer
// (C-1…C-10) obtains verification, settlement and unresolved-physical decisions from these two
// functions; no consumer reads stored observations or fault fields directly.

export type SubjectKey = `operation:${string}` | `local_claim:${string}`;
export type ObservationFaultCode =
  | 'resolution_regression_observed'
  | 'resolution_observation_conflict';

/** design §9.3 structured sticky fault. Device-local; never synced; never cleared. */
export interface StructuredFault {
  readonly code: ObservationFaultCode;
  readonly subjectKind: 'operation' | 'local_claim' | 'unknown';
  readonly storedRecordId: string | null;
  readonly storedSeq: number | null;
  readonly incomingRecordId: string | null;
  readonly incomingSeq: number | null;
  /** Device clock; display only. Null for legacy string faults. */
  readonly firstObservedAt: string | null;
}

export const structuredFaultSchema = z
  .object({
    code: z.enum(['resolution_regression_observed', 'resolution_observation_conflict']),
    subjectKind: z.enum(['operation', 'local_claim', 'unknown']),
    storedRecordId: z.string().uuid().nullable(),
    storedSeq: z.number().int().positive().nullable(),
    incomingRecordId: z.string().uuid().nullable(),
    incomingSeq: z.number().int().positive().nullable(),
    firstObservedAt: z.string().datetime({ offset: true }).nullable(),
  })
  .strict();

/**
 * Reads a stored fault. A 13.3 string code is read as the structured fault with null identities; a
 * value failing the schema is treated as a regression fault, never as healthy (FLT-T5).
 */
export function readStoredFault(
  value: unknown,
  subjectKind: StructuredFault['subjectKind'],
): StructuredFault {
  if (value === 'resolution_regression_observed' || value === 'resolution_observation_conflict')
    return {
      code: value,
      subjectKind,
      storedRecordId: null,
      storedSeq: null,
      incomingRecordId: null,
      incomingSeq: null,
      firstObservedAt: null,
    };
  const parsed = structuredFaultSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  return {
    code: 'resolution_regression_observed',
    subjectKind,
    storedRecordId: null,
    storedSeq: null,
    incomingRecordId: null,
    incomingSeq: null,
    firstObservedAt: null,
  };
}

const observationSchema = z
  .object({
    operationId: z.string().uuid(),
    subjectKind: z.enum(['operation', 'local_claim']),
    subjectId: z.string().uuid(),
    recordId: z.string().uuid(),
    resolutionSeq: z.number().int().positive(),
    tier: z.enum(['verified', 'acknowledged', 'unresolved']),
    verifiedDomains: z.array(z.enum(['cash', 'inventory'])),
    verifiedProducts: z.array(z.string().uuid()),
    classifierVersion: z.string(),
  })
  .strict();
const legacyObservationSchema = z
  .object({
    operationId: z.string().uuid(),
    recordId: z.string().uuid(),
    resolutionSeq: z.number().int().positive(),
    verifiedDomains: z.array(z.enum(['cash', 'inventory'])),
    verifiedProducts: z.array(z.string().uuid()),
    classifierVersion: z.string(),
  })
  .strict();

export const SUPPORTED_CLASSIFIER_VERSION = 'rcss.resolution.exposure.v1';

export interface EffectiveObservation extends EffectiveResolutionObservation {
  readonly source: 'none' | 'subjects';
  readonly contributingSubjects: readonly {
    readonly key: string;
    readonly recordId: string;
    readonly resolutionSeq: number;
  }[];
  /** The fault that decided the row, or the first conflict fault; null when healthy. */
  readonly fault: StructuredFault | null;
}

const NONE: EffectiveObservation = {
  source: 'none',
  verifiedDomains: [],
  verifiedProducts: [],
  contributingSubjects: [],
  fault: null,
};

export interface StoredObservationRow {
  readonly resolutionObservations?: unknown;
  readonly resolutionObservation?: unknown;
  readonly resolutionObservationFault?: unknown;
  readonly resolutionObservationFaults?: unknown;
}

/**
 * design §8.3.1 step 1. Rules, in order: (1) a regression fault on any subject, any row-level
 * legacy fault, or an unparseable fault → no clearing from any subject; (2) a conflict-faulted
 * subject contributes its frozen stored observation, a healthy subject its stored observation, and
 * a non-v1 classifier contributes nothing; (3) a legacy single observation contributes only while
 * no keyed observation exists; (4) verified sets are the union across subjects.
 * Throws TypeError for a corrupt observation identity (the row is then unreadable, fail-closed).
 */
export function selectEffectiveObservation(row: StoredObservationRow): EffectiveObservation {
  const keyedRaw = row.resolutionObservations;
  if (
    keyedRaw !== undefined &&
    (typeof keyedRaw !== 'object' || keyedRaw === null || Array.isArray(keyedRaw))
  )
    throw new TypeError('Corrupt local resolution observations.');
  const faultsRaw = row.resolutionObservationFaults;
  if (
    faultsRaw !== undefined &&
    (typeof faultsRaw !== 'object' || faultsRaw === null || Array.isArray(faultsRaw))
  )
    return { ...NONE, fault: readStoredFault(undefined, 'unknown') };
  if (row.resolutionObservationFault !== undefined && row.resolutionObservationFault !== null) {
    const legacy = readStoredFault(row.resolutionObservationFault, 'unknown');
    return { ...NONE, fault: { ...legacy, code: 'resolution_regression_observed' } };
  }
  const faults = new Map<string, StructuredFault>();
  for (const [key, value] of Object.entries((faultsRaw ?? {}) as Record<string, unknown>)) {
    const kind = key.startsWith('operation:')
      ? 'operation'
      : key.startsWith('local_claim:')
        ? 'local_claim'
        : 'unknown';
    faults.set(key, readStoredFault(value, kind));
  }
  const regression = [...faults.values()].find(
    (fault) => fault.code === 'resolution_regression_observed',
  );
  if (regression) return { ...NONE, fault: regression };
  const keyed = Object.entries((keyedRaw ?? {}) as Record<string, unknown>);
  const sources: {
    key: string;
    recordId: string;
    resolutionSeq: number;
    verifiedDomains: readonly ('cash' | 'inventory')[];
    verifiedProducts: readonly string[];
  }[] = [];
  for (const [key, raw] of keyed) {
    const parsed = observationSchema.safeParse(raw);
    if (!parsed.success || key !== `${parsed.data.subjectKind}:${parsed.data.subjectId}`)
      throw new TypeError('Corrupt local resolution observation identity.');
    if (parsed.data.classifierVersion !== SUPPORTED_CLASSIFIER_VERSION) continue;
    sources.push({ key, ...parsed.data });
  }
  if (
    keyed.length === 0 &&
    row.resolutionObservation !== undefined &&
    row.resolutionObservation !== null
  ) {
    const legacy = legacyObservationSchema.safeParse(row.resolutionObservation);
    if (!legacy.success) throw new TypeError('Corrupt legacy local resolution observation.');
    if (legacy.data.classifierVersion === SUPPORTED_CLASSIFIER_VERSION)
      sources.push({ key: 'operation:<legacy>', ...legacy.data });
  }
  if (!sources.length) return { ...NONE, fault: faults.values().next().value ?? null };
  return {
    source: 'subjects',
    verifiedDomains: [...new Set(sources.flatMap((source) => source.verifiedDomains))].sort(),
    verifiedProducts: [...new Set(sources.flatMap((source) => source.verifiedProducts))].sort(),
    contributingSubjects: sources.map(({ key, recordId, resolutionSeq }) => ({
      key,
      recordId,
      resolutionSeq,
    })),
    fault: faults.values().next().value ?? null,
  };
}

// ---------------------------------------------------------------------------------------------
// Step 2: settlement classification
// ---------------------------------------------------------------------------------------------

export type DomainSettlement =
  | 'settled_by_movement'
  | 'cleared_by_verified_resolution'
  | 'outstanding'
  | 'reference_pending';

export interface ProductSettlement {
  readonly productId: string;
  readonly state: DomainSettlement;
  /** Device effect for an outstanding physical product; null when not derivable in this stage. */
  readonly deltaThousandths: string | null;
}

export interface DeviceSettlement {
  readonly operationId: string;
  readonly sessionId: string;
  readonly resolutionPolicy: 'pending' | 'accepted' | 'unresolved_physical' | 'settled_nonphysical';
  readonly deliveryLocalRecovery: boolean;
  /** policy unresolved_physical OR LOCAL_RECOVERY (C-6, F-16) */
  readonly cashUnresolvedPhysical: boolean;
  /** policy unresolved_physical only (C-4, F-16) */
  readonly inventoryUnresolvedPhysical: boolean;
  readonly cash:
    | { readonly effect: 'none' }
    | {
        readonly effect: 'present';
        readonly deltaCents: string;
        readonly state: Exclude<DomainSettlement, 'reference_pending'>;
      };
  readonly inventory:
    | { readonly effect: 'none' }
    | { readonly effect: 'underivable' }
    | { readonly effect: 'present'; readonly products: readonly ProductSettlement[] };
  /**
   * True when the accepted builders' `derivePhysicalEffects` would throw
   * MissingProjectionReferenceError for this operation (any line product, verified or not, lacks a
   * kind reference). Consumers rethrow it exactly where the pre-refactor builders threw.
   */
  readonly referenceMissing: boolean;
  /** Line products (any kind) not verified, when no movement proof settles the inventory domain. */
  readonly unverifiedProductIds: readonly string[];
  /**
   * Unverified line products without a kind reference (kinds known, no movement proof). They keep
   * the operation in pull scope whether or not the payload is derivable.
   */
  readonly referencePendingIds: readonly string[];
  /** C-3: product ids needing references (classification with productKinds = null). */
  readonly referenceCandidates: readonly string[];
  readonly countedByDevice: boolean;
  readonly anyClearedByResolution: boolean;
}

export interface SettlementContext {
  readonly inventoryMovementOperationIds: ReadonlySet<string>;
  readonly cashMovementOperationIds: ReadonlySet<string>;
  /** null: product kinds are not yet known (the C-3 reference stage). */
  readonly productKinds: ReadonlyMap<string, ProductKindReference['productKind']> | null;
}

/**
 * design §8.3.1 step 2. Exactly today's semantics, centralised. Returns null for anything that is
 * not a device projection operation (only sale.create / expense.record v2 enter the projection).
 */
export function classifyDeviceSettlement(
  operation: ProjectionOperation,
  context: SettlementContext,
): DeviceSettlement | null {
  const operationId = operationIdFor(operation);
  if (!operationId) return null;
  const source = operation.safeInput ? operation : operation.envelope;
  const cashDelta = deriveCashDelta(source);
  if (cashDelta === null) return null;
  const metadata = metadataOf(operation);
  const observation = operation.resolutionObservation;
  const verifiesDomain = (domain: 'cash' | 'inventory') =>
    observation?.verifiedDomains.includes(domain) === true;
  const verifiesProduct = (productId: string) =>
    observation?.verifiedProducts.includes(productId) === true;
  const stored = operation.observedPhysicalDomains ?? [];
  const policy = physicalResolutionPolicy(
    String(metadata?.operationType ?? ''),
    outcomeOf(operation),
    resultCodeOf(operation),
  );
  const deliveryLocalRecovery = operation.deliveryState === 'LOCAL_RECOVERY';

  let cash: DeviceSettlement['cash'] = { effect: 'none' };
  if (cashDelta !== '0') {
    const state: Exclude<DomainSettlement, 'reference_pending'> =
      context.cashMovementOperationIds.has(operationId) || stored.includes('cash')
        ? 'settled_by_movement'
        : verifiesDomain('cash')
          ? 'cleared_by_verified_resolution'
          : 'outstanding';
    cash = { effect: 'present', deltaCents: cashDelta, state };
  }

  const productIds = physicalProductIds(source);
  const inventoryProof =
    context.inventoryMovementOperationIds.has(operationId) || stored.includes('inventory');
  let inventory: DeviceSettlement['inventory'] = { effect: 'none' };
  let referenceMissing = false;
  const referenceCandidates: string[] = [];
  if (inventoryProof) {
    if (productIds.length)
      inventory = {
        effect: 'present',
        products: productIds.map((productId) => ({
          productId,
          state: 'settled_by_movement',
          deltaThousandths: null,
        })),
      };
  } else if (context.productKinds === null) {
    if (productIds.length)
      inventory = {
        effect: 'present',
        products: productIds.map((productId) => {
          if (verifiesProduct(productId))
            return { productId, state: 'cleared_by_verified_resolution', deltaThousandths: null };
          referenceCandidates.push(productId);
          return { productId, state: 'reference_pending', deltaThousandths: null };
        }),
      };
  } else {
    // A verified product is cleared before any kind is considered (design §8.3.1 step 2), so it
    // never needs a reference: the pull requests references only for unverified products (C-3).
    // CLS-D6 records this as a correction of the pre-refactor builders, which threw here.
    const kinds = new Map(context.productKinds);
    for (const productId of productIds)
      if (verifiesProduct(productId) && !kinds.has(productId)) kinds.set(productId, 'physical');
    let effects: ReturnType<typeof derivePhysicalEffects> = null;
    try {
      effects = derivePhysicalEffects(source, kinds);
    } catch (error) {
      if (!(error instanceof MissingProjectionReferenceError)) throw error;
      referenceMissing = true;
    }
    if (referenceMissing) {
      // A product without a kind is pending its reference; a known non-physical kind drops out.
      inventory = {
        effect: 'present',
        products: productIds.flatMap((productId): ProductSettlement[] => {
          if (verifiesProduct(productId))
            return [{ productId, state: 'cleared_by_verified_resolution', deltaThousandths: null }];
          if (!kinds.has(productId))
            return [{ productId, state: 'reference_pending', deltaThousandths: null }];
          return kinds.get(productId) === 'physical'
            ? [{ productId, state: 'outstanding', deltaThousandths: null }]
            : [];
        }),
      };
    } else if (effects === null) {
      inventory = productIds.length ? { effect: 'underivable' } : { effect: 'none' };
    } else if (effects.inventory.length) {
      inventory = {
        effect: 'present',
        products: effects.inventory.map((effect) => ({
          productId: effect.productId,
          state: verifiesProduct(effect.productId)
            ? 'cleared_by_verified_resolution'
            : 'outstanding',
          deltaThousandths: effect.deltaThousandths,
        })),
      };
    }
  }
  const products = inventory.effect === 'present' ? inventory.products : [];
  const unverifiedProductIds = inventoryProof
    ? []
    : productIds.filter((productId) => !verifiesProduct(productId));
  const kindsKnown = context.productKinds;
  const referencePendingIds = kindsKnown
    ? unverifiedProductIds.filter((productId) => !kindsKnown.has(productId))
    : [];
  return {
    operationId,
    sessionId: String(metadata?.shopSessionId ?? ''),
    resolutionPolicy: policy,
    deliveryLocalRecovery,
    cashUnresolvedPhysical: policy === 'unresolved_physical' || deliveryLocalRecovery,
    inventoryUnresolvedPhysical: policy === 'unresolved_physical',
    cash,
    inventory,
    referenceMissing,
    unverifiedProductIds,
    referencePendingIds,
    referenceCandidates,
    countedByDevice:
      referencePendingIds.length > 0 ||
      (cash.effect === 'present' && cash.state === 'outstanding') ||
      products.some(
        (product) => product.state === 'outstanding' || product.state === 'reference_pending',
      ),
    anyClearedByResolution:
      (cash.effect === 'present' && cash.state === 'cleared_by_verified_resolution') ||
      products.some((product) => product.state === 'cleared_by_verified_resolution'),
  };
}
