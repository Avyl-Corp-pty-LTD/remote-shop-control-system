import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StockProductRow } from '../../features/inventory/inventory-client';

const mocks = vi.hoisted(() => ({
  loadStock: vi.fn(),
  visibility: 'VISIBLE_CONFIRMED_ACTIVE' as 'VISIBLE_CONFIRMED_ACTIVE' | 'BLIND_CLOSING',
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      userId: '20000000-0000-4000-8000-000000000001',
      shopId: '10000000-0000-4000-8000-000000000001',
      membershipId: '40000000-0000-4000-8000-000000000001',
      role: 'worker',
      deviceId: '50000000-0000-4000-8000-000000000001',
      shopName: 'Test Shop',
      verifiedAt: '2026-10-12T08:00:00.000Z',
      authGeneration: 3,
    },
    startupState: 'ONLINE_READY',
    // The Worker shell reads the shop session itself; this suite is about Stock, so it stays local.
    capabilities: { canSync: false, canViewOperationalProjection: true },
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('../../features/inventory/inventory-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/inventory/inventory-client')>()),
  loadStockProducts: (...args: unknown[]) => mocks.loadStock(...args),
}));
vi.mock('../../features/inventory/useWorkerStockVisibility', () => ({
  useWorkerStockVisibility: () => ({ state: mocks.visibility }),
}));

import WorkerStockPage from './WorkerStockPage';

function row(overrides: Partial<StockProductRow>): StockProductRow {
  return {
    productId: '60000000-0000-4000-8000-000000000001',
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
    ...overrides,
  };
}

function renderPage() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter>
        <WorkerStockPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Worker stock page', () => {
  beforeEach(() => mocks.loadStock.mockReset());
  afterEach(() => cleanup());

  it('shows the expected-stock caption and never the word actual stock', async () => {
    mocks.loadStock.mockResolvedValue([row({})]);
    renderPage();
    expect(await screen.findByText('Paraffin')).toBeTruthy();
    expect(screen.getByText(/Expected stock/)).toBeTruthy();
    expect(document.body.textContent ?? '').not.toMatch(/actual stock/i);
  });

  it('shows each frozen state with an exact quantity', async () => {
    mocks.loadStock.mockResolvedValue([
      row({
        productId: 'a1',
        name: 'New item',
        isInitialized: false,
        expectedQuantityThousandths: '0',
      }),
      row({ productId: 'a2', name: 'Short item', expectedQuantityThousandths: '-2000' }),
      row({ productId: 'a3', name: 'Empty item', expectedQuantityThousandths: '0' }),
      row({
        productId: 'a4',
        name: 'Low item',
        expectedQuantityThousandths: '3000',
        lowStockThresholdThousandths: '3000',
      }),
      row({ productId: 'a5', name: 'Full item', expectedQuantityThousandths: '12500' }),
    ]);
    renderPage();
    await screen.findByText('New item');
    const text = document.body.textContent ?? '';
    expect(text).toContain('Not initialized');
    expect(text).toContain('Negative expected');
    expect(text).toContain('Out of stock');
    expect(text).toContain('Low stock');
    expect(text).toContain('In stock');
    expect(text).toContain('12.500 litre');
    expect(text).toContain('−2.000 litre');
    expect(text).toContain('No opening stock yet');
  });

  it('shows in-transit as supplementary context, not as stock', async () => {
    mocks.loadStock.mockResolvedValue([row({ inTransitThousandths: '5000' })]);
    renderPage();
    expect(await screen.findByText(/still expected \(not stock\)/)).toBeTruthy();
    expect(screen.getByText('2.500 litre')).toBeTruthy();
  });

  it('hides cached Expected-derived data in the blind state while retaining product identity', async () => {
    mocks.visibility = 'BLIND_CLOSING';
    mocks.loadStock.mockResolvedValue([
      row({ expectedQuantityThousandths: '-2000', inTransitThousandths: '5000' }),
    ]);
    renderPage();
    expect(await screen.findByText('Paraffin')).toBeTruthy();
    expect(document.body.textContent).not.toContain('−2.000');
    expect(document.body.textContent).not.toContain('still expected (not stock)');
  });

  it('exposes no cost, supplier identity, actor or operation data', async () => {
    mocks.loadStock.mockResolvedValue([row({ lastReceiptAt: '2026-10-12T09:00:00.000Z' })]);
    renderPage();
    await screen.findByText('Paraffin');
    const forbidden = [
      'cost',
      'cents',
      'supplier',
      'payment',
      'operation',
      'userid',
      '20000000-0000',
    ];
    // The Stock page's own content: the loaded product rows and their stock facts.
    const stockPage = screen.getByRole('region', { name: 'Stock' });
    expect(within(stockPage).getByText('Paraffin')).toBeTruthy();
    const pageText = (stockPage.textContent ?? '').toLowerCase();
    for (const term of forbidden) expect(pageText).not.toContain(term);
    // The shared Worker navigation legitimately names the "Operations" workspace; every other
    // restricted term must stay absent from the whole screen as well.
    const screenText = (document.body.textContent ?? '').toLowerCase();
    for (const term of forbidden.filter((value) => value !== 'operation'))
      expect(screenText).not.toContain(term);
    expect(screenText.replaceAll('operations', '')).not.toContain('operation');
  });

  it('shows a loading state, an empty state and an error state', async () => {
    mocks.loadStock.mockReturnValue(new Promise(() => undefined));
    const { unmount } = renderPage();
    expect(screen.getByText('Loading stock…')).toBeTruthy();
    unmount();

    mocks.loadStock.mockResolvedValue([]);
    const empty = renderPage();
    expect(await screen.findByText('No physical products yet.')).toBeTruthy();
    empty.unmount();

    let fail!: (error: unknown) => void;
    mocks.loadStock.mockReturnValueOnce(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    renderPage();
    await act(async () => fail(new Error('network')));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain('could not be loaded'),
    );
  });
});
