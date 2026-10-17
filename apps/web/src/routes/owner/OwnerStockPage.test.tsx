import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  loadStock: vi.fn(),
  loadExcess: vi.fn(),
  loadCosts: vi.fn(),
  setThreshold: vi.fn(),
  listRecovery: vi.fn(),
  closeNeverSent: vi.fn(),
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
vi.mock('../../auth/useAccess', () => ({ useAccess: () => ({ account, capabilities: access }) }));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({
    kind: 'ready',
    client: {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: { state: 'accepted' }, error: null }) }),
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
}));
vi.mock('../../features/inventory/inventory-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/inventory/inventory-client')>()),
  loadStockProducts: (...args: unknown[]) => mocks.loadStock(...args),
  loadExcessAttention: (...args: unknown[]) => mocks.loadExcess(...args),
  loadEmergencyCostAttention: (...args: unknown[]) => mocks.loadCosts(...args),
  setLowStockThreshold: (...args: unknown[]) => mocks.setThreshold(...args),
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

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <OwnerStockPage />
    </QueryClientProvider>,
  );
}

describe('Owner stock page', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    mocks.loadStock.mockReset().mockResolvedValue([product]);
    mocks.loadExcess.mockReset().mockResolvedValue(page([report]));
    mocks.loadCosts.mockReset().mockResolvedValue([]);
    mocks.setThreshold.mockReset().mockResolvedValue({ code: 'threshold_set', version: 1 });
    mocks.listRecovery.mockReset().mockResolvedValue([]);
    mocks.closeNeverSent.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => cleanup());

  it('uses expected-stock terminology and marks uninitialized products as having no opening stock', async () => {
    mocks.loadStock.mockResolvedValue([
      product,
      { ...product, productId: 'g2', name: 'New item', isInitialized: false },
    ]);
    renderPage();
    expect((await screen.findAllByText('Paraffin', { exact: false })).length).toBeGreaterThan(0);
    expect(screen.getByText('Expected stock (system record, not counted)')).toBeTruthy();
    expect(document.body.textContent ?? '').not.toMatch(/actual stock/i);
    expect(screen.getByText(/No opening stock yet/)).toBeTruthy();
  });

  it('sets a threshold as an exact value and clears it with an explicit null', async () => {
    renderPage();
    await screen.findAllByText('Paraffin', { exact: false });
    const inputs = screen.getAllByLabelText('Low-stock threshold');
    fireEvent.change(inputs[0]!, { target: { value: '3.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save threshold' }));
    await waitFor(() =>
      expect(mocks.setThreshold).toHaveBeenCalledWith(
        expect.anything(),
        account.shopId,
        product.productId,
        '3.5',
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clear threshold' }));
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

  it('does not repeat a saved threshold when the local list reload fails', async () => {
    mocks.loadStock
      .mockResolvedValueOnce([product])
      .mockRejectedValueOnce(new Error('local reload failed'))
      .mockResolvedValueOnce([product]);
    renderPage();
    await screen.findAllByText('Paraffin', { exact: false });
    fireEvent.change(screen.getAllByLabelText('Low-stock threshold')[0]!, {
      target: { value: '2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save threshold' }));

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
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    fireEvent.click(screen.getByRole('button', { name: 'Save threshold' }));
    expect(await screen.findByText('Connect to make this change.')).toBeInTheDocument();
    expect(mocks.setThreshold).not.toHaveBeenCalled();
  });

  it('reports a refused threshold for an inactive product without claiming it was saved', async () => {
    mocks.setThreshold.mockRejectedValueOnce(new Error('threshold_product_inactive'));
    renderPage();
    await screen.findAllByText('Paraffin', { exact: false });
    fireEvent.change(screen.getAllByLabelText('Low-stock threshold')[0]!, {
      target: { value: '2' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save threshold' }));
    expect(await screen.findByText(/was not saved/)).toBeTruthy();
  });

  it('labels the excess report as not recorded as stock and offers no approve or stock action', async () => {
    renderPage();
    expect(await screen.findByText('UNCONFIRMED DELIVERY REPORT')).toBeTruthy();
    expect(screen.getAllByText(/Not recorded as stock/).length).toBeGreaterThan(0);
    for (const forbidden of [/approve/i, /add to stock/i, /convert/i, /post /i, /accept/i]) {
      expect(screen.queryByRole('button', { name: forbidden })).toBeNull();
    }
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
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Load more reports' }));
    await waitFor(() => expect(mocks.loadExcess).toHaveBeenCalledTimes(2));
    expect(mocks.loadExcess.mock.calls[1]![2]).toEqual(cursor);
    expect(screen.getAllByText('UNCONFIRMED DELIVERY REPORT')).toHaveLength(2);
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
    renderPage();
    expect(await screen.findByText(/Wick · Local Shop/)).toBeTruthy();
    expect(screen.getByText(/Cost unknown/)).toBeTruthy();
    expect(document.body.textContent ?? '').not.toMatch(/\b0 cents\b|R0\b/);
  });

  it('empty states for reports and cost attention', async () => {
    mocks.loadExcess.mockResolvedValue(page([]));
    renderPage();
    expect(await screen.findByText('No reports.')).toBeTruthy();
    expect((await screen.findAllByText('None.')).length).toBeGreaterThan(0);
  });

  it('shows a loading state and an error state for stock', async () => {
    mocks.loadStock.mockReturnValueOnce(new Promise(() => undefined));
    const loading = renderPage();
    expect(loading.container.textContent).not.toContain('Paraffin');
    loading.unmount();

    let fail!: (error: unknown) => void;
    mocks.loadStock.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    renderPage();
    await act(async () => fail(new Error('network')));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('recovery: a PREPARED entry can be closed as never sent; a SUBMITTED entry cannot be closed or resent', async () => {
    mocks.listRecovery.mockResolvedValue([recoveryEntry('PREPARED'), recoveryEntry('SUBMITTED')]);
    renderPage();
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
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Check status' }));
    expect(await screen.findByText('Recorded on the server: accepted')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Close: never sent' })).toBeNull();
    expect(document.body.textContent ?? '').not.toMatch(
      /supplierName|quantityThousandths|payload/i,
    );
  });
});
