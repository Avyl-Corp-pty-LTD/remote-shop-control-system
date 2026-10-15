import { z } from 'zod';
import { canonicalizeUuid } from '@avyl/sync';
import type { AuthContextRecord, ShopLocalDatabase } from './database';
import { accountBindingSchema } from './account-binding';
import { publishCoordinationEvent } from '../../offline/browser-coordination';
import { getRuntimeId } from '../../offline/browser-coordination';

const uuid = z
  .string()
  .uuid()
  .refine((value) => value === value.toLowerCase());
export const authContextSchema = z
  .object({
    id: z.literal('current'),
    schemaVersion: z.literal(1),
    userId: uuid.nullable(),
    status: z.enum(['authenticated', 'signed_out']),
    generation: z.number().int().nonnegative().safe(),
    operationalState: z.enum(['unready', 'ready']),
    logoutIntent: z.enum(['none', 'pending', 'complete']).default('none'),
    signInAttempt: z
      .object({
        attemptId: z.string().uuid(),
        ownerRuntimeId: z.string().min(1).max(128),
        expiresAt: z.string().datetime({ offset: true }),
      })
      .nullable()
      .default(null),
  })
  .strict()
  .refine((value) => (value.status === 'authenticated') === (value.userId !== null));

export type AuthContextRead =
  | { readonly kind: 'missing' }
  | { readonly kind: 'valid'; readonly context: AuthContextRecord }
  | { readonly kind: 'invalid' };

export const SIGN_IN_ATTEMPT_LEASE_MS = 120_000;

export class IdentityWriteBlockedError extends Error {
  constructor() {
    super('Identity transition is fenced by durable logout intent.');
    this.name = 'IdentityWriteBlockedError';
  }
}

// Synchronous same-tab deny hint. The persisted marker remains the durable
// authority; this closes the async IndexedDB gap after auth-js emits a change.
let liveAuthIdentityHint: string | null | undefined;

export function noteLiveAuthIdentity(rawUserId: string | null): void {
  if (rawUserId === null) {
    liveAuthIdentityHint = null;
    return;
  }
  try {
    liveAuthIdentityHint = canonicalizeUuid(rawUserId, 'auth.userId');
  } catch {
    liveAuthIdentityHint = null;
  }
}

export function liveAuthIdentityMatches(userId: string): boolean {
  return liveAuthIdentityHint === undefined || liveAuthIdentityHint === userId;
}

/** Test seam: a fresh browser runtime starts without an in-memory auth identity hint. */
export function resetLiveAuthIdentityHintForTests(): void {
  liveAuthIdentityHint = undefined;
}

export async function readAuthContext(db: ShopLocalDatabase): Promise<AuthContextRead> {
  const raw: unknown = await db.authContexts.get('current');
  if (raw === undefined) return { kind: 'missing' };
  const parsed = authContextSchema.safeParse(raw);
  return parsed.success ? { kind: 'valid', context: parsed.data } : { kind: 'invalid' };
}

export async function purgeSensitiveShopProjection(
  db: ShopLocalDatabase,
  shopId: string,
): Promise<void> {
  await db.snapshots.delete(`${shopId}:worker_projection`);
  await db.referenceSnapshots.where('shopId').equals(shopId).delete();
  await db.acknowledgements.where('shopId').equals(shopId).delete();
  await db.syncMetadata.delete(`snapshot_identity:${shopId}:worker_projection`);
  await db.stockProjectionState.where('shopId').equals(shopId).delete();
  await db.cashProjectionState.where('shopId').equals(shopId).delete();
  await db.customerReferences.where('shopId').equals(shopId).delete();
}

export async function purgeAllSensitiveProjections(db: ShopLocalDatabase): Promise<void> {
  const snapshots = await db.snapshots.toArray();
  for (const snapshot of snapshots)
    if (snapshot.resourceType === 'worker_projection') await db.snapshots.delete(snapshot.id);
  await db.referenceSnapshots.clear();
  await db.acknowledgements.clear();
  const metadata = await db.syncMetadata.toArray();
  for (const row of metadata)
    if (row.id.startsWith('snapshot_identity:')) await db.syncMetadata.delete(row.id);
  await db.stockProjectionState.clear();
  await db.cashProjectionState.clear();
  await db.customerReferences.clear();
}

