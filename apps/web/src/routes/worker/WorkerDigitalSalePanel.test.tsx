import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CatalogueProductProjection } from '../../data/local/database';
import { WorkerDigitalSalePanel } from './WorkerDigitalSalePanel';

const mocks = vi.hoisted(() => ({
  startupState: 'ONLINE_READY',
  readDigitalSalePolicy: vi.fn(),
  digitalAttemptDetails: vi.fn(() => ({
    productId: 'a0000000-0000-4000-8000-000000000001',
    amountCents: '2550',
  })),
  confirmRecordedDigitalSale: vi.fn().mockResolvedValue(null),
  prepareDigitalSaleAttempt: vi.fn(),
  submitDigitalSale: vi.fn(),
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
      verifiedAt: '2026-10-11T08:00:00.000Z',
      authGeneration: 1,
    },
    startupState: mocks.startupState,
    capabilities: { canCreateOfflineOperation: true },
  }),
}));

vi.mock('../../features/sales/digital-sale-client', () => ({
  readDigitalSalePolicy: (...args: unknown[]) => mocks.readDigitalSalePolicy(...args),
  digitalAttemptDetails: () => mocks.digitalAttemptDetails(),
  confirmRecordedDigitalSale: (...args: unknown[]) => mocks.confirmRecordedDigitalSale(...args),
  parseDigitalAmount: (value: string) => {
    if (!/^\d+(\.\d{1,2})?$/u.test(value.trim())) return null;
    const [whole = '0', fraction = ''] = value.trim().split('.');
    const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0') || '0');
    return cents > 0n ? cents : null;
  },
  digitalCeilingLabel: () => 'R100.00',
  prepareDigitalSaleAttempt: (...args: unknown[]) => mocks.prepareDigitalSaleAttempt(...args),
  submitDigitalSale: (...args: unknown[]) => mocks.submitDigitalSale(...args),
}));

const products = [
  {
    id: 'a0000000-0000-4000-8000-000000000001',
    shopId: '10000000-0000-4000-8000-000000000001',
    name: 'Airtime',
    kind: 'digital_service',
    unitCode: 'each',
    unitMaxDecimals: 0,
    pricingMode: 'entered_at_sale',
    isActive: true,
    priceId: null,
    priceCents: null,
    priceEffectiveFrom: null,
    updatedAt: '2026-10-11T08:00:00.000Z',
    fetchedAt: '2026-10-11T08:00:00.000Z',
  },
  {
    id: 'a0000000-0000-4000-8000-000000000002',
    shopId: '10000000-0000-4000-8000-000000000001',
    name: 'Electricity',
    kind: 'digital_service',
    unitCode: 'each',
    unitMaxDecimals: 0,
    pricingMode: 'entered_at_sale',
    isActive: true,
    priceId: null,
    priceCents: null,
    priceEffectiveFrom: null,
    updatedAt: '2026-10-11T08:00:00.000Z',
    fetchedAt: '2026-10-11T08:00:00.000Z',
  },
] as CatalogueProductProjection[];

const attempt = {
  operationId: 'b0000000-0000-4000-8000-000000000001',
  envelope: {
    shopId: '10000000-0000-4000-8000-000000000001',
    actorId: '20000000-0000-4000-8000-000000000001',
    payload: {
      lines: [{ productId: products[0]!.id, unitPriceCents: '2550' }],
      payments: [{ method: 'cash', amountCents: '2550' }],
    },
  } as never,
};

function mount() {
  return render(
    <MemoryRouter>
      <WorkerDigitalSalePanel
        products={products}
        session={{ id: '30000000-0000-4000-8000-000000000001', state: 'active' }}
        sessionStale={false}
      />
    </MemoryRouter>,
  );
}

