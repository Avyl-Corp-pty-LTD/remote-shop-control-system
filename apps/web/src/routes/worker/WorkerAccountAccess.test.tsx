import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SignOutWorkInspection } from '../../data/local/sign-out-inspection';

const mocks = vi.hoisted(() => ({
  inspect: vi.fn(),
  discard: vi.fn(),
  signOut: vi.fn(),
  startupState: 'ONLINE_READY',
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: { shopName: 'Test Shop', role: 'worker' },
    startupState: mocks.startupState,
    inspectSignOutWork: () => mocks.inspect(),
    discardUnsentStockEntries: () => mocks.discard(),
    signOut: () => mocks.signOut(),
    signOutError: null,
  }),
}));

import { WorkerAccountAccess } from './WorkerAccountAccess';

const clear: SignOutWorkInspection = {
  status: 'CLEAR',
  inspectionAvailable: true,
  unresolvedCount: 0,
  pendingSyncCount: 0,
  recoveryOrAttentionCount: 0,
  unsavedDraftCount: 0,
  stockResultPendingCount: 0,
  stockDraftCount: 0,
};
const stockPending: SignOutWorkInspection = {
  ...clear,
  status: 'LOCAL_RECOVERY_OR_ATTENTION',
  unresolvedCount: 1,
  stockResultPendingCount: 1,
};
const stockDraft: SignOutWorkInspection = {
  ...clear,
  status: 'UNSAVED_DRAFT',
  stockDraftCount: 1,
  unsavedDraftCount: 0,
};

async function openDialog() {
  fireEvent.click(screen.getByRole('button', { name: 'Account' }));
  return screen.findByRole('dialog');
}

describe('Worker sign-out with stock recovery', () => {
  beforeEach(() => {
    mocks.startupState = 'ONLINE_READY';
    mocks.inspect.mockReset();
    mocks.discard.mockReset().mockResolvedValue(1);
    mocks.signOut.mockReset().mockResolvedValue(undefined);
  });
  afterEach(() => cleanup());

  it('signs out immediately when no work is waiting', async () => {
    mocks.inspect.mockResolvedValue(clear);
    render(<WorkerAccountAccess />);
    fireEvent.click(
      await openDialog().then(() => screen.getByRole('button', { name: 'Sign out' })),
    );
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
  });

  it('warns that reconnection is required before signing in again when signing out offline', async () => {
    mocks.startupState = 'OFFLINE_READY';
    mocks.inspect.mockResolvedValue(clear);
    render(<WorkerAccountAccess />);
    fireEvent.click(
      await openDialog().then(() => screen.getByRole('button', { name: 'Sign out' })),
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Cannot sign back in until connected');
    expect(dialog).toHaveTextContent('Connect to the internet before signing in again.');
    expect(mocks.signOut).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out anyway' }));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
  });

  it('warns in plain operational language for a stock result still being confirmed, with no identifiers or technical terms', async () => {
    mocks.inspect.mockResolvedValue(stockPending);
    render(<WorkerAccountAccess />);
    fireEvent.click(
      await openDialog().then(() => screen.getByRole('button', { name: 'Sign out' })),
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog.textContent).toContain('A stock action is still being confirmed');
    expect(dialog.textContent).toContain(
      'There is a stock action whose result is still being confirmed.',
    );
    expect(mocks.signOut).not.toHaveBeenCalled();
    for (const forbidden of [
      /operation/i,
      /rpc/i,
      /sql/i,
      /idempot/i,
      /uuid/i,
      /[0-9a-f]{8}-[0-9a-f]{4}/i,
    ]) {
      expect(dialog.textContent ?? '').not.toMatch(forbidden);
    }
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Discard entry' })).toBeNull();
  });

  it('the explicit override signs out and does not discard, delete or resend the pending action', async () => {
    mocks.inspect.mockResolvedValue(stockPending);
    render(<WorkerAccountAccess />);
    fireEvent.click(
      await openDialog().then(() => screen.getByRole('button', { name: 'Sign out' })),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out anyway' }));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledTimes(1));
    expect(mocks.discard).not.toHaveBeenCalled();
  });

  it('keeps the warning visible before sign-out for a terminal-approved unrecorded card sale', async () => {
    mocks.inspect.mockResolvedValue({
      ...clear,
      status: 'LOCAL_RECOVERY_OR_ATTENTION',
      unresolvedCount: 1,
      recoveryOrAttentionCount: 1,
      unrecordedApprovedCardSaleCount: 1,
    });
    render(<WorkerAccountAccess />);
    fireEvent.click(
      await openDialog().then(() => screen.getByRole('button', { name: 'Sign out' })),
    );
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('An approved card sale is not confirmed as recorded');
    expect(dialog).toHaveTextContent('Do not enter them again');
    expect(dialog).toHaveTextContent('The warning stays on this tablet');
    expect(mocks.signOut).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it('check again re-inspects and clears the warning once nothing is waiting', async () => {
    mocks.inspect.mockResolvedValueOnce(stockPending).mockResolvedValueOnce(clear);
    render(<WorkerAccountAccess />);
    fireEvent.click(
      await openDialog().then(() => screen.getByRole('button', { name: 'Sign out' })),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
    await waitFor(() =>
      expect(screen.queryByText('A stock action is still being confirmed')).toBeNull(),
    );
    expect(mocks.inspect).toHaveBeenCalledTimes(2);
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it('an unsent stock entry can be discarded, and the sign-out is then re-checked', async () => {
    mocks.inspect.mockResolvedValueOnce(stockDraft).mockResolvedValueOnce(clear);
    render(<WorkerAccountAccess />);
    fireEvent.click(
      await openDialog().then(() => screen.getByRole('button', { name: 'Sign out' })),
    );
    expect((await screen.findByRole('dialog')).textContent).toContain('A stock entry was not sent');
    fireEvent.click(screen.getByRole('button', { name: 'Discard entry' }));
    await waitFor(() => expect(mocks.discard).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mocks.inspect).toHaveBeenCalledTimes(2));
  });
});
