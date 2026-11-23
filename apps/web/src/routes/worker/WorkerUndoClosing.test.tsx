import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SESSION_ID = '30000000-0000-4000-8000-000000000001';
const mocks = vi.hoisted(() => ({
  readStatus: vi.fn(),
  undo: vi.fn(),
  unconfirmed: vi.fn(),
  startupState: 'ONLINE_READY',
  sessionState: 'closing',
  stale: false,
}));

const ACCOUNT = vi.hoisted(() => ({
  userId: '20000000-0000-4000-8000-000000000001',
  shopId: '10000000-0000-4000-8000-000000000001',
  role: 'worker',
}));
vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({ startupState: mocks.startupState, account: ACCOUNT }),
}));
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({
    session: { id: '30000000-0000-4000-8000-000000000001', state: mocks.sessionState },
    stale: mocks.stale,
    loading: false,
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('../../data/local/database', () => ({ localDatabase: {} }));
vi.mock('../../features/sessions/closing-undo', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/sessions/closing-undo')>()),
  readClosingStatus: (...args: unknown[]) => mocks.readStatus(...args),
  undoClosing: (...args: unknown[]) => mocks.undo(...args),
  hasUnconfirmedLocalCount: (...args: unknown[]) => mocks.unconfirmed(...args),
}));

import { WorkerUndoClosing } from './WorkerUndoClosing';

const status = (over: Record<string, unknown> = {}) => ({
  contractVersion: 1,
  sessionId: SESSION_ID,
  state: 'closing',
  closingAttemptSeq: 2,
  canUndo: true,
  refusalCode: null,
  ...over,
});
const renderIt = () =>
  render(
    <MemoryRouter>
      <WorkerUndoClosing />
    </MemoryRouter>,
  );
const openDialog = async () => {
  fireEvent.click(screen.getByRole('button', { name: /Undo closing/ }));
  return screen.findByRole('dialog');
};

describe('Undo closing control', () => {
  beforeEach(() => {
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionState = 'closing';
    mocks.stale = false;
    mocks.readStatus.mockReset().mockResolvedValue(status());
    mocks.undo.mockReset();
    mocks.unconfirmed.mockReset().mockResolvedValue(false);
  });
  afterEach(cleanup);

  it('is visible only while closing is in progress', () => {
    renderIt();
    expect(screen.getByRole('button', { name: /Undo closing/ })).toBeTruthy();
    cleanup();
    mocks.sessionState = 'active';
    renderIt();
    expect(screen.queryByRole('button', { name: /Undo closing/ })).toBeNull();
    cleanup();
    mocks.sessionState = 'closed';
    renderIt();
    expect(screen.queryByRole('button', { name: /Undo closing/ })).toBeNull();
  });

  it('is disabled and explains why when offline or the shop status is stale', () => {
    mocks.startupState = 'OFFLINE_READY';
    renderIt();
    expect(
      (screen.getByRole('button', { name: /Undo closing/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByText('Connect to the internet to undo closing.')).toBeTruthy();
    cleanup();
    mocks.startupState = 'ONLINE_READY';
    mocks.stale = true;
    renderIt();
    expect(screen.getByText('Refresh to undo closing.')).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: /Undo closing/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('explains that the shop returns to trading and asks for confirmation before doing anything', async () => {
    renderIt();
    const dialog = await openDialog();
    expect(await screen.findByText(/The shop will return to trading/)).toBeTruthy();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(mocks.undo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep closing' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.undo).not.toHaveBeenCalled();
  });

  it('Escape closes the dialog without undoing', async () => {
    renderIt();
    const dialog = await openDialog();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.undo).not.toHaveBeenCalled();
  });

  it('reports trading resumed only after the server confirms, with the exact attempt it read', async () => {
    mocks.undo.mockResolvedValue({ kind: 'undone', replayed: false });
    const changed = vi.fn();
    window.addEventListener('avyl:projection-changed', changed);
    renderIt();
    await openDialog();
    const confirm = await screen.findByRole('button', { name: 'Yes, undo closing' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(/Closing undone/)).toBeNull();
    fireEvent.click(confirm);
    expect(await screen.findByText(/Closing undone\. The shop is trading again\./)).toBeTruthy();
    expect(mocks.undo).toHaveBeenCalledWith(expect.anything(), SESSION_ID, 2);
    expect(changed).toHaveBeenCalledTimes(1);
    window.removeEventListener('avyl:projection-changed', changed);
  });

  it('sends one request even if the confirmation is pressed repeatedly', async () => {
    let finish: (value: unknown) => void = () => undefined;
    mocks.undo.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderIt();
    await openDialog();
    const confirm = await screen.findByRole('button', { name: 'Yes, undo closing' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(mocks.undo).toHaveBeenCalledTimes(1);
    finish({ kind: 'undone', replayed: false });
    await screen.findByText(/Closing undone/);
  });

  it.each([
    ['closing_has_stock_count', /stock count has already been recorded/],
    ['closing_has_cash_count', /cash count has already been recorded/],
    ['closing_has_custody', /bank deposit request or handover/],
    ['closing_has_unresolved_operations', /still being checked/],
    ['closing_completed', /already closed/],
  ])(
    'shows the real reason from the server status (%s) and offers no confirm',
    async (code, text) => {
      mocks.readStatus.mockResolvedValue(status({ canUndo: false, refusalCode: code }));
      renderIt();
      await openDialog();
      expect(await screen.findByRole('alert')).toHaveTextContent(text);
      expect(screen.queryByRole('button', { name: 'Yes, undo closing' })).toBeNull();
      expect(mocks.undo).not.toHaveBeenCalled();
    },
  );

  it('refuses locally when a count is saved on this tablet and not confirmed', async () => {
    mocks.unconfirmed.mockResolvedValue(true);
    renderIt();
    await openDialog();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /saved on this tablet and its result is not confirmed/,
    );
    expect(mocks.readStatus).not.toHaveBeenCalled();
    expect(mocks.undo).not.toHaveBeenCalled();
  });

  it('fails closed when this tablet cannot check for a saved count', async () => {
    mocks.unconfirmed.mockRejectedValue(new Error('IndexedDB unavailable'));
    renderIt();
    await openDialog();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /Saved counts on this tablet could not be checked/,
    );
    expect(mocks.readStatus).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Yes, undo closing' })).toBeNull();
    expect(mocks.undo).not.toHaveBeenCalled();
  });

  it('shows a server refusal that arrives on confirm (a concurrent count) and stays in closing', async () => {
    mocks.undo.mockResolvedValue({ kind: 'refused', code: 'closing_has_cash_count' });
    renderIt();
    await openDialog();
    const confirm = await screen.findByRole('button', { name: 'Yes, undo closing' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirm);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /cash count has already been recorded/,
    );
    expect(screen.queryByText(/Closing undone/)).toBeNull();
  });

  it('never claims success when the outcome is uncertain, and can read the status back', async () => {
    mocks.undo.mockResolvedValue({ kind: 'uncertain' });
    renderIt();
    await openDialog();
    const confirm = await screen.findByRole('button', { name: 'Yes, undo closing' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirm);
    expect(await screen.findByRole('alert')).toHaveTextContent(/result is not confirmed/);
    expect(screen.queryByText(/Closing undone/)).toBeNull();
    mocks.readStatus.mockResolvedValue(
      status({ state: 'active', canUndo: false, closingAttemptSeq: null }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
    expect(await screen.findByText(/Closing undone\. The shop is trading again\./)).toBeTruthy();
  });
});