describe('Worker digital sale panel', () => {
  beforeEach(() => {
    sessionStorage.clear();
    mocks.startupState = 'ONLINE_READY';
    mocks.readDigitalSalePolicy.mockResolvedValue({
      enabled: true,
      ceilingCents: 10_000n,
      version: 2,
    });
    mocks.prepareDigitalSaleAttempt.mockResolvedValue(attempt);
    mocks.submitDigitalSale.mockResolvedValue({
      kind: 'accepted',
      operationId: attempt.operationId,
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('shows configured Airtime and Electricity catalogue products and the Owner ceiling', async () => {
    const { container } = mount();
    expect(await screen.findByRole('option', { name: 'Airtime' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Electricity' })).toBeInTheDocument();
    await waitFor(() =>
      expect(container.querySelector('.worker-digital-sale-ceiling')).toHaveTextContent(
        'Maximum per sale: R100.00',
      ),
    );
  });

  it('reviews the entered amount and records an online cash sale', async () => {
    const user = userEvent.setup();
    mount();
    await user.selectOptions(await screen.findByLabelText('Digital service'), products[0]!.id);
    await user.type(screen.getByLabelText('Transaction value (R)'), '25.50');
    expect(screen.getByRole('region', { name: 'Review digital sale' })).toHaveTextContent(
      'Airtime',
    );
    expect(screen.getByRole('region', { name: 'Review digital sale' })).toHaveTextContent('R25.50');
    await user.click(screen.getByRole('button', { name: /Record cash sale/u }));
    await waitFor(() => expect(mocks.submitDigitalSale).toHaveBeenCalledWith(attempt));
    expect(await screen.findByRole('heading', { name: 'Sale recorded' })).toBeInTheDocument();
    expect(
      screen.getByText(/does not confirm airtime or electricity fulfilment/u),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'New sale' }));
    expect(screen.getByLabelText('Transaction value (R)')).toHaveValue('');
  });

  it('has no nested mode selector and requires external terminal approval for card', async () => {
    const user = userEvent.setup();
    mount();
    expect(screen.queryByRole('button', { name: 'Physical products' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Digital services' })).not.toBeInTheDocument();
    await user.selectOptions(await screen.findByLabelText('Digital service'), products[0]!.id);
    await user.type(screen.getByLabelText('Transaction value (R)'), '25.50');
    await user.click(screen.getByRole('radio', { name: 'Card' }));
    expect(screen.getByRole('button', { name: /Record card sale/u })).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /external card terminal approved/u }));
    expect(screen.getByRole('region', { name: 'Review digital sale' })).toContainElement(
      screen.getByText('Confirmed'),
    );
    await user.click(screen.getByRole('button', { name: /Record card sale/u }));
    await waitFor(() =>
      expect(mocks.prepareDigitalSaleAttempt).toHaveBeenCalledWith(
        expect.objectContaining({ paymentMethod: 'card', cardTerminalApproved: true }),
      ),
    );
    expect(await screen.findByRole('heading', { name: 'Sale recorded' })).toBeInTheDocument();
    expect(screen.getByText('Card')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New sale' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'New sale' }));
    expect(screen.getByLabelText('Digital service')).toHaveValue('');
    expect(screen.getByLabelText('Transaction value (R)')).toHaveValue('');
    expect(screen.getByRole('radio', { name: 'Cash' })).toBeChecked();
    expect(screen.queryByLabelText(/external card terminal approved/u)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Digital service')).toHaveFocus();
  });

  it('disables submission offline and gives the required online-only message', async () => {
    mocks.startupState = 'OFFLINE_READY';
    mount();
    expect(
      await screen.findByText('Digital sales require an internet connection.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Record cash sale/u })).toBeDisabled();
    expect(mocks.submitDigitalSale).not.toHaveBeenCalled();
  });

  it('retains and retries the same operation identity after an uncertain result', async () => {
    const user = userEvent.setup();
    mocks.submitDigitalSale
      .mockResolvedValueOnce({
        kind: 'uncertain',
        operationId: attempt.operationId,
        message: 'Could not confirm.',
      })
      .mockResolvedValueOnce({ kind: 'accepted', operationId: attempt.operationId });
    mount();
    await user.selectOptions(await screen.findByLabelText('Digital service'), products[1]!.id);
    await user.type(screen.getByLabelText('Transaction value (R)'), '10');
    await user.click(screen.getByRole('button', { name: /Record cash sale/u }));
    await user.click(await screen.findByRole('button', { name: 'Check same sale status' }));
    await waitFor(() => expect(mocks.submitDigitalSale).toHaveBeenCalledTimes(2));
    expect(mocks.submitDigitalSale.mock.calls[1]?.[0]).toBe(attempt);
    expect(await screen.findByRole('heading', { name: 'Sale recorded' })).toBeInTheDocument();
  });

  it('keeps an approved card sale locked to same-sale recovery while outcome is uncertain', async () => {
    const user = userEvent.setup();
    mocks.submitDigitalSale.mockResolvedValueOnce({
      kind: 'uncertain',
      operationId: attempt.operationId,
      message: 'LUNA could not confirm this sale.',
    });
    mount();
    await user.selectOptions(await screen.findByLabelText('Digital service'), products[0]!.id);
    await user.type(screen.getByLabelText('Transaction value (R)'), '25.50');
    await user.click(screen.getByRole('radio', { name: 'Card' }));
    await user.click(screen.getByRole('checkbox', { name: /external card terminal approved/u }));
    await user.click(screen.getByRole('button', { name: /Record card sale/u }));
    expect(await screen.findByRole('heading', { name: 'Sale outcome uncertain' })).toBeVisible();
    expect(
      screen.getByText(/Do not charge the card again or enter a new sale/u),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check same sale status' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'New sale' })).not.toBeInTheDocument();
  });

  it('confirms a canonical sale record before resubmitting an uncertain operation', async () => {
    const user = userEvent.setup();
    mocks.submitDigitalSale.mockResolvedValue({
      kind: 'uncertain',
      operationId: attempt.operationId,
      message: 'Could not confirm.',
    });
    mocks.confirmRecordedDigitalSale.mockResolvedValueOnce({
      kind: 'accepted',
      operationId: attempt.operationId,
      saleId: 'c0000000-0000-4000-8000-000000000001',
    });
    mount();
    await user.selectOptions(await screen.findByLabelText('Digital service'), products[0]!.id);
    await user.type(screen.getByLabelText('Transaction value (R)'), '25.50');
    await user.click(screen.getByRole('button', { name: /Record cash sale/u }));
    await user.click(await screen.findByRole('button', { name: 'Check same sale status' }));
    expect(mocks.submitDigitalSale).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole('heading', { name: 'Sale recorded' })).toBeInTheDocument();
  });
});
