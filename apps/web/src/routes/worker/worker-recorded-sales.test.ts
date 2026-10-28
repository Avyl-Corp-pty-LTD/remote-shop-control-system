import { describe, expect, it } from 'vitest';
import { readWorkerRecordedDigitalSales } from './worker-recorded-sales';

function resultQuery(result: unknown) {
  const query = {
    select: () => query,
    eq: () => query,
    order: () => query,
    limit: () => query,
    in: () => query,
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
  };
  return query;
}

describe('Worker recorded digital sales', () => {
  it('projects only canonical digital sale rows with their lines and payment method', async () => {
    const client = {
      from: (table: string) => {
        if (table === 'sale_read_view')
          return resultQuery({
            data: [
              {
                sale_id: 'a0000000-0000-4000-8000-000000000001',
                operation_id: 'b0000000-0000-4000-8000-000000000001',
                recorded_at: '2026-10-28T10:00:00.000Z',
                total_cents: '2550',
              },
              {
                sale_id: 'a0000000-0000-4000-8000-000000000002',
                operation_id: 'b0000000-0000-4000-8000-000000000002',
                recorded_at: '2026-10-28T09:00:00.000Z',
                total_cents: '1000',
              },
            ],
            error: null,
          });
        if (table === 'sale_line_read_view')
          return resultQuery({
            data: [
              {
                sale_id: 'a0000000-0000-4000-8000-000000000001',
                product_name: 'Airtime',
                product_kind: 'digital_service',
              },
              {
                sale_id: 'a0000000-0000-4000-8000-000000000002',
                product_name: 'Bread',
                product_kind: 'physical',
              },
            ],
            error: null,
          });
        return resultQuery({
          data: [
            { sale_id: 'a0000000-0000-4000-8000-000000000001', method: 'card' },
            { sale_id: 'a0000000-0000-4000-8000-000000000002', method: 'cash' },
          ],
          error: null,
        });
      },
    };
    const sales = await readWorkerRecordedDigitalSales(client as never, 'shop', 'actor');
    expect(sales).toEqual([
      {
        saleId: 'a0000000-0000-4000-8000-000000000001',
        operationId: 'b0000000-0000-4000-8000-000000000001',
        recordedAt: '2026-10-28T10:00:00.000Z',
        totalCents: '2550',
        productNames: ['Airtime'],
        paymentMethod: 'Card',
      },
    ]);
  });
});
