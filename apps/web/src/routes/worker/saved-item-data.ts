import {
  expenseRecordPayloadV2Schema,
  operationEnvelopeV1Schema,
  saleCreatePayloadV1Schema,
  saleCreatePayloadV2Schema,
} from '@avyl/sync-contracts';
import {
  physicalResolutionPolicy,
  selectEffectiveObservation,
  type DeviceSettlement,
  type OutboxRecord,
  type StructuredFault,
} from '@avyl/sync';
import type { ShopLocalDatabase } from '../../data/local/database';
import { authContextSchema, liveAuthIdentityMatches } from '../../data/local/auth-context';
import { accountBindingSchema } from '../../data/local/account-binding';
import type { ResolutionCommandAttemptRecord } from '../../data/local/resolution-journal';
import { loadWorkerOperationalProjection } from '../../offline/projection-coordinator';
import {
  deriveWorkerHeadline,
  operationTypeLabel,
  type WorkerHeadlineKey,
} from '../../features/resolution/worker-presentation';
import { deriveTabletReference } from '../../features/resolution/tablet-reference';
import { savedItemTotal } from './worker-home-data';

// Settlement-backed Worker saved-item status (design §6.1, §6.2, §8.3). Rows are read under the
// same identity fence as `readOwnWorkerSavedItems`; the settlement is the instance the projection
// builders consumed (CLS-T8), never a second classifier call.

export interface WorkerSavedItemStatus {
  readonly operationId: string;
  readonly operationType: string;
  readonly typeLabel: string;
  readonly createdAt: string;
  readonly deliveryState: OutboxRecord['deliveryState'];
  readonly businessOutcome: OutboxRecord['businessOutcome'];
  readonly headline: WorkerHeadlineKey;
  /** null: not a device projection operation, or the projection is not available. */
  readonly settlement: DeviceSettlement | null;
  readonly projectionAvailable: boolean;
  readonly fault: StructuredFault | null;
  readonly claimConflict: boolean;
  readonly journalFault: boolean;
  readonly claimRegistered: boolean;
  readonly envelopeReadable: boolean;
  readonly openClaimAttempt: ResolutionCommandAttemptRecord | null;
  /** A terminal accepted/already-registered claim not yet registered on this row. */
  readonly pendingRegistration: ResolutionCommandAttemptRecord | null;
  readonly lastTransportMessageCode: string | null;
  readonly tabletReference: string | null;
  /** Already counted by the sign-out inspection's recovery/attention count. */
  readonly countedAsAttention: boolean;
  /** Validated-payload total only (design §8.9); null when no parser supports the type. */
  readonly totalCents: string | null;
  /** What this tablet saved; only on a single-row (detail) read. */
  readonly localView?: SavedItemLocalView | null;
  /** Cached catalogue names for this row's products; only on a single-row (detail) read. */
  readonly productNames?: Readonly<Record<string, string>>;
}

export type SavedItemLocalView =
  | {
      readonly kind: 'sale';
      readonly lines: readonly {
        readonly productName: string;
        readonly quantityThousandths: string;
        readonly unitCode: string | null;
        readonly totalCents: string;
      }[];
      readonly payments: readonly {
        readonly method: string;
        readonly amountCents: string;
      }[];
    }
  | {
      readonly kind: 'expense';
      readonly amountCents: string;
      readonly paymentSource: 'till_cash' | 'non_till';
    };

export const CLAIM_SOURCE_PREFIX = 'claim_source:';
const NEWEST_ROWS = 20;

/** Server outcome codes that carry the canonical claim id the tablet registers (design §11.5). */
export const CLAIM_REGISTERING_CODES: ReadonlySet<string> = new Set([
  'recovery_claim_registered',
  'claim_already_registered',
]);

/** The envelope exactly as delivery would send it (operation-transport `toEnvelope`). */
export function storedOperationEnvelope(row: OutboxRecord): Record<string, unknown> {
  return {
    envelopeVersion: row.envelopeVersion,
    operationId: row.operationId,
    operationType: row.operationType,
    payloadVersion: row.payloadVersion,
    shopId: row.shopId,
    actorId: row.actorId,
    deviceId: row.deviceId,
    localSequence: row.localSequence,
    shopSessionId: row.shopSessionId,
    clientCreatedAt: row.clientCreatedAt,
    timezone: row.timezone,
    dependencyIds: row.dependencyIds,
    payload: row.payload,
    ...(row.actorMembershipId ? { actorMembershipId: row.actorMembershipId } : {}),
    ...(typeof row.clientAppVersion === 'string' ? { clientAppVersion: row.clientAppVersion } : {}),
  };
}

