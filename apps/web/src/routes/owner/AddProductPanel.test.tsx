import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AddProductPanel,
  type StartingStockInput,
  type StartingStockOutcome,
} from './AddProductPanel';

afterEach(cleanup);

type Create = Parameters<typeof AddProductPanel>[0]['createProduct'];
function setup(
  options: {
    create?: Create;
    record?: (input: StartingStockInput) => Promise<StartingStockOutcome>;
    online?: boolean;
  } = {},
) {
  const createProduct = vi.fn(options.create ?? (async () => ({ ok: true as const })));
  const recordStock = vi.fn(options.record ?? (async () => ({ kind: 'recorded' as const })));
  const onChanged = vi.fn();
  render(
    <AddProductPanel
      createProduct={createProduct}
      onChanged={onChanged}
      online={options.online ?? true}
      recordStock={recordStock}
    />,
  );
  return { createProduct, recordStock, onChanged };
}

function fill(name = 'Bread', price = '25.00', quantity = '20') {
  fireEvent.change(screen.getByLabelText('Product name'), { target: { value: name } });
  fireEvent.change(screen.getByLabelText('Selling price (R)'), { target: { value: price } });
  fireEvent.change(screen.getByLabelText('Starting stock'), { target: { value: quantity } });
}
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Add product' }));
const choose = (value: string) =>
  fireEvent.change(screen.getByLabelText('Cost of this stock'), { target: { value } });

