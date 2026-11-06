import { useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import {
  acceptOwnerSnapshot,
  ownerDashboardReads,
  ownerQueryKey,
  OwnerFinancialPerformanceReadError,
  recordOwnerReceipt,
} from '../../data/remote/owner-dashboard';
import type { OwnerFinancialPerformanceV1 } from '@avyl/sync-contracts';
import type { ReportPeriod, TrendBucket } from './financial-performance-periods';

/** Query-key module; the Owner shell refresh and session signals invalidate it. */
export const FINANCIAL_PERFORMANCE_MODULE = 'financial-performance';
/** Trend buckets are independent reader calls; at most this many run at once. */
export const TREND_CONCURRENCY = 3;

export function financialPerformanceKey(shopId: string, generation: number, period: ReportPeriod) {
  return ownerQueryKey(shopId, generation, FINANCIAL_PERFORMANCE_MODULE, {
    fromDate: period.fromDate,
    toDateExclusive: period.toDateExclusive,
  });
}

function logReadFailure(error: OwnerFinancialPerformanceReadError) {
  // Application log convention (see owner-dashboard.ts): a stable code and technical diagnostic
  // only; no amounts, shop identifiers, or raw database messages.
  console.warn('owner_financial_performance_read_failed', {
    code: error.code,
    diagnostic: error.diagnostic,
  });
}

/**
 * One authoritative Sprint 4B read for exactly `period`. A response is accepted only when it is
 * for the requested shop and period, so a late response can never be shown for another period;
 * within one period, an older snapshot never replaces a newer one.
 */
async function loadPeriod(
  queryClient: QueryClient,
  shopId: string,
  generation: number,
  period: ReportPeriod,
): Promise<OwnerFinancialPerformanceV1> {
  const key = financialPerformanceKey(shopId, generation, period);
  try {
    const client = getSupabaseClient();
    if (client.kind !== 'ready')
      throw new OwnerFinancialPerformanceReadError('UNAVAILABLE', 'client_not_ready');
    const value = await ownerDashboardReads.financialPerformanceV1(client.client, shopId, period);
    if (
      value.shopId !== shopId ||
      value.period.from !== period.fromDate ||
      value.period.toExclusive !== period.toDateExclusive
    )
      throw new OwnerFinancialPerformanceReadError('UNAVAILABLE', 'response_request_mismatch');
    const accepted = acceptOwnerSnapshot(
      key,
      value,
      queryClient.getQueryData<OwnerFinancialPerformanceV1>(key),
    );
    if (accepted === value) recordOwnerReceipt(key, accepted.asOf);
    return accepted;
  } catch (error) {
    const classified =
      error instanceof OwnerFinancialPerformanceReadError
        ? error
        : new OwnerFinancialPerformanceReadError('UNAVAILABLE', 'snapshot_rejected');
    logReadFailure(classified);
    throw classified;
  }
}

export function readErrorCode(error: unknown): OwnerFinancialPerformanceReadError['code'] {
  return error instanceof OwnerFinancialPerformanceReadError ? error.code : 'UNAVAILABLE';
}

/**
 * The server refused this Owner (membership revoked, wrong shop) or the sign-in expired. The
 * server's decision wins: no previously loaded figure may stay on screen, and polling stops.
 */
export function isAccessDenial(error: unknown): boolean {
  const code = readErrorCode(error);
  return code === 'NOT_AUTHORIZED' || code === 'AUTHENTICATION_EXPIRED';
}

/** Only connection-type failures are retried automatically; denials and invalid data are not. */
function retryTransient(failureCount: number, error: unknown) {
  return failureCount < 2 && readErrorCode(error) === 'TRANSIENT_READ_FAILURE';
}

function useReaderContext() {
  const { account, capabilities } = useAccess();
  const queryClient = useQueryClient();
  const shopId = account?.shopId ?? '';
  const generation = account?.authGeneration ?? -1;
  const ready =
    Boolean(shopId) &&
    capabilities.canAccessOwnerOnlineRoutes &&
    getSupabaseClient().kind === 'ready';
  return { queryClient, shopId, generation, ready };
}

/** The selected or comparison period, refreshed like other Owner reads. */
export function useFinancialPerformance(period: ReportPeriod | null) {
  const { queryClient, shopId, generation, ready } = useReaderContext();
  const placeholder: ReportPeriod = { fromDate: '', toDateExclusive: '' };
  return useQuery({
    queryKey: financialPerformanceKey(shopId, generation, period ?? placeholder),
    enabled: ready && period !== null,
    queryFn: () => loadPeriod(queryClient, shopId, generation, period!),
    retry: retryTransient,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    // Live periods poll like other Owner reads. Settled periods and access denials do not; the
    // Owner refresh control, window focus and session signals still refresh them.
    refetchInterval: (query) =>
      isAccessDenial(query.state.error) ||
      query.state.data?.period.status === 'SETTLED_HISTORICAL' ||
      document.visibilityState !== 'visible' ||
      !navigator.onLine
        ? false
        : 60_000,
    refetchIntervalInBackground: false,
    networkMode: 'online',
  });
}

function createLimiter(limit: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    active += 1;
    try {
      return await task();
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
}

const trendLimiter = createLimiter(TREND_CONCURRENCY);

/**
 * One reader call per trend bucket, only once the selected period itself has loaded. Buckets are
 * not polled; the Owner refresh control and session signals refresh them.
 */
export function useFinancialPerformanceTrend(buckets: readonly TrendBucket[], enabled: boolean) {
  const { queryClient, shopId, generation, ready } = useReaderContext();
  return useQueries({
    queries: buckets.map((bucket) => ({
      queryKey: financialPerformanceKey(shopId, generation, bucket.period),
      enabled: ready && enabled,
      queryFn: () => trendLimiter(() => loadPeriod(queryClient, shopId, generation, bucket.period)),
      retry: retryTransient,
      staleTime: 60_000,
      refetchOnWindowFocus: false,
      refetchOnReconnect: true,
      networkMode: 'online' as const,
    })),
  });
}
