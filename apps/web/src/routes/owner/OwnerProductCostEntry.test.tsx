import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StockProductRow } from '../../features/inventory/inventory-client';
import { EMPTY_COST_DRAFT, type ProductCostDraft } from './product-cost-draft';
import { OwnerProductCostEntry, type ProductCostWriter } from './OwnerProductCostEntry';
import type { CostingRevision, CostingSetupState, CostingStatus } from './ownerCostingSetupState';
import { randsToCents } from './product-cost-amount';

const mocks = vi.hoisted(() => ({ submitDeclaration: vi.fn() }));
vi.mock('../../features/inventory/inventory-client', () => ({
  // Passes the record context through so tests can see which session a save is bound to.
  createRecordContext: (input: Record<string, unknown>) => ({ ...input }),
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

const controls: {
  setRows: (rows: StockProductRow[]) => void;
  setRevisions: (revisions: CostingRevision[]) => void;
  setState: (state: CostingStatus['state']) => void;
} = { setRows: () => undefined, setRevisions: () => undefined, setState: () => undefined };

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
  /** Keep the draft in the harness, as the valuation list does. */
  controlled?: boolean;
  ensureSession?: ProductCostWriter['ensureSession'];
}) {
  function Harness() {
    const [unresolved, setUnresolved] = useState(false);
    const [rowsState, setRowsState] = useState<StockProductRow[]>(opts.rows ?? [row()]);
    const [revisionsState, setRevisionsState] = useState<CostingRevision[]>(opts.revisions ?? []);
    const [draft, setDraft] = useState<ProductCostDraft>(EMPTY_COST_DRAFT);
    controls.setRows = setRowsState;
    controls.setRevisions = setRevisionsState;
    const [stateOverride, setStateOverride] = useState<CostingStatus['state'] | null>(null);
    controls.setState = (state) => act(() => setStateOverride(state));
    const [cleared, setCleared] = useState(false);
    const setup = {
      status:
        cleared || opts.state === null
          ? null
          : statusOf(stateOverride ?? opts.state ?? 'PREPARING'),
      loadState: opts.loadState ?? 'loaded',
      revisions: revisionsState,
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
      ...(opts.ensureSession ? { ensureSession: opts.ensureSession } : {}),
      canSync: opts.canSync ?? true,
      client: {} as never,
      db: {} as never,
      rows: rowsState,
      setup,
      unresolved,
      onUnresolvedChange: setUnresolved,
    };
    return opts.controlled ? (
      <OwnerProductCostEntry
        productId={PRODUCT}
        writer={writer}
        draft={draft}
        onDraftChange={setDraft}
      />
    ) : (
      <OwnerProductCostEntry productId={PRODUCT} writer={writer} />
    );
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
    await user.click(screen.getByRole('radio', { name: 'No, the cost is unknown' }));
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
  it('enables Save as soon as a valid entry exists, and not before', async () => {
    const user = userEvent.setup();
    renderEntry({ sessionActive: false });
    const save = screen.getByRole('button', { name: 'Save cost' });
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText(/Total paid/), '5');
    expect(save).toBeDisabled();
    await user.type(screen.getByLabelText(/Where does this figure/), 'x');
    expect(save).toBeEnabled();
  });

  it('offline: Save stays available, explains the connection is needed, sends nothing and keeps the entry', async () => {
    const user = userEvent.setup();
    renderEntry({ canSync: false });
    expect(screen.getByText(/You are offline/)).toBeInTheDocument();
    await user.type(screen.getByLabelText(/Total paid/), '5');
    await user.type(screen.getByLabelText(/Where does this figure/), 'x');
    await user.click(screen.getByRole('button', { name: 'Save cost' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/needs an internet connection/);
    expect(mocks.submitDeclaration).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Total paid/)).toHaveValue('5');
  });

  it('before trading: saves against the session prepared for setup, never starting trading', async () => {
    const user = userEvent.setup();
    mocks.submitDeclaration.mockResolvedValue({ kind: 'recorded', code: 'declaration_saved' });
    const ensureSession = vi.fn().mockResolvedValue({ ok: true, sessionId: 'setup-session' });
    renderEntry({ sessionActive: false, ensureSession });
    await user.type(screen.getByLabelText(/Total paid/), '5');
    await user.type(screen.getByLabelText(/Where does this figure/), 'Invoice');
    await user.click(screen.getByRole('button', { name: 'Save cost' }));
    await waitFor(() => expect(mocks.submitDeclaration).toHaveBeenCalledOnce());
    expect(ensureSession).toHaveBeenCalledOnce();
    expect(mocks.submitDeclaration.mock.calls[0]![0]).toMatchObject({
      shopSessionId: 'setup-session',
    });
    expect(await screen.findByText('Cost saved.')).toBeInTheDocument();
  });

  it('explains when no session can be prepared (for example while closing) and keeps the entry', async () => {
    const user = userEvent.setup();
    const ensureSession = vi.fn().mockResolvedValue({
      ok: false,
      message:
        'The shop is closing. Finish closing, or resume trading, before changing setup. Nothing was recorded.',
    });
    renderEntry({ sessionActive: false, ensureSession });
    await user.type(screen.getByLabelText(/Total paid/), '5');
    await user.type(screen.getByLabelText(/Where does this figure/), 'Invoice');
    await user.click(screen.getByRole('button', { name: 'Save cost' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /The shop is closing.*Your entry is kept/,
    );
    expect(mocks.submitDeclaration).not.toHaveBeenCalled();
    expect(screen.getByLabelText(/Total paid/)).toHaveValue('5');
  });

  it.each([
    ['session_not_active', /not open for setup right now/],
    ['costing_already_active', /costing is already active/],
    ['declaration_revision_conflict', /a newer cost was saved for this product/],
  ])('says why the server refused a save (%s) and keeps the entry', async (code, text) => {
    const user = userEvent.setup();
    mocks.submitDeclaration.mockResolvedValue({ kind: 'needs_attention', code });
    renderEntry({});
    await user.type(screen.getByLabelText(/Total paid/), '5');
    await user.type(screen.getByLabelText(/Where does this figure/), 'Invoice');
    await user.click(screen.getByRole('button', { name: 'Save cost' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByLabelText(/Total paid/)).toHaveValue('5');
  });

  it('when saved costs could not be read, never calls the cost missing and sends nothing on Save', async () => {
    const user = userEvent.setup();
    renderEntry({ declarationsState: 'failed' });
    await user.type(screen.getByLabelText(/Total paid/), '5');
    await user.type(screen.getByLabelText(/Where does this figure/), 'x');
    expect(screen.getByText(/could not be checked/)).toBeInTheDocument();
    expect(screen.queryByText(/No cost entered yet/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Save cost' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/have not been checked yet/);
    expect(mocks.submitDeclaration).not.toHaveBeenCalled();
  });
});

describe('OwnerProductCostEntry — kept drafts never outlive the stock they were typed for', () => {
  async function typeEntry(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByLabelText(/Total paid/), '120.50');
    await user.type(screen.getByLabelText(/Where does this figure/), 'Invoice 1042');
  }

  it('refuses to save a draft after the quantity on hand changes, and shows what was typed', async () => {
    const user = userEvent.setup();
    renderEntry({ controlled: true });
    await typeEntry(user);
    act(() => controls.setRows([row('8000')]));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your unsaved entry was typed before this product changed.',
    );
    expect(
      screen.getByText(/You entered: R120.50 in total, source “Invoice 1042”/),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save cost' })).toBeNull();
    expect(screen.queryByLabelText(/Total paid/)).toBeNull();
    expect(mocks.submitDeclaration).not.toHaveBeenCalled();
  });

  it('uses the entry for the new quantity only when the Owner chooses, then needs an explicit Save', async () => {
    const user = userEvent.setup();
    mocks.submitDeclaration.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    renderEntry({ controlled: true });
    await typeEntry(user);
    act(() => controls.setRows([row('8000')]));
    await user.click(
      await screen.findByRole('button', { name: /Use it for the 8 .* now in stock/ }),
    );
    expect(screen.getByLabelText(/Total paid for all 8/)).toHaveValue('120.50');
    expect(mocks.submitDeclaration).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Save cost' }));
    await waitFor(() => expect(mocks.submitDeclaration).toHaveBeenCalledOnce());
    expect(mocks.submitDeclaration.mock.calls[0]![1].declaration).toMatchObject({
      expectedQuantityThousandths: '8000',
      valueMinor: '12050',
      evidence: 'Invoice 1042',
    });
  });

  it('treats a newer saved revision the same way as a quantity change', async () => {
    const user = userEvent.setup();
    renderEntry({ controlled: true });
    await typeEntry(user);
    act(() => controls.setRevisions([revision()]));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your unsaved entry was typed before',
    );
    expect(screen.queryByRole('button', { name: 'Save cost' })).toBeNull();
  });

  it('discards an outdated entry on request and returns to a fresh form', async () => {
    const user = userEvent.setup();
    renderEntry({ controlled: true });
    await typeEntry(user);
    act(() => controls.setRows([row('8000')]));
    await user.click(await screen.findByRole('button', { name: 'Discard it' }));
    expect(screen.getByLabelText(/Total paid for all 8/)).toHaveValue('');
    expect(screen.queryByText(/Your unsaved entry was typed before/)).toBeNull();
  });

  it('explains and lets the Owner discard a draft stranded by costing becoming active', async () => {
    const user = userEvent.setup();
    renderEntry({ controlled: true });
    await typeEntry(user);
    controls.setState('ACTIVE');
    expect(await screen.findByText(/can no longer be saved/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save cost' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Discard it' }));
    expect(screen.queryByText(/can no longer be saved/)).toBeNull();
  });

  it('keeps a draft usable when nothing it depends on changed', async () => {
    const user = userEvent.setup();
    renderEntry({ controlled: true });
    await typeEntry(user);
    act(() => controls.setRows([row('5000')]));
    expect(screen.getByLabelText(/Total paid/)).toHaveValue('120.50');
    expect(screen.queryByText(/Your unsaved entry was typed before/)).toBeNull();
  });
});
