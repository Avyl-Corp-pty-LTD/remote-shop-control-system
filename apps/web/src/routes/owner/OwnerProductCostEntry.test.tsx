import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StockProductRow } from '../../features/inventory/inventory-client';
import { OwnerProductCostEntry, type ProductCostWriter } from './OwnerProductCostEntry';
import type { CostingRevision, CostingSetupState, CostingStatus } from './ownerCostingSetupState';
import { randsToCents } from './product-cost-amount';

const mocks = vi.hoisted(() => ({ submitDeclaration: vi.fn() }));
vi.mock('../../features/inventory/inventory-client', () => ({
  createRecordContext: () => ({}),
  submitOpeningCostDeclaration: mocks.submitDeclaration,
}));

const PRODUCT = '10000000-0000-4000-8000-000000000001';
const REVISION = '30000000-0000-4000-8000-000000000001';
const row = (qty = '5000'): StockProductRow =>
  ({
    productId: PRODUCT,
    name: 'Tea',
    unitCode: 'unit',
    unitMaxDecimals: 0,
    expectedQuantityThousandths: qty,
  }) as unknown as StockProductRow;
const revision = (over: Partial<CostingRevision> = {}): CostingRevision => ({
  productId: PRODUCT,
  revisionId: REVISION,
  revisionNumber: 1,
  previousRevisionId: null,
  declaredQuantityThousandths: '5000',
  basis: 'known',
  valueMinor: '1250',
  evidence: 'Supplier invoice 1',
  stale: false,
  actorId: '20000000-0000-4000-8000-000000000001',
  recordedAt: '2026-11-10T08:00:00Z',
  ...over,
});
const statusOf = (state: CostingStatus['state']) => ({ state }) as CostingStatus;
const reload = vi.fn<() => Promise<void>>(async () => undefined);

function renderEntry(opts: {
  state?: CostingStatus['state'] | null;
  loadState?: CostingSetupState['loadState'];
  rows?: StockProductRow[];
  revisions?: CostingRevision[];
  canSync?: boolean;
  sessionActive?: boolean;
  declarationsState?: CostingSetupState['declarationsState'];
  /** A failed status read clears the status, as the real hook does. */
  clearStatusOnFailedReload?: boolean;
}) {
  function Harness() {
    const [unresolved, setUnresolved] = useState(false);
    const [cleared, setCleared] = useState(false);
    const setup = {
      status: cleared || opts.state === null ? null : statusOf(opts.state ?? 'PREPARING'),
      loadState: opts.loadState ?? 'loaded',
      revisions: opts.revisions ?? [],
      declarationsState: opts.declarationsState ?? 'loaded',
      reload: async () => {
        try {
          await reload();
        } catch (error) {
          if (opts.clearStatusOnFailedReload) setCleared(true);
          throw error;
        }
      },
    } as unknown as CostingSetupState;
    const writer: ProductCostWriter = {
      shopId: 's',
      actorId: 'a',
      deviceId: 'd',
      membershipId: 'm',
      shopSessionId: 'sess',
      sessionActive: opts.sessionActive ?? true,
      canSync: opts.canSync ?? true,
      client: {} as never,
      db: {} as never,
      rows: opts.rows ?? [row()],
      setup,
      unresolved,
      onUnresolvedChange: setUnresolved,
    };
    return <OwnerProductCostEntry productId={PRODUCT} writer={writer} />;
  }
  return render(<Harness />);
}

