import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ createRecordContext: vi.fn(), submitEmergency: vi.fn() }));

vi.mock('../../features/inventory/inventory-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/inventory/inventory-client')>()),
  createRecordContext: (...args: unknown[]) => mocks.createRecordContext(...args),
  submitEmergency: (...args: unknown[]) => mocks.submitEmergency(...args),
}));

import { OwnerEmergencyPurchasePanel } from './OwnerEmergencyPurchasePanel';

const props = {
  shopId: '10000000-0000-4000-8000-000000000001',
  actorId: '20000000-0000-4000-8000-000000000001',
  deviceId: '30000000-0000-4000-8000-000000000001',
  membershipId: '40000000-0000-4000-8000-000000000001',
  shopSessionId: '50000000-0000-4000-8000-000000000001',
  sessionActive: true,
  canSync: true,
  client: {} as never,
  db: {} as never,
  onValuationChange: vi.fn().mockResolvedValue(undefined),
  products: [
    {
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
    },
  ],
};

describe('Owner emergency purchase', () => {
  beforeEach(() => {
    props.onValuationChange.mockReset().mockResolvedValue(undefined);
    mocks.createRecordContext.mockReset().mockReturnValue({});
    mocks.submitEmergency.mockReset().mockResolvedValue({
      kind: 'recorded',
      code: 'emergency_purchase_recorded',
      operationId: 'operation-1',
    });
  });
  afterEach(() => cleanup());

  async function prepareSingleLine() {
    fireEvent.change(screen.getByLabelText('Supplier name'), { target: { value: 'Corner Shop' } });
    fireEvent.click(screen.getByRole('button', { name: 'Urgent restock' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add Paraffin' }));
    fireEvent.change(screen.getByLabelText('Quantity'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Amount paid (cents)'), { target: { value: '500' } });
  }

  it('requires explicit confirmation before using a single-line paid amount as line cost', async () => {
    render(<OwnerEmergencyPurchasePanel {...props} />);
    await prepareSingleLine();
    fireEvent.click(
      screen.getByLabelText("Propose the amount paid as this line's total acquisition cost"),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Review emergency purchase' }));
    const record = await screen.findByRole('button', { name: 'Record emergency purchase' });
    expect(record.hasAttribute('disabled')).toBe(true);
    fireEvent.click(
      screen.getByLabelText(
        'I confirm the amount paid is also the total acquisition cost for this line.',
      ),
    );
    fireEvent.click(record);
    await waitFor(() => expect(mocks.submitEmergency).toHaveBeenCalledTimes(1));
    expect(mocks.submitEmergency.mock.calls[0]![1].review.lines[0].lineCostCents).toBe('500');
  });

  it('records an unknown cost without inferring the amount paid', async () => {
    render(<OwnerEmergencyPurchasePanel {...props} />);
    await prepareSingleLine();
    fireEvent.click(screen.getByRole('button', { name: 'Review emergency purchase' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Record emergency purchase' }));
    await waitFor(() => expect(mocks.submitEmergency).toHaveBeenCalledTimes(1));
    expect(mocks.submitEmergency.mock.calls[0]![1].review.lines[0].lineCostCents).toBeNull();
    expect(props.onValuationChange).toHaveBeenCalledOnce();
  });

  it('requires explicit per-line cost entry for multi-line emergencies', async () => {
    render(
      <OwnerEmergencyPurchasePanel
        {...props}
        products={[
          ...props.products,
          {
            ...props.products[0]!,
            productId: '60000000-0000-4000-8000-000000000002',
            name: 'Wick',
          },
        ]}
      />,
    );
    await prepareSingleLine();
    fireEvent.click(screen.getByRole('button', { name: 'Add Wick' }));
    expect(
      screen.getAllByLabelText('Recorded line cost (cents, leave empty if unknown)'),
    ).toHaveLength(2);
    expect(screen.queryByLabelText(/Propose the amount paid/u)).toBeNull();
  });
});
