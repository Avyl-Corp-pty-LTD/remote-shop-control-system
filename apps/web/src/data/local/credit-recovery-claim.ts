import { z } from 'zod';
import { canonicalizeUuid } from '@avyl/sync';
import type { ShopLocalDatabase, CreditRecoveryClaimRecord } from './database';
import { localDatabase } from './database';
import { publishCoordinationEvent } from '../../offline/browser-coordination';

export type LocalCreditRecoveryPointer =
  | { readonly kind: 'reservation_request'; readonly id: string }
  | { readonly kind: 'operation'; readonly id: string };

const pointerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('reservation_request'), id: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('operation'), id: z.string().uuid() }).strict(),
]);

function canonicalScope(
  shopId: string,
  actorId: string,
): {
  id: string;
  shopId: string;
  actorId: string;
} {
  const shop = canonicalizeUuid(shopId, 'creditRecovery.shopId');
  const actor = canonicalizeUuid(actorId, 'creditRecovery.actorId');
  return { id: `${shop}:${actor}`, shopId: shop, actorId: actor };
}

function validPointer(pointer: LocalCreditRecoveryPointer): LocalCreditRecoveryPointer {
  const parsed = pointerSchema.safeParse(pointer);
  if (!parsed.success) throw new TypeError('Credit recovery claim is invalid.');
  return { ...parsed.data, id: canonicalizeUuid(parsed.data.id, 'creditRecovery.pointerId') };
}

function toPointer(record: CreditRecoveryClaimRecord): LocalCreditRecoveryPointer {
  const pointer = validPointer({ kind: record.pointerKind, id: record.pointerId });
  const scope = canonicalScope(record.shopId, record.actorId);
  if (record.id !== scope.id) throw new TypeError('Credit recovery scope is invalid.');
  return pointer;
}

function samePointer(
  left: LocalCreditRecoveryPointer | null,
  right: LocalCreditRecoveryPointer,
): boolean {
  return left?.kind === right.kind && left.id === right.id;
}

function recordFor(
  scope: ReturnType<typeof canonicalScope>,
  pointer: LocalCreditRecoveryPointer,
): CreditRecoveryClaimRecord {
  return {
    ...scope,
    pointerKind: pointer.kind,
    pointerId: pointer.id,
    updatedAt: new Date().toISOString(),
  };
}

function notify(db: ShopLocalDatabase, shopId: string): void {
  if (db === localDatabase) publishCoordinationEvent({ event: 'CREDIT_RECOVERY_CHANGED', shopId });
}

export type ClaimAcquireResult =
  | { readonly kind: 'acquired'; readonly pointer: LocalCreditRecoveryPointer }
  | { readonly kind: 'conflict'; readonly pointer: LocalCreditRecoveryPointer };

/** One IndexedDB read/write transaction owns the active recovery claim per shop/actor. */
export async function acquireCreditRecoveryClaim(
  shopId: string,
  actorId: string,
  candidate: LocalCreditRecoveryPointer,
  db: ShopLocalDatabase = localDatabase,
): Promise<ClaimAcquireResult> {
  const scope = canonicalScope(shopId, actorId);
  const pointer = validPointer(candidate);
  const result = await db.transaction('rw', db.creditRecoveryClaims, async () => {
    const currentRecord = await db.creditRecoveryClaims.get(scope.id);
    if (currentRecord) {
      const current = toPointer(currentRecord);
      return samePointer(current, pointer)
        ? ({ kind: 'acquired', pointer: current } as const)
        : ({ kind: 'conflict', pointer: current } as const);
    }
    await db.creditRecoveryClaims.add(recordFor(scope, pointer));
    return { kind: 'acquired', pointer } as const;
  });
  if (result.kind === 'acquired') notify(db, scope.shopId);
  return result;
}

export async function readCreditRecoveryClaim(
  shopId: string,
  actorId: string,
  db: ShopLocalDatabase = localDatabase,
): Promise<LocalCreditRecoveryPointer | null> {
  const scope = canonicalScope(shopId, actorId);
  const record = await db.creditRecoveryClaims.get(scope.id);
  return record ? toPointer(record) : null;
}

export interface ClaimMutationResult {
  readonly changed: boolean;
  readonly current: LocalCreditRecoveryPointer | null;
}

export interface ClaimTransitionResult extends ClaimMutationResult {
  /** True when the target was already the durable claim before this transition. */
  readonly alreadyCurrent: boolean;
}

/** Compare-and-set transition; an already-applied same transition is idempotent. */
export async function transitionCreditRecoveryClaim(
  shopId: string,
  actorId: string,
  expected: LocalCreditRecoveryPointer,
  next: LocalCreditRecoveryPointer,
  db: ShopLocalDatabase = localDatabase,
): Promise<ClaimTransitionResult> {
  const scope = canonicalScope(shopId, actorId);
  const expectedPointer = validPointer(expected);
  const nextPointer = validPointer(next);
  const result = await db.transaction('rw', db.creditRecoveryClaims, async () => {
    const record = await db.creditRecoveryClaims.get(scope.id);
    if (!record) return { changed: false, current: null, alreadyCurrent: false };
    const current = toPointer(record);
    if (samePointer(current, nextPointer)) return { changed: true, current, alreadyCurrent: true };
    if (!samePointer(current, expectedPointer))
      return { changed: false, current, alreadyCurrent: false };
    await db.creditRecoveryClaims.put(recordFor(scope, nextPointer));
    return { changed: true, current: nextPointer, alreadyCurrent: false };
  });
  if (result.changed) notify(db, scope.shopId);
  return result;
}

/** Clear only the exact terminalized claim; a newer tab's claim is never removed. */
export async function clearCreditRecoveryClaim(
  shopId: string,
  actorId: string,
  expected: LocalCreditRecoveryPointer,
  db: ShopLocalDatabase = localDatabase,
): Promise<ClaimMutationResult> {
  const scope = canonicalScope(shopId, actorId);
  const expectedPointer = validPointer(expected);
  const result = await db.transaction('rw', db.creditRecoveryClaims, async () => {
    const record = await db.creditRecoveryClaims.get(scope.id);
    if (!record) return { changed: false, current: null };
    const current = toPointer(record);
    if (!samePointer(current, expectedPointer)) return { changed: false, current };
    await db.creditRecoveryClaims.delete(scope.id);
    return { changed: true, current: null };
  });
  if (result.changed) notify(db, scope.shopId);
  return result;
}