/** A malformed stored device id or sequence shows no reference rather than failing the row. */
function safeTabletReference(row: OutboxRecord): string | null {
  try {
    return deriveTabletReference(row.deviceId, row.localSequence);
  } catch {
    return null;
  }
}

function statusOf(
  row: OutboxRecord,
  attempts: readonly ResolutionCommandAttemptRecord[],
  settlements: ReadonlyMap<string, DeviceSettlement> | null,
): WorkerSavedItemStatus {
  const fault = selectEffectiveObservation(row).fault;
  const open =
    attempts.find((attempt) => attempt.state === 'SUBMITTED') ??
    attempts.find((attempt) => attempt.state === 'PREPARED') ??
    null;
  const journalFault = attempts.some((attempt) => attempt.journalIntegrityFaults.length > 0);
  // A terminal claim whose local registration write failed stays "Not sure it was sent" until
  // the registration is re-applied from the journal's retained result (design §11.5).
  const pendingRegistration =
    row.claimRegisteredId === undefined
      ? (attempts.find(
          (attempt) =>
            attempt.state === 'TERMINAL' &&
            CLAIM_REGISTERING_CODES.has(attempt.resultCode ?? '') &&
            attempt.resultEntityId !== null,
        ) ?? null)
      : null;
  const claimConflict =
    row.claimConflictId !== undefined ||
    attempts.some(
      (attempt) => attempt.state === 'TERMINAL' && attempt.resultCode === 'claim_key_conflict',
    );
  const envelopeReadable = operationEnvelopeV1Schema.safeParse(
    storedOperationEnvelope(row),
  ).success;
  const settlement = settlements?.get(row.operationId) ?? null;
  const tabletReference = safeTabletReference(row);
  return {
    operationId: row.operationId,
    operationType: row.operationType,
    typeLabel: operationTypeLabel(row.operationType),
    createdAt: row.clientCreatedAt,
    deliveryState: row.deliveryState,
    businessOutcome: row.businessOutcome,
    headline: deriveWorkerHeadline({
      deliveryState: row.deliveryState,
      businessOutcome: row.businessOutcome,
      attemptCount: row.attemptCount,
      settlement,
      integrityAlarm: fault !== null || claimConflict || journalFault,
      envelopeReadable,
      openClaimAttempt: pendingRegistration
        ? 'SUBMITTED'
        : open
          ? (open.state as 'PREPARED' | 'SUBMITTED')
          : null,
      claimRegistered: row.claimRegisteredId !== undefined,
    }),
    settlement,
    projectionAvailable: settlements !== null,
    fault,
    claimConflict,
    journalFault,
    claimRegistered: row.claimRegisteredId !== undefined,
    envelopeReadable,
    openClaimAttempt: open,
    pendingRegistration,
    lastTransportMessageCode: row.lastTransportMessageCode,
    tabletReference,
    totalCents: savedItemTotal(row),
    countedAsAttention:
      row.deliveryState === 'LOCAL_RECOVERY' ||
      row.businessOutcome === 'NEEDS_ATTENTION' ||
      physicalResolutionPolicy(row.operationType, row.businessOutcome, null) ===
        'unresolved_physical',
  };
}

async function projectionSettlements(
  db: ShopLocalDatabase,
  shopId: string,
): Promise<ReadonlyMap<string, DeviceSettlement> | null> {
  try {
    return (await loadWorkerOperationalProjection(db, shopId))?.settlements ?? null;
  } catch {
    return null;
  }
}

/**
 * Reads the active Worker's own rows and claim attempts in one readonly fenced transaction.
 * `operationId` narrows the read to one row (detail screen); otherwise W-1 inclusion applies:
 * the 20 newest rows of any type plus every LOCAL_RECOVERY, faulted or open-claim row.
 */
