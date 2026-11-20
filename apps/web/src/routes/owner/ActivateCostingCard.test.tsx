import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StockProductRow } from '../../features/inventory/inventory-client';
import { ActivateCostingCard } from './ActivateCostingCard';
import type { CostingRevision, CostingSetupState, CostingStatus } from './ownerCostingSetupState';

const mocks = vi.hoisted(() => ({ submitCheckpoint: vi.fn(), submitActivation: vi.fn() }));
vi.mock('../../features/inventory/inventory-client', () => ({
  // Passes the record context through so tests can see which session each write is bound to.
  createRecordContext: (input: Record<string, unknown>) => ({ ...input }),
  submitCostingCheckpointAttestation: mocks.submitCheckpoint,
  submitCostingActivation: mocks.submitActivation,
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
const status = (over: Partial<CostingStatus> = {}): CostingStatus => ({
  state: 'BLOCKED',
  globalRelease: true,
  shopAuthorizationAvailable: true,
  positionCount: 1,
  missingDeclarations: 0,
  negativePositions: 0,
  unresolvedOperations: 0,
  checkpointReady: false,
  reconciliationPending: false,
  sessionConflict: false,
  lastRefusalCode: null,
  offlineCompleteness: 'OWNER_ATTESTATION_REQUIRED',
  ...over,
});

const reload = vi.fn<() => Promise<void>>(async () => undefined);
const valuationRefresh = vi.fn();
const stockRefresh = vi.fn();
const stockRefreshImpl = vi.fn<() => Promise<void>>(async () => undefined);
type Opts = {
  status?: Partial<CostingStatus>;
  revisions?: CostingRevision[];
  rows?: StockProductRow[];
  /** Rows the stock reader returns after the card asks for a refresh. */
  rowsAfterRefresh?: StockProductRow[];
  canSync?: boolean;
  session?: 'current' | 'none' | 'unavailable';
  shopSessionId?: string | null;
  ensureSession?: () => Promise<
    | { readonly ok: true; readonly sessionId: string }
    | { readonly ok: false; readonly message: string }
  >;
  declarationsState?: CostingSetupState['declarationsState'];
  /** The status re-read after the press reports ACTIVE, as it does after a real activation. */
  activeAfterReload?: boolean;
  /** A failed status read clears the status, as the real hook does. */
  clearStatusOnFailedReload?: boolean;
};
function renderCard(opts: Opts = {}) {
  function Harness() {
    const [active, setActive] = useState(false);
    const [cleared, setCleared] = useState(false);
    const setup: CostingSetupState = {
      status: cleared ? null : status(active ? { ...opts.status, state: 'ACTIVE' } : opts.status),
      revisions: opts.revisions ?? [revision()],
      loadState: 'loaded',
      statusDiagnostic: null,
      declarationsState: opts.declarationsState ?? 'loaded',
      declarationsDiagnostic: null,
      reload: async () => {
        try {
          await reload();
        } catch (error) {
          if (opts.clearStatusOnFailedReload) setCleared(true);
          throw error;
        }
        if (opts.activeAfterReload) setActive(true);
      },
    };
    const [unresolved, setUnresolved] = useState(false);
    const [rows, setRows] = useState(opts.rows ?? [row()]);
    return (
      <MemoryRouter>
        <ActivateCostingCard
          shopId="s"
          actorId="a"
          deviceId="d"
          membershipId="m"
          shopSessionId={opts.shopSessionId === undefined ? 'sess' : opts.shopSessionId}
          session={opts.session ?? 'current'}
          {...(opts.ensureSession ? { ensureSession: opts.ensureSession } : {})}
          canSync={opts.canSync ?? true}
          client={{} as never}
          db={{} as never}
          rows={rows}
          setup={setup}
          onValuationChange={async () => {
            valuationRefresh();
          }}
          onRefreshStock={async () => {
            stockRefresh();
            await stockRefreshImpl();
            if (opts.rowsAfterRefresh) setRows(opts.rowsAfterRefresh);
          }}
          unresolved={unresolved}
          onUnresolvedChange={setUnresolved}
        />
      </MemoryRouter>
    );
  }
  return render(<Harness />);
}

const button = () => screen.getByRole('button', { name: 'Activate costing' });
async function confirm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('How many shop devices did you check?'), '2');
  await user.type(screen.getByLabelText('How did you check them?'), 'Both tablets are synced');
  await user.click(screen.getByRole('checkbox'));
}

beforeEach(() => {
  Object.values(mocks).forEach((m) => m.mockReset());
  reload.mockReset();
  reload.mockResolvedValue(undefined);
  valuationRefresh.mockClear();
  stockRefresh.mockClear();
  stockRefreshImpl.mockReset();
  stockRefreshImpl.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe('Activate costing card — layout', () => {
  it('shows one card with the approved heading, description, badge, checklist and button', () => {
    renderCard();
    expect(screen.getByRole('heading', { name: 'Activate costing' })).toBeInTheDocument();
    expect(
      screen.getByText('Enable inventory cost and profit reporting for your shop'),
    ).toBeInTheDocument();
    expect(screen.getByText('Ready to activate')).toBeInTheDocument();
    const checks = within(screen.getByRole('list', { name: 'Activation readiness' }));
    expect(
      checks.getAllByRole('listitem').map((li) => li.querySelector('strong')?.textContent),
    ).toEqual([
      'Product costs — Ready',
      'Shop session — Ready',
      'Pending operations — Ready',
      'Stock reconciliation — Ready',
      'Activation authorization — Ready',
    ]);
  });

  it('is no wizard: no step headings and no per-product entry fields', () => {
    renderCard();
    expect(screen.queryByText(/^Step \d/)).toBeNull();
    expect(screen.queryByText(/Opening stock|Shop readiness|Final review/)).toBeNull();
    expect(screen.queryByLabelText(/Cost basis/)).toBeNull();
    expect(screen.getAllByRole('heading')).toHaveLength(1);
  });

  it.each([
    ['ACTIVE', 'Active', /permanent/],
    ['NOT_RELEASED', 'Not released', /has not been released/],
  ] as const)('shows a quiet %s card with no checklist or button', (state, badge, text) => {
    renderCard({ status: { state } });
    expect(screen.getByText(badge)).toBeInTheDocument();
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Activate costing' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Activation readiness' })).toBeNull();
  });
});

