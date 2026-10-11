import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canonicalizeUuid } from '@avyl/sync';
import type { Database } from './database.types';

const enrollmentResponseSchema = z
  .object({
    kind: z.literal('device_actor'),
    shopId: z.string().uuid(),
    deviceId: z.string().uuid(),
    actorId: z.string().uuid(),
    membershipId: z.string().uuid(),
    firstSeenAt: z.string().datetime({ offset: true }),
    replayed: z.boolean(),
  })
  .strict();

export type DeviceEnrollmentResult =
  | { readonly kind: 'enrolled'; readonly replayed: boolean }
  | { readonly kind: 'retryable_failure' }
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

export async function registerDeviceActor(
  client: SupabaseClient<Database>,
  rawActorId: string,
  rawShopId: string,
  rawDeviceId: string,
  rawMembershipId?: string,
): Promise<DeviceEnrollmentResult> {
  let actorId: string;
  let shopId: string;
  let deviceId: string;
  let expectedMembershipId: string | null;
  try {
    actorId = canonicalizeUuid(rawActorId, 'actorId');
    shopId = canonicalizeUuid(rawShopId, 'shopId');
    deviceId = canonicalizeUuid(rawDeviceId, 'deviceId');
    expectedMembershipId = rawMembershipId
      ? canonicalizeUuid(rawMembershipId, 'membershipId')
      : null;
  } catch {
    return { kind: 'malformed' };
  }
  try {
    const { data, error } = await client.rpc('register_device_actor', {
      p_shop_id: shopId,
      p_device_id: deviceId,
    });
    if (error) {
      if (error.code === '42501' || statusOf(error) === 401 || statusOf(error) === 403)
        return { kind: 'denied' };
      return retryable(error) ? { kind: 'retryable_failure' } : { kind: 'malformed' };
    }
    const parsed = enrollmentResponseSchema.safeParse(data);
    if (!parsed.success) return { kind: 'malformed' };
    if (
      canonicalizeUuid(parsed.data.actorId) !== actorId ||
      canonicalizeUuid(parsed.data.shopId) !== shopId ||
      canonicalizeUuid(parsed.data.deviceId) !== deviceId ||
      (expectedMembershipId !== null &&
        canonicalizeUuid(parsed.data.membershipId) !== expectedMembershipId)
    )
      return { kind: 'denied' };
    return { kind: 'enrolled', replayed: parsed.data.replayed };
  } catch (error) {
    return retryable(error) ? { kind: 'retryable_failure' } : { kind: 'malformed' };
  }
}
