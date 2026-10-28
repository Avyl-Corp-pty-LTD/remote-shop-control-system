import { z } from 'zod';
import { parseRandsToCents } from '@avyl/domain';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';

type Client = SupabaseClient<Database>;
const responseSchema = z.object({
  ok: z.boolean(),
  code: z.string().optional(),
  enabled: z.boolean().optional(),
  ceilingCents: z.string().nullable().optional(),
  version: z.number().int().nonnegative().optional(),
});

export interface OwnerDigitalSalePolicy {
  readonly enabled: boolean;
  readonly ceilingCents: string | null;
  readonly version: number;
}

export async function readOwnerDigitalSalePolicy(client: Client, shopId: string) {
  const { data, error } = await client.rpc('digital_sale_policy', { p_shop_id: shopId });
  const parsed = responseSchema.safeParse(data);
  if (error || !parsed.success || !parsed.data.ok)
    throw new Error('Digital sale policy could not be loaded. Try again.');
  return {
    enabled: parsed.data.enabled === true,
    ceilingCents: parsed.data.ceilingCents ?? null,
    version: parsed.data.version ?? 0,
  } satisfies OwnerDigitalSalePolicy;
}

export async function saveOwnerDigitalSalePolicy(
  client: Client,
  input: {
    readonly shopId: string;
    readonly enabled: boolean;
    readonly ceilingRands: string;
    readonly expectedVersion: number;
  },
) {
  let cents: bigint;
  try {
    cents = parseRandsToCents(input.ceilingRands.trim());
  } catch {
    throw new Error(
      'Enter a positive maximum value in rands with no more than two decimal places.',
    );
  }
  if (cents <= 0n || cents > 9_223_372_036_854_775_807n)
    throw new Error('Enter a positive maximum value in rands within the supported range.');
  const { data, error } = await client.rpc('set_digital_sale_policy', {
    p_shop_id: input.shopId,
    p_enabled: input.enabled,
    p_ceiling_cents: cents.toString(),
    p_expected_version: input.expectedVersion,
  });
  const result = responseSchema.safeParse(data);
  if (error || !result.success || !result.data.ok) {
    if (result.success && result.data.code === 'not_authorized')
      throw new Error('Only an active Owner can change this policy.');
    if (result.success && result.data.code === 'policy_conflict')
      throw new Error('Another policy change was recorded. Refresh before trying again.');
    throw new Error('Digital sale policy could not be saved. Check the value and try again.');
  }
}
