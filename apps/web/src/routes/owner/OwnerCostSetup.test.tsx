import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StockProductRow } from '../../features/inventory/inventory-client';
import { OwnerCostSetup } from './OwnerCostSetup';
import type { CostingRevision, CostingSetupState, CostingStatus } from './ownerCostingSetupState';

const mocks = vi.hoisted(() => ({
  submitDeclaration: vi.fn(),
  submitCheckpoint: vi.fn(),
  submitActivation: vi.fn(),
}));
vi.mock('../../features/inventory/inventory-client', () => ({
  createRecordContext: () => ({}),
  submitOpeningCostDeclaration: mocks.submitDeclaration,
  submitCostingCheckpointAttestation: mocks.submitCheckpoint,
  submitCostingActivation: mocks.submitActivation,
}));

const PRODUCT = '10000000-0000-4000-8000-000000000001';
const ACTOR = '20000000-0000-4000-8000-000000000001';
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
  revisionId: '30000000-0000-4000-8000-000000000001',
  revisionNumber: 1,
  previousRevisionId: null,
  declaredQuantityThousandths: '5000',
  basis: 'known',
  valueMinor: '1250',
  evidence: 'Supplier invoice 1',
  stale: false,
  actorId: ACTOR,
  recordedAt: '2026-11-10T08:00:00Z',
  ...over,
});
const status = (over: Partial<CostingStatus> = {}): CostingStatus => ({
  state: 'PREPARING',
  globalRelease: true,
  shopAuthorizationAvailable: false,
  positionCount: 1,
  missingDeclarations: 1,
  negativePositions: 0,
  unresolvedOperations: 0,
  checkpointReady: false,
  reconciliationPending: false,
  sessionConflict: false,
  lastRefusalCode: null,
  offlineCompleteness: 'OWNER_ATTESTATION_REQUIRED',
  ...over,
});

const reload = vi.fn(async () => undefined);
function renderSetup(opts: {
  status: CostingStatus;
  revisions?: CostingRevision[];
  rows?: StockProductRow[];
  canSync?: boolean;
  sessionActive?: boolean;
  declarationsState?: CostingSetupState['declarationsState'];
}) {
  const setup: CostingSetupState = {
    status: opts.status,
    revisions: opts.revisions ?? [],
    loadState: 'loaded',
    statusDiagnostic: null,
    declarationsState: opts.declarationsState ?? 'loaded',
    declarationsDiagnostic: opts.declarationsState === 'failed' ? 'PGRST202' : null,
    reload,
  };
  return render(
    <OwnerCostSetup
      shopId="s"
      actorId={ACTOR}
      deviceId="d"
      membershipId="m"
      shopSessionId="sess"
      sessionActive={opts.sessionActive ?? true}
      canSync={opts.canSync ?? true}
      client={{} as never}
      db={{} as never}
      rows={opts.rows ?? [row()]}
      setup={setup}
    />,
  );
}

beforeEach(() => {
  Object.values(mocks).forEach((m) => m.mockReset());
  reload.mockClear();
});
afterEach(cleanup);

describe('Cost setup — state gating', () => {
  it.each(['NOT_RELEASED', 'ACTIVE'] as const)('renders no setup or controls when %s', (state) => {
    const { container } = renderSetup({ status: status({ state }), revisions: [revision()] });
    expect(container).toBeEmptyDOMElement();
  });

  it('shows no activation control before the server reports READY', () => {
    for (const state of ['PREPARING', 'BLOCKED', 'AWAITING_AUTHORIZATION'] as const) {
      renderSetup({ status: status({ state }) });
      expect(screen.queryByRole('button', { name: /Activate costing/ })).toBeNull();
      expect(screen.queryByRole('checkbox')).toBeNull();
      cleanup();
    }
  });

  it('tells an Owner awaiting AVYL that no Owner action exists', () => {
    renderSetup({ status: status({ state: 'AWAITING_AUTHORIZATION' }) });
    expect(
      screen.getByText(/Waiting for AVYL to issue the shop authorization/),
    ).toBeInTheDocument();
  });

  it('lists only the blockers the server reported', () => {
    renderSetup({
      status: status({
        state: 'BLOCKED',
        unresolvedOperations: 2,
        missingDeclarations: 0,
        checkpointReady: true,
      }),
    });
    const list = screen.getByRole('heading', { name: 'What needs attention' }).parentElement!;
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(list).toHaveTextContent('2 operations are still unresolved');
  });
});

