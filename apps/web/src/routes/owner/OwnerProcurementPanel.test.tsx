import { render, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';
import type { ShopLocalDatabase } from '../../data/local/database';
import { OwnerProcurementPanel } from './OwnerProcurementPanel';
import { fireEvent } from '@testing-library/react';

const shopId = '10000000-0000-4000-8000-000000000001';
const purchaseId = '20000000-0000-4000-8000-000000000001';
const lineId = '30000000-0000-4000-8000-000000000001';
const receiptId = '40000000-0000-4000-8000-000000000001';
const productId = '50000000-0000-4000-8000-000000000001';

it('renders purchase history in product units and uses Owner money formatting', async () => {
  const purchaseRanges: Array<[number, number]> = [];
  const rows: Record<string, unknown[]> = {
    suppliers: [{ id: 'supplier-1', name: 'Corner Supply', is_active: true }],
    purchases: [
      {
        id: purchaseId,
        supplier_name: 'Corner Supply',
        purchase_date: '2026-10-30',
        recorded_at: '2026-10-30T08:00:00Z',
      },
    ],
    purchase_line_cost_view: [
      {
        purchase_id: purchaseId,
        purchase_line_id: lineId,
        product_id: productId,
        product_name: 'Tea',
        unit_code: 'pack',
        quantity_thousandths: '10000',
        line_cost_cents: '25000',
        derived_unit_cost_micros: '2500000',
      },
    ],
    purchase_line_fulfilment_view: [
      {
        purchase_line_id: lineId,
        received_thousandths: '4000',
        outstanding_thousandths: '6000',
      },
    ],
    purchase_fulfilment_view: [{ purchase_id: purchaseId, derived_state: 'partially_received' }],
    receipts: [{ id: receiptId, purchase_id: purchaseId, recorded_at: '2026-10-30T09:00:00Z' }],
    receipt_lines: [{ receipt_id: receiptId, purchase_line_id: lineId, quantity: 4 }],
  };
  const client = {
    from(table: string) {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        in: () => builder,
        range: (from: number, to: number) => {
          if (table === 'purchases') purchaseRanges.push([from, to]);
          return builder;
        },
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
          Promise.resolve({
            data: rows[table] ?? [],
            error: null,
            count: rows[table]?.length ?? 0,
          }).then(resolve, reject),
      };
      return builder;
    },
  } as unknown as SupabaseClient<Database>;

  render(
    <OwnerProcurementPanel
      shopId={shopId}
      actorId="60000000-0000-4000-8000-000000000001"
      deviceId="70000000-0000-4000-8000-000000000001"
      membershipId="80000000-0000-4000-8000-000000000001"
      shopSessionId="90000000-0000-4000-8000-000000000001"
      sessionActive
      canSync
      client={client}
      db={{} as ShopLocalDatabase}
      products={[
        {
          productId,
          name: 'Tea',
          unitCode: 'pack',
          unitMaxDecimals: 0,
          isActive: true,
          isSellable: true,
          isInitialized: true,
          expectedQuantityThousandths: '0',
          lowStockThresholdThousandths: null,
          thresholdVersion: null,
          inTransitThousandths: '0',
          lastReceiptAt: null,
        },
      ]}
    />,
  );

  await waitFor(() =>
    expect(screen.getByText(/ordered 10 pack, received 4 pack, outstanding 6 pack/)).toBeTruthy(),
  );
  fireEvent.click(screen.getByText('Manage suppliers'));
  expect(screen.getByLabelText('Supplier name')).toHaveValue('Corner Supply');
  expect(
    screen.getByText(/ordered 10 pack, received 4 pack, outstanding 6 pack/).textContent,
  ).not.toMatch(/10000|4000|6000/);
  expect(screen.getByLabelText('R250.00, South African rand')).toBeTruthy();
  expect(screen.queryByText(/line total 25000 cents/)).toBeNull();
  expect(purchaseRanges.length).toBeGreaterThan(0);
  expect(purchaseRanges.every(([from, to]) => from === 0 && to === 19)).toBe(true);
});

it('keeps failed purchase history distinct from a confirmed empty list and allows retry', async () => {
  const client = {
    from(table: string) {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        range: () => builder,
        in: () => builder,
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
          Promise.resolve(
            table === 'purchases'
              ? { data: null, error: new Error('read failed'), count: null }
              : { data: [], error: null, count: 0 },
          ).then(resolve, reject),
      };
      return builder;
    },
  } as unknown as SupabaseClient<Database>;
  render(
    <OwnerProcurementPanel
      shopId={shopId}
      actorId="60000000-0000-4000-8000-000000000001"
      deviceId="70000000-0000-4000-8000-000000000001"
      membershipId="80000000-0000-4000-8000-000000000001"
      shopSessionId="90000000-0000-4000-8000-000000000001"
      sessionActive
      canSync
      client={client}
      db={{} as ShopLocalDatabase}
      products={[]}
    />,
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Purchase history could not be loaded',
  );
  expect(screen.queryByText('No purchase orders yet.')).toBeNull();
  fireEvent.click(screen.getAllByRole('button', { name: 'Refresh procurement' })[0]!);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Purchase history could not be loaded',
  );
  expect(screen.queryByText('No purchase orders yet.')).toBeNull();
});
