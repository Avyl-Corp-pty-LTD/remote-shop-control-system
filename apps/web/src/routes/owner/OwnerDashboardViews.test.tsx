import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  readModules: [] as string[],
  valuationData: undefined as unknown,
}));
vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      shopId: '10000000-0000-4000-8000-000000000001',
      authGeneration: 3,
      role: 'owner',
      shopName: 'Shop',
    },
    capabilities: { canSync: true, canAccessOwnerOnlineRoutes: true },
  }),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: (module: string, params?: unknown) => {
    mocks.readModules.push(module);
    return {
      data: module === 'stock' && params === 'valuation' ? mocks.valuationData : undefined,
      dataUpdatedAt: 0,
      isError: false,
      isLoading: false,
      refresh: vi.fn(),
    };
  },
}));
vi.mock('../../data/remote/client', () => ({ getSupabaseClient: () => ({ kind: 'unavailable' }) }));
vi.mock('./OwnerHomePage', () => ({ default: () => <p>Closing support</p> }));
vi.mock('./OwnerStockPage', () => ({ default: () => <p>Stock controls</p> }));

import OwnerHome, { OwnerStockRoutePage } from './OwnerPages';

function renderAt(path: string) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/owner" element={<OwnerHome />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  mocks.readModules = [];
  mocks.valuationData = undefined;
});

describe('LUNA dashboard views', () => {
  it.each([
    ['analytics', 'Analytics'],
    ['operations', 'Operations'],
    ['performance', 'Performance'],
  ])('%s says it is in development, reads nothing and shows no shop data', (view, label) => {
    renderAt(`/owner?view=${view}`);
    // The same single-line title system as Overview.
    expect(screen.getByRole('heading', { level: 1, name: `Shop ${label}` })).toHaveClass(
      'luna-page-title',
    );
    expect(
      screen.getByRole('heading', { name: 'This view is being developed.' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/does not show shop data yet/u)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Return to Overview' })).toHaveAttribute(
      'href',
      '/owner',
    );
    expect(mocks.readModules).toEqual([]);
    expect(screen.queryByRole('heading', { name: 'Shop pulse' })).not.toBeInTheDocument();
  });

  it('renders the approved Overview dashboard for /owner and unknown views', () => {
    for (const path of ['/owner', '/owner?view=unknown']) {
      const view = renderAt(path);
      expect(screen.getByRole('heading', { level: 1, name: 'Shop Overview' })).toHaveClass(
        'luna-page-title',
      );
      expect(screen.queryByText('This view is being developed.')).not.toBeInTheDocument();
      view.unmount();
    }
    expect(mocks.readModules).toContain('home');
  });
  it('shows Owner Stock valuation with exact money, partial coverage and exclusions', () => {
    mocks.valuationData = {
      asOf: '2026-10-30T12:00:00+02:00',
      definitionVersion: 1,
      report: 'inventory_valuation',
      costingActivated: true,
      calculationContractVersion: 'luna.wac.bounded.v1',
      costValuationState: 'PARTIAL',
      knownCostValueCents: '9007199254740993',
      costCoverage: {
        completeProducts: 0,
        partialProducts: 1,
        unknownProducts: 0,
        stockedProductsWithPartialOrUnknownCost: 1,
      },
      costProducts: [
        {
          productId: '10000000-0000-4000-8000-000000000001',
          name: 'Tea',
          unitCode: 'litre',
          unitMaxDecimals: 3,
          stockQuantity: '2.5',
          costCoverage: 'PARTIAL',
          costedQuantity: '1.5',
          knownCostShareNumeratorMilli: '1500',
          knownCostShareDenominatorMilli: '2500',
          unknownQuantity: '1',
          knownCostSubminor: '1250000',
          knownCostCents: '1',
          averageKnownCostCents: '1',
          averageKnownCostSubminorNumerator: '1250000000',
          averageKnownCostSubminorDenominator: '1500',
          sellingPriceCents: '200',
          retailValueMilliCents: '500000',
          retailValueCents: '500',
          retailExclusionReason: null,
          integrityState: 'PASS',
        },
      ],
      retailValuationState: 'PARTIAL',
      retailValueCents: '500',
      retailExclusions: {
        totalExcludedProducts: 2,
        negativeStockProducts: 0,
        inactiveProducts: 1,
        notForSaleProducts: 1,
        unsupportedPricingProducts: 0,
        missingPriceProducts: 0,
      },
      retailProducts: [],
      integrity: {
        cost: 'PASS',
        retail: 'PASS',
        unpostedMovements: 0,
        supportedCostContract: true,
      },
      rounding: {
        method: 'HALF_EVEN',
        costExactMinusRoundedSubminor: '0',
        retailExactMinusRoundedMilliCents: '0',
      },
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/owner/stock']}>
          <Routes>
            <Route path="/owner/stock" element={<OwnerStockRoutePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Stock Valuation' })).toBeInTheDocument();
    expect(
      screen.getByText(/Known cost value covers only the costed portion/u),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Unknown acquisition cost remains unknown until that stock is depleted/u),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/New known-cost receipts do not retroactively resolve it/u),
    ).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Known cost value' })).toBeInTheDocument();
    expect(screen.getByText('R90,071,992,547,409.93')).toBeInTheDocument();
    expect(screen.getByText('2.5 litre')).toBeInTheDocument();
    expect(screen.getByText(/Excluded products/u)).toHaveTextContent(
      'Excluded products (2): 0 negative stock, 1 inactive, 1 not for sale, 0 without fixed pricing, and 0 without a current price.',
    );
    expect(screen.getByRole('table')).toBeInTheDocument();
  });
});
