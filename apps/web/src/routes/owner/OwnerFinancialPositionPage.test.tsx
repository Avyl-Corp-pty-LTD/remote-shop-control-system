import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OwnerFinancialPositionV1 } from '@avyl/sync-contracts';
import { financialPosition } from '../../test/support/financial-position-fixtures';

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
const account = vi.hoisted(() => ({
  userId: '20000000-0000-4000-8000-000000000001',
  shopId: '10000000-0000-4000-8000-000000000001',
  membershipId: '40000000-0000-4000-8000-000000000001',
  role: 'owner',
  deviceId: '50000000-0000-4000-8000-000000000001',
  shopName: 'Test Shop',
  verifiedAt: '2026-11-06T06:00:00.000Z',
  authGeneration: 41,
}));
const capabilities = vi.hoisted(() => ({ canAccessOwnerOnlineRoutes: true }));
vi.mock('../../auth/useAccess', () => ({ useAccess: () => ({ account, capabilities }) }));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: { rpc: mocks.rpc } }),
}));

import OwnerFinancialPositionPage from './OwnerFinancialPositionPage';

let queryClient: QueryClient;

function renderPage(url = '/owner/financial-position') {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retryDelay: 0, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[url]}>
        <Routes>
          <Route path="/owner/financial-position" element={<OwnerFinancialPositionPage />} />
          <Route path="/sign-in" element={<p>Sign-in page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function serve(report: OwnerFinancialPositionV1) {
  mocks.rpc.mockResolvedValue({ data: report, error: null, status: 200 });
}

function report(overrides: Parameters<typeof financialPosition>[0] = {}) {
  return financialPosition({
    ...overrides,
    shopId: account.shopId,
    asOfBusinessDate: overrides.asOfBusinessDate ?? '2026-11-06',
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-06T08:00:00Z'));
  mocks.rpc.mockReset();
  capabilities.canAccessOwnerOnlineRoutes = true;
});

afterEach(() => {
  cleanup();
  queryClient?.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Owner Financial Position screen', () => {
  it('loads the selected business date through the accepted 4C reader', async () => {
    serve(
      report({
        asOfBusinessDate: '2026-11-05',
        completeness: { classification: 'CONFIRMED', reasons: [] },
        cash: { classification: 'CONFIRMED', reasons: [], physicalCashOnHandCents: '12650' },
        inventory: {
          classification: 'CONFIRMED',
          reasons: [],
          carryingValueCents: '76325',
          knownCostSubtotalCents: '76325',
          uncostedProductCount: 0,
          historicalValuationSupported: true,
        },
        recordedObligations: {
          classification: 'CONFIRMED',
          reasons: [],
          totalCents: '2400',
          categories: ['Recorded supplier invoices'],
        },
      }),
    );
    renderPage('/owner/financial-position?asOf=2026-11-05');
    await screen.findByText(/126\.50/u);
    expect(screen.getByRole('heading', { level: 1, name: 'Financial Position' })).toBeVisible();
    expect(screen.getByLabelText('As-of business date')).toHaveValue('2026-11-05');
    expect(mocks.rpc).toHaveBeenCalledWith('owner_financial_position_v1', {
      p_shop_id: account.shopId,
      p_as_of_business_date: '2026-11-05',
    });
    expect(screen.getAllByText(/763\.25/u)).toHaveLength(2);
    expect(screen.getByText(/24\.00/u)).toBeVisible();
    expect(
      screen.queryByRole('heading', { name: /net worth|equity|balance sheet total/iu }),
    ).toBeNull();
  });

  it('updates the as-of date and requests that date from the reader', async () => {
    mocks.rpc.mockImplementation(
      async (_name: string, args: { p_as_of_business_date: string }) => ({
        data: report({ asOfBusinessDate: args.p_as_of_business_date }),
        error: null,
        status: 200,
      }),
    );
    renderPage();
    await screen.findByRole('region', { name: 'Customer receivables' });
    fireEvent.change(screen.getByLabelText('As-of business date'), {
      target: { value: '2026-11-05' },
    });
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith('owner_financial_position_v1', {
        p_shop_id: account.shopId,
        p_as_of_business_date: '2026-11-05',
      }),
    );
  });

  it('shows incomplete and unavailable figures as such and never substitutes zero', async () => {
    serve(
      report({
        cash: { physicalCashOnHandCents: null, verifiedCountExpectedCents: null },
        inventory: {
          classification: 'INCOMPLETE',
          reasons: ['Historical value is unavailable.'],
          carryingValueCents: null,
          knownCostSubtotalCents: '12500',
          uncostedProductCount: 3,
          historicalValuationSupported: false,
        },
      }),
    );
    renderPage();
    await screen.findByRole('heading', { name: 'Inventory carrying value' });
    expect(screen.getAllByText('Not reported').length).toBeGreaterThan(0);
    const inventory = screen.getByRole('region', { name: 'Inventory carrying value' });
    expect(within(inventory).getByText(/125\.00/u)).toBeVisible();
    expect(screen.getByText(/Historical value is unavailable\./u)).toBeVisible();
    expect(screen.getAllByText('Incomplete').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Unavailable').length).toBeGreaterThan(0);
    const physicalCashRow = screen.getByText('Physical cash on hand').parentElement;
    expect(within(physicalCashRow!).getByText('Not reported')).toBeVisible();
    const carryingValueRow = screen.getByText('Historical carrying value').parentElement;
    expect(within(carryingValueRow!).getByText('Not reported')).toBeVisible();
  });

  it('keeps the cash custody and verified count context visible', async () => {
    serve(
      report({
        cash: {
          handedOverToCustodyCents: '4500',
          unreviewedCustodyCents: '1200',
          verifiedCountExpectedCents: '3300',
          verifiedCountVarianceCents: '-200',
          verifiedCountReviewStatus: 'OPEN',
          verifiedCountAt: '2026-11-06T07:30:00Z',
        },
      }),
    );
    renderPage();
    const cash = await screen.findByRole('region', { name: 'Cash and custody' });
    expect(within(cash).getByText('Cash handed to custody')).toBeVisible();
    expect(within(cash).getByText(/45\.00/u)).toBeVisible();
    expect(within(cash).getByText(/12\.00/u)).toBeVisible();
    expect(within(cash).getByText(/Count review open/u)).toBeVisible();
    expect(within(cash).getByText(/−R\s*2\.00/u)).toBeVisible();
  });

  it('does not query a future or malformed selected date', async () => {
    renderPage('/owner/financial-position?asOf=2026-02-30');
    expect(await screen.findByRole('alert')).toHaveTextContent(/Choose a valid business date/u);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('shows an error and retries through the same reader', async () => {
    mocks.rpc
      .mockResolvedValueOnce({ data: null, error: { code: 'XX000' }, status: 500 })
      .mockResolvedValueOnce({ data: report(), error: null, status: 200 });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('region', { name: 'Customer receivables' })).toBeVisible();
  });

  it('requires a fresh sign-in when the reader rejects an expired session', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST301' }, status: 401 });
    renderPage();
    fireEvent.click(await screen.findByRole('link', { name: 'Sign in again' }));
    expect(await screen.findByText('Sign-in page')).toBeVisible();
  });

  it('withholds prior figures after an owner authorization denial', async () => {
    serve(report());
    renderPage();
    await screen.findByRole('region', { name: 'Customer receivables' });
    mocks.rpc.mockResolvedValue({ data: null, error: { code: '42501' }, status: 403 });
    await queryClient.invalidateQueries();
    expect(await screen.findByText(/Owner access could not be confirmed/u)).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Customer receivables' })).toBeNull();
  });
});
