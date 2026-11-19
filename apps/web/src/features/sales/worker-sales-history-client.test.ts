import { describe, expect, it, vi } from 'vitest';
import {
  classifyWorkerSalesHistoryError,
  formatQuantity,
  readWorkerSalesHistory,
  shortSaleReference,
  workerSaleItemSummary,
  workerSalesHistoryFilterPayload,
  workerSalesHistoryPageSchema,
  workerTenderSummary,
  WorkerSalesHistoryError,
} from './worker-sales-history-client';

const shopId = '10000000-0000-4000-8000-000000000001';

export function historyRow(overrides: Record<string, unknown> = {}) {
  return {
    saleId: 'a1110000-0000-4000-8000-000000000001',
    reference: 'a1110000-0000-4000-8000-000000000001',
    recordedAt: '2026-11-19T08:15:00.123456+00:00',
    totalCents: '4000',
    kind: 'physical',
    tenders: ['cash', 'credit'],
    lines: [
      { name: 'Paraffin 1L', quantity: '1.000', unitCode: 'each' },
      { name: 'White Bread Loaf', quantity: '2.000', unitCode: 'each' },
    ],
    changedAfterSale: false,
    ...overrides,
  };
}

function page(overrides: Record<string, unknown> = {}) {
  return {
    contractVersion: 1,
    asOf: '2026-11-19T09:00:00.000000+00:00',
    filters: {
      fromDate: null,
      toDate: null,
      method: null,
      item: null,
      reference: null,
      kind: null,
    },
    rows: [historyRow()],
    hasMore: false,
    nextCursor: null,
    ...overrides,
  };
}

function client(result: { data?: unknown; error?: unknown }) {
  const rpc = vi.fn().mockResolvedValue({ data: result.data ?? null, error: result.error ?? null });
  return { rpc, client: { rpc } as never };
}

describe('Worker sales history client', () => {
  it('calls the purpose-built reader with only the filters the Worker set', async () => {
    const { rpc, client: supabase } = client({ data: page() });
    await readWorkerSalesHistory(supabase, {
      shopId,
      filters: { method: 'credit', item: '  bread ', reference: '' },
    });
    expect(rpc).toHaveBeenCalledWith('worker_sales_history_v1', {
      p_shop_id: shopId,
      p_filters: { method: 'credit', item: 'bread' },
      p_limit: 25,
    });
  });

  it('passes the server cursor back unchanged for the next page', async () => {
    const cursor = {
      v: 1 as const,
      asOf: '2026-11-19T09:00:00.000000+00:00',
      recordedAt: '2026-11-19T08:15:00.123456+00:00',
      saleId: 'a1110000-0000-4000-8000-000000000001',
      fingerprint: '0123456789abcdef0123456789abcdef',
    };
    const { rpc, client: supabase } = client({ data: page() });
    await readWorkerSalesHistory(supabase, { shopId, filters: {}, cursor, limit: 50 });
    expect(rpc.mock.calls[0]![1]).toEqual({
      p_shop_id: shopId,
      p_filters: {},
      p_limit: 50,
      p_cursor: cursor,
    });
  });

  it('accepts the exact contract and rejects any extra or missing field', () => {
    expect(workerSalesHistoryPageSchema.safeParse(page()).success).toBe(true);
    for (const extra of [
      { customerName: 'Private' },
      { actorUserId: '20000000-0000-4000-8000-000000000001' },
      { costCents: '100' },
    ])
      expect(
        workerSalesHistoryPageSchema.safeParse(page({ rows: [historyRow(extra)] })).success,
      ).toBe(false);
    const missing: Record<string, unknown> = historyRow();
    delete missing.changedAfterSale;
    expect(workerSalesHistoryPageSchema.safeParse(page({ rows: [missing] })).success).toBe(false);
    expect(
      workerSalesHistoryPageSchema.safeParse(
        page({
          rows: [
            historyRow({
              lines: [{ name: 'X', quantity: '1.000', unitCode: 'each', unitPriceCents: '1' }],
            }),
          ],
        }),
      ).success,
    ).toBe(false);
  });

  it('rejects malformed money, quantities and a cursor that disagrees with hasMore', () => {
    for (const totalCents of ['40.00', '-4000', '0', 4000])
      expect(
        workerSalesHistoryPageSchema.safeParse(page({ rows: [historyRow({ totalCents })] }))
          .success,
      ).toBe(false);
    expect(
      workerSalesHistoryPageSchema.safeParse(
        page({ rows: [historyRow({ lines: [{ name: 'X', quantity: '1.5', unitCode: 'each' }] })] }),
      ).success,
    ).toBe(false);
    expect(workerSalesHistoryPageSchema.safeParse(page({ hasMore: true })).success).toBe(false);
  });

  it('reports a malformed response as invalid, never as an empty history', async () => {
    const { client: supabase } = client({ data: { rows: 'nope' } });
    await expect(readWorkerSalesHistory(supabase, { shopId, filters: {} })).rejects.toEqual(
      new WorkerSalesHistoryError('invalid_response'),
    );
  });

  it.each([
    [{ code: '42501', message: 'not_authorized' }, 'not_authorized'],
    [{ code: '22023', message: 'invalid_filter' }, 'invalid_filter'],
    [{ code: '22023', message: 'invalid_limit' }, 'invalid_filter'],
    [{ code: '22023', message: 'cursor_filter_mismatch' }, 'stale_cursor'],
    [{ code: '22023', message: 'invalid_cursor' }, 'stale_cursor'],
    [new Error('Failed to fetch'), 'unavailable'],
    [{ code: '57014', message: 'canceling statement due to statement timeout' }, 'unavailable'],
  ] as const)('maps %o to %s', (error, code) => {
    expect(classifyWorkerSalesHistoryError(error)).toBe(code);
  });

  it('formats references, tenders, items and exact quantities for display', () => {
    expect(shortSaleReference('a1110000-0000-4000-8000-000000000001')).toBe('A1110000');
    expect(workerTenderSummary(['cash', 'credit'])).toBe('Cash + Credit');
    expect(formatQuantity('1.000')).toBe('1');
    expect(formatQuantity('10.000')).toBe('10');
    expect(formatQuantity('0.500')).toBe('0.5');
    expect(formatQuantity('2.250')).toBe('2.25');
    expect(
      workerSaleItemSummary([
        { name: 'Paraffin 1L', quantity: '1.000', unitCode: 'each' },
        { name: 'Bread', quantity: '2.000', unitCode: 'each' },
        { name: 'Milk', quantity: '0.500', unitCode: 'litre' },
      ]),
    ).toBe('1 × Paraffin 1L, 2 × Bread, +1 more');
  });

  it('builds no payload from blank filters', () => {
    expect(workerSalesHistoryFilterPayload({ item: '   ', reference: '' })).toEqual({});
  });
});
