import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from './database.types';
import { readOwnerShopAnalytics } from './owner-shop-analytics';

const shopId = 'e7b87b40-4ee5-4fcb-8567-d1f0c80b8510';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(
  new Date(),
);
const from = new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86_400_000).toISOString().slice(0, 10);
const previous = new Date(Date.parse(`${from}T00:00:00Z`) - 7 * 86_400_000)
  .toISOString()
  .slice(0, 10);
const report = {
  contractVersion: 1,
  report: 'owner_shop_analytics_v1',
  shop: { id: shopId, name: 'Test shop' },
  currency: 'ZAR',
  period: {
    from,
    toExclusive: today,
    timezone: 'Africa/Johannesburg',
    granularity: 'DAY',
    status: 'SETTLED_HISTORICAL',
    sessionCount: 1,
    comparableFrom: previous,
    comparableToExclusive: from,
  },
  asOf: new Date().toISOString(),
  sales: {
    status: 'CONFIRMED',
    salesCents: '3000',
    transactionCount: '1',
    unitsSold: '1',
    averageTransactionCents: '3000',
    trend: [
      {
        from,
        toExclusive: new Date(Date.parse(`${from}T00:00:00Z`) + 86_400_000)
          .toISOString()
          .slice(0, 10),
        status: 'CONFIRMED',
        salesCents: '3000',
        transactionCount: '1',
        unitsSold: '1',
        averageTransactionCents: '3000',
      },
    ],
  },
  products: {
    status: 'CONFIRMED',
    items: [],
    limit: 100,
    truncated: false,
    costAvailability: 'UNAVAILABLE',
  },
  comparison: {
    status: 'CONFIRMED',
    salesDeltaCents: '3000',
    salesChangeBasisPoints: null,
    transactionsDelta: '1',
    unitsSoldDelta: '1',
    priorSalesCents: '0',
    priorTransactionCount: '0',
    priorPeriodFrom: previous,
    priorPeriodToExclusive: from,
  },
  payments: {
    status: 'CONFIRMED',
    basis: 'GROSS_ORIGINAL_SALE_TENDER',
    refundsIncluded: false,
    creditRepaymentsIncluded: false,
    digitalValueIncluded: false,
    tenders: [
      { method: 'cash', amountCents: '1800' },
      { method: 'card', amountCents: '1200' },
    ],
  },
  inventory: {
    status: 'CONFIRMED',
    quantityUnit: 'PRODUCT_NATIVE_UNIT',
    financialValueAvailable: false,
    items: [],
    truncated: false,
    limit: 1000,
  },
  completeness: {
    classification: 'CONFIRMED',
    reasons: [],
    sales4BStatus: 'OK',
    sales4BReconciliation: 'PASS',
    trendReconciliation: 'PASS',
  },
  limitations: ['Product cost and margin are unavailable.'],
};

function fakeClient(result: Record<string, unknown>) {
  const rpc = vi.fn().mockResolvedValue(result);
  return { client: { rpc } as unknown as SupabaseClient<Database>, rpc };
}

describe('owner shop analytics remote reader', () => {
  it('requests one bounded RPC and accepts only the validated shop and period', async () => {
    const { client, rpc } = fakeClient({ data: report, error: null, status: 200 });
    const result = await readOwnerShopAnalytics(client, shopId, {
      fromDate: from,
      toDateExclusive: today,
      granularity: 'DAY',
    });
    expect(result.sales.salesCents).toBe('3000');
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('owner_shop_analytics_v1', {
      p_shop_id: shopId,
      p_from_date: from,
      p_to_date_exclusive: today,
      p_granularity: 'DAY',
    });
  });

  it('rejects an invalid date range before making a request', async () => {
    const { client, rpc } = fakeClient({ data: report, error: null, status: 200 });
    await expect(
      readOwnerShopAnalytics(client, shopId, {
        fromDate: '2026-02-30',
        toDateExclusive: today,
        granularity: 'DAY',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PERIOD' });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('classifies an authoritative Owner denial without exposing the database message', async () => {
    const { client } = fakeClient({
      data: null,
      error: { code: '42501', message: 'private membership detail' },
      status: 403,
    });
    await expect(
      readOwnerShopAnalytics(client, shopId, {
        fromDate: from,
        toDateExclusive: today,
        granularity: 'DAY',
      }),
    ).rejects.toMatchObject({ code: 'NOT_AUTHORIZED' });
  });

  it('rejects a response for another shop', async () => {
    const { client } = fakeClient({
      data: { ...report, shop: { ...report.shop, id: 'e7b87b40-4ee5-4fcb-8567-d1f0c80b8511' } },
      error: null,
      status: 200,
    });
    await expect(
      readOwnerShopAnalytics(client, shopId, {
        fromDate: from,
        toDateExclusive: today,
        granularity: 'DAY',
      }),
    ).rejects.toMatchObject({ code: 'UNAVAILABLE' });
  });
});
