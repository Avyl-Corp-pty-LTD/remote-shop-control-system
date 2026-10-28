import { describe, expect, it, vi } from 'vitest';
import { ownerDashboardReads } from './owner-dashboard';

const saleId = 'a0000000-0000-4000-8000-000000000001';
const productId = 'b0000000-0000-4000-8000-000000000001';

function query(result: unknown) {
  const builder = {
    select: () => builder,
    eq: () => builder,
    in: () => builder,
    then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject),
  };
  return builder;
}

describe('Owner sales detail projection', () => {
  it('batch reads product lines and tender methods for recent sales and top products', async () => {
    const summary = {
      asOf: '2026-10-28T10:00:00.000Z',
      status: 'AVAILABLE',
      quality: 'GOOD',
      window: 'TODAY',
      grossSalesCents: '3000',
      transactionCount: 1,
      cashCents: '0',
      cardCents: '3000',
      creditCents: '0',
      unallocatedTenderCents: '0',
      averageBasketNumeratorCents: '3000',
      averageBasketDenominator: 1,
      sessions: [],
      topProductsByQuantity: [
        {
          productId,
          productName: 'Airtime',
          unitCode: 'each',
          quantityThousandths: '1000',
          grossSalesCents: '3000',
        },
      ],
      topProductsByRevenue: [
        {
          productId,
          productName: 'Airtime',
          unitCode: 'each',
          quantityThousandths: '1000',
          grossSalesCents: '3000',
        },
      ],
      recentSales: [
        {
          saleId,
          sessionId: 'c0000000-0000-4000-8000-000000000001',
          recordedAt: '2026-10-28T09:59:00.000Z',
          grossCents: '3000',
          cashCents: '0',
          cardCents: '3000',
          creditCents: '0',
          unallocatedTenderCents: '0',
          actorRole: 'worker',
        },
      ],
    };
    const from = vi.fn((table: string) => {
      if (table === 'sale_line_read_view')
        return query({
          data: [{ sale_id: saleId, product_name: 'Airtime', product_kind: 'digital_service' }],
          error: null,
        });
      if (table === 'sale_payment_view')
        return query({ data: [{ sale_id: saleId, method: 'card' }], error: null });
      return query({ data: [{ id: productId, kind: 'digital_service' }], error: null });
    });
    const client = {
      rpc: vi.fn().mockResolvedValue({ data: summary, error: null }),
      from,
    };
    const result = await ownerDashboardReads.salesWithDetails(client as never, 'shop', 'TODAY');
    expect(result.recentSaleDetails).toEqual([
      { saleId, lines: [{ name: 'Airtime', kind: 'digital_service' }], paymentMethods: ['Card'] },
    ]);
    expect(result.topProductKinds[productId]).toBe('digital_service');
    expect(from).toHaveBeenCalledTimes(3);
  });
});
