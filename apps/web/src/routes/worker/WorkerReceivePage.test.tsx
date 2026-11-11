import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  loadReceiving: vi.fn(),
  submitReceive: vi.fn(),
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
  loadReceivingLines: (...args: unknown[]) => mocks.loadReceiving(...args),
  submitReceive: (...args: unknown[]) => mocks.submitReceive(...args),
}));

import WorkerReceivePage from './WorkerReceivePage';

const line = {
  purchaseId: 'p1-0000-4000-8000-000000000001',
  purchaseDate: '2026-10-12',
  supplierName: 'Corner Supply',
  purchaseLineId: 'l1-0000-4000-8000-000000000001',
  productId: 'g1-0000-4000-8000-000000000001',
  productName: 'Paraffin',
  unitCode: 'litre',
  unitMaxDecimals: 3,
  orderedThousandths: '10000',
  receivedThousandths: '6000',
  remainingThousandths: '4000',
  fulfilmentState: 'partially_received',
  isInitialized: true,
  isActive: true,
};

function renderPage() {
  return render(
    <MemoryRouter>
      <WorkerReceivePage />
    </MemoryRouter>,
  );
}

async function openDelivery() {
  fireEvent.click(await screen.findByRole('button', { name: /Corner Supply/ }));
}

describe('Worker receiving page', () => {
  beforeEach(() => {
    mocks.loadReceiving.mockReset().mockResolvedValue([line]);
    mocks.submitReceive.mockReset();
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true });
  });
  afterEach(() => cleanup());

  it('shows the delivery identity with ordered, received and remaining quantities', async () => {
    renderPage();
    await openDelivery();
    expect(screen.getByText(/Corner Supply/)).toBeTruthy();
    expect(screen.getByText(/expected 4\.000 litre/)).toBeTruthy();
    expect(screen.getByText('Paraffin · expected 4.000 litre')).toBeTruthy();
  });

  it('never receives everything by default: every line needs an explicit decision before review', async () => {
    renderPage();
    await openDelivery();
    fireEvent.click(screen.getByRole('button', { name: 'Review receipt' }));
    expect(await screen.findByText('Confirm Received or Short for this line.')).toBeTruthy();
    expect(mocks.submitReceive).not.toHaveBeenCalled();
  });

  it('records the remaining quantity only after Received is chosen and the review is confirmed', async () => {
    mocks.submitReceive.mockResolvedValue({
      kind: 'recorded',
      code: 'receipt_recorded',
      operationId: 'o1',
    });
    renderPage();
    await openDelivery();
    fireEvent.click(screen.getByRole('button', { name: 'Received' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review receipt' }));
    expect(
      await screen.findByText(/Nothing is added to stock until the server confirms/),
    ).toBeTruthy();
    expect(mocks.submitReceive).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Record receipt' }));
    await waitFor(() => expect(mocks.submitReceive).toHaveBeenCalledTimes(1));
    expect(mocks.submitReceive.mock.calls[0]![1].lines).toEqual([
      { purchaseLineId: line.purchaseLineId, thousandths: '4000' },
    ]);
    expect(await screen.findByText('Receipt recorded. Expected stock is updating.')).toBeTruthy();
  });

  it('takes a Short quantity in the unit precision and refuses more than remains', async () => {
    mocks.submitReceive.mockResolvedValue({
      kind: 'rejected',
      code: 'quantity_exceeds_remaining',
      operationId: 'o6',
    });
    renderPage();
    await openDelivery();
    fireEvent.click(screen.getByRole('button', { name: 'Short' }));
    const input = screen.getByLabelText('Quantity received');
    expect(input.getAttribute('inputmode')).toBe('decimal');
    fireEvent.change(input, { target: { value: '2.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review receipt' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Record receipt' }));
    await waitFor(() => expect(mocks.submitReceive).toHaveBeenCalled());
    expect(mocks.submitReceive.mock.calls[0]![1].lines[0].thousandths).toBe('2500');

    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Review receipt' }));
    expect(
      await screen.findByText(
        'More than the amount still expected. Extra quantities cannot be recorded here yet; contact the Owner. Nothing was added to stock.',
      ),
    ).toBeTruthy();
  });

  it('explains that zero leaves the line outstanding and cannot be recorded as no delivery', async () => {
    renderPage();
    await openDelivery();
    fireEvent.click(screen.getByRole('button', { name: 'Short' }));
    fireEvent.change(screen.getByLabelText('Quantity received'), { target: { value: '0' } });
    expect(
      await screen.findByText('No quantity recorded. This item remains outstanding.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review receipt' }));
    expect(await screen.findByText(/No received quantities to record/)).toBeTruthy();
    expect(mocks.submitReceive).not.toHaveBeenCalled();
  });

  it('distinguishes a failed delivery read from an empty list and retries it', async () => {
    mocks.loadReceiving.mockRejectedValueOnce(new Error('read failed')).mockResolvedValueOnce([]);
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Deliveries could not be loaded');
    expect(screen.getByRole('button', { name: 'Retry deliveries' })).toBeInTheDocument();
    expect(screen.queryByText('No expected deliveries are waiting.')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry deliveries' }));
    expect(await screen.findByText('No expected deliveries are waiting.')).toBeInTheDocument();
    expect(mocks.loadReceiving).toHaveBeenCalledTimes(2);
  });

  it('shows the authoritative refusal copy for over-receipt and for an uninitialized product', async () => {
    mocks.submitReceive.mockResolvedValueOnce({
      kind: 'rejected',
      code: 'quantity_exceeds_remaining',
      operationId: 'o2',
    });
    renderPage();
    await openDelivery();
    fireEvent.click(screen.getByRole('button', { name: 'Received' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review receipt' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Record receipt' }));
    expect(
      await screen.findByText('That is more than still expected. Nothing was added to stock.'),
    ).toBeTruthy();

    mocks.submitReceive.mockResolvedValueOnce({
      kind: 'rejected',
      code: 'inventory_not_initialized',
      operationId: 'o3',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record receipt' }));
    expect(await screen.findByText(/no opening stock yet/)).toBeTruthy();
    expect(document.body.textContent ?? '').not.toContain('inventory_not_initialized');
  });

  it('freezes an uncertain receipt and prevents duplicate submission', async () => {
    mocks.submitReceive.mockResolvedValue({ kind: 'unresolved', operationId: 'o4' });
    renderPage();
    await openDelivery();
    fireEvent.click(screen.getByRole('button', { name: 'Received' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review receipt' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Record receipt' }));
    expect(await screen.findByText(/Checking whether this was recorded/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Submission pending' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Change' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Back to deliveries' })).toBeDisabled();
    expect(screen.getByText(/unfinished inventory entry in Stock → Reconciliation/)).toBeTruthy();
    expect(mocks.submitReceive).toHaveBeenCalledTimes(1);
  });

  it('is online-only: offline shows the reason and cannot record', async () => {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    renderPage();
    await openDelivery();
    expect(screen.getByRole('alert').textContent).toContain('Receiving needs a connection');
    fireEvent.click(screen.getByRole('button', { name: 'Received' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review receipt' }));
    expect(
      (await screen.findByRole('button', { name: 'Record receipt' })).hasAttribute('disabled'),
    ).toBe(true);
  });

  it('after an accepted receipt whose refresh fails, shows the recorded fact and no invented balance', async () => {
    mocks.submitReceive.mockResolvedValue({
      kind: 'recorded',
      code: 'receipt_recorded',
      operationId: 'o5',
    });
    renderPage();
    await openDelivery();
    fireEvent.click(screen.getByRole('button', { name: 'Received' }));
    fireEvent.click(screen.getByRole('button', { name: 'Review receipt' }));
    mocks.loadReceiving.mockImplementation(() =>
      Promise.resolve().then(() => Promise.reject(new Error('refresh failed'))),
    );
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Record receipt' }));
    });
    expect(await screen.findByText('Receipt recorded. Expected stock is updating.')).toBeTruthy();
    expect(
      await screen.findByText('Deliveries could not be loaded. The list is not confirmed.'),
    ).toBeTruthy();
    expect(document.body.textContent ?? '').not.toMatch(/Expected stock: \d/);
  });
});
