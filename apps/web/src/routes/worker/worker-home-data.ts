import type { SignOutWorkInspection } from '../../data/local/sign-out-inspection';
import type { ShopLocalDatabase } from '../../data/local/database';
import { loadWorkerOperationalProjection } from '../../offline/projection-coordinator';
import { listPreparedExpenseAttempts } from '../../data/local/expense-attempts';
import { authContextSchema, liveAuthIdentityMatches } from '../../data/local/auth-context';
import { accountBindingSchema } from '../../data/local/account-binding';
import { readOwnWorkerSavedItemStatuses, type WorkerSavedItemStatus } from './saved-item-data';
import {
  saleCreatePayloadV1Schema,
  saleCreatePayloadV2Schema,
  expenseRecordPayloadV2Schema,
} from '@avyl/sync-contracts';

export interface WorkerSavedItem {
  readonly createdAt: string;
  readonly type: 'Sale' | 'Expense';
  readonly totalCents: string | null;
  readonly state: string;
}

function savedItemState(
  row: {
    deliveryState: string;
    businessOutcome: string;
    attemptCount: number;
  },
  resultCode: string | null,
): string {
  if (row.deliveryState === 'LOCAL_RECOVERY') return 'Kept on this tablet for the Owner.';
  if (row.deliveryState === 'LEASED') return 'Saved. Checking with the server.';
  if (row.deliveryState === 'AWAITING_DEPENDENCIES' || row.attemptCount > 0)
    return 'Saved. Checking with the server.';
  if (row.deliveryState !== 'DELIVERED') return 'Saved. Waiting to send.';
  if (row.businessOutcome === 'ACCEPTED') return 'Recorded.';
  if (row.businessOutcome === 'REJECTED')
    return resultCode === 'insufficient_stock'
      ? 'Not recorded: there was not enough stock. If cash was received, keep it separate and tell the Owner to resolve it.'
      : 'Not recorded. Tell the Owner.';
  if (row.businessOutcome === 'NEEDS_ATTENTION')
    return resultCode === 'session_not_active'
      ? 'Session changed. Tell the Owner.'
      : resultCode === 'actor_membership_revoked'
        ? 'This account no longer has access. Tell the Owner.'
        : 'Needs Owner review.';
  return 'Saved. Checking with the server.';
}

export function savedItemTotal(row: {
  operationType: string;
  payloadVersion: number;
  payload: unknown;
}): string | null {
  if (row.operationType === 'expense.record' && row.payloadVersion === 2) {
    const parsed = expenseRecordPayloadV2Schema.safeParse(row.payload);
    return parsed.success ? parsed.data.amountCents : null;
  }
  if (row.operationType !== 'sale.create') return null;
  if (row.payloadVersion === 2) {
    const parsed = saleCreatePayloadV2Schema.safeParse(row.payload);
    if (!parsed.success) return null;
    return parsed.data.payments
      .reduce((total, payment) => total + BigInt(payment.amountCents), 0n)
      .toString();
  }
  if (row.payloadVersion === 1) {
    const parsed = saleCreatePayloadV1Schema.safeParse(row.payload);
    if (!parsed.success) return null;
    return parsed.data.lines
      .reduce(
        (total, line) =>
          total +
          BigInt(line.pricingMode === 'fixed' ? line.expectedLineTotalCents : line.unitPriceCents),
        0n,
      )
      .toString();
  }
  return null;
}

/**
 * Returns a minimal own-work receipt list. The durable identity marker and active Worker binding
 * are checked in the same readonly transaction as the row scan, so restart can expose status
 * without reviving mutation authority or reading another actor's payload.
 */
export async function readOwnWorkerSavedItems(
  db: ShopLocalDatabase,
  expectedShopId?: string,
  expectedActorId?: string,
): Promise<readonly WorkerSavedItem[]> {
  return db.transaction(
    'r',
    [db.authContexts, db.accountBindings, db.outbox, db.operationResults],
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
        (expectedActorId && expectedActorId !== auth.data.userId) ||
        (expectedShopId && expectedShopId !== binding.data.shopId)
      )
        return [];
      const actorId = auth.data.userId;
      const rows = await db.outbox.where('actorId').equals(actorId).toArray();
      const savedRows = rows
        .filter(
          (row) =>
            row.shopId === binding.data.shopId &&
            row.actorId === actorId &&
            (row.operationType === 'sale.create' || row.operationType === 'expense.record'),
        )
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .slice(0, 20);
      const resultCodes = await Promise.all(
        savedRows.map(async (row) => (await db.operationResults.get(row.id))?.resultCode ?? null),
      );
      return savedRows.map((row, index) => ({
        createdAt: row.clientCreatedAt,
        type: row.operationType === 'sale.create' ? 'Sale' : 'Expense',
        totalCents: savedItemTotal(row),
        state: savedItemState(row, resultCodes[index] ?? null),
      }));
    },
  );
}

