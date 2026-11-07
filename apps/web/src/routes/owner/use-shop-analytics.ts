import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import {
  OwnerShopAnalyticsReadError,
  readOwnerShopAnalytics,
} from '../../data/remote/owner-shop-analytics';
import type { OwnerShopAnalyticsPeriodInput } from '@avyl/sync-contracts';

export function useShopAnalytics(period: OwnerShopAnalyticsPeriodInput | null) {
  const { account, capabilities } = useAccess();
  const queryClient = useQueryClient();
  const shopId = account?.shopId ?? '';
  const generation = account?.authGeneration ?? -1;
  const [accessLoss, setAccessLoss] = useState<{
    shopId: string;
    generation: number;
    error: OwnerShopAnalyticsReadError;
  } | null>(null);
  const activeAccessLoss =
    accessLoss?.shopId === shopId && accessLoss.generation === generation ? accessLoss.error : null;
  const queryKey = ['owner', shopId, generation, 'shop-analytics', period] as const;
  const ready = Boolean(shopId) && capabilities.canAccessOwnerOnlineRoutes && !activeAccessLoss;

  const query = useQuery({
    queryKey,
    enabled: ready && period !== null,
    queryFn: async () => {
      const client = getSupabaseClient();
      if (client.kind !== 'ready')
        throw new OwnerShopAnalyticsReadError('UNAVAILABLE', 'client_not_ready');
      try {
        return await readOwnerShopAnalytics(client.client, shopId, period!);
      } catch (error) {
        if (
          error instanceof OwnerShopAnalyticsReadError &&
          (error.code === 'NOT_AUTHORIZED' || error.code === 'AUTHENTICATION_EXPIRED')
        ) {
          setAccessLoss({ shopId, generation, error });
          const activeQuery = queryClient.getQueryCache().find({ queryKey });
          await queryClient.removeQueries({
            queryKey: ['owner', shopId, generation, 'shop-analytics'],
            predicate: (candidate) => candidate !== activeQuery,
          });
        }
        throw error;
      }
    },
    retry: (count, error) =>
      !activeAccessLoss &&
      count < 2 &&
      error instanceof OwnerShopAnalyticsReadError &&
      error.code === 'TRANSIENT_READ_FAILURE',
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: (query) =>
      query.state.error instanceof OwnerShopAnalyticsReadError &&
      ['NOT_AUTHORIZED', 'AUTHENTICATION_EXPIRED'].includes(query.state.error.code)
        ? false
        : query.state.data?.period.status === 'SETTLED_HISTORICAL' ||
            document.visibilityState !== 'visible' ||
            !navigator.onLine
          ? false
          : 60_000,
    refetchIntervalInBackground: false,
    networkMode: 'online',
  });

  return { ...query, accessLoss: activeAccessLoss };
}
