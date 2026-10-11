import { z } from 'zod';
import { canonicalizeUuid } from '@avyl/sync';
import type { AuthContextRecord, ShopLocalDatabase } from './database';
import { accountBindingSchema } from './account-binding';
import { publishCoordinationEvent } from '../../offline/browser-coordination';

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
  })
  .strict()
  .refine((value) => (value.status === 'authenticated') === (value.userId !== null));

export type AuthContextRead =
  | { readonly kind: 'missing' }
  | { readonly kind: 'valid'; readonly context: AuthContextRecord }
  | { readonly kind: 'invalid' };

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

export async function readAuthContext(db: ShopLocalDatabase): Promise<AuthContextRead> {
  const raw: unknown = await db.authContexts.get('current');
  if (raw === undefined) return { kind: 'missing' };
  const parsed = authContextSchema.safeParse(raw);
  return parsed.success ? { kind: 'valid', context: parsed.data } : { kind: 'invalid' };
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
  const next = await db.transaction('rw', [db.authContexts, db.accountBindings], async () => {
    const previousRaw: unknown = await db.authContexts.get('current');
    const previous = authContextSchema.safeParse(previousRaw);
    if (previousRaw !== undefined && !previous.success)
      throw new TypeError('Local auth context is incompatible.');
    const old = previous.success ? previous.data : null;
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
    }
    const generation = (old?.generation ?? 0) + (changed ? 1 : 0);
    const next = authContextSchema.parse({
      id: 'current',
      schemaVersion: 1,
      userId,
      status,
      generation,
      operationalState: changed ? 'unready' : (old?.operationalState ?? 'unready'),
    });
    await db.authContexts.put(next);
    return next;
  });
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
  const next = await db.transaction('rw', [db.authContexts, db.accountBindings], async () => {
    const raw: unknown = await db.authContexts.get('current');
    const parsed = authContextSchema.safeParse(raw);
    if (raw !== undefined && !parsed.success)
      throw new TypeError('Local auth context is incompatible.');
    const old = parsed.success ? parsed.data : null;
    if ((old?.generation ?? 0) !== expected.generation || (old?.userId ?? null) !== expected.userId)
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
    }
    const next = authContextSchema.parse({
      id: 'current',
      schemaVersion: 1,
      userId,
      status,
      generation: (old?.generation ?? 0) + (changed ? 1 : 0),
      operationalState: changed ? 'unready' : (old?.operationalState ?? 'unready'),
    });
    await db.authContexts.put(next);
    return next;
  });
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
      parsed.data.status !== 'authenticated' ||
      parsed.data.userId !== userId ||
      parsed.data.generation !== generation
    )
      return false;
    await db.authContexts.put({ ...parsed.data, operationalState });
    return true;
  });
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