describe('Add product', () => {
  it('adds a product with a known total cost and its evidence in two safe steps', async () => {
    const { createProduct, recordStock, onChanged } = setup();
    fill();
    choose('known');
    fireEvent.change(screen.getByLabelText(/Total paid for all 20/), {
      target: { value: '100.00' },
    });
    fireEvent.change(screen.getByLabelText('Where does this cost come from?'), {
      target: { value: ' Supplier invoice 1042 ' },
    });
    submit();
    expect(
      await screen.findByText(/Bread was added with 20 each in stock\. Total paid R100\.00\./),
    ).toBeTruthy();
    expect(createProduct).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Bread', unitCode: 'each', priceCents: '2500' }),
    );
    expect(recordStock).toHaveBeenCalledWith(
      expect.objectContaining({
        quantityText: '20',
        cost: { basis: 'known', totalCostCents: '10000', evidence: 'Supplier invoice 1042' },
      }),
    );
    expect(createProduct.mock.calls[0]![0].productId).toBe(recordStock.mock.calls[0]![0].productId);
    expect(onChanged).toHaveBeenCalled();
  });

  it('asks the same cost question and never defaults it', async () => {
    const { createProduct } = setup();
    fill();
    submit();
    expect(await screen.findByText(/Say what Bread cost/)).toBeTruthy();
    expect(createProduct).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Cost of this stock')).toHaveValue('');
  });

  it('supports free stock with a reason and an explicit unknown', async () => {
    const first = setup();
    fill();
    choose('free');
    fireEvent.change(screen.getByLabelText('Why was it free?'), {
      target: { value: 'Free sample' },
    });
    submit();
    await screen.findByText(/was added with 20 each in stock\. Recorded as free \(R0\.00\)\./);
    expect(first.recordStock.mock.calls[0]![0].cost).toEqual({
      basis: 'known_zero',
      evidence: 'Free sample',
    });
    cleanup();
    const second = setup();
    fill('Soap', '12.50', '50');
    choose('unknown');
    submit();
    await screen.findByText(/Cost unknown\./);
    expect(second.recordStock.mock.calls[0]![0].cost).toEqual({ basis: 'unknown' });
  });

  it('adds a product with zero starting stock and no cost question', async () => {
    const { recordStock } = setup();
    fill('Candles', '5.00', '0');
    expect(screen.queryByLabelText('Cost of this stock')).toBeNull();
    submit();
    expect(await screen.findByText(/added with no starting stock/)).toBeTruthy();
    expect(recordStock.mock.calls[0]![0].cost).toBeUndefined();
  });

  it('saves nothing when the product cannot be created', async () => {
    const { recordStock } = setup({
      create: async () => ({ ok: false, message: 'A product with that name already exists.' }),
    });
    fill();
    choose('unknown');
    submit();
    expect(await screen.findByText(/already exists\. Nothing was saved\./)).toBeTruthy();
    expect(recordStock).not.toHaveBeenCalled();
    expect(screen.queryByText(/was added/)).toBeNull();
  });

  it('never claims success when only the product was created, and retries only the stock', async () => {
    let attempts = 0;
    const { createProduct, recordStock } = setup({
      record: async () =>
        ++attempts === 1
          ? { kind: 'refused', message: 'LUNA did not accept it (session_not_active).' }
          : { kind: 'recorded' },
    });
    fill();
    choose('unknown');
    submit();
    expect(
      await screen.findByText(/Bread was added, but its starting stock was NOT recorded/),
    ).toBeTruthy();
    expect(screen.queryByText(/in stock\./)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try recording the stock again' }));
    expect(await screen.findByText(/Bread was added with 20 each in stock/)).toBeTruthy();
    // One product, never two.
    expect(createProduct).toHaveBeenCalledTimes(1);
    const [firstTry, secondTry] = recordStock.mock.calls.map(([input]) => input);
    expect(secondTry!.productId).toBe(firstTry!.productId);
    // The refused request wrote nothing, so the retry is a fresh request.
    expect(secondTry!.attemptId).not.toBe(firstTry!.attemptId);
    expect(secondTry!.openingId).not.toBe(firstTry!.openingId);
  });

  it('reuses the identical request when the first never reached the server', async () => {
    let attempts = 0;
    const { recordStock } = setup({
      record: async () =>
        ++attempts === 1
          ? { kind: 'not_sent', message: 'Connect to the internet, then try again.' }
          : { kind: 'recorded' },
    });
    fill();
    choose('unknown');
    submit();
    await screen.findByText(/was NOT recorded/);
    fireEvent.click(screen.getByRole('button', { name: 'Try recording the stock again' }));
    await screen.findByText(/in stock/);
    const [a, b] = recordStock.mock.calls.map(([input]) => input);
    expect(b).toEqual(a);
  });

  it('offers no resend when the stock may already have been recorded', async () => {
    const { recordStock } = setup({ record: async () => ({ kind: 'unresolved' }) });
    fill();
    choose('unknown');
    submit();
    expect(await screen.findByText(/may have been recorded: do not enter it again/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try recording the stock again' })).toBeNull();
    expect(recordStock).toHaveBeenCalledTimes(1);
  });

  it('refuses invalid input and an offline submit without saving anything', async () => {
    const { createProduct } = setup({ online: false });
    fill('', 'abc', 'x');
    expect(screen.getByRole('button', { name: 'Add product' })).toBeDisabled();
    cleanup();
    const online = setup();
    fill('', 'abc', '1.5');
    submit();
    expect(
      await screen.findByText(/Check the highlighted fields\. Nothing was saved\./),
    ).toBeTruthy();
    expect(online.createProduct).not.toHaveBeenCalled();
    expect(createProduct).not.toHaveBeenCalled();
  });

  it('lets the Owner add another product after a success, with a fresh identity', async () => {
    const { recordStock } = setup();
    fill();
    choose('unknown');
    submit();
    await screen.findByText(/was added/);
    fireEvent.click(screen.getByRole('button', { name: 'Add another product' }));
    fill('Soap', '10.00', '5');
    choose('unknown');
    submit();
    await waitFor(() => expect(recordStock).toHaveBeenCalledTimes(2));
    expect(recordStock.mock.calls[1]![0].productId).not.toBe(
      recordStock.mock.calls[0]![0].productId,
    );
  });
});