describe('Cost setup — Step 1 opening declarations', () => {
  it('requires a declaration per product and says the value is a total, not a unit cost', async () => {
    renderSetup({ status: status() });
    expect(screen.getByText('No declaration yet.')).toBeInTheDocument();
    expect(screen.getByText(/not\s+a price per unit/)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Total acquisition value in cents/)).toBeNull();
    await userEvent.setup().selectOptions(screen.getByLabelText('Cost basis'), 'known');
    expect(
      screen.getByLabelText(/Total acquisition value in cents, for this whole quantity/),
    ).toBeInTheDocument();
  });

  it('saves a known total with evidence through the existing writer', async () => {
    mocks.submitDeclaration.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    const user = userEvent.setup();
    renderSetup({ status: status() });
    await user.selectOptions(screen.getByLabelText('Cost basis'), 'known');
    await user.type(screen.getByLabelText(/Total acquisition value in cents/), '1250');
    await user.type(screen.getByLabelText(/Evidence \(1–500/), 'Invoice 7');
    await user.click(screen.getByRole('button', { name: 'Save declaration revision' }));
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
  });

  it('sends no value for an explicitly unknown cost', async () => {
    mocks.submitDeclaration.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    const user = userEvent.setup();
    renderSetup({ status: status() });
    await user.type(screen.getByLabelText(/Evidence \(1–500/), 'Not recorded by previous owner');
    await user.click(screen.getByRole('button', { name: 'Save declaration revision' }));
    const declaration = mocks.submitDeclaration.mock.calls[0]![1].declaration;
    expect(declaration.basis).toBe('unknown');
    expect(declaration).not.toHaveProperty('valueMinor');
  });

  it('invalidates a declaration after a quantity change without scaling or carrying the value', async () => {
    mocks.submitDeclaration.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    const user = userEvent.setup();
    renderSetup({
      status: status(),
      rows: [row('8000')],
      revisions: [revision({ declaredQuantityThousandths: '5000', valueMinor: '1250' })],
    });
    expect(screen.getByText(/Stock changed since revision 1/)).toBeInTheDocument();
    const amount = screen.getByLabelText(/Total acquisition value in cents/);
    expect(amount).toHaveValue('');
    await user.type(amount, '2000');
    await user.click(screen.getByRole('button', { name: 'Save declaration revision' }));
    const declaration = mocks.submitDeclaration.mock.calls[0]![1].declaration;
    expect(declaration).toMatchObject({
      expectedQuantityThousandths: '8000',
      valueMinor: '2000',
      expectedRevisionId: '30000000-0000-4000-8000-000000000001',
    });
  });

  it('shows append-only revision history', async () => {
    const user = userEvent.setup();
    renderSetup({
      status: status(),
      revisions: [
        revision(),
        revision({
          revisionId: '30000000-0000-4000-8000-000000000002',
          revisionNumber: 2,
          previousRevisionId: '30000000-0000-4000-8000-000000000001',
          valueMinor: '1300',
        }),
      ],
    });
    await user.click(screen.getByText('Declaration revision history'));
    const items = screen.getAllByText(/^Revision \d:/, { selector: 'li' });
    expect(items).toHaveLength(2);
    expect(screen.getByText(/Declaration is current \(revision 2\)/)).toBeInTheDocument();
  });

  it('keeps refusal codes out of ordinary copy but available in technical details', async () => {
    mocks.submitDeclaration.mockResolvedValue({ kind: 'rejected', code: 'evidence_required' });
    const user = userEvent.setup();
    renderSetup({ status: status() });
    await user.click(screen.getByRole('button', { name: 'Save declaration revision' }));
    const message = (await screen.findByText(/was not saved/)).closest('div')!;
    expect(message.querySelector('p')).not.toHaveTextContent('evidence_required');
    expect(within(message).getByText('Technical details')).toBeInTheDocument();
    expect(message).toHaveTextContent('Reference: evidence_required');
  });
});

describe('Cost setup — Step 2 readiness', () => {
  it('is honest about offline devices and the 30 minute expiry', () => {
    renderSetup({ status: status() });
    expect(screen.getByRole('alert')).toHaveTextContent(
      'cannot confirm that every offline device has synced',
    );
    expect(screen.getByText(/expire after 30 minutes/)).toBeInTheDocument();
  });

  it('records the checkpoint through the existing attestation writer', async () => {
    mocks.submitCheckpoint.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    const user = userEvent.setup();
    renderSetup({ status: status() });
    await user.clear(screen.getByLabelText(/device count/));
    await user.type(screen.getByLabelText(/device count/), '2');
    await user.type(screen.getByLabelText(/Checkpoint evidence/), 'Checked both tills');
    await user.click(screen.getByRole('button', { name: 'Record Owner checkpoint attestation' }));
    expect(mocks.submitCheckpoint.mock.calls[0]![1]).toMatchObject({
      knownDeviceCount: 2,
      evidence: 'Checked both tills',
    });
  });
});

describe('Cost setup — Step 3 activation', () => {
  const ready = () =>
    renderSetup({
      status: status({
        state: 'READY',
        missingDeclarations: 0,
        checkpointReady: true,
        shopAuthorizationAvailable: true,
      }),
      revisions: [revision()],
    });

  it('shows the reviewed quantities and declarations and states activation is permanent', () => {
    ready();
    const review = screen.getByRole('group', { name: 'Final Owner review' });
    expect(review).toHaveTextContent('Tea · 5 unit · total cost R12.50');
    expect(review).toHaveTextContent('Activation is permanent');
  });

  it('keeps activation disabled until the Owner explicitly confirms', async () => {
    mocks.submitActivation.mockResolvedValue({ kind: 'recorded', code: 'ok' });
    const user = userEvent.setup();
    ready();
    const button = screen.getByRole('button', { name: 'Activate costing for this shop' });
    expect(button).toBeDisabled();
    await user.click(screen.getByRole('checkbox'));
    expect(button).toBeEnabled();
    await user.click(button);
    expect(mocks.submitActivation).toHaveBeenCalledTimes(1);
    expect(mocks.submitActivation.mock.calls[0]![1].declarations).toEqual([
      {
        productId: PRODUCT,
        expectedQuantityThousandths: '5000',
        basis: 'known',
        valueMinor: '1250',
        evidence: 'Supplier invoice 1',
        expectedRevisionId: '30000000-0000-4000-8000-000000000001',
      },
    ]);
  });

  it('refuses to activate while a declaration is out of date', async () => {
    const user = userEvent.setup();
    renderSetup({
      status: status({ state: 'READY', missingDeclarations: 0, checkpointReady: true }),
      rows: [row('9000')],
      revisions: [revision()],
    });
    await user.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('button', { name: 'Activate costing for this shop' })).toBeDisabled();
    expect(mocks.submitActivation).not.toHaveBeenCalled();
  });

  it('shows a refusal in plain language with the code only in technical details', async () => {
    mocks.submitActivation.mockResolvedValue({ kind: 'rejected', code: 'checkpoint_expired' });
    const user = userEvent.setup();
    ready();
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Activate costing for this shop' }));
    expect(
      await screen.findByText('Activation was refused. Nothing was changed.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Reference: checkpoint_expired')).toBeInTheDocument();
  });
});