export async function readOwnWorkerSavedItemStatuses(
  db: ShopLocalDatabase,
  shopId: string,
  actorId: string,
  operationId?: string,
): Promise<readonly WorkerSavedItemStatus[]> {
  const settlements = await projectionSettlements(db, shopId);
  return db.transaction(
    'r',
    [
      db.authContexts,
      db.accountBindings,
      db.outbox,
      db.resolutionCommandAttempts,
      db.catalogueProducts,
    ],
    async () => {
      const auth = authContextSchema.safeParse(await db.authContexts.get('current'));
      const binding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
      if (
        !auth.success ||
        !binding.success ||
        auth.data.status !== 'authenticated' ||
        auth.data.userId === null ||
        auth.data.logoutIntent !== 'none' ||
        auth.data.signInAttempt !== null ||
        !liveAuthIdentityMatches(auth.data.userId) ||
        binding.data.status !== 'active' ||
        binding.data.role !== 'worker' ||
        binding.data.userId !== auth.data.userId ||
        actorId !== auth.data.userId ||
        shopId !== binding.data.shopId
      )
        return [];
      const rows = (await db.outbox.where('actorId').equals(actorId).toArray()).filter(
        (row) =>
          row.shopId === shopId &&
          row.actorId === actorId &&
          (operationId === undefined || row.operationId === operationId),
      );
      const attempts = (
        await db.resolutionCommandAttempts
          .filter((attempt) => attempt.actorId === actorId)
          .toArray()
      ).filter(
        (attempt) =>
          attempt.shopId === shopId && attempt.subjectKey.startsWith(CLAIM_SOURCE_PREFIX),
      );
      const attemptsBySource = new Map<string, ResolutionCommandAttemptRecord[]>();
      for (const attempt of attempts) {
        const source = attempt.subjectKey.slice(CLAIM_SOURCE_PREFIX.length);
        attemptsBySource.set(source, [...(attemptsBySource.get(source) ?? []), attempt]);
      }
      const statuses = rows
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .map((row) => statusOf(row, attemptsBySource.get(row.operationId) ?? [], settlements));
      if (operationId !== undefined) {
        const row = rows[0];
        if (!row || !statuses[0]) return [];
        const products = await db.catalogueProducts.where('shopId').equals(shopId).toArray();
        const byId = new Map(products.map((product) => [product.id, product]));
        return [
          {
            ...statuses[0],
            localView: localViewOf(row, byId),
            productNames: Object.fromEntries(
              products.map((product) => [product.id, product.name] as const),
            ),
          },
        ];
      }
      return statuses.filter(
        (status, index) =>
          index < NEWEST_ROWS ||
          status.deliveryState === 'LOCAL_RECOVERY' ||
          status.fault !== null ||
          status.claimConflict ||
          status.journalFault ||
          status.openClaimAttempt !== null ||
          status.pendingRegistration !== null,
      );
    },
  );
}

function localViewOf(
  row: OutboxRecord,
  products: ReadonlyMap<string, { readonly name: string; readonly unitCode: string }>,
): SavedItemLocalView | null {
  const name = (productId: string) => products.get(productId)?.name ?? 'Product';
  if (row.operationType === 'expense.record' && row.payloadVersion === 2) {
    const parsed = expenseRecordPayloadV2Schema.safeParse(row.payload);
    return parsed.success
      ? {
          kind: 'expense',
          amountCents: parsed.data.amountCents,
          paymentSource: parsed.data.paymentSource,
        }
      : null;
  }
  if (row.operationType !== 'sale.create') return null;
  const parsed =
    row.payloadVersion === 2
      ? saleCreatePayloadV2Schema.safeParse(row.payload)
      : row.payloadVersion === 1
        ? saleCreatePayloadV1Schema.safeParse(row.payload)
        : null;
  if (!parsed?.success) return null;
  return {
    kind: 'sale',
    lines: parsed.data.lines.map((line) => ({
      productName: name(line.productId),
      quantityThousandths: line.quantityThousandths,
      unitCode: products.get(line.productId)?.unitCode ?? null,
      totalCents: line.pricingMode === 'fixed' ? line.expectedLineTotalCents : line.unitPriceCents,
    })),
    payments:
      row.payloadVersion === 2
        ? (saleCreatePayloadV2Schema.safeParse(row.payload).data?.payments ?? []).map(
            (payment) => ({ method: payment.method, amountCents: payment.amountCents }),
          )
        : [],
  };
}

/** Integrity alarms the sign-out inspection does not already count (design §6.4). */
export function additionalAttentionCount(items: readonly WorkerSavedItemStatus[]): number {
  return items.filter(
    (item) =>
      !item.countedAsAttention && (item.fault !== null || item.claimConflict || item.journalFault),
  ).length;
}
