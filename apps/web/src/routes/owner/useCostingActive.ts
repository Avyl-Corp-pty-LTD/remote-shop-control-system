import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { Database } from '../../data/remote/database.types';

/**
 * Whether the shop's costing is active. It decides which opening-stock form the Owner sees: after activation
 * every stocked product must state what it cost. It is read from the server and never assumed: while it is
 * being read, or if the read fails, the opening form is not submittable, so a quantity can never be recorded
 * with the wrong contract.
 */
export type CostingActiveState = 'checking' | 'active' | 'not_active' | 'unavailable';

const statusSchema = z.object({ state: z.string() }).passthrough();

export function useCostingActive(
  client: SupabaseClient<Database> | null,
  shopId: string | null,
): { readonly state: CostingActiveState; readonly retry: () => void } {
  const [result, setResult] = useState<{ key: string; state: CostingActiveState } | null>(null);
  const generation = useRef(0);
  const key = client && shopId ? shopId : '';
  const load = useCallback(() => {
    if (!client || !shopId) return;
    const mine = ++generation.current;
    void (async () => {
      let next: CostingActiveState;
      try {
        const { data, error } = await client.rpc('inventory_costing_status_v1', {
          p_shop_id: shopId,
        });
        const parsed = error ? null : statusSchema.safeParse(data);
        next = parsed?.success
          ? parsed.data.state === 'ACTIVE'
            ? 'active'
            : 'not_active'
          : 'unavailable';
      } catch {
        next = 'unavailable';
      }
      if (generation.current === mine) setResult({ key: shopId, state: next });
    })();
  }, [client, shopId]);
  useEffect(() => {
    load();
    return () => {
      generation.current += 1;
    };
  }, [load]);
  const state: CostingActiveState =
    key === '' ? 'unavailable' : result?.key === key ? result.state : 'checking';
  return { state, retry: load };
}
