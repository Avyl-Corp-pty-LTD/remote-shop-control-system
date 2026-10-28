import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { OwnerSalesPage } from './OwnerPages';

const mocks = vi.hoisted(() => ({
  readPolicy: vi.fn(),
  savePolicy: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      userId: '10000000-0000-4000-8000-000000000001',
      shopId: '20000000-0000-4000-8000-000000000001',
      membershipId: '30000000-0000-4000-8000-000000000001',
      role: 'owner',
      deviceId: '40000000-0000-4000-8000-000000000001',
      shopName: 'Test Shop',
      verifiedAt: '2026-10-28T10:00:00.000Z',
      authGeneration: 1,
    },
  }),
}));

vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));

vi.mock('./use-owner-read', () => ({
  useOwnerRead: () => ({
    data: {
      asOf: '2026-10-28T10:00:00.000Z',
      status: 'AVAILABLE',
      quality: 'GOOD',
      window: 'TODAY',
      grossSalesCents: '3000',
      transactionCount: 1,
      cashCents: '0',
      cardCents: '3000',
      creditCents: '0',
      unallocatedTenderCents: '0',
      averageBasketNumeratorCents: '3000',
      averageBasketDenominator: 1,
      sessions: [],
      topProductsByQuantity: [
        {
          productId: '50000000-0000-4000-8000-000000000001',
          productName: 'Airtime',
          unitCode: 'each',
          quantityThousandths: '1000',
          grossSalesCents: '3000',
        },
      ],
      topProductsByRevenue: [
        {
          productId: '50000000-0000-4000-8000-000000000001',
          productName: 'Airtime',
          unitCode: 'each',
          quantityThousandths: '1000',
          grossSalesCents: '3000',
        },
      ],
      recentSales: [
        {
          saleId: '60000000-0000-4000-8000-000000000001',
          sessionId: '70000000-0000-4000-8000-000000000001',
          recordedAt: '2026-10-28T09:59:00.000Z',
          grossCents: '3000',
          cashCents: '0',
          cardCents: '3000',
          creditCents: '0',
          unallocatedTenderCents: '0',
          actorRole: 'worker',
        },
      ],
      recentSaleDetails: [
        {
          saleId: '60000000-0000-4000-8000-000000000001',
          lines: [
            { name: 'Airtime', kind: 'digital_service' },
            { name: 'Electricity', kind: 'digital_service' },
          ],
          paymentMethods: ['Card'],
        },
      ],
      topProductKinds: { '50000000-0000-4000-8000-000000000001': 'digital_service' },
    },
    isLoading: false,
    isError: false,
    refresh: vi.fn(),
  }),
}));

vi.mock('../../features/owner/digital-sale-policy-client', () => ({
  readOwnerDigitalSalePolicy: (...args: unknown[]) => mocks.readPolicy(...args),
  saveOwnerDigitalSalePolicy: (...args: unknown[]) => mocks.savePolicy(...args),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Owner Sales presentation', () => {
  it('shows product types and structured latest sale details with a canonical link', async () => {
    mocks.readPolicy.mockResolvedValue({ enabled: false, ceilingCents: null, version: 0 });
    render(
      <MemoryRouter>
        <OwnerSalesPage />
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole('table', { name: 'Top products by quantity' }),
    ).toHaveTextContent('Digital');
    expect(screen.getByRole('table', { name: 'Top products by revenue' })).toHaveTextContent(
      'Airtime',
    );
    expect(screen.getByText('Airtime + 1 more')).toBeInTheDocument();
    expect(screen.getByText(/Digital · Worker/u)).toBeInTheDocument();
    expect(screen.getAllByText('Card')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Sale details' })).toHaveAttribute(
      'href',
      '/owner/reports/sale/60000000-0000-4000-8000-000000000001',
    );
  });
});
