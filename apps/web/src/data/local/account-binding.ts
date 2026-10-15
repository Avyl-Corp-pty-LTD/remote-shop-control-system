import { z } from 'zod';
import type { ShopLocalDatabase } from './database';

const canonicalUuid = z
  .string()
  .uuid()
  .refine((value) => value === value.toLowerCase());
const timestamp = z.string().datetime({ offset: true });
export const accountBindingSchema = z
  .object({
    id: z.literal('current'),
    schemaVersion: z.literal(1),
    userId: canonicalUuid,
    shopId: canonicalUuid,
    membershipId: canonicalUuid,
    role: z.enum(['owner', 'worker']),
    deviceId: canonicalUuid,
    enrollment: z.enum(['unproven', 'enrolled']),
    verifiedAt: timestamp.nullable(),
    status: z.enum(['active', 'signed_out', 'revoked']),
    statusAt: timestamp,
  })
  .strict();

export type AccountBinding = z.infer<typeof accountBindingSchema>;
export type AccountBindingRead =
  | { readonly kind: 'missing' }
  | { readonly kind: 'valid'; readonly binding: AccountBinding }
  | { readonly kind: 'invalid' };

export async function readAccountBinding(db: ShopLocalDatabase): Promise<AccountBindingRead> {
  const raw: unknown = await db.accountBindings.get('current');
  if (raw === undefined) return { kind: 'missing' };
  const parsed = accountBindingSchema.safeParse(raw);
  return parsed.success ? { kind: 'valid', binding: parsed.data } : { kind: 'invalid' };
}

/** Call only after the online membership response has been validated. */
