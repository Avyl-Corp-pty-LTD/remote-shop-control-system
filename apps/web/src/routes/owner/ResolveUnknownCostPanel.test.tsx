import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UnknownCostStockRead } from '../../features/inventory/inventory-client';
import { ResolveUnknownCostPanel } from './ResolveUnknownCostPanel';

afterEach(cleanup);

const data: UnknownCostStockRead = {
  definitionVersion: 1,
  costingActive: true,
  productsTruncated: false,
  products: [
    {
      productId: '10000000-0000-4000-8000-000000000001',
      name: 'Tea',
      unitCode: 'pack',
      unitMaxDecimals: 0,
      onHandThousandths: '3000',
      costedThousandths: '1000',
      uncostedThousandths: '2000',
      valueSubminor: '500000000',
      entryCount: '4',
    },
  ],
  recentResolutions: [],
};

describe('ResolveUnknownCostPanel', () => {
  it('defaults to all unknown stock and submits the approved position, total and evidence', async () => {
    const submit = vi
      .fn()
      .mockResolvedValue({ kind: 'recorded', code: 'cost_resolved', operationId: 'op' });
    const onResolved = vi.fn();
    render(
      <ResolveUnknownCostPanel
        data={data}
        state="loaded"
        online
        submit={submit}
        onRetry={vi.fn()}
        onResolved={onResolved}
        db={{} as never}
        shopId="shop"
        actorId="owner"
      />,
    );

    expect(screen.getByLabelText('Quantity to resolve')).toHaveValue('2');
    fireEvent.change(screen.getByLabelText('Total paid (R)'), { target: { value: '300' } });
    fireEvent.change(screen.getByLabelText('Reason or source'), {
      target: { value: 'Invoice 42' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Resolve unknown stock cost' }));

    await waitFor(() => expect(submit).toHaveBeenCalledOnce());
    expect(submit.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        productId: data.products[0]?.productId,
        expectedPosition: {
          entryCount: '4',
          costedThousandths: '1000',
          uncostedThousandths: '2000',
          valueSubminor: '500000000',
        },
        resolveQuantityThousandths: '2000',
        totalCostCents: '30000',
        basis: 'known',
        evidence: 'Invoice 42',
      }),
    );
    expect(onResolved).toHaveBeenCalledOnce();
    expect(
      await screen.findByText('Cost resolved. Past sales and profit were not changed.'),
    ).toBeInTheDocument();
  });

  it('blocks offline recording and explains that unknown quantity is not a zero cost', () => {
    const submit = vi.fn();
    render(
      <ResolveUnknownCostPanel
        data={data}
        state="loaded"
        online={false}
        submit={submit}
        onRetry={vi.fn()}
        onResolved={vi.fn()}
        db={{} as never}
        shopId="shop"
        actorId="owner"
      />,
    );
    expect(
      screen.getByText('Connect to resolve a stock cost. Nothing can be recorded offline.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resolve unknown stock cost' })).toBeDisabled();
    expect(submit).not.toHaveBeenCalled();
  });

  it('does not create another attempt when the server result is unresolved', async () => {
    const submit = vi.fn().mockResolvedValue({ kind: 'unresolved', operationId: 'op' });
    render(
      <ResolveUnknownCostPanel
        data={data}
        state="loaded"
        online
        submit={submit}
        onRetry={vi.fn()}
        onResolved={vi.fn()}
        db={{} as never}
        shopId="shop"
        actorId="owner"
      />,
    );
    fireEvent.change(screen.getByLabelText('Total paid (R)'), { target: { value: '300' } });
    fireEvent.change(screen.getByLabelText('Reason or source'), {
      target: { value: 'Invoice 42' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Resolve unknown stock cost' }));
    await screen.findByText('The result is still being checked. Do not submit this cost again.');
    expect(screen.getByRole('button', { name: 'Resolve unknown stock cost' })).toBeDisabled();
  });
});
