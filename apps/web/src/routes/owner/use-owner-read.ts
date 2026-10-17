import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import {
  acceptOwnerSnapshot,
  ownerQueryKey,
  recordOwnerReceipt,
} from '../../data/remote/owner-dashboard';

export function useOwnerRead<T extends { asOf: string }>(
  module: string,
  params: unknown,
  load: (shopId: string) => Promise<T>,
) {
  const { account, capabilities } = useAccess();
  const queryClient = useQueryClient();
  const shopId = account?.shopId ?? '';
  const generation = account?.authGeneration ?? -1;
  const key = ownerQueryKey(shopId, generation, module, params);
  const client = getSupabaseClient();
  const query = useQuery({
    queryKey: key,
    enabled: Boolean(shopId && capabilities.canAccessOwnerOnlineRoutes && client.kind === 'ready'),
    queryFn: async () => {
      if (client.kind !== 'ready') throw new Error('Owner information is unavailable.');
      const value = await load(shopId);
      const accepted = acceptOwnerSnapshot(key, value, queryClient.getQueryData<T>(key));
      if (accepted === value) recordOwnerReceipt(key, accepted.asOf);
      return accepted;
    },
    retry: 1,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: () =>
      document.visibilityState === 'visible' && navigator.onLine ? 60_000 : false,
    refetchIntervalInBackground: false,
    networkMode: 'online',
  });
  return { ...query, refresh: () => queryClient.invalidateQueries({ queryKey: key }) };
}
