import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StockProductRow } from '../../features/inventory/inventory-client';
import {
  ReceiveStockPanel,
  type StockReceiveOutcome,
  type StockReceiveSubmission,
} from './ReceiveStockPanel';

afterEach(cleanup);

const row = (over: Partial<StockProductRow>): StockProductRow => ({
  productId: 'p1',
  name: 'Soap',
  unitCode: 'each',
  unitMaxDecimals: 0,
  isActive: true,
  isSellable: true,
  isInitialized: true,
  expectedQuantityThousandths: '0',
  lowStockThresholdThousandths: null,
  thresholdVersion: null,
  inTransitThousandths: '0',
  lastReceiptAt: null,
  ...over,
});
const products = [
  row({}),
  row({ productId: 'p2', name: 'Rice', unitCode: 'litre', unitMaxDecimals: 3 }),
  row({ productId: 'p3', name: 'Not set up', isInitialized: false }),
  row({ productId: 'p4', name: 'Retired', isActive: false }),
];

function setup(
  options: {
    role?: 'owner' | 'worker';
    online?: boolean;
    submit?: (input: StockReceiveSubmission) => Promise<StockReceiveOutcome>;
  } = {},
) {
  const submit = vi.fn(options.submit ?? (async () => ({ kind: 'recorded' as const })));
  const onReceived = vi.fn();
  render(
    <ReceiveStockPanel
      onReceived={onReceived}
      onRetryProducts={() => undefined}
      online={options.online ?? true}
      products={products}
      productsState="loaded"
      role={options.role ?? 'owner'}
      submit={submit}
    />,
  );
  return { submit, onReceived };
}
const pick = (name: string, index = 0) => {
  fireEvent.change(screen.getAllByLabelText(/^Product/u)[index]!, {
    target: { value: products.find((p) => p.name === name)!.productId },
  });
};
const qty = (value: string, index = 0) =>
  fireEvent.change(screen.getAllByLabelText(/^Quantity received/u)[index]!, { target: { value } });
const cost = (value: string, index = 0) =>
  fireEvent.change(screen.getAllByLabelText('Cost of this stock')[index]!, { target: { value } });
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Receive stock' }));

