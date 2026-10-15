import { canonicalizeUuid } from '@avyl/sync';
import type { ShopLocalDatabase, PendingCreditFenceRecord } from './database';
import { localDatabase } from './database';
import { publishCoordinationEvent } from '../../offline/browser-coordination';

function scopeId(shopId: string, actorId: string, operationId: string) {
  const shop = canonicalizeUuid(shopId, 'pendingCreditFence.shopId');
  const actor = canonicalizeUuid(actorId, 'pendingCreditFence.actorId');
  const operation = canonicalizeUuid(operationId, 'pendingCreditFence.operationId');
  return {
    id: `${shop}:${actor}:${operation}`,
    shopId: shop,
    actorId: actor,
    operationId: operation,
  };
}

function notify(db: ShopLocalDatabase, shopId: string): void {
  if (db === localDatabase) publishCoordinationEvent({ event: 'CREDIT_RECOVERY_CHANGED', shopId });
}

/** Idempotently records cleanup responsibility without storing business payload. */
export async function enqueuePendingCreditFence(
  shopId: string,
  actorId: string,
  operationId: string,
  db: ShopLocalDatabase = localDatabase,
): Promise<PendingCreditFenceRecord> {
  const scope = scopeId(shopId, actorId, operationId);
  const result = await db.transaction('rw', db.pendingCreditFences, async () => {
    const existing = await db.pendingCreditFences.get(scope.id);
    if (existing) return existing;
    const record: PendingCreditFenceRecord = {
      ...scope,
      createdAt: new Date().toISOString(),
    };
    await db.pendingCreditFences.add(record);
    return record;
  });
  notify(db, scope.shopId);
  return result;
}

export async function listPendingCreditFences(
  shopId: string,
  actorId: string,
  db: ShopLocalDatabase = localDatabase,
): Promise<readonly PendingCreditFenceRecord[]> {
  const shop = canonicalizeUuid(shopId, 'pendingCreditFence.shopId');
  const actor = canonicalizeUuid(actorId, 'pendingCreditFence.actorId');
  return db.pendingCreditFences.where('[shopId+actorId]').equals([shop, actor]).toArray();
}

/** Deletes only the exact actor/shop/operation marker after canonical terminal truth. */
export async function deletePendingCreditFence(
  shopId: string,
  actorId: string,
  operationId: string,
  db: ShopLocalDatabase = localDatabase,
): Promise<boolean> {
  const scope = scopeId(shopId, actorId, operationId);
  const changed = await db.transaction('rw', db.pendingCreditFences, async () => {
    const current = await db.pendingCreditFences.get(scope.id);
    if (
      !current ||
      current.shopId !== scope.shopId ||
      current.actorId !== scope.actorId ||
      current.operationId !== scope.operationId
    )
      return false;
    await db.pendingCreditFences.delete(scope.id);
    return true;
  });
  if (changed) notify(db, scope.shopId);
  return changed;
}
