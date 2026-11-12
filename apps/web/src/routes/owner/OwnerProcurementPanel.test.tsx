import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';
import type { ShopLocalDatabase } from '../../data/local/database';
import { OwnerProcurementPanel } from './OwnerProcurementPanel';
import { MemoryRouter, useLocation } from 'react-router-dom';

afterEach(() => cleanup());

const recoveryMocks = vi.hoisted(() => ({ listOpen: vi.fn() }));
vi.mock('../../data/local/inventory-attempts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../data/local/inventory-attempts')>()),
  listOpenInventoryAttemptRecovery: (...args: unknown[]) => recoveryMocks.listOpen(...args),
}));

beforeEach(() => {
  recoveryMocks.listOpen.mockReset().mockResolvedValue([]);
});

const shopId = '10000000-0000-4000-8000-000000000001';
const purchaseId = '20000000-0000-4000-8000-000000000001';
const lineId = '30000000-0000-4000-8000-000000000001';
const receiptId = '40000000-0000-4000-8000-000000000001';
const productId = '50000000-0000-4000-8000-000000000001';
const emptyProcurementReport = {
  definitionVersion: 1,
  report: 'procurement',
  period: {
    kind: 'MONTH',
    from: '2026-11-01',
    toExclusive: '2026-12-01',
    status: 'NO_SESSIONS_IN_PERIOD',
    sessionCount: 0,
    sessions: [],
  },
  asOf: '2026-11-11T12:00:00Z',
  assumptions: [],
  status: 'NO_SESSIONS_IN_PERIOD',
  quality: 'UNKNOWN',
  metrics: null,
};

function LocationProbe() {
  const location = useLocation();
  return <output aria-label="Current location">{location.pathname + location.search}</output>;
}

function emptyProcurementClient() {
  return {
    rpc: async (name: string) => ({
      data:
        name === 'list_excess_delivery_attention'
          ? { items: [], hasMore: false, totalCount: '0' }
          : name === 'owner_report_procurement_v1'
            ? emptyProcurementReport
            : [],
      error: null,
    }),
    from() {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        in: () => builder,
        range: () => builder,
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
          Promise.resolve({ data: [], error: null, count: 0 }).then(resolve, reject),
      };
      return builder;
    },
  } as unknown as SupabaseClient<Database>;
}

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
    rpc: async () => ({ data: emptyProcurementReport, error: null }),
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
    <MemoryRouter initialEntries={['/owner/stock?view=procurement&procurement=orders']}>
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
      />
    </MemoryRouter>,
  );

  await waitFor(() => expect(screen.getByText(/Purchase Orders/)).toBeTruthy());
  fireEvent.click(screen.getByText(/Order details/));
  expect(
    screen.getByText(/ordered 10 pack, received 4 pack, still expected 6 pack/).textContent,
  ).not.toMatch(/10000|4000|6000/);
  expect(screen.getByLabelText('R250.00, South African rand')).toBeTruthy();
  expect(screen.queryByText(/line total 25000 cents/)).toBeNull();
  expect(purchaseRanges.length).toBeGreaterThan(0);
  expect(purchaseRanges.every(([from, to]) => from === 0 && to === 19)).toBe(true);
});

it('preserves the selected local Procurement section in the URL and active navigation', async () => {
  render(
    <MemoryRouter initialEntries={['/owner/stock?view=procurement&procurement=overview']}>
      <OwnerProcurementPanel
        shopId={shopId}
        actorId="60000000-0000-4000-8000-000000000001"
        deviceId="70000000-0000-4000-8000-000000000001"
        membershipId="80000000-0000-4000-8000-000000000001"
        shopSessionId="90000000-0000-4000-8000-000000000001"
        sessionActive
        canSync
        client={emptyProcurementClient()}
        db={{} as ShopLocalDatabase}
        products={[]}
      />
      <LocationProbe />
    </MemoryRouter>,
  );
  await screen.findByRole('heading', { name: 'Procurement' });
  expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
  fireEvent.click(screen.getByRole('link', { name: 'Suppliers' }));
  await screen.findByRole('heading', { name: 'Suppliers' });
  expect(screen.getByLabelText('Current location')).toHaveTextContent(
    '/owner/stock?view=procurement&procurement=suppliers',
  );
  expect(screen.getByRole('link', { name: 'Suppliers' })).toHaveAttribute('aria-current', 'page');
});

