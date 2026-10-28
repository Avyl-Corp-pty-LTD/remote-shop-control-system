import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';

type Client = SupabaseClient<Database>;

export async function registerWorkerCustomer(
  client: Client,
  input: {
    readonly shopId: string;
    readonly customerId: string;
    readonly name: string;
    readonly surname: string;
    readonly phone: string;
    readonly idNumber: string;
    readonly identityInspected: boolean;
  },
) {
  const { data, error } = await client.rpc('worker_register_customer', {
    p_shop_id: input.shopId,
    p_customer_id: input.customerId,
    p_name: input.name,
    p_surname: input.surname,
    p_phone: input.phone,
    p_id_number: input.idNumber,
    p_identity_inspected: input.identityInspected,
  });
  if (error) {
    if (error.code === '42501' || error.code === 'PGRST301')
      throw new Error(
        'Your Worker access could not be verified. Refresh your sign-in and try again.',
      );
    if (error.code === 'PGRST202')
      throw new Error(
        'Customer registration is unavailable in this service version. Contact the Owner.',
      );
    throw new Error(
      'The server did not confirm registration. Your details are still here. Search for this customer before retrying.',
    );
  }
  const result = z
    .object({ ok: z.boolean(), code: z.string(), customerId: z.string().uuid().optional() })
    .safeParse(data);
  if (!result.success)
    throw new Error(
      'The server returned an unclear registration result. Your details are still here. Search for this customer before retrying.',
    );
  if (result.data.ok) {
    if (result.data.customerId !== input.customerId)
      throw new Error(
        'The server did not confirm registration. Your details are still here. Search for this customer before retrying.',
      );
    return result.data.customerId;
  }
  switch (result.data.code) {
    case 'customer_already_registered':
      throw new Error('This customer is already registered. Search the customer list.');
    case 'invalid_identity':
      throw new Error(
        'This ID number could not be verified. Check the digits, date and check digit, then try again.',
      );
    case 'invalid_customer_profile':
      throw new Error('Enter a valid name, surname and South African mobile number.');
    case 'not_authorized':
      throw new Error('Only an active Worker can register a customer for this shop.');
    case 'customer_id_conflict':
      throw new Error(
        'A previous registration attempt used different details. Search for the customer before retrying.',
      );
    default:
      throw new Error('Customer could not be registered. Check the details and try again.');
  }
}