/**
 * Persist the current non-secret actor identity. Identity changes and prior-account
 * lease invalidation are one IndexedDB transaction, so callers cannot publish READY
 * for the next actor while the prior actor still has an active local lease.
 */
export async function setCurrentAuthContext(
  db: ShopLocalDatabase,
  rawUserId: string | null,
  statusAt: string,
): Promise<AuthContextRecord> {
  const userId = rawUserId === null ? null : canonicalizeUuid(rawUserId, 'auth.userId');
  const time = new Date(Date.parse(statusAt)).toISOString();
  let changedIdentity = false;
  const next = await db.transaction(
    'rw',
    [
      db.authContexts,
      db.accountBindings,
      db.snapshots,
      db.referenceSnapshots,
      db.acknowledgements,
      db.stockProjectionState,
      db.cashProjectionState,
      db.customerReferences,
      db.syncMetadata,
    ],
    async () => {
      const previousRaw: unknown = await db.authContexts.get('current');
      const previous = authContextSchema.safeParse(previousRaw);
      if (previousRaw !== undefined && !previous.success)
        throw new TypeError('Local auth context is incompatible.');
      const old = previous.success ? previous.data : null;
      if (old?.logoutIntent !== undefined && old.logoutIntent !== 'none')
        throw new IdentityWriteBlockedError();
      if (old?.status === 'authenticated' && userId !== null && old.userId !== userId)
        throw new IdentityWriteBlockedError();
      const status = userId === null ? 'signed_out' : 'authenticated';
      const changed = !old || old.userId !== userId || old.status !== status;
      changedIdentity = changed;
      if (changed) {
        const bindingRaw: unknown = await db.accountBindings.get('current');
        const binding = accountBindingSchema.safeParse(bindingRaw);
        if (
          binding.success &&
          binding.data.status === 'active' &&
          (userId === null || binding.data.userId !== userId)
        ) {
          await db.accountBindings.put(
            accountBindingSchema.parse({
              ...binding.data,
              status: 'signed_out',
              verifiedAt: null,
              statusAt: time,
            }),
          );
        }
        if (binding.success) await purgeSensitiveShopProjection(db, binding.data.shopId);
        else await purgeAllSensitiveProjections(db);
      }
      const generation = (old?.generation ?? 0) + (changed ? 1 : 0);
      const next = authContextSchema.parse({
        id: 'current',
        schemaVersion: 1,
        userId,
        status,
        generation,
        operationalState: changed ? 'unready' : (old?.operationalState ?? 'unready'),
        logoutIntent: old?.logoutIntent ?? 'none',
        signInAttempt: old?.signInAttempt ?? null,
      });
      await db.authContexts.put(next);
      return next;
    },
  );
  if (changedIdentity)
    publishCoordinationEvent({
      event: next.status === 'signed_out' ? 'LOGGED_OUT' : 'AUTH_CHANGED',
      authGeneration: next.generation,
    });
  return next;
}

/**
 * Startup identity writes are compare-and-set operations. The generation and
 * identity read before auth restoration must still be current when the write
 * reaches IndexedDB, or an older startup is superseded.
 */