describe('Activate costing card — blocked states keep the button disabled', () => {
  it('tells the Owner nothing is theirs to do while costing is not released', async () => {
    const user = userEvent.setup();
    renderCard({ status: { shopAuthorizationAvailable: false } });
    expect(screen.getByText('On hold')).toBeInTheDocument();
    expect(screen.getByText(/nothing for you to do/)).toBeInTheDocument();
    await confirm(user);
    expect(button()).toBeDisabled();
  });

  it('blocks on a missing cost and links to the product table', async () => {
    renderCard({ revisions: [], status: { missingDeclarations: 1 } });
    expect(screen.getByText(/1 product still needs a cost/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open the product table' })).toBeInTheDocument();
    expect(button()).toBeDisabled();
  });

  it('blocks on an outdated cost after a quantity change', () => {
    renderCard({ rows: [row('8000')] });
    expect(screen.getByText(/1 product still needs a cost/)).toBeInTheDocument();
    expect(button()).toBeDisabled();
  });

  it('blocks on unresolved operations with a link to Shop Attention', () => {
    renderCard({ status: { unresolvedOperations: 3 } });
    expect(screen.getByText(/3 operations are still unresolved/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Shop Attention' })).toHaveAttribute(
      'href',
      '/owner/attention',
    );
  });

  it('blocks on a pending stock reconciliation with a link to it', () => {
    renderCard({ status: { reconciliationPending: true } });
    expect(screen.getByRole('link', { name: 'Open stock reconciliation' })).toHaveAttribute(
      'href',
      '/owner/stock?view=reconciliation',
    );
  });

  it('blocks on negative stock', () => {
    renderCard({ status: { negativePositions: 2 } });
    expect(screen.getByText(/2 products have negative stock/)).toBeInTheDocument();
  });

  it('blocks while the session is unconfirmed or closing, offline, and with a conflicting session', () => {
    renderCard({ session: 'unavailable' });
    expect(screen.getByText(/could not be confirmed, or the shop is closing/)).toBeInTheDocument();
    expect(button()).toBeDisabled();
    cleanup();
    renderCard({ canSync: false });
    expect(screen.getByText(/You are offline/)).toBeInTheDocument();
    cleanup();
    renderCard({ status: { sessionConflict: true } });
    expect(screen.getByText(/still active or closing/)).toBeInTheDocument();
  });

  it('never shows costs as ready or missing when declarations could not be read', () => {
    renderCard({ declarationsState: 'failed', revisions: [] });
    expect(screen.getByText(/could not be read/)).toBeInTheDocument();
    expect(
      screen.getAllByRole('listitem').find((li) => li.textContent?.startsWith('Product costs')),
    ).toHaveTextContent('Not confirmed');
    expect(button()).toBeDisabled();
  });
});

describe('Activate costing card — why the button is off', () => {
  it('names every blocked check and every missing input next to the button', () => {
    renderCard({
      revisions: [],
      status: { missingDeclarations: 1, shopAuthorizationAvailable: false },
    });
    const hint = screen.getByText(/The button is off because of/);
    expect(hint).toHaveTextContent('Product costs');
    expect(hint).toHaveTextContent('Activation authorization');
    expect(hint).toHaveTextContent('the number of devices you checked');
    expect(hint).toHaveTextContent('how you checked them');
    expect(hint).toHaveTextContent('the confirmation tick');
    expect(button()).toBeDisabled();
  });

  it('says it is ready once everything is satisfied', async () => {
    const user = userEvent.setup();
    renderCard();
    await confirm(user);
    expect(screen.getByText('Ready. Press Activate costing.')).toBeInTheDocument();
    expect(button()).toBeEnabled();
  });
});

describe('Activate costing card — Owner confirmation', () => {
  it('starts empty: no device count, evidence or confirmation is pre-filled', () => {
    renderCard();
    expect(screen.getByLabelText('How many shop devices did you check?')).toHaveValue('');
    expect(screen.getByLabelText('How did you check them?')).toHaveValue('');
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(button()).toBeDisabled();
  });

  it('stays disabled until the count, the note and the tick are all given', async () => {
    const user = userEvent.setup();
    renderCard();
    await user.type(screen.getByLabelText('How many shop devices did you check?'), '2');
    expect(button()).toBeDisabled();
    await user.type(screen.getByLabelText('How did you check them?'), 'Synced');
    expect(button()).toBeDisabled();
    await user.click(screen.getByRole('checkbox'));
    expect(button()).toBeEnabled();
  });

  it('rejects a device count the server would refuse', async () => {
    const user = userEvent.setup();
    renderCard();
    await user.type(screen.getByLabelText('How many shop devices did you check?'), '0');
    await user.type(screen.getByLabelText('How did you check them?'), 'Synced');
    await user.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('alert')).toHaveTextContent(/between 1 and 1000/);
    expect(button()).toBeDisabled();
  });

  it('says the check is recorded on activation and stays valid for 30 minutes', () => {
    renderCard();
    expect(screen.getByText(/stays valid for 30 minutes/)).toBeInTheDocument();
  });
});

describe('Activate costing card — activation', () => {
  it('records the device check and then activates with the visible declarations', async () => {
    mocks.submitCheckpoint.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    mocks.submitActivation.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    const user = userEvent.setup();
    renderCard();
    await confirm(user);
    await user.click(button());
    expect(mocks.submitCheckpoint).toHaveBeenCalledTimes(1);
    expect(mocks.submitCheckpoint.mock.calls[0]![1]).toMatchObject({
      knownDeviceCount: 2,
      evidence: 'Both tablets are synced',
    });
    expect(mocks.submitActivation).toHaveBeenCalledTimes(1);
    expect(mocks.submitActivation.mock.calls[0]![1].declarations).toEqual([
      {
        productId: PRODUCT,
        expectedQuantityThousandths: '5000',
        basis: 'known',
        valueMinor: '1250',
        evidence: 'Supplier invoice 1',
        expectedRevisionId: REVISION,
      },
    ]);
    expect(mocks.submitCheckpoint.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.submitActivation.mock.invocationCallOrder[0]!,
    );
    expect(await screen.findByText(/confirmed by the server/)).toBeInTheDocument();
    expect(reload).toHaveBeenCalled();
  });

  it('before trading: opens a setup session on Activate and binds the check and activation to it', async () => {
    mocks.submitCheckpoint.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    mocks.submitActivation.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    const ensureSession = vi.fn().mockResolvedValue({ ok: true, sessionId: 'setup-session' });
    const user = userEvent.setup();
    renderCard({ session: 'none', shopSessionId: null, ensureSession });
    expect(
      screen.getByText(/opens the shop for setup when you press Activate/),
    ).toBeInTheDocument();
    await confirm(user);
    expect(button()).toBeEnabled();
    await user.click(button());
    expect(await screen.findByText(/confirmed by the server/)).toBeInTheDocument();
    expect(ensureSession).toHaveBeenCalledOnce();
    expect(mocks.submitCheckpoint.mock.calls[0]![0]).toMatchObject({
      shopSessionId: 'setup-session',
    });
    expect(mocks.submitActivation.mock.calls[0]![0]).toMatchObject({
      shopSessionId: 'setup-session',
    });
  });

  it('records nothing when no setup session can be prepared, and says why', async () => {
    const ensureSession = vi.fn().mockResolvedValue({
      ok: false,
      message: 'Connect to the internet to set up the shop. Nothing was recorded.',
    });
    const user = userEvent.setup();
    renderCard({ session: 'none', shopSessionId: null, ensureSession });
    await confirm(user);
    await user.click(button());
    expect(await screen.findByRole('alert')).toHaveTextContent(/Connect to the internet/);
    expect(mocks.submitCheckpoint).not.toHaveBeenCalled();
    expect(mocks.submitActivation).not.toHaveBeenCalled();
  });

  it('does not activate when the device check is refused', async () => {
    mocks.submitCheckpoint.mockResolvedValue({
      kind: 'needs_attention',
      code: 'operational_checkpoint_incomplete',
    });
    const user = userEvent.setup();
    renderCard();
    await confirm(user);
    await user.click(button());
    expect(
      await screen.findByText(/Nothing was activated. Something is still unfinished/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/close today’s session/)).not.toBeInTheDocument();
    expect(mocks.submitActivation).not.toHaveBeenCalled();
    const message = screen.getByRole('alert');
    expect(message.querySelector('p')).not.toHaveTextContent('operational_checkpoint_incomplete');
    expect(message).toHaveTextContent('Reference: operational_checkpoint_incomplete');
  });

  it('keeps the generic message for any other device-check refusal', async () => {
    mocks.submitCheckpoint.mockResolvedValue({ kind: 'rejected', code: 'invalid_payload' });
    const user = userEvent.setup();
    renderCard();
    await confirm(user);
    await user.click(button());
    expect(await screen.findByText(/could not record the device check/)).toBeInTheDocument();
    expect(mocks.submitActivation).not.toHaveBeenCalled();
  });

  it('reports a refused activation plainly, with the code only in technical details', async () => {
    mocks.submitCheckpoint.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    mocks.submitActivation.mockResolvedValue({ kind: 'rejected', code: 'PENDING_OPERATION' });
    const user = userEvent.setup();
    renderCard();
    await confirm(user);
    await user.click(button());
    expect(
      await screen.findByText(/Activation was refused and nothing was changed/),
    ).toBeInTheDocument();
    const message = screen.getByRole('alert');
    expect(message.querySelector('p')).not.toHaveTextContent('PENDING_OPERATION');
    expect(message).toHaveTextContent('Reference: PENDING_OPERATION');
  });

  it.each(['declaration_quantity_mismatch', 'declaration_revision_stale'])(
    'after %s names only the products whose cost is outdated, keeps the rest, and never retries',
    async (code) => {
      const COFFEE = '10000000-0000-4000-8000-000000000002';
      const coffee = { ...row('2000'), productId: COFFEE, name: 'Coffee' } as StockProductRow;
      const coffeeRevision = revision({
        productId: COFFEE,
        revisionId: '30000000-0000-4000-8000-000000000002',
        declaredQuantityThousandths: '2000',
      });
      mocks.submitCheckpoint.mockResolvedValue({ kind: 'recorded', code: 'ok' });
      mocks.submitActivation.mockResolvedValue({ kind: 'rejected', code });
      const user = userEvent.setup();
      renderCard({
        rows: [row('5000'), coffee],
        revisions: [revision(), coffeeRevision],
        // A Worker sold one Tea while the Owner was activating.
        rowsAfterRefresh: [row('4000'), coffee],
      });
      await confirm(user);
      await user.click(button());
      expect(
        await screen.findByText(
          /Stock changed while you were activating, so nothing was activated and nothing was retried/,
        ),
      ).toBeInTheDocument();
      expect(valuationRefresh).toHaveBeenCalledTimes(1);
      expect(stockRefresh).toHaveBeenCalledTimes(1);
      const panel = await screen.findByTestId('stock-changed-products');
      expect(within(panel).getByText('Tea')).toBeInTheDocument();
      expect(within(panel).queryByText('Coffee')).toBeNull();
      expect(panel).toHaveTextContent('device check (valid for 30 minutes) are unchanged');
      expect(mocks.submitActivation).toHaveBeenCalledTimes(1);
      expect(mocks.submitCheckpoint).toHaveBeenCalledTimes(1);
    },
  );

  it('does not claim a mismatch it cannot see: with unchanged refreshed stock it asks for renewed confirmation only', async () => {
    mocks.submitCheckpoint.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    mocks.submitActivation.mockResolvedValue({
      kind: 'rejected',
      code: 'declaration_quantity_mismatch',
    });
    const user = userEvent.setup();
    renderCard();
    await confirm(user);
    await user.click(button());
    const panel = await screen.findByTestId('stock-changed-products');
    expect(panel).toHaveTextContent('Nothing has been activated yet');
    expect(mocks.submitActivation).toHaveBeenCalledTimes(1);
  });

  it('keeps the server confirmation on screen after the refreshed status turns ACTIVE and the form is gone', async () => {
    mocks.submitCheckpoint.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    mocks.submitActivation.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    const user = userEvent.setup();
    renderCard({ activeAfterReload: true });
    await confirm(user);
    await user.click(button());
    expect(
      await screen.findByText(
        'Costing is active for this shop. Activation is permanent, and new stock takes its cost from purchase receipts.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Activate costing' })).toBeNull();
    expect(screen.getByText(/Costing activation confirmed by the server/)).toBeVisible();
  });

  it('never says the figures match when the stock re-read itself failed', async () => {
    mocks.submitCheckpoint.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    mocks.submitActivation.mockResolvedValue({
      kind: 'rejected',
      code: 'declaration_quantity_mismatch',
    });
    stockRefreshImpl.mockRejectedValueOnce(new Error('network down'));
    const user = userEvent.setup();
    renderCard();
    await confirm(user);
    await user.click(button());
    const panel = await screen.findByTestId('stock-changed-products');
    expect(await within(panel).findByTestId('stock-refresh-failed')).toBeVisible();
    expect(panel).not.toHaveTextContent('now matches every saved cost');
    expect(mocks.submitActivation).toHaveBeenCalledTimes(1);
  });

  it('keeps the server confirmation and the refresh warning when the status re-read clears the status', async () => {
    mocks.submitCheckpoint.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    mocks.submitActivation.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    reload.mockRejectedValue(new Error('network down'));
    const user = userEvent.setup();
    renderCard({ clearStatusOnFailedReload: true });
    await confirm(user);
    await user.click(button());
    expect(await screen.findByText(/Costing activation confirmed by the server/)).toBeVisible();
    expect(await screen.findByTestId('refresh-failed')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Refresh activation status' })).toBeVisible();
    expect(mocks.submitActivation).toHaveBeenCalledTimes(1);
  });

  it('keeps the server-confirmed success when the follow-up refresh fails, and says so separately', async () => {
    mocks.submitCheckpoint.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    mocks.submitActivation.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    reload.mockRejectedValue(new Error('PGRST000 fetch failed'));
    const user = userEvent.setup();
    renderCard();
    await confirm(user);
    await user.click(button());
    expect(await screen.findByText(/Costing activation confirmed by the server/)).toBeVisible();
    expect(await screen.findByTestId('refresh-failed')).toHaveTextContent(
      'could not refresh this page afterwards',
    );
    expect(screen.queryByText(/PGRST000/)).toBeNull();
    expect(mocks.submitActivation).toHaveBeenCalledTimes(1);
  });

  it('keeps a server refusal when the follow-up refresh fails', async () => {
    mocks.submitCheckpoint.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    mocks.submitActivation.mockResolvedValue({ kind: 'rejected', code: 'PENDING_OPERATION' });
    reload.mockRejectedValue(new Error('network down'));
    const user = userEvent.setup();
    renderCard();
    await confirm(user);
    await user.click(button());
    expect(await screen.findByText(/Activation was refused and nothing was changed/)).toBeVisible();
    expect(await screen.findByTestId('refresh-failed')).toBeVisible();
    expect(screen.queryByText(/network down/)).toBeNull();
  });

  it('blocks a second attempt after an unresolved result until status is refreshed', async () => {
    mocks.submitCheckpoint.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    mocks.submitActivation.mockResolvedValue({ kind: 'unresolved' });
    const user = userEvent.setup();
    renderCard();
    await confirm(user);
    await user.click(button());
    expect(await screen.findByText(/still being confirmed/)).toBeInTheDocument();
    expect(button()).toBeDisabled();
    expect(mocks.submitActivation).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Refresh activation status' }));
    await vi.waitFor(() => expect(button()).toBeEnabled());
  });

  it('treats an unresolved device check as unresolved and never activates', async () => {
    mocks.submitCheckpoint.mockResolvedValue({ kind: 'unresolved' });
    const user = userEvent.setup();
    renderCard();
    await confirm(user);
    await user.click(button());
    expect(await screen.findByText(/still being confirmed/)).toBeInTheDocument();
    expect(mocks.submitActivation).not.toHaveBeenCalled();
    expect(button()).toBeDisabled();
  });
});
