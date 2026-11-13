import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { OwnerSalesPage } from './OwnerPages';

type Read = {
  data?: Record<string, unknown>;
  isLoading?: boolean;
  isPending?: boolean;
  isError?: boolean;
  isFetching?: boolean;
  fetchStatus?: string;
};
const mocks = vi.hoisted(() => ({
  read: {} as Read,
  refresh: vi.fn(),
  windows: [] as unknown[],
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({ account: { shopId: 's1', role: 'owner', shopName: 'Test Shop' } }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: (_module: string, window: unknown) => {
    mocks.windows.push(window);
    return { ...mocks.read, refresh: mocks.refresh };
  },
}));
vi.mock('../../features/owner/digital-sale-policy-client', () => ({
  readOwnerDigitalSalePolicy: async () => ({ enabled: true, ceilingCents: '5000', version: 2 }),
  saveOwnerDigitalSalePolicy: vi.fn(),
}));

const base = {
  asOf: '2026-11-13T10:00:00.000Z',
  quality: 'GOOD',
  window: 'TODAY',
  grossSalesCents: null,
  transactionCount: null,
  cashCents: null,
  cardCents: null,
  creditCents: null,
  unallocatedTenderCents: null,
  averageBasketNumeratorCents: null,
  averageBasketDenominator: null,
  sessions: [],
  topProductsByQuantity: [],
  topProductsByRevenue: [],
  recentSales: [],
  recentSaleDetails: [],
  topProductKinds: {},
};

function Location() {
  const location = useLocation();
  return <p data-testid="location">{location.search}</p>;
}
function renderSales(path = '/owner/sales') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <OwnerSalesPage />
      <Location />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  mocks.read = {};
  mocks.windows = [];
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Shop Sales workspace states', () => {
  it('uses trading-window pills that keep the existing ?window= values', () => {
    mocks.read = { data: { ...base, status: 'NO_CURRENT_BUSINESS_SESSION' } };
    renderSales('/owner/sales?window=7');
    const group = screen.getByRole('group', { name: 'Show sales for' });
    expect(within(group).getByRole('radio', { name: 'Last 7 trading sessions' })).toBeChecked();
    expect(mocks.windows.at(-1)).toBe('7_TRADING_SESSIONS');
    fireEvent.click(within(group).getByRole('radio', { name: 'Last 30 trading sessions' }));
    expect(screen.getByTestId('location')).toHaveTextContent('?window=30');
    expect(within(group).getByRole('radio', { name: 'Last 30 trading sessions' })).toBeChecked();
    expect(mocks.windows.at(-1)).toBe('30_TRADING_SESSIONS');
  });

  it('shows a loading state, not an empty one, while sales load', () => {
    mocks.read = { isLoading: true, isPending: true, fetchStatus: 'fetching' };
    renderSales();
    expect(
      screen.getAllByRole('status').some((node) => node.textContent === 'Loading sales…'),
    ).toBe(true);
    expect(screen.queryByText(/No shop session|No trading sessions|No sales/u)).toBeNull();
  });

  it('shows a reader failure with a retry and never as an empty history', () => {
    mocks.read = { isError: true };
    renderSales();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Sales could not be loaded');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(screen.queryByText(/No sales recorded|No trading sessions/u)).toBeNull();
  });

  it('keeps showing the last good figures when a refresh fails, and says so', () => {
    mocks.read = {
      isError: true,
      data: { ...base, status: 'AVAILABLE', grossSalesCents: '1000', transactionCount: 1 },
    };
    renderSales();
    expect(screen.getByRole('alert')).toHaveTextContent('The latest update did not load');
    expect(screen.getByRole('heading', { name: 'Gross sales' })).toBeInTheDocument();
  });

  it('explains when this device is offline', () => {
    mocks.read = { isPending: true, fetchStatus: 'paused' };
    renderSales();
    expect(screen.getByRole('heading', { name: 'You are offline' })).toBeInTheDocument();
    expect(screen.queryByText('Loading sales…')).toBeNull();
  });

  it('distinguishes no open session from no trading sessions and from unavailable', () => {
    mocks.read = { data: { ...base, status: 'NO_CURRENT_BUSINESS_SESSION' } };
    const first = renderSales();
    expect(screen.getByRole('heading', { name: 'No shop session is open' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show the last 7 trading sessions' }));
    expect(screen.getByTestId('location')).toHaveTextContent('?window=7');
    first.unmount();

    mocks.read = { data: { ...base, status: 'NO_TRADING_SESSIONS' } };
    const second = renderSales('/owner/sales?window=7');
    expect(
      screen.getByRole('heading', { name: 'No trading sessions in this window' }),
    ).toBeInTheDocument();
    second.unmount();

    mocks.read = { data: { ...base, status: 'UNAVAILABLE' } };
    renderSales();
    expect(screen.getByRole('alert')).toHaveTextContent('Sales information unavailable');
    expect(screen.queryByRole('heading', { name: 'Gross sales' })).toBeNull();
  });

  it('shows genuine zeros for a valid window with no sales', () => {
    mocks.read = {
      data: {
        ...base,
        status: 'AVAILABLE',
        grossSalesCents: '0',
        transactionCount: 0,
        cashCents: '0',
        cardCents: '0',
        creditCents: '0',
        unallocatedTenderCents: '0',
        averageBasketNumeratorCents: '0',
        averageBasketDenominator: 0,
      },
    };
    renderSales();
    const gross = screen.getByRole('article', { name: 'Gross sales' });
    expect(gross).toHaveTextContent('R0.00');
    expect(screen.getByRole('article', { name: 'Transactions' })).toHaveTextContent('0');
    expect(screen.getByRole('article', { name: 'Average per sale' })).toHaveTextContent('No sales');
    expect(screen.getByText('No sales recorded in this window yet.')).toBeInTheDocument();
    expect(screen.getAllByText('No products sold in this window.')).toHaveLength(2);
  });

  it('shows the data quality and keeps the gross-basis disclosure with a Reports link', () => {
    mocks.read = {
      data: {
        ...base,
        status: 'AVAILABLE',
        quality: 'INCOMPLETE',
        grossSalesCents: '2500',
        transactionCount: 1,
      },
    };
    renderSales();
    expect(screen.getByText('Data quality: Incomplete')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Reports' })).toHaveAttribute('href', '/owner/reports');
    expect(screen.getByText(/uses the existing gross basis/u)).toBeInTheDocument();
  });

  it('always keeps the digital sale policy on the page, whatever the sales state', async () => {
    mocks.read = { isError: true };
    renderSales();
    const policy = await screen.findByRole('region', { name: 'Digital sale policy' });
    expect(await within(policy).findByText('Active')).toBeInTheDocument();
    expect(within(policy).getByLabelText('Maximum value per sale (R)')).toBeInTheDocument();
  });
});
