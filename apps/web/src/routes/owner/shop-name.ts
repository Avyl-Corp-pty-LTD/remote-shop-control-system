import { getSupabaseClient } from '../../data/remote/client';

// Owner Settings → Shop name: client-side checks that mirror the server, and the two calls.

export const maxShopNameLength = 120;

/** Mirrors the server's normalisation so the field shows what will be saved. */
export function normaliseShopName(value: string) {
  return value.trim().replace(/\s+/gu, ' ');
}

export function validateShopName(value: string): string | null {
  const name = normaliseShopName(value);
  if (!name) return 'Enter your shop name.';
  // Counted in characters, as the database counts them (an emoji is one character).
  if ([...name].length > maxShopNameLength) return `Use ${maxShopNameLength} characters or fewer.`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/u.test(name)) return 'Remove unsupported characters.';
  return null;
}

export type RenameResult =
  | { ok: true; shopName: string }
  | { ok: false; reason: 'stale'; shopName: string }
  | { ok: false; reason: 'invalid' | 'not_authorized' | 'unavailable' };

export async function readShopName(shopId: string): Promise<string> {
  const client = getSupabaseClient();
  if (client.kind !== 'ready') throw new Error('configuration');
  const { data, error } = await client.client
    .from('shops')
    .select('name')
    .eq('id', shopId)
    .single();
  if (error || !data || typeof data.name !== 'string') throw new Error('unavailable');
  return data.name;
}

export async function renameShop(
  shopId: string,
  name: string,
  expected: string,
): Promise<RenameResult> {
  const client = getSupabaseClient();
  if (client.kind !== 'ready') return { ok: false, reason: 'unavailable' };
  try {
    const { data, error } = await client.client.rpc('luna_owner_rename_shop_v1', {
      p_shop_id: shopId,
      p_name: name,
      p_expected_name: expected,
    });
    if (error) {
      if (error.code === '22023') return { ok: false, reason: 'invalid' };
      if (error.code === '42501') return { ok: false, reason: 'not_authorized' };
      return { ok: false, reason: 'unavailable' };
    }
    if (!data || typeof data !== 'object' || Array.isArray(data))
      return { ok: false, reason: 'unavailable' };
    const value = data as Record<string, unknown>;
    if (typeof value.shopName !== 'string') return { ok: false, reason: 'unavailable' };
    if (value.ok === true) return { ok: true, shopName: value.shopName };
    if (value.reason === 'stale') return { ok: false, reason: 'stale', shopName: value.shopName };
    return { ok: false, reason: 'unavailable' };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}