export interface WorkerHomeData {
  readonly projectionAvailable: boolean;
  readonly cash: {
    readonly sessionId: string | null;
    readonly projectedCurrentCashCents: string | null;
    /** Unresolved physical cash in the active session; already included in expected cash. */
    readonly currentUnresolvedCashCents: string;
    /** Unresolved/pending physical cash tied to earlier sessions; never added to expected cash. */
    readonly historicalUnresolvedCashCents: string;
  };
  /** This Worker's own unfinished (PREPARED) expense drafts. */
  readonly unfinishedExpenseDrafts: number;
  readonly stock: {
    readonly available: boolean;
    readonly tracked: number;
    readonly outOfStock: number;
  };
  readonly work: SignOutWorkInspection;
  readonly savedItems: readonly WorkerSavedItem[];
  /** Settlement-backed saved-item rows (design §6.1); empty without an actor. */
  readonly savedItemStatuses: readonly WorkerSavedItemStatus[];
}

/** Reads only the active shop's canonical catalogue/projection and the current actor's safe work summary. */
export async function readWorkerHomeData(
  db: ShopLocalDatabase,
  shopId: string,
  inspectSignOutWork: () => Promise<SignOutWorkInspection>,
  actorId?: string,
): Promise<WorkerHomeData> {
  const [
    projectionResult,
    catalogueResult,
    workResult,
    draftsResult,
    savedItemsResult,
    statusesResult,
  ] = await Promise.allSettled([
    loadWorkerOperationalProjection(db, shopId),
    db.catalogueProducts.where('shopId').equals(shopId).toArray(),
    inspectSignOutWork(),
    actorId ? listPreparedExpenseAttempts(db, shopId, actorId) : Promise.resolve([]),
    actorId ? readOwnWorkerSavedItems(db, shopId, actorId) : Promise.resolve([]),
    actorId ? readOwnWorkerSavedItemStatuses(db, shopId, actorId) : Promise.resolve([]),
  ]);
  const projection = projectionResult.status === 'fulfilled' ? projectionResult.value : null;
  const catalogue = catalogueResult.status === 'fulfilled' ? catalogueResult.value : null;
  const work =
    workResult.status === 'fulfilled'
      ? workResult.value
      : {
          status: 'LOCAL_RECOVERY_OR_ATTENTION' as const,
          inspectionAvailable: false,
          unresolvedCount: null,
          pendingSyncCount: null,
          recoveryOrAttentionCount: null,
          unsavedDraftCount: null,
        };
  const physicalProducts = (catalogue ?? []).filter(
    (product) => product.shopId === shopId && product.isActive && product.kind === 'physical',
  );
  const quantities = projection?.inventory.quantitiesThousandths;
  const projectedQuantities = physicalProducts.map((product) => quantities?.[product.id]);
  const stockAvailable =
    projection !== null &&
    catalogue !== null &&
    projectedQuantities.every((quantity) => quantity !== undefined);
  return {
    projectionAvailable: projection !== null && catalogue !== null,
    cash: {
      sessionId: projection?.cash.sessionId ?? null,
      projectedCurrentCashCents: projection?.cash.projectedCurrentCashCents ?? null,
      currentUnresolvedCashCents: projection?.cash.currentUnresolvedCashCents ?? '0',
      historicalUnresolvedCashCents: projection?.cash.historicalUnresolvedCashCents ?? '0',
    },
    unfinishedExpenseDrafts: draftsResult.status === 'fulfilled' ? draftsResult.value.length : 0,
    stock: {
      available: stockAvailable,
      tracked: physicalProducts.length,
      outOfStock: stockAvailable
        ? projectedQuantities.filter((quantity) => BigInt(quantity!) <= 0n).length
        : 0,
    },
    work,
    savedItems: savedItemsResult.status === 'fulfilled' ? savedItemsResult.value : [],
    savedItemStatuses: statusesResult.status === 'fulfilled' ? statusesResult.value : [],
  };
}