it('explains the supplier prerequisite before opening a planned-order composer', async () => {
  render(
    <MemoryRouter initialEntries={['/owner/stock?view=procurement&procurement=orders']}>
      <OwnerProcurementPanel
        shopId={shopId}
        actorId="60000000-0000-4000-8000-000000000001"
        deviceId="70000000-0000-4000-8000-000000000001"
        membershipId="80000000-0000-4000-8000-000000000001"
        shopSessionId="90000000-0000-4000-8000-000000000001"
        sessionActive
        canSync
        client={emptyProcurementClient()}
        db={{} as ShopLocalDatabase}
        products={[]}
      />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Create purchase order' }));
  expect(await screen.findByText(/No active suppliers/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Add a supplier' })).toHaveAttribute(
    'href',
    '/owner/stock?view=procurement&procurement=suppliers',
  );
  expect(screen.getByText('Recording an order does not add stock or record payment.')).toBeTruthy();
});

it('fails closed when the local order-recovery index cannot be checked', async () => {
  recoveryMocks.listOpen
    .mockReset()
    .mockRejectedValueOnce(new Error('local read failed'))
    .mockResolvedValueOnce([]);
  render(
    <MemoryRouter initialEntries={['/owner/stock?view=procurement&procurement=orders']}>
      <OwnerProcurementPanel
        shopId={shopId}
        actorId="60000000-0000-4000-8000-000000000001"
        deviceId="70000000-0000-4000-8000-000000000001"
        membershipId="80000000-0000-4000-8000-000000000001"
        shopSessionId="90000000-0000-4000-8000-000000000001"
        sessionActive
        canSync
        client={emptyProcurementClient()}
        db={{} as ShopLocalDatabase}
        products={[]}
      />
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Create purchase order' }));
  expect(
    await screen.findByText(/Order creation is paused to prevent a duplicate/),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry recovery check' }));
  await waitFor(() => expect(recoveryMocks.listOpen).toHaveBeenCalledTimes(2));
  expect(screen.queryByText('Order creation is paused to prevent a duplicate.')).toBeNull();
});

it('keeps failed purchase history distinct from a confirmed empty list and allows retry', async () => {
  const client = {
    rpc: async () => ({ data: emptyProcurementReport, error: null }),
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
    <MemoryRouter initialEntries={['/owner/stock?view=procurement&procurement=orders']}>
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
      />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('alert')).toHaveTextContent('Purchase orders could not be loaded');
  expect(screen.queryByText('No purchase orders yet.')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry orders' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Purchase orders could not be loaded');
  expect(screen.queryByText('No purchase orders yet.')).toBeNull();
});

it('shows a confirmed empty order state without querying restricted expense rows', async () => {
  const requestedTables: string[] = [];
  const client = {
    ...emptyProcurementClient(),
    from(table: string) {
      requestedTables.push(table);
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        in: () => builder,
        range: () => builder,
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
          Promise.resolve(
            table === 'expenses'
              ? {
                  data: null,
                  error: { code: '42501', message: 'permission denied for table expenses' },
                  count: null,
                }
              : { data: [], error: null, count: 0 },
          ).then(resolve, reject),
      };
      return builder;
    },
  } as unknown as SupabaseClient<Database>;

  render(
    <MemoryRouter initialEntries={['/owner/stock?view=procurement&procurement=orders']}>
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
      />
    </MemoryRouter>,
  );

  expect(await screen.findByText('No purchase orders recorded yet.')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(requestedTables).not.toContain('expenses');
});

it('uses the Owner procurement report for emergency cost attention', async () => {
  const report = {
    ...emptyProcurementReport,
    status: 'AVAILABLE',
    metrics: {
      purchases: [
        {
          purchaseId,
          purchaseDate: '2026-11-10',
          purchaseSessionId: '90000000-0000-4000-8000-000000000001',
          origin: 'emergency_local',
          supplier: 'Local supplier',
          lines: [
            {
              lineId,
              productId,
              productName: 'Tea',
              unitCode: 'pack',
              purchasedQuantity: '1',
              receivedQuantity: '1',
              inTransitQuantity: '0',
              lineCostCents: null,
            },
          ],
          payments: [
            {
              expenseId: '60000000-0000-4000-8000-000000000001',
              paymentSessionId: '90000000-0000-4000-8000-000000000001',
              amountCents: '5000',
              paymentSource: 'till_cash',
              recordedAt: '2026-11-10T09:00:00Z',
            },
          ],
          receipts: [],
        },
      ],
      totals: {
        purchaseCount: 1,
        lineCount: 1,
        costedLineSubtotalCents: '0',
        costedLineCount: 0,
        missingCostLineCount: 1,
        purchasePaymentCents: '5000',
        inTransitLines: [],
      },
      costedLineBasis: 'RECORDED_PURCHASE_LINE_COST_ONLY',
      purchasePaymentIsSeparateFromReceipt: true,
    },
  };
  const rpc = vi.fn(async (name: string) => ({
    data: name === 'owner_report_procurement_v1' ? report : [],
    error: null,
  }));
  const client = { ...emptyProcurementClient(), rpc } as unknown as SupabaseClient<Database>;

  render(
    <MemoryRouter initialEntries={['/owner/stock?view=procurement&procurement=emergency']}>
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
      />
    </MemoryRouter>,
  );

  expect(
    await screen.findByText(/Tea · Local supplier · 2026-11-10 · Cost unknown/),
  ).toBeInTheDocument();
  expect(rpc).toHaveBeenCalledWith(
    'owner_report_procurement_v1',
    expect.objectContaining({ p_period: 'MONTH', p_shop_id: shopId }),
  );
});
