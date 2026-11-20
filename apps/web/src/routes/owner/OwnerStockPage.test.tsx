import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ownerQueryKey } from '../../data/remote/owner-dashboard';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  loadStock: vi.fn(),
  loadExcess: vi.fn(),
  loadCosts: vi.fn(),
  setThreshold: vi.fn(),
  listRecovery: vi.fn(),
  closeNeverSent: vi.fn(),
  recordTerminal: vi.fn(),
  submitOpening: vi.fn(),
  listOpenAttempts: vi.fn(),
}));

const account = vi.hoisted(() => ({
  userId: '20000000-0000-4000-8000-000000000001',
  shopId: '10000000-0000-4000-8000-000000000001',
  membershipId: '40000000-0000-4000-8000-000000000001',
  role: 'owner',
  deviceId: '50000000-0000-4000-8000-000000000001',
  shopName: 'Test Shop',
  verifiedAt: '2026-10-12T08:00:00.000Z',
  authGeneration: 3,
}));
const access = vi.hoisted(() => ({ canSync: true }));
// What inventory_costing_status_v1 reports; 'FAIL' makes the read fail.
const costing = vi.hoisted(() => ({ state: 'NOT_RELEASED' as string }));
const sessionState = vi.hoisted(() => ({
  value: 'active' as string | null,
  runAsync: vi.fn(),
}));
vi.mock('../../auth/useAccess', () => ({ useAccess: () => ({ account, capabilities: access }) }));
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({
    session: sessionState.value
      ? { id: '30000000-0000-4000-8000-000000000001', state: sessionState.value }
      : null,
    stale: false,
    loading: false,
    isOnline: true,
    runAsync: sessionState.runAsync,
  }),
}));
// Production getSupabaseClient() returns one memoised client; the mock must too, or hooks that
// depend on the client identity re-run on every render.
const stableClientState = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () =>
    (stableClientState.current ??= {
      kind: 'ready',
      client: {
        rpc: async (name: string) =>
          name === 'inventory_costing_status_v1'
            ? costing.state === 'FAIL'
              ? { data: null, error: { message: 'unavailable' } }
              : { data: { state: costing.state }, error: null }
            : {
                data:
                  name === 'owner_report_procurement_v1'
                    ? {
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
                      }
                    : name === 'list_excess_delivery_attention'
                      ? { items: [], hasMore: false, nextCursor: null, totalCount: '0' }
                      : [],
                error: null,
              },
        from: () => ({
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () => ({ data: { state: 'accepted' }, error: null }),
              }),
            }),
          }),
        }),
      },
    }),
}));
vi.mock('../../data/local/database', () => ({ localDatabase: {} }));
vi.mock('../../data/local/inventory-attempts', () => ({
  listOpenInventoryAttemptRecovery: (...args: unknown[]) => mocks.listRecovery(...args),
  closeNeverSentInventoryAttempt: (...args: unknown[]) => mocks.closeNeverSent(...args),
  recordInventoryAttemptTerminal: (...args: unknown[]) => mocks.recordTerminal(...args),
}));
vi.mock('../../features/inventory/inventory-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/inventory/inventory-client')>()),
  loadStockProducts: (...args: unknown[]) => mocks.loadStock(...args),
  loadExcessAttention: (...args: unknown[]) => mocks.loadExcess(...args),
  loadEmergencyCostAttention: (...args: unknown[]) => mocks.loadCosts(...args),
  setLowStockThreshold: (...args: unknown[]) => mocks.setThreshold(...args),
  createRecordContext: (input: Record<string, unknown>) => ({
    ...input,
    sessionAvailable: async () => true,
  }),
  submitOpeningStock: (...args: unknown[]) => mocks.submitOpening(...args),
}));

import OwnerStockPage from './OwnerStockPage';

const product = {
  productId: 'g1-0000-4000-8000-000000000001',
  name: 'Paraffin',
  unitCode: 'litre',
  unitMaxDecimals: 3,
  isActive: true,
  isSellable: true,
  isInitialized: true,
  expectedQuantityThousandths: '2500',
  lowStockThresholdThousandths: null,
  thresholdVersion: null,
  inTransitThousandths: '0',
  lastReceiptAt: null,
};
const report = {
  operationId: 'o1-0000-4000-8000-000000000001',
  purchaseId: 'p1-0000-4000-8000-000000000001',
  purchaseLineId: 'l1-0000-4000-8000-000000000001',
  productId: product.productId,
  productName: 'Paraffin',
  supplierName: 'Corner Supply',
  recordedAt: '2026-10-12T09:00:00.000Z',
  remainingThousandths: '4000',
  submittedThousandths: '6000',
  possibleExcessThousandths: '2000',
  status: 'unconfirmed_delivery_report' as const,
  recordedAsStock: false as const,
};
const page = (
  items: (typeof report)[],
  hasMore = false,
  nextCursor: Record<string, unknown> | null = null,
) => ({
  items,
  hasMore,
  nextCursor,
  totalCount: String(items.length + (hasMore ? 1 : 0)),
});
const recoveryEntry = (state: 'PREPARED' | 'SUBMITTED') => ({
  shopId: '10000000-0000-4000-8000-000000000001',
  attemptId: `a-${state}-0000-4000-8000-000000000001`,
  operationId: `o-${state}-0000-4000-8000-000000000001`,
  operationType: 'purchase.receive' as const,
  originActorId: '20000000-0000-4000-8000-000000000002',
  deviceId: '50000000-0000-4000-8000-000000000001',
  state,
  ownerState: 'open' as const,
  createdAt: '2026-10-12T08:00:00.000Z',
  submittedAt: state === 'SUBMITTED' ? '2026-10-12T08:01:00.000Z' : null,
  safeStatusCode: null,
});

