import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';

type Client = SupabaseClient<Database>;

export const managedCustomerSchema = z.object({
  customerId: z.string().uuid(),
  name: z.string(),
  surname: z.string(),
  phone: z.string(),
  identityVerified: z.boolean(),
  registeredAt: z.string(),
  creditEnabled: z.boolean().nullable(),
  legacyDefault: z.boolean(),
  creditDecisionVersion: z.number().int().nonnegative(),
  eligible: z.boolean().nullable(),
  eligibilityReason: z.string().nullable(),
  banActive: z.boolean().nullable(),
  banUntilExclusive: z.string().nullable(),
  creditLimitCents: z.string().nullable(),
  outstandingCents: z.string().nullable(),
  availableCreditCents: z.string().nullable(),
  creditHistory: z.array(
    z.object({
      version: z.number().int().positive(),
      enabled: z.boolean(),
      limitCents: z.string().nullable(),
      recordedAt: z.string(),
      recordedBy: z.string().uuid(),
    }),
  ),
});
export type ManagedCustomer = z.infer<typeof managedCustomerSchema>;

function creditDecisionIntentKey(input: {
  shopId: string;
  customerId: string;
  enabled: boolean;
  limitCents: string | null;
  expectedVersion: number;
}) {
  return JSON.stringify([
    input.shopId,
    input.customerId,
    input.expectedVersion,
    input.enabled,
    input.limitCents,
  ]);
}

async function deterministicCreditRequestId(intent: string) {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(intent)),
  );
  digest[6] = (digest[6]! & 0x0f) | 0x50;
  digest[8] = (digest[8]! & 0x3f) | 0x80;
  const hex = Array.from(digest.slice(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join(
    '',
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export async function readOwnerCustomers(client: Client, shopId: string) {
  const { data, error } = await client.rpc('owner_customer_management', { p_shop_id: shopId });
  if (error) throw new Error('Customer information is unavailable. Try again.');
  const parsed = z
    .object({ ok: z.literal(true), asOf: z.string(), customers: z.array(managedCustomerSchema) })
    .safeParse(data);
  if (!parsed.success) throw new Error('Customer information is unavailable. Try again.');
  return { asOf: parsed.data.asOf, customers: parsed.data.customers };
}

export async function registerOwnerCustomer(
  client: Client,
  input: {
    shopId: string;
    name: string;
    surname: string;
    phone: string;
    idNumber: string;
    identityInspected: boolean;
  },
) {
  const { data, error } = await client.rpc('owner_register_customer', {
    p_shop_id: input.shopId,
    p_customer_id: crypto.randomUUID(),
    p_name: input.name,
    p_surname: input.surname,
    p_phone: input.phone,
    p_id_number: input.idNumber,
    p_identity_inspected: input.identityInspected,
  });
  if (error) throw new Error('Customer could not be registered. Check the details and try again.');
  const result = z
    .object({ ok: z.boolean(), code: z.string(), customerId: z.string().uuid().optional() })
    .safeParse(data);
  if (!result.success || !result.data.ok) {
    const code = result.success ? result.data.code : '';
    if (code === 'customer_already_registered')
      throw new Error('This customer is already registered. Search the customer list.');
    if (code === 'invalid_identity')
      throw new Error('Check the ID number and confirm it was physically inspected.');
    if (code === 'invalid_customer_profile')
      throw new Error('Enter a valid name, surname and South African phone number.');
    throw new Error('Customer could not be registered. Check the details and try again.');
  }
}

export async function setOwnerCustomerCreditAccess(
  client: Client,
  input: {
    shopId: string;
    customerId: string;
    enabled: boolean;
    limitCents: string | null;
    expectedVersion: number;
    requestId?: string;
  },
) {
  const requestId =
    input.requestId ?? (await deterministicCreditRequestId(creditDecisionIntentKey(input)));
  const { data, error } = await client.rpc('set_customer_credit_access', {
    p_shop_id: input.shopId,
    p_customer_id: input.customerId,
    p_request_id: requestId,
    p_credit_enabled: input.enabled,
    // PostgREST types mark required text arguments non-null, while the RPC intentionally accepts
    // NULL when credit is disabled; preserve that database contract at runtime.
    p_limit_cents: input.limitCents as unknown as string,
    p_expected_version: input.expectedVersion,
  });
  if (error)
    throw new Error('Credit access could not be changed. Refresh the customer and try again.');
  const result = z.object({ ok: z.boolean(), code: z.string() }).safeParse(data);
  if (!result.success || !result.data.ok) {
    if (result.success && result.data.code === 'not_authorized')
      throw new Error('Only an active Owner can change credit access.');
    if (result.success && result.data.code === 'amount_out_of_range')
      throw new Error('Enter a valid non-negative credit limit.');
    if (result.success && result.data.code === 'credit_access_conflict')
      throw new Error(
        'Another credit decision was recorded. Refresh this customer and review the current value.',
      );
    throw new Error('Credit access could not be changed. Refresh the customer and try again.');
  }
}
