import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExpenseAttemptRecord } from '../../data/local/database';
import type { ExpenseRecordResult } from '../../features/expenses/expense-client';
import { clearExpenseDraft, expenseDraftKey } from '../../features/expenses/expense-draft-store';
import WorkerExpensePage from './WorkerExpensePage';

const shopId = '10000000-0000-4000-8000-000000000001';
const userId = '20000000-0000-4000-8000-000000000001';
const sessionId = '30000000-0000-4000-8000-000000000001';

const mocks = vi.hoisted(() => ({
  startupState: 'ONLINE_READY',
  session: null as null | { id: string; state: string; businessDate: string },
  stale: false,
  startReview: vi.fn(),
  confirm: vi.fn(),
  discard: vi.fn(),
  loadAttempt: vi.fn(),
  readStatus: vi.fn(),
  listPrepared: vi.fn(),
  projection: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    access: { kind: 'worker_ready' },
    startupState: mocks.startupState,
    capabilities: { canCreateOfflineOperation: true, canViewOperationalProjection: true },
    account: {
      userId,
      shopId,
      membershipId: '40000000-0000-4000-8000-000000000001',
      role: 'worker',
      deviceId: '50000000-0000-4000-8000-000000000001',
      shopName: 'Test Shop',
      verifiedAt: '2026-10-12T08:00:00.000Z',
      authGeneration: 3,
    },
    inspectSignOutWork: vi.fn(),
    signOut: vi.fn(),
    signOutError: null,
    retry: vi.fn(),
  }),
}));
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({ session: mocks.session, loading: false, stale: mocks.stale }),
}));
vi.mock('../../data/local/database', () => ({ localDatabase: {} }));
vi.mock('../../data/local/expense-attempts', () => ({
  listPreparedExpenseAttempts: (...args: unknown[]) => mocks.listPrepared(...args),
}));
vi.mock('../../offline/projection-coordinator', () => ({
  loadWorkerOperationalProjection: (...args: unknown[]) => mocks.projection(...args),
}));
vi.mock('../../features/expenses/expense-client', () => ({
  startExpenseReview: (...args: unknown[]) => mocks.startReview(...args),
  confirmWorkerExpense: (...args: unknown[]) => mocks.confirm(...args),
  discardExpenseDraft: (...args: unknown[]) => mocks.discard(...args),
  loadExpenseAttempt: (...args: unknown[]) => mocks.loadAttempt(...args),
  readWorkerExpenseStatus: (...args: unknown[]) => mocks.readStatus(...args),
}));

function attemptFor(overrides: Partial<ExpenseAttemptRecord> = {}): ExpenseAttemptRecord {
  return {
    shopId,
    actorId: userId,
    attemptId: '60000000-0000-4000-8000-000000000001',
    createdUnderMembershipId: '40000000-0000-4000-8000-000000000001',
    sessionId,
    operationId: '70000000-0000-4000-8000-000000000001',
    expenseId: '80000000-0000-4000-8000-000000000001',
    categoryCode: 'purchase_transport',
    description: 'Transport',
    amountCents: '1250',
    paymentSource: 'till_cash',
    state: 'PREPARED',
    createdAt: '2026-10-12T08:00:00.000Z',
    queuedAt: null,
    ...overrides,
  };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <WorkerExpensePage />
    </MemoryRouter>,
  );
}

async function pressAmount(...keys: string[]) {
  for (const key of keys) {
    const name = key === 'back' ? 'Delete last digit' : key === '.' ? 'Decimal point' : key;
    fireEvent.click(await screen.findByRole('button', { name }));
  }
}

async function chooseCategory(label: string) {
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(label) }));
}

