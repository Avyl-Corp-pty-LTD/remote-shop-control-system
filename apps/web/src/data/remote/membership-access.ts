import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canonicalizeUuid } from '@avyl/sync';
import type { Database } from './database.types';

const membershipSchema = z
  .object({
    id: z.string().uuid(),
    user_id: z.string().uuid(),
    shop_id: z.string().uuid(),
    role: z.enum(['owner', 'worker']),
    revoked_at: z.string().datetime({ offset: true }).nullable(),
    shops: z.object({ name: z.string().nullable() }).nullable().optional(),
  })
  .passthrough();

export interface VerifiedMembership {
  readonly id: string;
  readonly userId: string;
  readonly shopId: string;
  readonly role: 'owner' | 'worker';
  readonly revokedAt: string | null;
  readonly shopName: string;
}

export type MembershipVerification =
  | {
      readonly kind: 'active';
      readonly membership: VerifiedMembership;
      /** This user's revoked memberships (any shop), newest revocation first. */
      readonly historicalMemberships?: readonly VerifiedMembership[];
    }
  | {
      readonly kind: 'revoked';
      /** Latest deterministic fallback plus the full set for immutable row matching. */
      readonly membership: VerifiedMembership;
      readonly memberships: readonly VerifiedMembership[];
    }
  | { readonly kind: 'none' }
  | { readonly kind: 'ambiguous' }
  | { readonly kind: 'retryable_failure' }
  | { readonly kind: 'auth_failure' }
  | { readonly kind: 'denied' }
  | { readonly kind: 'malformed' };

function statusOf(error: unknown): number | undefined {
  return error && typeof error === 'object' && 'status' in error && typeof error.status === 'number'
    ? error.status
    : undefined;
}

function retryable(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  const value = error as { message?: unknown; code?: unknown; status?: unknown } | null;
  const message = typeof value?.message === 'string' ? value.message : '';
  const code = typeof value?.code === 'string' ? value.code : '';
  const status = typeof value?.status === 'number' ? value.status : 0;
  return (
    /network|fetch|offline|connection|timeout/i.test(message) ||
    ['ETIMEDOUT', 'ECONNRESET', 'ECONNABORTED'].includes(code) ||
    status >= 500
  );
}

function mapMembership(raw: unknown, userId: string): VerifiedMembership | null {
  const parsed = membershipSchema.safeParse(raw);
  if (!parsed.success) return null;
  const row = parsed.data;
  try {
    const normalizedUser = canonicalizeUuid(row.user_id, 'membership.userId');
    if (normalizedUser !== userId) return null;
    return {
      id: canonicalizeUuid(row.id, 'membership.id'),
      userId: normalizedUser,
      shopId: canonicalizeUuid(row.shop_id, 'membership.shopId'),
      role: row.role,
      revokedAt: row.revoked_at,
      shopName: row.shops?.name ?? 'Shop',
    };
  } catch {
    return null;
  }
}

/** Fetches all of this user's membership rows and never selects a shop automatically. */
export async function verifyCurrentMembership(
  client: SupabaseClient<Database>,
  rawUserId: string,
): Promise<MembershipVerification> {
  let userId: string;
  try {
    userId = canonicalizeUuid(rawUserId, 'userId');
  } catch {
    return { kind: 'malformed' };
  }
  try {
    const { data, error } = await client
      .from('shop_memberships')
      .select('id, user_id, shop_id, role, revoked_at, shops(name)')
      .eq('user_id', userId);
    if (error) {
      const code = error.code;
      if (code === 'PGRST301' || code === 'PGRST303' || statusOf(error) === 401)
        return { kind: 'auth_failure' };
      if (code === '42501' || statusOf(error) === 403) return { kind: 'denied' };
      return retryable(error) ? { kind: 'retryable_failure' } : { kind: 'malformed' };
    }
    const rows = (data ?? []).map((row) => mapMembership(row, userId));
    if (rows.some((row) => row === null)) return { kind: 'malformed' };
    const memberships = rows as VerifiedMembership[];
    const active = memberships.filter((membership) => membership.revokedAt === null);
    if (active.length > 1) return { kind: 'ambiguous' };
    const revoked = memberships
      .filter((membership) => membership.revokedAt !== null)
      .sort((a, b) => {
        const timeOrder = Date.parse(b.revokedAt!) - Date.parse(a.revokedAt!);
        return timeOrder || b.id.localeCompare(a.id);
      });
    if (active.length === 1)
      return { kind: 'active', membership: active[0]!, historicalMemberships: revoked };
    return revoked.length
      ? { kind: 'revoked', membership: revoked[0]!, memberships: revoked }
      : { kind: 'none' };
  } catch (error) {
    return retryable(error) ? { kind: 'retryable_failure' } : { kind: 'malformed' };
  }
}
