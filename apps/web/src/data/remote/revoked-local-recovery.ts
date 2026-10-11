import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canonicalizeUuid } from '@avyl/sync';
import type { Database } from './database.types';

const responseSchema = z
  .object({
    authorized: z.literal(true),
    shopId: z.string().uuid(),
    deviceId: z.string().uuid(),
    actorId: z.string().uuid(),
    membershipId: z.string().uuid(),
  })
  .strict();

export type RevokedLocalRecoveryAuthorization =
  | { readonly kind: 'authorized' }
  | { readonly kind: 'denied' }
  | { readonly kind: 'retryable_failure' }
  | { readonly kind: 'malformed' };

export async function authorizeRevokedLocalRecovery(
  client: SupabaseClient<Database>,
  input: {
    readonly shopId: string;
    readonly deviceId: string;
    readonly actorId: string;
    /** Omitted only for legacy rows whose unique historical enrollment can prove provenance. */
    readonly membershipId?: string;
  },
): Promise<RevokedLocalRecoveryAuthorization> {
  let shopId: string;
  let deviceId: string;
  let actorId: string;
  let membershipId: string;
  try {
    shopId = canonicalizeUuid(input.shopId, 'shopId');
    deviceId = canonicalizeUuid(input.deviceId, 'deviceId');
    actorId = canonicalizeUuid(input.actorId, 'actorId');
    membershipId = input.membershipId ? canonicalizeUuid(input.membershipId, 'membershipId') : '';
  } catch {
    return { kind: 'malformed' };
  }
  try {
    const { data, error } = await client.rpc('authorize_revoked_local_recovery', {
      p_shop_id: shopId,
      p_device_id: deviceId,
      p_revoked_actor_user_id: actorId,
      ...(membershipId ? { p_actor_membership_id: membershipId } : {}),
    });
    if (error) {
      if (error.code === '42501' || error.code === 'PGRST301' || error.code === 'PGRST303')
        return { kind: 'denied' };
      if (/network|fetch|timeout|gateway|temporarily unavailable/i.test(error.message))
        return { kind: 'retryable_failure' };
      return { kind: 'malformed' };
    }
    const parsed = responseSchema.safeParse(data);
    if (!parsed.success) return { kind: 'malformed' };
    if (
      canonicalizeUuid(parsed.data.shopId) !== shopId ||
      canonicalizeUuid(parsed.data.deviceId) !== deviceId ||
      canonicalizeUuid(parsed.data.actorId) !== actorId ||
      (membershipId && canonicalizeUuid(parsed.data.membershipId) !== membershipId)
    )
      return { kind: 'denied' };
    return { kind: 'authorized' };
  } catch (error) {
    return error instanceof TypeError ? { kind: 'retryable_failure' } : { kind: 'malformed' };
  }
}