describe('Worker expense flow', () => {
  beforeEach(() => {
    mocks.startupState = 'ONLINE_READY';
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-12' };
    mocks.stale = false;
    mocks.startReview.mockReset().mockImplementation(async (input: { amountCents: string }) => ({
      kind: 'prepared',
      attempt: attemptFor({ amountCents: input.amountCents }),
    }));
    mocks.confirm
      .mockReset()
      .mockResolvedValue({ kind: 'saved_locally', operationId: attemptFor().operationId });
    mocks.discard.mockReset().mockResolvedValue(true);
    mocks.loadAttempt.mockReset().mockResolvedValue(attemptFor());
    mocks.readStatus.mockReset().mockResolvedValue({ kind: 'saved_locally' });
    mocks.listPrepared.mockReset().mockResolvedValue([]);
    mocks.projection
      .mockReset()
      .mockResolvedValue({ cash: { sessionId, projectedCurrentCashCents: '10000' } });
    clearExpenseDraft(expenseDraftKey(shopId, userId));
  });
  afterEach(cleanup);

  it('offers exactly the five Worker categories as large tiles and no forbidden category', async () => {
    renderPage();
    expect(
      await screen.findByRole('heading', { name: 'What was the cash for?' }),
    ).toBeInTheDocument();
    const group = screen.getByRole('group', { name: 'Expense category' });
    const tiles = within(group).getAllByRole('button');
    expect(tiles.map((tile) => tile.textContent)).toEqual([
      'TransportFor shop work',
      'Supplies',
      'Repairs and maintenance',
      'Utilities',
      'Other',
    ]);
    expect(screen.queryByText(/bank charges|purchase payment/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Buying stock\? Use Receive Stock, not Expense\./)).toBeInTheDocument();
  });

  it('moves through category, an exact keypad amount and review without any durable effect before review', async () => {
    renderPage();
    await chooseCategory('Transport');
    expect(await screen.findByRole('heading', { name: 'How much cash?' })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Amount entered' })).toHaveTextContent('R0.00');
    expect(mocks.startReview).not.toHaveBeenCalled();
    await pressAmount('1', '2', '.', '5');
    expect(screen.getByRole('status', { name: 'Amount entered' })).toHaveTextContent('R12.5');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      await screen.findByRole('heading', { name: 'Check before you take cash.' }),
    ).toBeInTheDocument();
    expect(mocks.startReview).toHaveBeenCalledOnce();
    expect(mocks.startReview.mock.calls[0]![0]).toMatchObject({
      categoryCode: 'purchase_transport',
      amountCents: '1250',
    });
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('uses exact decimal text: two decimals at most, correction by delete, no floating point', async () => {
    renderPage();
    await chooseCategory('Supplies');
    await pressAmount('0', '.', '1', '9', '9');
    expect(screen.getByRole('status', { name: 'Amount entered' })).toHaveTextContent('R0.19');
    await pressAmount('back', 'back', 'back', '.', '9');
    expect(screen.getByRole('status', { name: 'Amount entered' })).toHaveTextContent('R0.9');
    fireEvent.click(screen.getByRole('button', { name: 'Clear amount' }));
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    await pressAmount('1', '9', '.', '9', '9');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('heading', { name: 'Check before you take cash.' });
    expect(mocks.startReview.mock.calls[0]![0]).toMatchObject({ amountCents: '1999' });
  });

  it('does not allow a zero amount to continue', async () => {
    renderPage();
    await chooseCategory('Utilities');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    await pressAmount('0', '.', '0', '0');
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
  });

  it('accepts typed digits on a physical keyboard as well', async () => {
    renderPage();
    await chooseCategory('Utilities');
    const heading = await screen.findByRole('heading', { name: 'How much cash?' });
    fireEvent.keyDown(heading, { key: '4' });
    fireEvent.keyDown(heading, { key: '.' });
    fireEvent.keyDown(heading, { key: '5' });
    fireEvent.keyDown(heading, { key: 'Backspace' });
    fireEvent.keyDown(heading, { key: '2' });
    expect(screen.getByRole('status', { name: 'Amount entered' })).toHaveTextContent('R4.2');
  });

  describe('Other note', () => {
    it('requires a normalized note, warns about personal details and rejects ID-like digits', async () => {
      renderPage();
      await chooseCategory('Other');
      await pressAmount('5');
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      expect(await screen.findByRole('heading', { name: 'Add a short note' })).toBeInTheDocument();
      expect(screen.getByText(/Do not enter personal or card details\./)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Review' })).toBeDisabled();
      const input = screen.getByLabelText('What was the cash for?');
      fireEvent.change(input, { target: { value: '8001015009087' } });
      expect(await screen.findByRole('alert')).toHaveTextContent('Remove long numbers');
      expect(screen.getByRole('button', { name: 'Review' })).toBeDisabled();
      fireEvent.change(input, { target: { value: '  Bread   and milk ' } });
      expect(screen.getByRole('button', { name: 'Review' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
      await screen.findByRole('heading', { name: 'Check before you take cash.' });
      expect(mocks.startReview.mock.calls[0]![0]).toMatchObject({
        categoryCode: 'other',
        note: 'Bread and milk',
        amountCents: '500',
      });
    });

    it('does not ask for a note on the other categories', async () => {
      renderPage();
      await chooseCategory('Transport');
      await pressAmount('5');
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      expect(
        await screen.findByRole('heading', { name: 'Check before you take cash.' }),
      ).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Add a short note' })).not.toBeInTheDocument();
    });
  });

  describe('physical cash order', () => {
    async function toReview() {
      renderPage();
      await chooseCategory('Transport');
      await pressAmount('1', '2', '.', '5');
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await screen.findByRole('heading', { name: 'Check before you take cash.' });
    }

    it('tells the Worker not to take cash before the save and names the primary action accordingly', async () => {
      await toReview();
      expect(
        screen.getByText('Do not take cash from the till until this expense is saved.'),
      ).toBeInTheDocument();
      expect(screen.getByText('R12.50')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save first, then take cash' })).toBeEnabled();
      expect(screen.queryByText(/you may take/i)).not.toBeInTheDocument();
    });

    it('online durable Confirm says the expense is saved and only then allows taking cash', async () => {
      await toReview();
      fireEvent.click(screen.getByRole('button', { name: 'Save first, then take cash' }));
      expect(await screen.findByRole('heading', { name: 'Expense saved' })).toBeInTheDocument();
      expect(
        screen.getByText('Expense saved — you may take R12.50 from the till.'),
      ).toBeInTheDocument();
      expect(screen.getByText(/Waiting to sync/)).toBeInTheDocument();
      expect(mocks.confirm).toHaveBeenCalledOnce();
    });

    it('offline durable save uses the Saved on this tablet copy', async () => {
      mocks.startupState = 'OFFLINE_READY';
      await toReview();
      fireEvent.click(screen.getByRole('button', { name: 'Save first, then take cash' }));
      expect(
        await screen.findByRole('heading', { name: 'Saved on this tablet' }),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          'Saved on this tablet. You may take R12.50 from the till. Waiting to sync.',
        ),
      ).toBeInTheDocument();
    });

    it('a failed Confirm says nothing was saved and not to take cash', async () => {
      mocks.confirm.mockResolvedValueOnce({
        kind: 'not_saved',
        message: 'This expense was not saved. Do not take cash from the till.',
        retrySameAttempt: true,
      } satisfies ExpenseRecordResult);
      await toReview();
      fireEvent.click(screen.getByRole('button', { name: 'Save first, then take cash' }));
      expect(await screen.findByRole('heading', { name: 'Expense not saved' })).toBeInTheDocument();
      expect(
        screen.getByText('This expense was not saved. Do not take cash from the till.'),
      ).toBeInTheDocument();
      expect(screen.queryByText(/you may take/i)).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Back to review' }));
      expect(
        await screen.findByRole('heading', { name: 'Check before you take cash.' }),
      ).toBeInTheDocument();
    });

    it('a session that closed before Confirm cannot be retried against another session', async () => {
      mocks.confirm.mockResolvedValueOnce({
        kind: 'not_saved',
        message:
          'The shop is no longer open. This expense was not saved. Do not take cash from the till.',
        retrySameAttempt: false,
      } satisfies ExpenseRecordResult);
      await toReview();
      fireEvent.click(screen.getByRole('button', { name: 'Save first, then take cash' }));
      expect(await screen.findByText(/The shop is no longer open\./)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Back to review' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Discard draft' })).toBeInTheDocument();
    });

    it('Discard asks "Discard this draft?" with no suggestion that cash moved', async () => {
      await toReview();
      fireEvent.click(screen.getByRole('button', { name: 'Discard draft' }));
      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog).getByRole('heading', { name: 'Discard this draft?' }),
      ).toBeInTheDocument();
      expect(within(dialog).queryByText(/cash was taken|already taken/i)).not.toBeInTheDocument();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Discard draft' }));
      await waitFor(() => expect(mocks.discard).toHaveBeenCalledOnce());
      expect(
        await screen.findByRole('heading', { name: 'What was the cash for?' }),
      ).toBeInTheDocument();
    });

    it('lets the Worker change a prepared draft before Confirm by discarding it and editing', async () => {
      await toReview();
      fireEvent.click(screen.getByRole('button', { name: 'Change' }));
      expect(await screen.findByRole('heading', { name: 'How much cash?' })).toBeInTheDocument();
      expect(mocks.discard).toHaveBeenCalledOnce();
      expect(screen.getByRole('status', { name: 'Amount entered' })).toHaveTextContent('R12.5');
    });

    it('ignores a rapid double press as a UX convenience (correctness lives in the attempt identity)', async () => {
      await toReview();
      const button = screen.getByRole('button', { name: 'Save first, then take cash' });
      fireEvent.click(button);
      fireEvent.click(button);
      await screen.findByRole('heading', { name: 'Expense saved' });
      expect(mocks.confirm).toHaveBeenCalledTimes(1);
    });
  });

  describe('negative expected cash', () => {
    it('warns on review and after saving but never blocks or clamps', async () => {
      mocks.projection.mockResolvedValue({ cash: { sessionId, projectedCurrentCashCents: '300' } });
      renderPage();
      await chooseCategory('Transport');
      await pressAmount('1', '2', '.', '5');
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await screen.findByRole('heading', { name: 'Check before you take cash.' });
      expect(
        await screen.findByText(/Expected cash would be -R9\.50 after this expense/),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save first, then take cash' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: 'Save first, then take cash' }));
      expect(await screen.findByText(/Expected cash is now -R9\.50/)).toBeInTheDocument();
    });

    it('shows no warning while expected cash stays positive', async () => {
      renderPage();
      await chooseCategory('Transport');
      await pressAmount('5');
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await screen.findByRole('heading', { name: 'Check before you take cash.' });
      expect(screen.queryByText(/Expected cash would be/)).not.toBeInTheDocument();
    });
  });

  describe('session gating', () => {
    it.each([
      ['closing', 'Expenses are paused while the shop is closing.'],
      ['closed', 'The shop must be open before an expense can be recorded.'],
      ['open', 'The shop must be open before an expense can be recorded.'],
    ])('blocks entry while the shop is %s', async (state, copy) => {
      mocks.session = { id: sessionId, state, businessDate: '2026-10-12' };
      renderPage();
      expect(
        await screen.findByRole('heading', { name: 'Expenses are paused' }),
      ).toBeInTheDocument();
      expect(screen.getAllByText(copy).length).toBeGreaterThan(0);
      expect(screen.queryByRole('group', { name: 'Expense category' })).not.toBeInTheDocument();
      expect(mocks.startReview).not.toHaveBeenCalled();
    });

    it('blocks Confirm on a review when the shop stops being open', async () => {
      renderPage();
      await chooseCategory('Transport');
      await pressAmount('5');
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await screen.findByRole('heading', { name: 'Check before you take cash.' });
      cleanup();
      mocks.session = { id: sessionId, state: 'closing', businessDate: '2026-10-12' };
      renderPage();
      expect(
        await screen.findByRole('heading', { name: 'Check before you take cash.' }),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save first, then take cash' })).toBeDisabled();
    });

    it('shows a blocked review message from the client without a navigation', async () => {
      mocks.startReview.mockResolvedValueOnce({
        kind: 'blocked',
        message: 'AVYL could not prepare this expense on the tablet. No cash has been taken.',
      });
      renderPage();
      await chooseCategory('Transport');
      await pressAmount('5');
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('No cash has been taken.');
      expect(screen.getByRole('heading', { name: 'How much cash?' })).toBeInTheDocument();
    });
  });

  describe('result states', () => {
    async function savedThen(next: ExpenseRecordResult | { kind: 'account_changed' }) {
      mocks.readStatus.mockResolvedValue(next);
      renderPage();
      await chooseCategory('Transport');
      await pressAmount('5');
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await screen.findByRole('heading', { name: 'Check before you take cash.' });
      fireEvent.click(screen.getByRole('button', { name: 'Save first, then take cash' }));
    }

    it('upgrades to Recorded by shop system after the server accepts', async () => {
      await savedThen({ kind: 'accepted', operationId: attemptFor().operationId });
      expect(await screen.findByRole('heading', { name: 'Expense recorded' })).toBeInTheDocument();
      expect(screen.getByText('Recorded by shop system.')).toBeInTheDocument();
    });

    it('shows Needs Owner review with a plain reason and an instruction not to record it again', async () => {
      await savedThen({
        kind: 'needs_owner_review',
        operationId: attemptFor().operationId,
        reasonCode: 'session_not_active',
      });
      expect(
        await screen.findByRole('heading', { name: 'Needs Owner review' }),
      ).toBeInTheDocument();
      expect(screen.getByText('Do not record this expense again.')).toBeInTheDocument();
      expect(
        screen.getByText('The shop was no longer open when this reached the shop system.'),
      ).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/LOCAL_RECOVERY|session_not_active|outbox/);
    });

    it('offers a new expense after a saved one without reusing the finished attempt', async () => {
      renderPage();
      await chooseCategory('Transport');
      await pressAmount('5');
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      await screen.findByRole('heading', { name: 'Check before you take cash.' });
      fireEvent.click(screen.getByRole('button', { name: 'Save first, then take cash' }));
      await screen.findByRole('heading', { name: 'Expense saved' });
      fireEvent.click(screen.getByRole('button', { name: /Record another expense/ }));
      expect(
        await screen.findByRole('heading', { name: 'What was the cash for?' }),
      ).toBeInTheDocument();
    });
  });

  describe('unfinished drafts', () => {
    it("lists only the Worker's own unfinished drafts and resumes one frozen draft", async () => {
      const row = attemptFor({
        categoryCode: 'other',
        description: 'Other: Bread',
        amountCents: '500',
      });
      mocks.listPrepared.mockResolvedValue([row]);
      renderPage();
      expect(await screen.findByText('Unfinished expense')).toBeInTheDocument();
      expect(screen.getByText(/Not saved yet\. Do not take cash/)).toBeInTheDocument();
      expect(mocks.listPrepared).toHaveBeenCalledWith({}, shopId, userId);
      fireEvent.click(screen.getByRole('button', { name: 'Review' }));
      expect(
        await screen.findByRole('heading', { name: 'Check before you take cash.' }),
      ).toBeInTheDocument();
      expect(screen.getByText('Bread')).toBeInTheDocument();
      expect(screen.getByText('R5.00')).toBeInTheDocument();
    });

    it('discards an unfinished draft from the list', async () => {
      mocks.listPrepared.mockResolvedValueOnce([attemptFor()]).mockResolvedValue([]);
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'Discard draft' }));
      await waitFor(() => expect(mocks.discard).toHaveBeenCalledOnce());
      await waitFor(() => expect(screen.queryByText('Unfinished expense')).not.toBeInTheDocument());
    });
  });

  it('is keyboard reachable: tiles, keypad and primary action are real buttons with names', async () => {
    renderPage();
    for (const tile of within(
      await screen.findByRole('group', { name: 'Expense category' }),
    ).getAllByRole('button'))
      expect(tile.tagName).toBe('BUTTON');
    await chooseCategory('Utilities');
    for (const key of ['0', '1', '9', 'Decimal point', 'Delete last digit'])
      expect(await screen.findByRole('button', { name: key })).toBeInTheDocument();
  });
});