beforeEach(() => {
  mocks.submitDeclaration.mockReset();
  reload.mockReset();
  reload.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('randsToCents', () => {
  it.each([
    ['120', '12000'],
    ['120.5', '12050'],
    ['12.50', '1250'],
    ['0.05', '5'],
    ['0', '0'],
    [' 7 ', '700'],
  ])('converts %s to %s cents', (input, expected) => {
    expect(randsToCents(input)).toBe(expected);
  });

  it.each(['', 'abc', '-5', '1.234', '1,50', '12.', '.5', '1e3', '9999999999'])(
    'rejects %s',
    (input) => {
      expect(randsToCents(input)).toBeNull();
    },
  );
});

describe('OwnerProductCostEntry — states', () => {
  it('shows nothing without a writer', () => {
    const { container } = render(<OwnerProductCostEntry productId="p" writer={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('explains that costing is not released and offers no form', () => {
    renderEntry({ state: 'NOT_RELEASED' });
    expect(screen.getByText(/has not been released/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save cost/i })).toBeNull();
  });

  it('says status is unavailable, not that costing is unreleased, when the status read failed', () => {
    renderEntry({ state: null, loadState: 'failed' });
    expect(screen.getByText(/status is unavailable/i)).toBeInTheDocument();
    expect(screen.queryByText(/has not been released/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /save cost/i })).toBeNull();
  });

  it('says it is checking while the first status read is loading', () => {
    renderEntry({ state: null, loadState: 'loading' });
    expect(screen.getByText(/Checking costing status/)).toBeInTheDocument();
    expect(screen.queryByText(/has not been released/i)).toBeNull();
  });

  it('says opening costs are locked once costing is active', () => {
    renderEntry({ state: 'ACTIVE' });
    expect(screen.getByText(/locked/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save cost/i })).toBeNull();
  });

  it('offers no form for a product without stock', () => {
    renderEntry({ rows: [row('0')] });
    expect(screen.getByText(/no stock on hand/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save cost/i })).toBeNull();
  });
});

describe('OwnerProductCostEntry — saving', () => {
  it('saves a known total in rand as cents with evidence through the existing writer', async () => {
    mocks.submitDeclaration.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    const user = userEvent.setup();
    renderEntry({});
    expect(screen.getByText(/not per item/)).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save cost' });
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText(/Total paid/), '12.50');
    await user.type(screen.getByLabelText(/Where does this figure/), 'Invoice 7');
    await user.click(save);
    expect(mocks.submitDeclaration).toHaveBeenCalledTimes(1);
    expect(mocks.submitDeclaration.mock.calls[0]![1].declaration).toEqual({
      productId: PRODUCT,
      expectedQuantityThousandths: '5000',
      basis: 'known',
      valueMinor: '1250',
      evidence: 'Invoice 7',
      expectedRevisionId: null,
    });
    expect(reload).toHaveBeenCalled();
    expect(await screen.findByText('Cost saved.')).toBeInTheDocument();
  });

  it('keeps the saved confirmation when the follow-up refresh fails, and reports that separately', async () => {
    mocks.submitDeclaration.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    reload.mockRejectedValue(new Error('PGRST000 fetch failed'));
    const user = userEvent.setup();
    renderEntry({});
    await user.type(screen.getByLabelText(/Total paid/), '12.50');
    await user.type(screen.getByLabelText(/Where does this figure/), 'Invoice 7');
    await user.click(screen.getByRole('button', { name: 'Save cost' }));
    expect(await screen.findByText('Cost saved.')).toBeInTheDocument();
    expect(await screen.findByTestId('refresh-failed')).toBeInTheDocument();
    expect(screen.queryByText(/PGRST000/)).toBeNull();
    expect(mocks.submitDeclaration).toHaveBeenCalledTimes(1);
  });

  it('keeps the saved confirmation when the failed status re-read clears the status', async () => {
    mocks.submitDeclaration.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    reload.mockRejectedValue(new Error('PGRST000 fetch failed'));
    const user = userEvent.setup();
    renderEntry({ clearStatusOnFailedReload: true });
    await user.type(screen.getByLabelText(/Total paid/), '12.50');
    await user.type(screen.getByLabelText(/Where does this figure/), 'Invoice 7');
    await user.click(screen.getByRole('button', { name: 'Save cost' }));
    expect(await screen.findByText('Cost saved.')).toBeInTheDocument();
    expect(await screen.findByTestId('refresh-failed')).toBeInTheDocument();
    expect(screen.queryByText(/PGRST000/)).toBeNull();
  });

  it('keeps Save disabled for an invalid amount', async () => {
    const user = userEvent.setup();
    renderEntry({});
    await user.type(screen.getByLabelText(/Total paid/), '1.234');
    await user.type(screen.getByLabelText(/Where does this figure/), 'Invoice');
    expect(screen.getByRole('alert')).toHaveTextContent(/at most two decimals/);
    expect(screen.getByRole('button', { name: 'Save cost' })).toBeDisabled();
  });

  it('sends no value for an explicitly unknown cost', async () => {
    mocks.submitDeclaration.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    const user = userEvent.setup();
    renderEntry({});
    await user.selectOptions(screen.getByLabelText('Do you know the cost?'), 'unknown');
    await user.type(
      screen.getByLabelText(/Where does this figure/),
      'Not recorded by previous owner',
    );
    await user.click(screen.getByRole('button', { name: 'Save cost' }));
    const declaration = mocks.submitDeclaration.mock.calls[0]![1].declaration;
    expect(declaration.basis).toBe('unknown');
    expect(declaration).not.toHaveProperty('valueMinor');
  });

  it('invalidates a declaration after a quantity change without scaling or carrying the value', async () => {
    mocks.submitDeclaration.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    const user = userEvent.setup();
    renderEntry({ rows: [row('8000')], revisions: [revision()] });
    expect(screen.getByText(/Stock changed since the last cost/)).toBeInTheDocument();
    const amount = screen.getByLabelText(/Total paid/);
    expect(amount).toHaveValue('');
    await user.type(amount, '20');
    await user.type(screen.getByLabelText(/Where does this figure/), 'Recount');
    await user.click(screen.getByRole('button', { name: 'Save cost' }));
    expect(mocks.submitDeclaration.mock.calls[0]![1].declaration).toMatchObject({
      expectedQuantityThousandths: '8000',
      valueMinor: '2000',
      expectedRevisionId: REVISION,
    });
  });

  it('keeps refusal codes out of ordinary copy but available in technical details', async () => {
    mocks.submitDeclaration.mockResolvedValue({ kind: 'rejected', code: 'evidence_required' });
    const user = userEvent.setup();
    renderEntry({});
    await user.type(screen.getByLabelText(/Total paid/), '5');
    await user.type(screen.getByLabelText(/Where does this figure/), 'x');
    await user.click(screen.getByRole('button', { name: 'Save cost' }));
    const message = (await screen.findByText(/was not saved/)).closest('div')!;
    expect(message.querySelector('p')).not.toHaveTextContent('evidence_required');
    expect(message).toHaveTextContent('Technical details');
    expect(message).toHaveTextContent('Reference: evidence_required');
  });

  it('blocks a second write after an unresolved result', async () => {
    mocks.submitDeclaration.mockResolvedValue({ kind: 'unresolved' });
    const user = userEvent.setup();
    renderEntry({});
    const save = screen.getByRole('button', { name: 'Save cost' });
    await user.type(screen.getByLabelText(/Total paid/), '5');
    await user.type(screen.getByLabelText(/Where does this figure/), 'Count sheet');
    await user.click(save);
    expect(await screen.findByText(/still being confirmed/)).toBeInTheDocument();
    expect(save).toBeDisabled();
    expect(mocks.submitDeclaration).toHaveBeenCalledTimes(1);
  });
});

describe('OwnerProductCostEntry — locks', () => {
  it('disables saving offline and says why', async () => {
    const user = userEvent.setup();
    renderEntry({ canSync: false });
    await user.type(screen.getByLabelText(/Total paid/), '5');
    await user.type(screen.getByLabelText(/Where does this figure/), 'x');
    expect(screen.getByRole('button', { name: 'Save cost' })).toBeDisabled();
    expect(screen.getByText(/needs a connection and an open shop session/)).toBeInTheDocument();
  });

  it('disables saving without a current shop session', async () => {
    const user = userEvent.setup();
    renderEntry({ sessionActive: false });
    await user.type(screen.getByLabelText(/Total paid/), '5');
    await user.type(screen.getByLabelText(/Where does this figure/), 'x');
    expect(screen.getByRole('button', { name: 'Save cost' })).toBeDisabled();
  });

  it('locks saving when saved costs could not be read, instead of calling it missing', async () => {
    const user = userEvent.setup();
    renderEntry({ declarationsState: 'failed' });
    await user.type(screen.getByLabelText(/Total paid/), '5');
    await user.type(screen.getByLabelText(/Where does this figure/), 'x');
    expect(screen.getByText(/could not be checked/)).toBeInTheDocument();
    expect(screen.queryByText(/No cost entered yet/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Save cost' })).toBeDisabled();
  });
});