export async function compareAndSetCurrentAuthContext(
  db: ShopLocalDatabase,
  rawUserId: string | null,
  statusAt: string,
  expected: { readonly generation: number; readonly userId: string | null },
): Promise<AuthContextRecord | null> {
  const userId = rawUserId === null ? null : canonicalizeUuid(rawUserId, 'auth.userId');
  const time = new Date(Date.parse(statusAt)).toISOString();
  const next = await db.transaction(
    'rw',
    [
      db.authContexts,
      db.accountBindings,
      db.snapshots,
      db.referenceSnapshots,
      db.acknowledgements,
      db.stockProjectionState,
      db.cashProjectionState,
      db.customerReferences,
      db.syncMetadata,
    ],
    async () => {
      const raw: unknown = await db.authContexts.get('current');
      const parsed = authContextSchema.safeParse(raw);
      if (raw !== undefined && !parsed.success)
        throw new TypeError('Local auth context is incompatible.');
      const old = parsed.success ? parsed.data : null;
      if (old?.logoutIntent !== undefined && old.logoutIntent !== 'none') return null;
      if (old?.status === 'authenticated' && userId !== null && old.userId !== userId) return null;
      if (
        (old?.generation ?? 0) !== expected.generation ||
        (old?.userId ?? null) !== expected.userId
      )
        return null;
      const status = userId === null ? 'signed_out' : 'authenticated';
      const changed = !old || old.userId !== userId || old.status !== status;
      if (changed) {
        const binding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
        if (
          binding.success &&
          binding.data.status === 'active' &&
          (userId === null || binding.data.userId !== userId)
        ) {
          await db.accountBindings.put(
            accountBindingSchema.parse({
              ...binding.data,
              status: 'signed_out',
              verifiedAt: null,
              statusAt: time,
            }),
          );
        }
        if (binding.success) await purgeSensitiveShopProjection(db, binding.data.shopId);
        else await purgeAllSensitiveProjections(db);
      }
      const next = authContextSchema.parse({
        id: 'current',
        schemaVersion: 1,
        userId,
        status,
        generation: (old?.generation ?? 0) + (changed ? 1 : 0),
        operationalState: changed ? 'unready' : (old?.operationalState ?? 'unready'),
        logoutIntent: old?.logoutIntent ?? 'none',
        signInAttempt: old?.signInAttempt ?? null,
      });
      await db.authContexts.put(next);
      return next;
    },
  );
  if (next && next.generation > expected.generation)
    publishCoordinationEvent({
      event: next.status === 'signed_out' ? 'LOGGED_OUT' : 'AUTH_CHANGED',
      authGeneration: next.generation,
    });
  return next;
}

export async function setAuthOperationalState(
  db: ShopLocalDatabase,
  userId: string,
  generation: number,
  operationalState: 'unready' | 'ready',
): Promise<boolean> {
  userId = canonicalizeUuid(userId, 'auth.userId');
  return db.transaction('rw', db.authContexts, async () => {
    const parsed = authContextSchema.safeParse(await db.authContexts.get('current'));
    if (
      !parsed.success ||
      parsed.data.logoutIntent !== 'none' ||
      parsed.data.status !== 'authenticated' ||
      parsed.data.userId !== userId ||
      parsed.data.generation !== generation
    )
      return false;
    await db.authContexts.put({ ...parsed.data, operationalState });
    return true;
  });
}

/** The first durable logout boundary: identity invalidation and sensitive projection purge commit together. */
export function beginDurableLogout(
  db: ShopLocalDatabase,
  statusAt: string,
): Promise<AuthContextRecord>;
export function beginDurableLogout(
  db: ShopLocalDatabase,
  statusAt: string,
  expectedIdentity: { readonly userId: string; readonly generation: number },
): Promise<AuthContextRecord | null>;
export async function beginDurableLogout(
  db: ShopLocalDatabase,
  statusAt: string,
  expectedIdentity?: { readonly userId: string; readonly generation: number },
): Promise<AuthContextRecord | null> {
  const time = new Date(Date.parse(statusAt)).toISOString();
  const next = await db.transaction(
    'rw',
    [
      db.authContexts,
      db.accountBindings,
      db.snapshots,
      db.referenceSnapshots,
      db.acknowledgements,
      db.stockProjectionState,
      db.cashProjectionState,
      db.customerReferences,
      db.syncMetadata,
    ],
    async () => {
      const previousRaw: unknown = await db.authContexts.get('current');
      const previous = authContextSchema.safeParse(previousRaw);
      if (previousRaw !== undefined && !previous.success)
        throw new TypeError('Local auth context is incompatible.');
      const old = previous.success ? previous.data : null;
      if (
        expectedIdentity &&
        (old?.status !== 'authenticated' ||
          old.userId !== expectedIdentity.userId ||
          old.generation !== expectedIdentity.generation)
      )
        return null;
      if (old?.signInAttempt && Date.parse(old.signInAttempt.expiresAt) > Date.parse(time))
        throw new IdentityWriteBlockedError();
      const binding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
      if (binding.success) {
        await db.accountBindings.put(
          accountBindingSchema.parse({
            ...binding.data,
            status: 'signed_out',
            verifiedAt: null,
            statusAt: time,
          }),
        );
        await purgeSensitiveShopProjection(db, binding.data.shopId);
      } else await purgeAllSensitiveProjections(db);
      const record = authContextSchema.parse({
        id: 'current',
        schemaVersion: 1,
        userId: null,
        status: 'signed_out',
        generation: (old?.generation ?? 0) + 1,
        operationalState: 'unready',
        logoutIntent: 'pending',
        signInAttempt: null,
      });
      await db.authContexts.put(record);
      return record;
    },
  );
  if (!next) return null;
  noteLiveAuthIdentity(null);
  publishCoordinationEvent({ event: 'LOGGED_OUT', authGeneration: next.generation });
  return next;
}