describe('Receive stock (Owner)', () => {
  it('lists only active products that have a stock record', () => {
    setup();
    const options = within(screen.getAllByLabelText(/^Product/u)[0]!)
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).toEqual(['Choose a product…', 'Rice', 'Soap']);
  });

  it('records a known total with its source, with no supplier, order or payment', async () => {
    const { submit: send, onReceived } = setup();
    pick('Soap');
    qty('30');
    cost('known');
    fireEvent.change(screen.getByLabelText(/Total paid for all 30/), {
      target: { value: '120.00' },
    });
    fireEvent.change(screen.getByLabelText('Where does this cost come from?'), {
      target: { value: 'Invoice 77' },
    });
    submit();
    expect(await screen.findByText(/Stock received: 30 Soap \(total paid R120\.00\)/)).toBeTruthy();
    const sent = send.mock.calls[0]![0];
    expect(sent.role).toBe('owner');
    expect(sent.lines).toEqual([
      expect.objectContaining({
        productId: 'p1',
        quantityText: '30',
        cost: { basis: 'known', totalCostCents: '12000', evidence: 'Invoice 77' },
      }),
    ]);
    expect(JSON.stringify(sent)).not.toMatch(/supplier|payment|purchaseId/iu);
    expect(onReceived).toHaveBeenCalled();
  });

  it('supports free stock, an explicit unknown, and several products with different costs', async () => {
    const { submit: send } = setup();
    pick('Soap');
    qty('8');
    cost('free');
    fireEvent.change(screen.getByLabelText('Why was it free?'), {
      target: { value: 'Free sample' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add another product' }));
    pick('Rice', 1);
    qty('2.5', 1);
    cost('unknown', 1);
    submit();
    await screen.findByText(
      /Stock received: 8 Soap \(free \(R0\.00\)\); 2\.5 Rice \(cost unknown\)/,
    );
    expect(send.mock.calls[0]![0].lines.map((l) => l.cost)).toEqual([
      { basis: 'known_zero', evidence: 'Free sample' },
      { basis: 'unknown' },
    ]);
  });

  it('never defaults the cost and never reads a blank amount as zero', async () => {
    const { submit: send } = setup();
    pick('Soap');
    qty('5');
    submit();
    expect(await screen.findByText(/Say what Soap cost/)).toBeTruthy();
    cost('known');
    fireEvent.change(screen.getByLabelText('Where does this cost come from?'), {
      target: { value: 'x' },
    });
    submit();
    expect(await screen.findByText(/Enter the total you paid/)).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });

  it('validates quantity precision and duplicate products', async () => {
    const { submit: send } = setup();
    pick('Soap');
    qty('1.5');
    cost('unknown');
    fireEvent.click(screen.getByRole('button', { name: 'Add another product' }));
    pick('Soap', 1);
    qty('2', 1);
    cost('unknown', 1);
    submit();
    expect(await screen.findByText('Enter a whole number above zero.')).toBeTruthy();
    expect(screen.getByText('Each product can be added once.')).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });

  it('reuses the identical request when it never reached the server, and a fresh one after a refusal', async () => {
    let n = 0;
    const { submit: send } = setup({
      submit: async () =>
        ++n === 1
          ? { kind: 'not_sent', message: 'Connect to the internet, then try again.' }
          : n === 2
            ? { kind: 'refused', code: 'session_not_active' }
            : { kind: 'recorded' },
    });
    pick('Soap');
    qty('5');
    cost('unknown');
    submit();
    await screen.findByText(/Nothing was recorded/);
    submit();
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    await screen.findByText(/shop is closing/);
    submit();
    await screen.findByText(/Stock received/);
    const [a, b, c] = send.mock.calls.map(([input]) => input);
    expect(b).toEqual(a);
    expect(c!.attemptId).not.toBe(b!.attemptId);
    expect(c!.receiptId).not.toBe(b!.receiptId);
  });

  it('never offers a fresh receipt while one is unresolved: it re-checks the identical request', async () => {
    let n = 0;
    const { submit: send, onReceived } = setup({
      submit: async () => (++n <= 2 ? { kind: 'unresolved' } : { kind: 'recorded' }),
    });
    pick('Soap');
    qty('10');
    cost('unknown');
    submit();
    expect(await screen.findByText(/may have been recorded\. Do not enter it again/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /new receipt/iu })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Receive stock' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check this receipt' }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    fireEvent.click(await screen.findByRole('button', { name: 'Check this receipt' }));
    expect(await screen.findByText(/Stock received: 10 Soap/)).toBeTruthy();
    const sent = send.mock.calls.map(([input]) => input);
    expect(new Set(sent.map((input) => input.attemptId)).size).toBe(1);
    expect(new Set(sent.map((input) => input.receiptId)).size).toBe(1);
    expect(sent[2]!.lines[0]!.lineId).toBe(sent[0]!.lines[0]!.lineId);
    expect(onReceived).toHaveBeenCalledTimes(1);
  });

  it('does not submit while offline', () => {
    const { submit: send } = setup({ online: false });
    expect(screen.getByRole('button', { name: 'Receive stock' })).toBeDisabled();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('Receive stock (Worker)', () => {
  it('records quantities only, shows no cost question, and sends every line as unknown', async () => {
    const { submit: send } = setup({ role: 'worker' });
    expect(screen.queryByLabelText('Cost of this stock')).toBeNull();
    expect(screen.getByText(/The Owner will add what it cost/)).toBeTruthy();
    pick('Soap');
    qty('6');
    submit();
    expect(await screen.findByText(/cost to be added by the Owner/)).toBeTruthy();
    const sent = send.mock.calls[0]![0];
    expect(sent.role).toBe('worker');
    expect(sent.lines[0]!.cost).toBeUndefined();
    expect(JSON.stringify(sent)).not.toMatch(/known/u);
  });

  it('explains the server refusal of a Worker cost', async () => {
    setup({
      role: 'worker',
      submit: async () => ({ kind: 'refused', code: 'worker_cost_not_permitted' }),
    });
    pick('Soap');
    qty('6');
    submit();
    expect(await screen.findByText(/A Worker records the quantity received/)).toBeTruthy();
  });
});
