import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ loadStock: vi.fn(), submitEmergency: vi.fn() }));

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
  }),
}));
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({
    session: { id: '30000000-0000-4000-8000-000000000001', state: 'active' },
    loading: false,
    stale: false,
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('../../data/local/database', () => ({ localDatabase: {} }));
vi.mock('../../features/inventory/inventory-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/inventory/inventory-client')>()),
  loadStockProducts: (...args: unknown[]) => mocks.loadStock(...args),
  submitEmergency: (...args: unknown[]) => mocks.submitEmergency(...args),
}));

import WorkerEmergencyPage from './WorkerEmergencyPage';

const base = {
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

function renderPage() {
  return render(
    <MemoryRouter>
      <WorkerEmergencyPage />
    </MemoryRouter>,
  );
}

async function fillLine(options: { paid?: string; source?: 'till' | 'non_till' } = {}) {
  await screen.findByRole('button', { name: 'Add Paraffin' });
  fireEvent.change(screen.getByLabelText('Supplier name'), { target: { value: 'Corner  Supply' } });
  fireEvent.click(screen.getByRole('button', { name: 'Urgent restock' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add Paraffin' }));
  fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2' } });
  fireEvent.click(
    screen.getByRole('button', {
      name: options.source === 'non_till' ? 'Not from till' : 'Till cash',
    }),
  );
  fireEvent.change(screen.getByLabelText('Amount paid (cents)'), {
    target: { value: options.paid ?? '500' },
  });
}

describe('Worker emergency purchase page', () => {
  beforeEach(() => {
    mocks.loadStock.mockReset().mockResolvedValue([
      base,
      {
        ...base,
        productId: 'g2-0000-4000-8000-000000000001',
        name: 'Uninitialized item',
        isInitialized: false,
      },
    ]);
    mocks.submitEmergency.mockReset();
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  });
  afterEach(() => cleanup());

  it('offers only initialized products', async () => {
    renderPage();
    expect(await screen.findByRole('button', { name: 'Add Paraffin' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add Uninitialized item' })).toBeNull();
  });

  it('distinguishes a product reader failure from a confirmed empty product list', async () => {
    mocks.loadStock
      .mockRejectedValueOnce(new Error('reader unavailable'))
      .mockResolvedValueOnce([]);
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Eligible products could not be loaded. The list is not confirmed.',
    );
    expect(screen.queryByText(/No active initialized physical products/)).toBeNull();
    expect(screen.queryByLabelText('Supplier name')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry products' }));
    expect(
      await screen.findByText(
        'No active initialized physical products are available for an emergency purchase.',
      ),
    ).toBeInTheDocument();
  });

  it('shows the controlled reasons and the payment choices as labelled controls', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'Add Paraffin' });
    for (const reason of [
      'Urgent restock',
      'Unexpected shortage',
      'Supplier unavailable',
      'Local top-up',
    ]) {
      expect(screen.getByRole('button', { name: reason })).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: 'Till cash' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('does not expose acquisition cost to Workers and submits emergency receipts with unknown cost', async () => {
    mocks.submitEmergency.mockResolvedValue({
      kind: 'recorded',
      code: 'emergency_purchase_recorded',
      operationId: 'e1',
    });
    renderPage();
    await fillLine({ paid: '500' });
    expect(screen.queryByLabelText(/cost/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Review purchase' }));
    expect(
      await screen.findByText(
        'This receipt will be saved without a known acquisition amount. Cost details are available to the Owner only.',
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Record emergency purchase' }));
    await waitFor(() => expect(mocks.submitEmergency).toHaveBeenCalledTimes(1));
    expect(mocks.submitEmergency.mock.calls[0]![1].review.lines[0].lineCostCents).toBeNull();
  });

  it('states the exact till decrease for till cash before the irreversible step', async () => {
    renderPage();
    await fillLine({ paid: '500' });
    expect(mocks.submitEmergency).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Review purchase' }));
    expect(await screen.findByText(/Till cash will decrease by/)).toBeTruthy();
    expect(screen.queryByText('No till cash will change.')).toBeNull();
    expect(mocks.submitEmergency).not.toHaveBeenCalled();
  });

  it('does not state a till reduction for a non-till payment', async () => {
    renderPage();
    await fillLine({ paid: '500', source: 'non_till' });
    fireEvent.click(screen.getByRole('button', { name: 'Review purchase' }));
    expect(await screen.findByText('No till cash will change.')).toBeTruthy();
    expect(screen.queryByText(/Till cash will decrease/)).toBeNull();
  });

  it('refuses an ID-like supplier name before any attempt is prepared or sent', async () => {
    renderPage();
    await fillLine({ paid: '500' });
    fireEvent.change(screen.getByLabelText('Supplier name'), {
      target: { value: 'Supplier 8001015009087' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Review purchase' }));
    expect(await screen.findByText(/Remove long numbers from the supplier name/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Record emergency purchase' })).toBeNull();
    expect(mocks.submitEmergency).not.toHaveBeenCalled();
  });

  it('is online-only and disables the record step while offline', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    renderPage();
    expect(await screen.findByText(/Emergency purchases need a connection/)).toBeTruthy();
    await fillLine({ paid: '500' });
    fireEvent.click(screen.getByRole('button', { name: 'Review purchase' }));
    expect(
      (await screen.findByRole('button', { name: 'Record emergency purchase' })).hasAttribute(
        'disabled',
      ),
    ).toBe(true);
  });

  it('shows success, a deterministic rejection, and freezes an uncertain submission for recovery', async () => {
    mocks.submitEmergency.mockResolvedValueOnce({
      kind: 'rejected',
      code: 'purchase_payment_amount_mismatch',
      operationId: 'e2',
    });
    renderPage();
    await fillLine({ paid: '500' });
    fireEvent.click(screen.getByRole('button', { name: 'Review purchase' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Record emergency purchase' }));
    expect(
      await screen.findByText(/do not add up to the amount paid. Nothing was recorded./),
    ).toBeTruthy();

    mocks.submitEmergency.mockResolvedValueOnce({ kind: 'unresolved', operationId: 'e3' });
    fireEvent.click(screen.getByRole('button', { name: 'Record emergency purchase' }));
    expect(await screen.findByText(/Checking whether this was recorded/)).toBeTruthy();

    await waitFor(() => expect(mocks.submitEmergency).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('button', { name: 'Submission pending' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Change details' })).toBeDisabled();
    expect(screen.getByText(/unfinished inventory entry in Stock → Reconciliation/)).toBeTruthy();
  });
});
