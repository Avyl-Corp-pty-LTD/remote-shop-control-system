import { canonicalizeUuid } from '@avyl/sync';
import type { ShopLocalDatabase, StockCountDraftRecord } from './database';

export interface StockCountDraftScope {
  readonly shopId: string;
  readonly actorId: string;
  readonly sessionId: string;
  readonly closingAttemptSeq: number;
}

export type StockCountDraftLine = StockCountDraftRecord['lines'][number];

function normalized(scope: StockCountDraftScope): StockCountDraftScope {
  if (!Number.isSafeInteger(scope.closingAttemptSeq) || scope.closingAttemptSeq < 1)
    throw new TypeError('Closing attempt must be a positive integer.');
  return {
    shopId: canonicalizeUuid(scope.shopId, 'shopId'),
    actorId: canonicalizeUuid(scope.actorId, 'actorId'),
    sessionId: canonicalizeUuid(scope.sessionId, 'sessionId'),
    closingAttemptSeq: scope.closingAttemptSeq,
  };
}

function identityFor(scope: StockCountDraftScope): string {
  const key = normalized(scope);
  return `${key.shopId}:${key.actorId}:${key.sessionId}:${key.closingAttemptSeq}`;
}

function validateLines(lines: readonly StockCountDraftLine[]): StockCountDraftLine[] {
  const seen = new Set<string>();
  return lines.map((line) => {
    const productId = canonicalizeUuid(line.productId, 'productId');
    if (seen.has(productId))
      throw new TypeError('A product can appear only once in a count draft.');
    seen.add(productId);
    if (!/^[a-z][a-z0-9_]{0,31}$/u.test(line.unitCode))
      throw new TypeError('Unit code is invalid.');
    if (typeof line.quantityText !== 'string' || line.quantityText.length > 32)
      throw new TypeError('Quantity entry is invalid.');
    if (typeof line.explicitlyConfirmedZero !== 'boolean')
      throw new TypeError('Zero confirmation marker is required.');
    return {
      productId,
      unitCode: line.unitCode,
      quantityText: line.quantityText,
      explicitlyConfirmedZero: line.explicitlyConfirmedZero,
    };
  });
}

/** Save Worker-entered values only. The canonical attempt is part of the key. */
export async function saveStockCountDraft(
  database: ShopLocalDatabase,
  scope: StockCountDraftScope,
  lines: readonly StockCountDraftLine[],
  now = new Date().toISOString(),
  identity?: { readonly attemptId?: string; readonly countId?: string },
): Promise<void> {
  const key = normalized(scope);
  const record: StockCountDraftRecord = {
    id: identityFor(key),
    ...key,
    lines: validateLines(lines),
    updatedAt: now,
    ...(identity?.attemptId
      ? { attemptId: canonicalizeUuid(identity.attemptId, 'attemptId') }
      : {}),
    ...(identity?.countId ? { countId: canonicalizeUuid(identity.countId, 'countId') } : {}),
  };
  await database.stockCountDrafts.put(record);
}

/** Reads only this actor's exact attempt. A confirmed invalidation purges that exact draft. */
export async function loadStockCountDraft(
  database: ShopLocalDatabase,
  scope: StockCountDraftScope,
  attemptIsCurrent: boolean,
): Promise<StockCountDraftRecord | undefined> {
  const id = identityFor(scope);
  const row = await database.stockCountDrafts.get(id);
  if (!row) return undefined;
  if (!attemptIsCurrent) {
    await database.stockCountDrafts.delete(id);
    return undefined;
  }
  return row;
}

export async function purgeStockCountDraft(
  database: ShopLocalDatabase,
  scope: StockCountDraftScope,
): Promise<void> {
  await database.stockCountDrafts.delete(identityFor(scope));
}

/** A fresh canonical OPEN/ACTIVE session state proves any prior closing attempt was resumed. */
export async function purgeResumedSessionStockCountDrafts(
  database: ShopLocalDatabase,
  shopId: string,
  actorId: string,
  sessionId: string,
): Promise<number> {
  const shop = canonicalizeUuid(shopId, 'shopId');
  const actor = canonicalizeUuid(actorId, 'actorId');
  const session = canonicalizeUuid(sessionId, 'sessionId');
  const rows = await database.stockCountDrafts
    .where('sessionId')
    .equals(session)
    .and((row) => row.shopId === shop && row.actorId === actor)
    .toArray();
  await database.stockCountDrafts.bulkDelete(rows.map((row) => row.id));
  return rows.length;
}
