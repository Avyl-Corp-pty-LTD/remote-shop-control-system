import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';
import { createPhysicalProduct } from './add-product-client';

const input = {
  productId: 'p1',
  priceId: 'pr1',
  name: 'Bread',
  unitCode: 'each',
  priceCents: '2500',
};
function client(rpcResult: unknown, row: unknown = null, readError: unknown = null) {
  const maybeSingle = vi.fn(async () => ({ data: row, error: readError }));
  const chain = { select: () => chain, eq: () => chain, maybeSingle };
  return {
    rpc: vi.fn(async () => rpcResult),
    from: vi.fn(() => chain),
  } as unknown as SupabaseClient<Database>;
}

describe('createPhysicalProduct', () => {
  it('creates a physical fixed-price product', async () => {
    const c = client({ error: null });
    expect(await createPhysicalProduct(c, 'shop', input)).toEqual({ ok: true });
    expect(c.rpc).toHaveBeenCalledWith(
      'create_product',
      expect.objectContaining({
        p_kind: 'physical',
        p_pricing_mode: 'fixed',
        p_price_cents: '2500',
      }),
    );
  });

  it('treats a unique violation as already-created only when this exact product exists', async () => {
    const same = client(
      { error: { code: '23505' } },
      { id: 'p1', name: 'Bread', unit_code: 'each', kind: 'physical' },
    );
    expect(await createPhysicalProduct(same, 'shop', input)).toEqual({ ok: true });
  });

  it('refuses a unique violation caused by another product with the same name', async () => {
    for (const row of [null, { id: 'other', name: 'Bread', unit_code: 'each', kind: 'physical' }]) {
      const c = client({ error: { code: '23505' } }, row);
      expect(await createPhysicalProduct(c, 'shop', input)).toEqual({
        ok: false,
        message: 'A product with that name already exists.',
      });
    }
    const unreadable = client({ error: { code: '23505' } }, null, { message: 'denied' });
    expect((await createPhysicalProduct(unreadable, 'shop', input)).ok).toBe(false);
  });

  it('refuses other failures and transport errors', async () => {
    expect(
      await createPhysicalProduct(client({ error: { code: '42501' } }), 'shop', input),
    ).toEqual({
      ok: false,
      message: 'LUNA could not add the product.',
    });
    const broken = {
      rpc: vi.fn(async () => {
        throw new Error('offline');
      }),
    } as unknown as SupabaseClient<Database>;
    expect((await createPhysicalProduct(broken, 'shop', input)).ok).toBe(false);
  });
});
