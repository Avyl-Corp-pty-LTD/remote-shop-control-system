import { useQuery } from '@tanstack/react-query';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import {
  ownerDashboardReads,
  ownerQueryKey,
  OwnerFinancialPositionReadError,
} from '../../data/remote/owner-dashboard';
import type { OwnerFinancialPositionV1 } from '@avyl/sync-contracts';

export const FINANCIAL_POSITION_MODULE = 'financial-position';

export function financialPositionKey(shopId: string, generation: number, asOf: string) {
  return ownerQueryKey(shopId, generation, FINANCIAL_POSITION_MODULE, { asOf });
}

function logReadFailure(error: OwnerFinancialPositionReadError) {
  console.warn('owner_financial_position_read_failed', {
    code: error.code,
    diagnostic: error.diagnostic,
  });
}

function retryTransient(failureCount: number, error: unknown) {
  return failureCount < 2 && readErrorCode(error) === 'TRANSIENT_READ_FAILURE';
}

export function readErrorCode(error: unknown): OwnerFinancialPositionReadError['code'] {
  return error instanceof OwnerFinancialPositionReadError ? error.code : 'UNAVAILABLE';
}

export function isPositionAccessDenial(error: unknown): boolean {
  const code = readErrorCode(error);
  return code === 'NOT_AUTHORIZED' || code === 'AUTHENTICATION_EXPIRED';
}

export function isValidBusinessDate(value: string, today: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || value > today) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

async function readPosition(shopId: string, asOf: string): Promise<OwnerFinancialPositionV1> {
  try {
    const client = getSupabaseClient();
    if (client.kind !== 'ready')
      throw new OwnerFinancialPositionReadError('UNAVAILABLE', 'client_not_ready');
    const report = await ownerDashboardReads.financialPositionV1(client.client, shopId, asOf);
    if (report.shopId !== shopId || report.asOfBusinessDate !== asOf)
      throw new OwnerFinancialPositionReadError('UNAVAILABLE', 'response_request_mismatch');
    return report;
  } catch (error) {
    const classified =
      error instanceof OwnerFinancialPositionReadError
        ? error
        : new OwnerFinancialPositionReadError('UNAVAILABLE', 'snapshot_rejected');
    logReadFailure(classified);
    throw classified;
  }
}

/** One 4C reader request scoped to the active Owner, shop, auth generation and as-of date. */
export function useFinancialPosition(asOf: string | null) {
  const { account, capabilities } = useAccess();
  const shopId = account?.shopId ?? '';
  const generation = account?.authGeneration ?? -1;
  const client = getSupabaseClient();
  const enabled = Boolean(
    asOf &&
    shopId &&
    account?.role === 'owner' &&
    capabilities.canAccessOwnerOnlineRoutes &&
    client.kind === 'ready',
  );

  return useQuery({
    queryKey: financialPositionKey(shopId, generation, asOf ?? ''),
    enabled,
    queryFn: () => readPosition(shopId, asOf!),
    retry: retryTransient,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: (query) =>
      isPositionAccessDenial(query.state.error) ||
      document.visibilityState !== 'visible' ||
      !navigator.onLine
        ? false
        : 60_000,
    refetchIntervalInBackground: false,
    networkMode: 'online',
  });
}
