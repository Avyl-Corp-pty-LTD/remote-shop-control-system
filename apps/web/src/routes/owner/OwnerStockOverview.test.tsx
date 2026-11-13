import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

type Read = {
  data?: unknown;
  isLoading?: boolean;
  isPending?: boolean;
  isError?: boolean;
  fetchStatus?: string;
};
const mocks = vi.hoisted(() => ({ stock: {} as Read, refresh: vi.fn() }));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: { shopId: 's1', authGeneration: 1, role: 'owner', shopName: 'Shop' },
    capabilities: { canSync: true, canAccessOwnerOnlineRoutes: true },
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: (module: string, params?: unknown) =>
    module === 'stock' && params === null
      ? { ...mocks.stock, refresh: mocks.refresh }
      : { data: undefined, isLoading: false, isError: false, refresh: vi.fn() },
}));
vi.mock('./OwnerStockPage', () => ({
  default: ({ section }: { readonly section: string }) => (
    <p data-testid="stock-section">Stock body {section}</p>
  ),
}));

import { OwnerStockRoutePage } from './OwnerPages';

const summary = {
  asOf: '2026-11-13T10:00:00.000Z',
  sourceAsOf: '2026-11-13T09:55:00.000Z',
  status: 'AVAILABLE',
  quality: 'GOOD',
  countState: 'NO_CLOSING_IN_PROGRESS',
  countSessionId: null,
  closingAttemptSeq: null,
  counts: {
    physical: 12,
    active: 10,
    inactive: 2,
    negative: 0,
    notInitialized: 3,
    sellable: 9,
    inStockWithThreshold: 4,
    outOfStock: 1,
    lowStock: 2,
    missingThreshold: 5,
  },
  unresolvedDiscrepancyCount: 4,
  reconciliationRequiredCount: 2,
  receivingExceptionCount: 1,
  inTransitThousandths: '6000',
  possibleUnsynced: false,
};

function renderOverview(view = 'overview') {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[`/owner/stock?view=${view}`]}>
        <Routes>
          <Route path="/owner/stock" element={<OwnerStockRoutePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.stock = { data: summary };
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Stock Overview', () => {
  it('shows four selling-risk cards straight from the stock summary', () => {
    renderOverview();
    const card = (name: string) => screen.getByRole('article', { name });
    expect(card('Physical products')).toHaveTextContent('12');
    expect(card('Physical products')).toHaveTextContent('10 active · 2 inactive');
    expect(card('Out of stock')).toHaveTextContent('1');
    expect(card('Low stock')).toHaveTextContent('2');
    expect(card('Low stock')).toHaveTextContent('5 without a level set');
    expect(card('Opening stock needed')).toHaveTextContent('3');
    expect(screen.getByText('Data quality: Good')).toBeInTheDocument();
  });

  it('groups exceptions and operational health as labelled rows with links', () => {
    renderOverview();
    const exceptions = screen.getByRole('region', { name: 'Stock exceptions' });
    expect(exceptions).toHaveTextContent(/Count decisions waiting\s*2/u);
    expect(exceptions).toHaveTextContent(/Unresolved differences\s*4/u);
    expect(exceptions).toHaveTextContent(/Receiving exceptions\s*1/u);
    expect(exceptions).toHaveTextContent(/Stock still due from orders\s*Expected/u);
    expect(
      within(exceptions).getByRole('link', { name: 'Review stock exceptions' }),
    ).toHaveAttribute('href', '/owner/stock?view=reconciliation');
    const health = screen.getByRole('region', { name: 'Operational health' });
    expect(health).toHaveTextContent(/Integrity\s*Good/u);
    expect(health).toHaveTextContent(/Count state\s*No closing in progress/u);
    expect(health).toHaveTextContent(/Unsynced device activity\s*None reported/u);
    expect(within(health).getByRole('link', { name: 'Review products' })).toHaveAttribute(
      'href',
      '/owner/stock?view=products',
    );
  });

  it('shows missing facts as unavailable, never as zero', () => {
    mocks.stock = {
      data: {
        ...summary,
        unresolvedDiscrepancyCount: null,
        reconciliationRequiredCount: null,
        receivingExceptionCount: null,
        inTransitThousandths: null,
        possibleUnsynced: null,
        countState: null,
      },
    };
    renderOverview();
    const exceptions = screen.getByRole('region', { name: 'Stock exceptions' });
    expect(within(exceptions).getAllByText('Unavailable')).toHaveLength(4);
    const health = screen.getByRole('region', { name: 'Operational health' });
    expect(health).toHaveTextContent(/Count state\s*Not confirmed/u);
    expect(health).toHaveTextContent(/Unsynced device activity\s*Not reported/u);
  });

  it('warns about possible unsynced device work', () => {
    mocks.stock = { data: { ...summary, possibleUnsynced: true } };
    renderOverview();
    expect(screen.getByRole('region', { name: 'Operational health' })).toHaveTextContent(
      'A device may still hold stock work that has not reached LUNA.',
    );
  });

  it('gives a new shop a purposeful empty state instead of zero cards', () => {
    mocks.stock = {
      data: {
        ...summary,
        counts: { ...summary.counts, physical: 0, active: 0, inactive: 0, notInitialized: 0 },
      },
    };
    renderOverview();
    expect(screen.getByRole('heading', { name: 'No stocked products yet' })).toBeVisible();
    expect(screen.queryByRole('article', { name: 'Out of stock' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Open Catalogue' })).toHaveAttribute(
      'href',
      '/owner/catalogue',
    );
  });

  it('shows failure, unavailable, loading and offline without any counts', () => {
    mocks.stock = { isError: true };
    const failed = renderOverview();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Stock summary unavailable');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(screen.queryByRole('article')).toBeNull();
    failed.unmount();

    mocks.stock = {
      data: { ...summary, status: 'UNAVAILABLE', counts: null, sourceAsOf: null },
    };
    const unavailable = renderOverview();
    expect(screen.getByRole('alert')).toHaveTextContent('Stock summary unavailable');
    unavailable.unmount();

    mocks.stock = { isLoading: true, isPending: true, fetchStatus: 'fetching' };
    const loading = renderOverview();
    expect(screen.getByText('Loading stock summary…')).toBeInTheDocument();
    loading.unmount();

    mocks.stock = { isPending: true, fetchStatus: 'paused' };
    renderOverview();
    expect(screen.getByRole('heading', { name: 'You are offline' })).toBeVisible();
  });

  it('keeps the last summary visible and says when a refresh failed', () => {
    mocks.stock = { data: summary, isError: true };
    renderOverview();
    expect(screen.getByRole('alert')).toHaveTextContent('The latest update did not load');
    expect(screen.getByRole('article', { name: 'Physical products' })).toBeInTheDocument();
  });

  it('renders the summary only on Overview, with the workspace styling root', () => {
    const { container } = renderOverview('products');
    expect(screen.queryByRole('region', { name: 'Stock exceptions' })).toBeNull();
    expect(screen.getByTestId('stock-section')).toHaveTextContent('products');
    expect(container.querySelector('.owner-stock-route')).toHaveClass('luna-fp', 'luna-stock');
  });
});
