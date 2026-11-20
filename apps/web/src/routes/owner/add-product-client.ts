import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';

export type CreateProductResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

/**
 * Creates a physical, fixed-price product through the catalogue RPC.
 *
 * A unique violation is ambiguous: it may mean THIS request already succeeded (a retry), or that another product
 * already has the name. It is accepted as "already created" only after reading back a product with this exact id
 * in this shop carrying the requested name and unit; anything else is a definite, explained refusal so the caller
 * never records stock for a product that does not exist.
 */
export async function createPhysicalProduct(
  client: SupabaseClient<Database>,
  shopId: string,
  input: {
    readonly productId: string;
    readonly priceId: string;
    readonly name: string;
    readonly unitCode: string;
    readonly priceCents: string;
  },
): Promise<CreateProductResult> {
  try {
    const { error } = await client.rpc('create_product', {
      p_product_id: input.productId,
      p_shop_id: shopId,
      p_name: input.name,
      p_kind: 'physical',
      p_unit_code: input.unitCode,
      p_pricing_mode: 'fixed',
      p_price_id: input.priceId,
      p_price_cents: input.priceCents,
    } as never);
    if (!error) return { ok: true };
    if (error.code === '23505') {
      const { data, error: readError } = await client
        .from('products')
        .select('id,name,unit_code,kind')
        .eq('shop_id', shopId)
        .eq('id', input.productId)
        .maybeSingle();
      if (
        !readError &&
        data &&
        data.id === input.productId &&
        data.name === input.name &&
        data.unit_code === input.unitCode &&
        data.kind === 'physical'
      )
        return { ok: true };
      return { ok: false, message: 'A product with that name already exists.' };
    }
    return { ok: false, message: 'LUNA could not add the product.' };
  } catch {
    return { ok: false, message: 'LUNA could not reach the server.' };
  }
}