describe('Cost setup — declarations reader failure', () => {
  it('locks declaration saves and activation, but keeps the status-driven setup and checkpoint', async () => {
    const user = userEvent.setup();
    renderSetup({
      status: status({ state: 'READY', missingDeclarations: 0, checkpointReady: true }),
      revisions: [],
      declarationsState: 'failed',
    });
    expect(screen.getByRole('heading', { name: 'Cost setup' })).toBeInTheDocument();
    expect(screen.getByText(/Opening cost declarations could not be loaded/)).toBeInTheDocument();
    // A failed read is not presented as a missing declaration or as unknown cost.
    expect(screen.getByText('Declaration status could not be checked.')).toBeInTheDocument();
    expect(screen.queryByText('No declaration yet.')).toBeNull();
    const review = screen.getByRole('group', { name: 'Final Owner review' });
    expect(review).toHaveTextContent('declaration not checked');
    expect(review).not.toHaveTextContent('cost unknown');
    expect(screen.getByRole('button', { name: 'Save declaration revision' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Activate costing for this shop' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Record Owner checkpoint attestation' }),
    ).toBeEnabled();
    expect(screen.getByRole('checkbox')).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Refresh cost setup' }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(mocks.submitActivation).not.toHaveBeenCalled();
    expect(mocks.submitDeclaration).not.toHaveBeenCalled();
  });

  it('shows step headings in the approved order', () => {
    renderSetup({
      status: status({ state: 'READY', missingDeclarations: 0 }),
      revisions: [revision()],
    });
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(headings).toEqual([
      'Step 1 · Opening stock',
      'Step 2 · Shop readiness',
      'Step 3 · Final review',
    ]);
  });
});

describe('Cost setup — offline and permissions', () => {
  it('disables every write and explains why when offline', () => {
    renderSetup({ status: status({ state: 'READY' }), revisions: [revision()], canSync: false });
    expect(screen.getByText(/cannot be completed offline/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save declaration revision' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Record Owner checkpoint attestation' }),
    ).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Activate costing for this shop' })).toBeDisabled();
  });

  it('disables writes without a current Owner session', () => {
    renderSetup({ status: status(), sessionActive: false });
    expect(screen.getByRole('button', { name: 'Save declaration revision' })).toBeDisabled();
  });
});

describe('Cost setup — unresolved results', () => {
  it('blocks a second operation after an unresolved write until the status is refreshed', async () => {
    mocks.submitDeclaration.mockResolvedValue({ kind: 'unresolved' });
    const user = userEvent.setup();
    renderSetup({ status: status() });
    const save = screen.getByRole('button', { name: 'Save declaration revision' });
    await user.type(screen.getByLabelText(/Evidence \(1–500/), 'Count sheet');
    await user.click(save);
    expect(await screen.findByText(/still being confirmed/)).toBeInTheDocument();
    expect(save).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Record Owner checkpoint attestation' }),
    ).toBeDisabled();
    await user.click(save);
    expect(mocks.submitDeclaration).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Refresh cost setup' }));
    await vi.waitFor(() => expect(save).toBeEnabled());
  });
});
