import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkerHomePage from './WorkerHomePage';
import OwnerHomePage from '../owner/OwnerHomePage';

const mocks = vi.hoisted(() => ({
  isOnline: true,
  stale: false,
  loading: false,
  busy: false,
  error: null as string | null,
  currentSession: null as null | {
    id: string;
    state: 'open' | 'active' | 'closing' | 'closed';
    businessDate: string;
  },
  history: [] as { id: string; from_state: string | null; to_state: string; changed_at: string }[],
  run: vi.fn(),
}));

vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({
    role: 'worker',
    isOnline: mocks.isOnline,
    stale: mocks.stale,
    loading: mocks.loading,
    busy: mocks.busy,
    error: mocks.error,
    session: mocks.currentSession,
    history: mocks.history,
    run: mocks.run,
  }),
}));
vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    access: { kind: 'worker_ready', membership: { shopId: 'test-shop', role: 'worker' } },
    startupState: 'ONLINE_READY',
    capabilities: {
      canViewOperationalProjection: true,
      canCreateOfflineOperation: true,
      canSync: true,
      canAccessOwnerOnlineRoutes: false,
      canUseCachedWorkerShell: true,
      requiresVerification: false,
    },
    account: {
      userId: 'test-user',
      shopId: 'test-shop',
      membershipId: 'test-membership',
      role: 'worker',
      deviceId: 'test-device',
      shopName: 'Test shop',
      verifiedAt: '2026-10-05T07:00:00.000Z',
    },
  }),
}));

describe('session page controls', () => {
  beforeEach(() => {
    mocks.isOnline = true;
    mocks.stale = false;
    mocks.loading = false;
    mocks.busy = false;
    mocks.error = null;
    mocks.currentSession = null;
    mocks.history = [];
    mocks.run.mockReset();
  });
  afterEach(cleanup);

  it('offers opening only after the authoritative no-session query has resolved', () => {
    mocks.loading = true;
    render(<WorkerHomePage />);
    expect(screen.getByRole('button', { name: 'Open shop' })).toBeDisabled();
    cleanup();
    mocks.loading = false;
    render(<WorkerHomePage />);
    expect(screen.getByRole('button', { name: 'Open shop' })).toBeEnabled();
  });

  it.each([
    ['open', 'Start trading', 'activate'],
    ['active', 'Begin closing', 'begin_closing'],
    ['closing', 'Resume trading', 'resume'],
  ] as const)('offers the correct action in %s', (state, label, action) => {
    mocks.currentSession = { id: 's1', state, businessDate: '2026-10-05' };
    render(<WorkerHomePage />);
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(mocks.run).toHaveBeenCalledWith(action);
    if (state === 'closing') {
      fireEvent.click(screen.getByRole('button', { name: 'Close shop' }));
      expect(mocks.run).toHaveBeenLastCalledWith('close');
    }
  });

  it('does not offer a mutation for a closed session and offers a fresh open after close', () => {
    mocks.currentSession = { id: 'closed', state: 'closed', businessDate: '2026-10-05' };
    const closed = render(<WorkerHomePage />);
    expect(screen.queryByRole('button', { name: 'Close shop' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start trading' })).not.toBeInTheDocument();
    expect(mocks.run).not.toHaveBeenCalled();
    closed.unmount();
    mocks.currentSession = null;
    render(<WorkerHomePage />);
    expect(screen.getByRole('button', { name: 'Open shop' })).toBeEnabled();
  });

  it('shows stale/offline status and disables controls', () => {
    mocks.isOnline = false;
    mocks.stale = true;
    mocks.currentSession = { id: 's1', state: 'active', businessDate: '2026-10-05' };
    render(<WorkerHomePage />);
    expect(
      screen.getByText('Offline. Showing last known session state; actions are disabled.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Begin closing' })).toBeDisabled();
  });

  it('surfaces a transition failure', () => {
    mocks.error = 'The session changed. Refresh and try again.';
    render(<WorkerHomePage />);
    expect(screen.getByRole('alert')).toHaveTextContent('The session changed');
  });

  it('keeps the Owner session experience read-only', () => {
    mocks.currentSession = { id: 's1', state: 'active', businessDate: '2026-10-05' };
    render(<OwnerHomePage />);
    expect(screen.getByText(/State:/)).toHaveTextContent('active');
    expect(screen.queryByRole('button', { name: 'Close shop' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Begin closing' })).not.toBeInTheDocument();
  });
});