export async function completeDurableLogout(
  db: ShopLocalDatabase,
  attemptId?: string,
): Promise<void> {
  await db.transaction('rw', db.authContexts, async () => {
    const parsed = authContextSchema.safeParse(await db.authContexts.get('current'));
    if (!parsed.success || parsed.data.logoutIntent === 'none') return;
    const activeAttempt = parsed.data.signInAttempt;
    if (
      activeAttempt &&
      Date.parse(activeAttempt.expiresAt) > Date.now() &&
      activeAttempt.attemptId !== attemptId
    )
      return;
    await db.authContexts.put({ ...parsed.data, logoutIntent: 'complete', signInAttempt: null });
  });
}

/** A live attempt protects auth-js storage from a stale tab's cleanup. It grants no identity authority. */
export async function beginExplicitSignIn(
  db: ShopLocalDatabase,
  attemptId: string,
  startedAt: string,
): Promise<void> {
  const now = Date.parse(startedAt);
  if (!Number.isFinite(now)) throw new TypeError('Sign-in start time is invalid.');
  await db.transaction('rw', db.authContexts, async () => {
    const parsed = authContextSchema.safeParse(await db.authContexts.get('current'));
    if (!parsed.success) throw new TypeError('A signed-out identity marker is required.');
    if (parsed.data.status !== 'signed_out') throw new IdentityWriteBlockedError();
    if (parsed.data.signInAttempt && Date.parse(parsed.data.signInAttempt.expiresAt) > now)
      throw new IdentityWriteBlockedError();
    await db.authContexts.put({
      ...parsed.data,
      logoutIntent: 'pending',
      signInAttempt: {
        attemptId,
        ownerRuntimeId: getRuntimeId(),
        expiresAt: new Date(now + SIGN_IN_ATTEMPT_LEASE_MS).toISOString(),
      },
    });
  });
}

/** Sole transition that may clear durable logout intent and adopt an explicit sign-in response. */
export async function completeExplicitSignIn(
  db: ShopLocalDatabase,
  attemptId: string,
  rawUserId: string,
  statusAt: string,
): Promise<AuthContextRecord | null> {
  const userId = canonicalizeUuid(rawUserId, 'auth.userId');
  const now = Date.parse(statusAt);
  const time = new Date(now).toISOString();
  return db.transaction('rw', [db.authContexts, db.accountBindings], async () => {
    const parsed = authContextSchema.safeParse(await db.authContexts.get('current'));
    if (
      !parsed.success ||
      parsed.data.logoutIntent !== 'pending' ||
      parsed.data.signInAttempt?.attemptId !== attemptId ||
      parsed.data.signInAttempt.ownerRuntimeId !== getRuntimeId() ||
      Date.parse(parsed.data.signInAttempt.expiresAt) <= now
    )
      return null;
    const old = parsed.data;
    const binding = accountBindingSchema.safeParse(await db.accountBindings.get('current'));
    if (binding.success && binding.data.userId !== userId && binding.data.status === 'active')
      await db.accountBindings.put({
        ...binding.data,
        status: 'signed_out',
        verifiedAt: null,
        statusAt: time,
      });
    const next = authContextSchema.parse({
      ...old,
      userId,
      status: 'authenticated',
      generation: old.generation + 1,
      operationalState: 'unready',
      logoutIntent: 'none',
      signInAttempt: null,
    });
    await db.authContexts.put(next);
    return next;
  });
}

export async function logoutIntentActive(db: ShopLocalDatabase): Promise<boolean> {
  const parsed = authContextSchema.safeParse(await db.authContexts.get('current'));
  return !parsed.success || parsed.data.logoutIntent !== 'none';
}

export async function authContextMatches(
  db: ShopLocalDatabase,
  userId: string,
  generation?: number,
): Promise<boolean> {
  const context = await readAuthContext(db);
  return (
    context.kind === 'valid' &&
    context.context.status === 'authenticated' &&
    context.context.userId === canonicalizeUuid(userId, 'auth.userId') &&
    (generation === undefined || context.context.generation === generation)
  );
}