function renderPage(
  section: 'overview' | 'products' | 'procurement' | 'reconciliation' | 'costing' = 'products',
) {
  const queryClient = new QueryClient();
  const initialEntry =
    section === 'procurement'
      ? '/owner/stock?view=procurement&procurement=deliveries'
      : `/owner/stock?view=${section}`;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <OwnerStockPage section={section} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

describe('Owner stock page', () => {
  beforeEach(() => {
    sessionState.value = 'active';
    costing.state = 'NOT_RELEASED';
    sessionState.runAsync.mockReset().mockResolvedValue({
      id: '30000000-0000-4000-8000-0000000000aa',
      state: 'open',
    });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    mocks.loadStock.mockReset().mockResolvedValue([product]);
    mocks.loadExcess.mockReset().mockResolvedValue(page([report]));
    mocks.loadCosts.mockReset().mockResolvedValue([]);
    mocks.setThreshold.mockReset().mockResolvedValue({ code: 'threshold_set', version: 1 });
    mocks.listRecovery.mockReset().mockResolvedValue([]);
    mocks.closeNeverSent.mockReset().mockResolvedValue(undefined);
    mocks.recordTerminal.mockReset().mockResolvedValue(undefined);
    mocks.submitOpening
      .mockReset()
      .mockResolvedValue({ kind: 'recorded', code: 'opening_recorded' });
    mocks.listRecovery.mockResolvedValue([]);
  });
  afterEach(() => cleanup());

  it('renders Procurement without mounting the Products workspace', async () => {
    renderPage('procurement');

    expect(await screen.findByRole('heading', { name: 'Procurement' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Procurement sections' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Products & Inventory' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Product inventory' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Set opening stock' })).toBeNull();
  });

  it('keeps expected-stock copy and product loading out of Reconciliation', async () => {
    renderPage('reconciliation');

    expect(
      await screen.findByRole('heading', { name: 'Stock count reconciliation' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Expected stock (system record, not counted)')).toBeNull();
    expect(screen.queryByText('Loading stock products…')).toBeNull();
    expect(mocks.loadStock).not.toHaveBeenCalled();
  });

  it('defaults to one Stock section instead of rendering every workspace together', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <OwnerStockPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByRole('region', { name: 'Products needing attention' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Products & Inventory' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Procurement' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Stock count reconciliation' })).toBeNull();
  });

  it('uses expected-stock terminology and marks uninitialized products as having no opening stock', async () => {
    mocks.loadStock.mockResolvedValue([
      product,
      { ...product, productId: 'g2', name: 'New item', isInitialized: false },
    ]);
    renderPage();
    expect((await screen.findAllByText('Paraffin', { exact: false })).length).toBeGreaterThan(0);
    expect(screen.getByText('Expected stock (system record, not counted)')).toBeTruthy();
    expect(document.body.textContent ?? '').not.toMatch(/actual stock/i);
    expect(screen.getAllByText('Opening stock needed').length).toBeGreaterThan(0);
  });

  async function submitOneOpening() {
    mocks.loadStock.mockResolvedValue([
      {
        ...product,
        productId: 'g2',
        name: 'Bread',
        unitCode: 'each',
        unitMaxDecimals: 0,
        isInitialized: false,
      },
    ]);
    renderPage();
    fireEvent.change(await screen.findByLabelText(/Opening quantity for/), {
      target: { value: '8' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
  }

  it('sets opening stock with no session by opening a not-yet-trading one, never starting trading', async () => {
    sessionState.value = null;
    await submitOneOpening();
    await waitFor(() => expect(mocks.submitOpening).toHaveBeenCalledOnce());
    expect(sessionState.runAsync).toHaveBeenCalledTimes(1);
    expect(sessionState.runAsync).toHaveBeenCalledWith('open');
    expect(mocks.submitOpening.mock.calls[0]![0].shopSessionId).toBe(
      '30000000-0000-4000-8000-0000000000aa',
    );
    expect(await screen.findByText(/Opening stock recorded/)).toBeInTheDocument();
  });

  it('uses the existing open session and opens no second one', async () => {
    sessionState.value = 'open';
    await submitOneOpening();
    await waitFor(() => expect(mocks.submitOpening).toHaveBeenCalledOnce());
    expect(sessionState.runAsync).not.toHaveBeenCalled();
    expect(mocks.submitOpening.mock.calls[0]![0].shopSessionId).toBe(
      '30000000-0000-4000-8000-000000000001',
    );
  });

  it('records nothing when the shop is closing', async () => {
    sessionState.value = 'closing';
    await submitOneOpening();
    expect(await screen.findByText(/shop is closing/)).toBeInTheDocument();
    expect(mocks.submitOpening).not.toHaveBeenCalled();
    expect(sessionState.runAsync).not.toHaveBeenCalled();
  });

  it('records nothing when the session cannot be opened', async () => {
    sessionState.value = null;
    sessionState.runAsync.mockRejectedValue(new Error('session_already_open'));
    await submitOneOpening();
    expect(await screen.findByText(/could not be prepared for setup/)).toBeInTheDocument();
    expect(mocks.submitOpening).not.toHaveBeenCalled();
  });

  it('puts the opening-stock action before the product report and allows a newly created product to be submitted', async () => {
    mocks.loadStock.mockResolvedValue([
      {
        ...product,
        productId: 'g2',
        name: 'Bread',
        unitCode: 'each',
        unitMaxDecimals: 0,
        isInitialized: false,
      },
    ]);

    renderPage();

    const openingSection = await screen.findByRole('region', { name: 'Set opening stock' });
    const productsSection = screen.getByRole('region', { name: 'Product inventory' });
    expect(
      openingSection.compareDocumentPosition(productsSection) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.change(await screen.findByLabelText(/Opening quantity for/), {
      target: { value: '8' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));

    await waitFor(() => expect(mocks.submitOpening).toHaveBeenCalledOnce());
    expect(mocks.submitOpening.mock.calls[0]![1].lines).toEqual([
      expect.objectContaining({ productId: 'g2', quantityText: '8', unitMaxDecimals: 0 }),
    ]);
    expect(await screen.findByText(/Opening stock recorded/)).toBeInTheDocument();
  });

  it('shows opening stock for all five eligible physical products', async () => {
    const products = ['Bread', 'Milk', 'Soap', 'Rice', 'Tea'].map((name, index) => ({
      ...product,
      productId: `g${index + 2}`,
      name,
      unitCode: 'each',
      unitMaxDecimals: 0,
      isInitialized: false,
    }));
    mocks.loadStock.mockResolvedValue(products);

    renderPage();
    for (const name of ['Bread', 'Milk', 'Soap', 'Rice', 'Tea']) {
      expect(await screen.findByLabelText(new RegExp(name))).toBeInTheDocument();
    }
  });

  it('shows compact completion after every active physical product is initialized', async () => {
    mocks.loadStock.mockResolvedValue([{ ...product, expectedQuantityThousandths: '0' }]);
    renderPage();

    expect(await screen.findByText('Opening stock complete')).toBeInTheDocument();
    expect(mocks.loadStock).toHaveBeenCalledOnce();
  });

  it('shows a dedicated catalogue path when the physical product reader is empty', async () => {
    mocks.loadStock.mockResolvedValue([]);
    renderPage();
    const link = await screen.findByRole('link', { name: 'Open Product Catalogue' });
    expect(link).toHaveAttribute('href', '/owner/catalogue');
    expect(screen.getByText('No physical products yet.')).toBeInTheDocument();
  });

  it('does not turn a stock-reader failure into an empty result and retries successfully', async () => {
    const bread = {
      ...product,
      productId: 'g2',
      name: 'Bread',
      unitCode: 'each',
      unitMaxDecimals: 0,
      isInitialized: false,
    };
    mocks.loadStock
      .mockRejectedValueOnce(new Error('stock RPC unavailable'))
      .mockResolvedValueOnce([bread]);
    renderPage();

    expect(await screen.findByText(/Stock could not be loaded/)).toHaveAttribute('role', 'alert');
    expect(screen.queryByText('Opening stock complete')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry stock loading' }));

    expect(await screen.findByLabelText(/Bread/)).toBeInTheDocument();
    expect(mocks.loadStock).toHaveBeenCalledTimes(2);
  });

  it('keeps opening-stock actions available when unrelated attention readers fail', async () => {
    const bread = {
      ...product,
      productId: 'g2',
      name: 'Bread',
      unitCode: 'each',
      unitMaxDecimals: 0,
      isInitialized: false,
    };
    mocks.loadStock.mockResolvedValue([bread]);
    mocks.loadExcess.mockRejectedValue(new Error('excess reader unavailable'));
    mocks.loadCosts.mockRejectedValue(new Error('cost reader unavailable'));

    renderPage();
    fireEvent.change(await screen.findByLabelText(/Opening quantity for/), {
      target: { value: '8' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));

    await waitFor(() => expect(mocks.submitOpening).toHaveBeenCalledOnce());
    expect(screen.queryByText(/Delivery reports could not be loaded/)).not.toBeInTheDocument();
    expect(
      screen.queryByText(/Emergency cost attention could not be loaded/),
    ).not.toBeInTheDocument();
  });

  it('invalidates both stock summary and valuation caches after opening stock is recorded', async () => {
    mocks.loadStock.mockResolvedValue([{ ...product, isInitialized: false }]);
    const view = renderPage();
    const stockKey = ownerQueryKey(account.shopId, account.authGeneration, 'stock', null);
    const valuationKey = ownerQueryKey(
      account.shopId,
      account.authGeneration,
      'stock',
      'valuation',
    );
    view.queryClient.setQueryData(stockKey, { asOf: 'before' });
    view.queryClient.setQueryData(valuationKey, { asOf: 'before' });
    fireEvent.change(await screen.findByLabelText(/Opening quantity for/), {
      target: { value: '3' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
    await waitFor(() => {
      expect(view.queryClient.getQueryState(stockKey)?.isInvalidated).toBe(true);
      expect(view.queryClient.getQueryState(valuationKey)?.isInvalidated).toBe(true);
    });
  });

  it('records selected opening quantities, including an explicit zero, through the online operation client', async () => {
    mocks.loadStock.mockResolvedValue([
      {
        ...product,
        productId: 'g2',
        name: 'New item',
        isInitialized: false,
        unitMaxDecimals: 0,
        unitCode: 'each',
      },
    ]);
    renderPage();
    fireEvent.change(await screen.findByLabelText(/Opening quantity for/), {
      target: { value: '0' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
    await waitFor(() => expect(mocks.submitOpening).toHaveBeenCalledTimes(1));
    expect(mocks.submitOpening.mock.calls[0]![0]).toMatchObject({
      shopId: account.shopId,
      actorId: account.userId,
      shopSessionId: '30000000-0000-4000-8000-000000000001',
    });
    expect(mocks.submitOpening.mock.calls[0]![1].lines).toEqual([
      expect.objectContaining({ productId: 'g2', unitMaxDecimals: 0, quantityText: '0' }),
    ]);
    expect(await screen.findByText(/Opening stock recorded/)).toBeTruthy();
  });

  describe('direct entry without a selection step', () => {
    const items = [
      {
        ...product,
        productId: 'g2',
        name: 'Soap',
        unitCode: 'each',
        unitMaxDecimals: 0,
        isInitialized: false,
      },
      {
        ...product,
        productId: 'g3',
        name: 'Rice',
        unitCode: 'kg',
        unitMaxDecimals: 3,
        isInitialized: false,
      },
      {
        ...product,
        productId: 'g4',
        name: 'Tea',
        unitCode: 'each',
        unitMaxDecimals: 0,
        isInitialized: false,
      },
      // Already initialized: never listed, never submitted.
      { ...product, productId: 'g5', name: 'Paraffin done', isInitialized: true },
    ];
    const qty = (name: string) => screen.findByLabelText(`Opening quantity for ${name}`);

    it('shows every uninitialized product with its unit, always visible, and never an initialized one', async () => {
      mocks.loadStock.mockResolvedValue(items);
      renderPage();
      const table = await screen.findByRole('table', { name: 'Opening quantities' });
      for (const name of ['Soap', 'Rice', 'Tea'])
        expect(within(table).getByLabelText(`Opening quantity for ${name}`)).toBeVisible();
      expect(within(table).getByText('kg')).toBeVisible();
      expect(within(table).getByText('Up to 3 decimals')).toBeVisible();
      expect(within(table).queryByText('Paraffin done')).toBeNull();
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(screen.queryByText('Enter opening quantities')).toBeNull();
    });

    it('submits only typed products: blank stays out, an explicit 0 is included', async () => {
      mocks.loadStock.mockResolvedValue(items);
      renderPage();
      fireEvent.change(await qty('Soap'), { target: { value: '0' } });
      fireEvent.change(await qty('Rice'), { target: { value: '2.5' } });
      expect(screen.getByText('2 of 3 entered')).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
      await waitFor(() => expect(mocks.submitOpening).toHaveBeenCalledOnce());
      const lines = mocks.submitOpening.mock.calls[0]![1].lines;
      expect(lines).toEqual([
        expect.objectContaining({ productId: 'g2', quantityText: '0', unitMaxDecimals: 0 }),
        expect.objectContaining({ productId: 'g3', quantityText: '2.5', unitMaxDecimals: 3 }),
      ]);
      // Tea was left blank: not zero, not initialized. The initialized product is never sent.
      expect(lines.map((line: { productId: string }) => line.productId)).not.toContain('g4');
      expect(lines.map((line: { productId: string }) => line.productId)).not.toContain('g5');
    });

    it('treats a whitespace-only field as blank, not zero', async () => {
      mocks.loadStock.mockResolvedValue(items);
      renderPage();
      fireEvent.change(await qty('Soap'), { target: { value: '   ' } });
      fireEvent.change(await qty('Tea'), { target: { value: '5' } });
      fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
      await waitFor(() => expect(mocks.submitOpening).toHaveBeenCalledOnce());
      expect(
        mocks.submitOpening.mock.calls[0]![1].lines.map(
          (line: { productId: string }) => line.productId,
        ),
      ).toEqual(['g4']);
    });

    it('records nothing when no quantity was entered', async () => {
      mocks.loadStock.mockResolvedValue(items);
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'Record opening stock' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Enter a quantity for at least one product. Enter 0 for a product you have none of.',
      );
      expect(mocks.submitOpening).not.toHaveBeenCalled();
      expect(sessionState.runAsync).not.toHaveBeenCalled();
    });

    it('flags invalid quantities beside the product, focuses the first, and sends nothing', async () => {
      mocks.loadStock.mockResolvedValue(items);
      renderPage();
      fireEvent.change(await qty('Soap'), { target: { value: '1.5' } });
      fireEvent.change(await qty('Rice'), { target: { value: '1.2345' } });
      fireEvent.change(await qty('Tea'), { target: { value: '-2' } });
      fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
      expect(
        await screen.findByText('Check the highlighted quantities. Nothing was recorded.'),
      ).toBeVisible();
      const soap = await qty('Soap');
      expect(soap).toHaveAttribute('aria-invalid', 'true');
      expect(soap).toHaveAccessibleDescription(/Enter a whole number, such as 0 or 12\./u);
      expect(await qty('Rice')).toHaveAccessibleDescription(/Use at most 3 decimal places/u);
      expect(await qty('Tea')).toHaveAccessibleDescription(/without a \+ or − sign/u);
      expect(soap).toHaveFocus();
      expect(mocks.submitOpening).not.toHaveBeenCalled();
      expect(mocks.loadStock).toHaveBeenCalledTimes(1);
      // Correcting a field clears its own error.
      fireEvent.change(soap, { target: { value: '1' } });
      expect(soap).not.toHaveAttribute('aria-invalid');
    });

    it.each([
      ['.5', /Write the number in full/u],
      ['5.', /Write the number in full/u],
      ['+5', /without a \+ or − sign/u],
      ['1,5', /Use digits only/u],
      ['1.2.3', /one decimal point at most/u],
      ['999999999999', /too large/u],
      ['10000000000', /too large/u],
    ])('explains why %s cannot be used, in line with the payload parser', async (text, message) => {
      mocks.loadStock.mockResolvedValue(items);
      renderPage();
      fireEvent.change(await qty('Rice'), { target: { value: text } });
      fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
      expect(await qty('Rice')).toHaveAccessibleDescription(message);
      expect(mocks.submitOpening).not.toHaveBeenCalled();
    });

    it('accepts the largest quantity the parser allows', async () => {
      mocks.loadStock.mockResolvedValue(items);
      renderPage();
      fireEvent.change(await qty('Rice'), { target: { value: '9999999999.999' } });
      fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
      await waitFor(() => expect(mocks.submitOpening).toHaveBeenCalledOnce());
    });

    it('describes each field with the skip/zero help and its unit rule', async () => {
      mocks.loadStock.mockResolvedValue(items);
      renderPage();
      expect(await qty('Rice')).toHaveAccessibleDescription(
        /Enter 0 if you have none.*Up to 3 decimals/su,
      );
      expect(await qty('Soap')).toHaveAccessibleDescription(/Whole numbers/u);
    });

    it('never lists or sends an inactive product', async () => {
      mocks.loadStock.mockResolvedValue([
        ...items,
        { ...product, productId: 'g6', name: 'Old stock', isActive: false, isInitialized: false },
      ]);
      renderPage();
      await qty('Soap');
      expect(screen.queryByLabelText('Opening quantity for Old stock')).toBeNull();
    });

    it('re-reads eligibility before sending and leaves out a product initialized meanwhile', async () => {
      mocks.loadStock
        .mockResolvedValueOnce(items)
        .mockResolvedValueOnce([{ ...items[0]!, isInitialized: true }, ...items.slice(1)]);
      renderPage();
      fireEvent.change(await qty('Soap'), { target: { value: '3' } });
      fireEvent.change(await qty('Rice'), { target: { value: '1' } });
      fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
      expect(
        await screen.findByText(/Soap already has opening stock or is no longer active/u),
      ).toBeVisible();
      expect(mocks.submitOpening).not.toHaveBeenCalled();
      expect(sessionState.runAsync).not.toHaveBeenCalled();
      // Soap left the list; Rice keeps its quantity and can be recorded on the next press.
      expect(screen.queryByLabelText('Opening quantity for Soap')).toBeNull();
      expect(await qty('Rice')).toHaveValue('1');
      mocks.loadStock.mockResolvedValue([{ ...items[0]!, isInitialized: true }, ...items.slice(1)]);
      fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
      await waitFor(() => expect(mocks.submitOpening).toHaveBeenCalledOnce());
      expect(
        mocks.submitOpening.mock.calls[0]![1].lines.map(
          (line: { productId: string }) => line.productId,
        ),
      ).toEqual(['g3']);
    });

    it('sends nothing if the page goes away while eligibility is being re-read', async () => {
      let resolveCheck: (rows: unknown) => void = () => undefined;
      mocks.loadStock
        .mockResolvedValueOnce(items)
        .mockReturnValueOnce(new Promise((resolve) => (resolveCheck = resolve)));
      const view = renderPage();
      fireEvent.change(await qty('Soap'), { target: { value: '3' } });
      fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
      await waitFor(() => expect(mocks.loadStock).toHaveBeenCalledTimes(2));
      view.unmount();
      resolveCheck(items);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(mocks.submitOpening).not.toHaveBeenCalled();
      expect(sessionState.runAsync).not.toHaveBeenCalled();
    });

    it('sends nothing if the page goes away while earlier requests are being checked', async () => {
      let resolveRecovery: (rows: unknown) => void = () => undefined;
      mocks.loadStock.mockResolvedValue(items);
      sessionState.value = 'open';
      renderPage();
      const view = { unmount: cleanup };
      fireEvent.change(await qty('Soap'), { target: { value: '3' } });
      mocks.listRecovery.mockReturnValueOnce(new Promise((resolve) => (resolveRecovery = resolve)));
      fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
      await waitFor(() => expect(mocks.listRecovery).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 20));
      view.unmount();
      resolveRecovery([]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(mocks.submitOpening).not.toHaveBeenCalled();
    });

    it('records nothing when eligibility cannot be re-read', async () => {
      mocks.loadStock.mockResolvedValueOnce(items).mockRejectedValueOnce(new Error('offline'));
      renderPage();
      fireEvent.change(await qty('Soap'), { target: { value: '3' } });
      fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
      expect(await screen.findByText(/Stock could not be checked just now/u)).toBeVisible();
      expect(mocks.submitOpening).not.toHaveBeenCalled();
      expect(await qty('Soap')).toHaveValue('3');
    });

    it('clears entered quantities after a recorded opening', async () => {
      mocks.loadStock.mockResolvedValue(items);
      renderPage();
      fireEvent.change(await qty('Soap'), { target: { value: '3' } });
      fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
      expect(await screen.findByText(/Opening stock recorded/)).toBeInTheDocument();
      await waitFor(async () => expect(await qty('Soap')).toHaveValue(''));
    });

    it('after a rejection, removes a product that now has opening stock so it cannot be resent', async () => {
      mocks.submitOpening.mockResolvedValue({
        kind: 'rejected',
        code: 'product_already_initialized',
      });
      mocks.loadStock
        .mockResolvedValueOnce(items)
        .mockResolvedValueOnce(items)
        .mockResolvedValue([{ ...items[0]!, isInitialized: true }, ...items.slice(1)]);
      renderPage();
      fireEvent.change(await qty('Soap'), { target: { value: '3' } });
      fireEvent.change(await qty('Tea'), { target: { value: '2' } });
      fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
      expect(await screen.findByText(/product_already_initialized/u)).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByLabelText('Opening quantity for Soap')).toBeNull());
      expect(await qty('Tea')).toHaveValue('2');
    });

    it('keeps the entry and explains a server rejection', async () => {
      mocks.submitOpening.mockResolvedValue({
        kind: 'rejected',
        code: 'product_already_initialized',
      });
      mocks.loadStock.mockResolvedValue(items);
      renderPage();
      fireEvent.change(await qty('Soap'), { target: { value: '3' } });
      fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
      expect(
        await screen.findByText(/Opening stock was not recorded \(product_already_initialized\)/),
      ).toBeInTheDocument();
      expect(await qty('Soap')).toHaveValue('3');
    });

    it('locks every field while a submission is in flight', async () => {
      let release: (value: unknown) => void = () => undefined;
      mocks.submitOpening.mockReturnValue(new Promise((resolve) => (release = resolve)));
      mocks.loadStock.mockResolvedValue(items);
      renderPage();
      fireEvent.change(await qty('Soap'), { target: { value: '3' } });
      fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Recording opening stock…' })).toBeDisabled(),
      );
      expect(await qty('Tea')).toBeDisabled();
      release({ kind: 'recorded', code: 'opening_recorded' });
      expect(await screen.findByText(/Opening stock recorded/)).toBeInTheDocument();
    });
  });

  it('shows an unresolved opening-stock request again after page reload', async () => {
    mocks.loadStock.mockResolvedValue([
      { ...product, productId: 'g2', name: 'Soap', isInitialized: false },
    ]);
    mocks.listRecovery.mockResolvedValue([
      { ...recoveryEntry('SUBMITTED'), operationType: 'inventory.opening_balance' },
    ]);
    renderPage();
    expect(await screen.findByText(/opening request is still being checked/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record opening stock' })).toBeDisabled();
  });

  it('permits the server-authorized open session state without broadening Owner access', async () => {
    sessionState.value = 'open';
    mocks.loadStock.mockResolvedValue([
      { ...product, productId: 'g2', name: 'Soap', isInitialized: false },
    ]);
    renderPage();
    fireEvent.change(await screen.findByLabelText(/Opening quantity for/), {
      target: { value: '1' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));
    await waitFor(() => expect(mocks.submitOpening).toHaveBeenCalledOnce());
  });

  it('sets a threshold as an exact value and clears it with an explicit null', async () => {
    mocks.loadStock.mockResolvedValue([{ ...product, lowStockThresholdThousandths: '3500' }]);
    renderPage();
    await screen.findAllByText('Paraffin', { exact: false });
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit low-stock alert' })[0]!);
    const inputs = screen.getAllByLabelText(/Low-stock alert quantity/);
    fireEvent.change(inputs[0]!, { target: { value: '3.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save alert' }));
    await waitFor(() =>
      expect(mocks.setThreshold).toHaveBeenCalledWith(
        expect.anything(),
        account.shopId,
        product.productId,
        '3.5',
      ),
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit low-stock alert' })[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Clear alert' }));
    await waitFor(() =>
      expect(mocks.setThreshold).toHaveBeenLastCalledWith(
        expect.anything(),
        account.shopId,
        product.productId,
        null,
      ),
    );
    expect(await screen.findByText(/threshold saved/)).toBeTruthy();
  });

  it('offers a same-app button-style catalogue link and filters stock products by name', async () => {
    mocks.loadStock.mockResolvedValue([
      product,
      { ...product, productId: 'g2', name: 'Bread', isInitialized: false },
    ]);
    renderPage();
    const catalogueLink = await screen.findByRole('link', { name: 'Manage Product Catalogue' });
    expect(catalogueLink).toHaveAttribute('href', '/owner/catalogue');
    expect(catalogueLink.className).toContain('inventory-action-primary');
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search products' }), {
      target: { value: 'bread' },
    });
    expect(screen.getByRole('heading', { name: 'Bread' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Paraffin' })).not.toBeInTheDocument();
  });

  it('prefills a compact threshold editor from its saved value and only offers clear when set', async () => {
    mocks.loadStock.mockResolvedValue([{ ...product, lowStockThresholdThousandths: '3500' }]);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit low-stock alert' }));
    expect(screen.getByLabelText(/Low-stock alert quantity/)).toHaveValue('3.500');
    expect(screen.getByRole('button', { name: 'Clear alert' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    mocks.loadStock.mockResolvedValue([product]);
    // The second test render starts from an unset threshold and must not expose Clear.
    cleanup();
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit low-stock alert' }));
    expect(screen.queryByRole('button', { name: 'Clear alert' })).not.toBeInTheDocument();
  });

  it('does not repeat a saved threshold when the local list reload fails', async () => {
    mocks.loadStock
      .mockResolvedValueOnce([product])
      .mockRejectedValueOnce(new Error('local reload failed'))
      .mockResolvedValueOnce([product]);
    renderPage();
    await screen.findAllByText('Paraffin', { exact: false });
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit low-stock alert' })[0]!);
    fireEvent.change(screen.getAllByLabelText(/Low-stock alert quantity/)[0]!, {
      target: { value: '2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save alert' }));

    expect(
      await screen.findByText("Threshold saved, but the stock list couldn't refresh."),
    ).toBeInTheDocument();
    expect(mocks.setThreshold).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Stock refreshed.')).toBeInTheDocument();
    expect(mocks.loadStock).toHaveBeenCalledTimes(3);
    expect(mocks.setThreshold).toHaveBeenCalledTimes(1);
  });

  it('rejects a threshold click after connectivity drops without calling the server', async () => {
    renderPage();
    await screen.findAllByText('Paraffin', { exact: false });
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit low-stock alert' })[0]!);
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    fireEvent.change(screen.getByLabelText(/Low-stock alert quantity/), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save alert' }));
    expect(await screen.findByText('Connect to make this change.')).toBeInTheDocument();
    expect(mocks.setThreshold).not.toHaveBeenCalled();
  });

  it('reports a refused threshold for an inactive product without claiming it was saved', async () => {
    mocks.setThreshold.mockRejectedValueOnce(new Error('threshold_product_inactive'));
    renderPage();
    await screen.findAllByText('Paraffin', { exact: false });
    fireEvent.click(screen.getAllByRole('button', { name: 'Edit low-stock alert' })[0]!);
    fireEvent.change(screen.getAllByLabelText(/Low-stock alert quantity/)[0]!, {
      target: { value: '2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save alert' }));
    expect(await screen.findByText(/was not saved/)).toBeTruthy();
  });

  it('labels the excess report as not recorded as stock and offers no approve or stock action', async () => {
    renderPage('procurement');
    expect(await screen.findByText('Unconfirmed excess delivery')).toBeTruthy();
    expect(screen.getAllByText(/Not recorded as stock/).length).toBeGreaterThan(0);
    for (const forbidden of [/approve/i, /add to stock/i, /convert/i, /post /i, /accept/i]) {
      expect(screen.queryByRole('button', { name: forbidden })).toBeNull();
    }
  });

  it('places unconfirmed delivery attention in Procurement, not stock-count Reconciliation', async () => {
    const procurement = renderPage('procurement');
    expect(await screen.findByText('Unconfirmed excess delivery')).toBeInTheDocument();
    procurement.unmount();
    cleanup();
    renderPage('reconciliation');
    await screen.findByRole('heading', { name: 'Stock count reconciliation' });
    expect(screen.queryByText('Unconfirmed excess delivery')).not.toBeInTheDocument();
  });

  it('pages the excess reports with the server cursor and no duplicates', async () => {
    const cursor = {
      recordedAt: report.recordedAt,
      operationId: report.operationId,
      purchaseLineId: report.purchaseLineId,
    };
    mocks.loadExcess.mockResolvedValueOnce(page([report], true, cursor));
    mocks.loadExcess.mockResolvedValueOnce(
      page([
        {
          ...report,
          operationId: 'o2-0000-4000-8000-000000000001',
          purchaseLineId: 'l2-0000-4000-8000-000000000001',
        },
      ]),
    );
    renderPage('procurement');
    fireEvent.click(await screen.findByRole('button', { name: 'Load more reports' }));
    await waitFor(() => expect(mocks.loadExcess).toHaveBeenCalledTimes(2));
    expect(mocks.loadExcess.mock.calls[1]![2]).toEqual(cursor);
    expect(screen.getAllByText('Unconfirmed excess delivery')).toHaveLength(2);
  });

  it('shows emergency purchases with unknown cost as cost attention, without calling them zero', async () => {
    mocks.loadCosts.mockResolvedValue([
      {
        purchaseId: 'p9',
        purchaseLineId: 'l9',
        operationId: 'o9',
        supplierName: 'Local Shop',
        productName: 'Wick',
        recordedAt: '2026-10-12T10:00:00.000Z',
      },
    ]);
    renderPage('costing');
    const heading = await screen.findByText('Emergency purchases recorded without a cost');
    const attention = heading.closest('section')!;
    expect(attention).toHaveTextContent('Wick — from Local Shop');
    expect(attention).toHaveTextContent('No acquisition cost was recorded');
    expect(document.body.textContent ?? '').not.toMatch(/\b0 cents\b|R0\b/);
  });

  it('empty states for reports and cost attention', async () => {
    mocks.loadExcess.mockResolvedValue(page([]));
    renderPage('reconciliation');
    expect(await screen.findByText('No submitted counts.')).toBeTruthy();
    cleanup();
    renderPage('costing');
    expect(
      await screen.findByText('Emergency purchase lines without a recorded cost: 0'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Emergency purchases recorded without a cost')).toBeNull();
  });

  it('keeps Costing usable when the emergency cost check fails, with one compact retry', async () => {
    mocks.loadCosts.mockRejectedValueOnce({ code: '25006', message: 'read-only transaction' });
    mocks.loadCosts.mockResolvedValueOnce([]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    renderPage('costing');
    const alert = await screen.findByText(/Emergency purchases could not be checked/);
    expect(screen.getByRole('heading', { name: 'Stock costing' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Product valuation' })).toBeInTheDocument();
    expect(warn).toHaveBeenCalledWith(
      '[owner-costing] list_emergency_cost_attention failed: 25006',
    );
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(
      await screen.findByText('Emergency purchase lines without a recorded cost: 0'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Emergency purchases could not be checked/)).toBeNull();
    warn.mockRestore();
  });

  it('shows a loading state and an error state for stock', async () => {
    mocks.loadStock.mockReturnValueOnce(new Promise(() => undefined));
    const loading = renderPage('products');
    expect(loading.container.textContent).not.toContain('Paraffin');
    expect(screen.getByText('Loading stock products…')).toBeInTheDocument();
    expect(screen.queryByText('Opening stock complete')).not.toBeInTheDocument();
    loading.unmount();

    let fail!: (error: unknown) => void;
    mocks.loadStock.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    renderPage('products');
    await act(async () => fail(new Error('network')));
    expect(await screen.findByText(/Stock could not be loaded/)).toHaveAttribute('role', 'alert');
    expect(screen.queryByText('Opening stock complete')).not.toBeInTheDocument();
  });

  it('recovery: a PREPARED entry can be closed as never sent; a SUBMITTED entry cannot be closed or resent', async () => {
    mocks.listRecovery.mockResolvedValue([recoveryEntry('PREPARED'), recoveryEntry('SUBMITTED')]);
    renderPage('reconciliation');
    expect(await screen.findByRole('button', { name: 'Close: never sent' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Check status' })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Close: never sent' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close: never sent' }));
    // Closing requires an explicit confirmation; the first click only asks.
    expect(mocks.closeNeverSent).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Confirm: close, never sent' }));
    await waitFor(() => expect(mocks.closeNeverSent).toHaveBeenCalledTimes(1));
    const [, key, closer] = mocks.closeNeverSent.mock.calls[0]!;
    expect(key.attemptId).toBe(recoveryEntry('PREPARED').attemptId);
    expect(closer).toEqual({
      userId: '20000000-0000-4000-8000-000000000001',
      isSameShopOwner: true,
    });
  });

  it('recovery shows safe status for a submitted entry without any payload', async () => {
    mocks.listRecovery.mockResolvedValue([recoveryEntry('SUBMITTED')]);
    renderPage('reconciliation');
    fireEvent.click(await screen.findByRole('button', { name: 'Check status' }));
    expect(await screen.findByText('Canonical result confirmed: accepted.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Close: never sent' })).toBeNull();
    expect(document.body.textContent ?? '').not.toMatch(
      /supplierName|quantityThousandths|payload/i,
    );
  });

  describe('cost-aware opening stock (costing active)', () => {
    const soap = { ...product, productId: 'g2', name: 'Soap', isInitialized: false };
    const tea = { ...product, productId: 'g3', name: 'Tea', isInitialized: false };
    const qty = (name: string) => screen.findByLabelText(`Opening quantity for ${name}`);

    async function openForm(items = [soap]) {
      costing.state = 'ACTIVE';
      mocks.loadStock.mockResolvedValue(items);
      renderPage();
      return await screen.findByLabelText('Opening quantity for ' + items[0]!.name);
    }
    const record = () =>
      fireEvent.click(screen.getByRole('button', { name: 'Record opening stock' }));

    it('asks what a stocked product cost and sends nothing until it is answered', async () => {
      const input = await openForm();
      fireEvent.change(input, { target: { value: '5' } });
      expect(await screen.findByLabelText('Cost of these units')).toHaveValue('');
      record();
      expect(await screen.findByText(/Say what Soap cost/)).toBeInTheDocument();
      expect(mocks.submitOpening).not.toHaveBeenCalled();
    });

    it('sends the total paid with its evidence as a cost-aware operation', async () => {
      const input = await openForm();
      fireEvent.change(input, { target: { value: '5' } });
      fireEvent.change(await screen.findByLabelText('Cost of these units'), {
        target: { value: 'known' },
      });
      fireEvent.change(screen.getByLabelText(/Total paid for all 5/), {
        target: { value: '250.00' },
      });
      fireEvent.change(screen.getByLabelText('Where does this cost come from?'), {
        target: { value: ' Supplier invoice 1042 ' },
      });
      record();
      await waitFor(() => expect(mocks.submitOpening).toHaveBeenCalledOnce());
      const sent = mocks.submitOpening.mock.calls[0]![1];
      expect(sent.costAware).toBe(true);
      expect(sent.lines).toEqual([
        expect.objectContaining({
          productId: 'g2',
          quantityText: '5',
          cost: { basis: 'known', totalCostCents: '25000', evidence: 'Supplier invoice 1042' },
        }),
      ]);
    });

    it('treats free as an explicit R0.00 that needs a reason, and never reads a blank as zero', async () => {
      const input = await openForm();
      fireEvent.change(input, { target: { value: '5' } });
      fireEvent.change(await screen.findByLabelText('Cost of these units'), {
        target: { value: 'free' },
      });
      record();
      expect(await screen.findByText(/Say why it cost nothing/)).toBeInTheDocument();
      expect(mocks.submitOpening).not.toHaveBeenCalled();
      fireEvent.change(screen.getByLabelText('Why was it free?'), {
        target: { value: 'Free sample' },
      });
      record();
      await waitFor(() => expect(mocks.submitOpening).toHaveBeenCalledOnce());
      expect(mocks.submitOpening.mock.calls[0]![1].lines[0].cost).toEqual({
        basis: 'known_zero',
        evidence: 'Free sample',
      });
    });

    it('does not accept a typed zero amount as the cost', async () => {
      const input = await openForm();
      fireEvent.change(input, { target: { value: '5' } });
      fireEvent.change(await screen.findByLabelText('Cost of these units'), {
        target: { value: 'known' },
      });
      fireEvent.change(screen.getByLabelText(/Total paid for all 5/), {
        target: { value: '0.00' },
      });
      fireEvent.change(screen.getByLabelText('Where does this cost come from?'), {
        target: { value: 'x' },
      });
      record();
      expect(await screen.findByText(/Choose Free if it cost nothing/)).toBeInTheDocument();
      expect(mocks.submitOpening).not.toHaveBeenCalled();
    });

    it('sends an explicit unknown, and no cost for a product with none on hand', async () => {
      const input = await openForm([soap, tea]);
      fireEvent.change(input, { target: { value: '5' } });
      fireEvent.change(await screen.findByLabelText('Cost of these units'), {
        target: { value: 'unknown' },
      });
      fireEvent.change(await qty('Tea'), { target: { value: '0' } });
      expect(screen.getAllByLabelText('Cost of these units')).toHaveLength(1);
      record();
      await waitFor(() => expect(mocks.submitOpening).toHaveBeenCalledOnce());
      const lines = mocks.submitOpening.mock.calls[0]![1].lines;
      expect(lines.find((l: { productId: string }) => l.productId === 'g2').cost).toEqual({
        basis: 'unknown',
      });
      expect(lines.find((l: { productId: string }) => l.productId === 'g3').cost).toBeUndefined();
    });

    it('stays version 1 with no cost field while costing is not active', async () => {
      mocks.loadStock.mockResolvedValue([soap]);
      renderPage();
      fireEvent.change(await qty('Soap'), { target: { value: '5' } });
      expect(screen.queryByLabelText('Cost of these units')).not.toBeInTheDocument();
      record();
      await waitFor(() => expect(mocks.submitOpening).toHaveBeenCalledOnce());
      expect(mocks.submitOpening.mock.calls[0]![1].costAware).toBe(false);
      expect(mocks.submitOpening.mock.calls[0]![1].lines[0].cost).toBeUndefined();
    });

    it('records nothing when costing status cannot be read', async () => {
      costing.state = 'FAIL';
      mocks.loadStock.mockResolvedValue([soap]);
      renderPage();
      fireEvent.change(await qty('Soap'), { target: { value: '5' } });
      expect(await screen.findByText(/could not check whether costing is on/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Record opening stock' })).toBeDisabled();
      expect(mocks.submitOpening).not.toHaveBeenCalled();
    });
  });
});
