import 'fake-indexeddb/auto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Session } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startupCapabilities } from '@avyl/sync';
import { localDatabase } from '../data/local/database';
import * as localDatabaseModule from '../data/local/database';
import { noteLiveAuthIdentity } from '../data/local/auth-context';
import { AccessProvider } from './AccessProvider';
import { useAccess } from './useAccess';

const mocks = vi.hoisted(() => ({
  client: {} as Record<string, unknown>,
  coordinateStartup: vi.fn(),
  syncUntilBlocked: vi.fn(),
  refreshAndRebase: vi.fn(),
  authCallback: null as null | ((event: string, session: Session | null) => void),
}));

vi.mock('../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: mocks.client }),
}));
vi.mock('../startup/startup-coordinator', () => ({
  coordinateStartup: mocks.coordinateStartup,
}));
vi.mock('../offline/sync-coordinator', () => ({ syncUntilBlocked: mocks.syncUntilBlocked }));
vi.mock('../offline/projection-coordinator', () => ({
  refreshAndRebase: mocks.refreshAndRebase,
  RefreshRebaseError: class RefreshRebaseError extends Error {
    readonly code = 'test_error';
  },
}));

const userId = 'a1000000-0000-4000-8000-000000000001';
const otherUserId = 'a1000000-0000-4000-8000-000000000002';
const shopId = 'a2000000-0000-4000-8000-000000000001';
const membershipId = 'a3000000-0000-4000-8000-000000000001';
const deviceId = 'a4000000-0000-4000-8000-000000000001';
const session = {
  access_token: 'in-memory-only-access-token',
  refresh_token: 'in-memory-only-refresh-token',
  token_type: 'bearer',
  expires_in: 3600,
  expires_at: 1893456000,
  user: {
    id: userId,
    app_metadata: {},
    user_metadata: {},
    aud: 'authenticated',
    created_at: '2026-01-01T00:00:00Z',
  },
} as Session;
const account = {
  userId,
  shopId,
  membershipId,
  role: 'owner' as const,
  deviceId,
  shopName: 'Local Shop',
  verifiedAt: '2026-10-10T07:00:00.000Z',
};

function startup(
  state: 'ONLINE_READY' | 'NEEDS_VERIFICATION' | 'SIGNED_OUT',
  role: 'owner' | 'worker' = 'owner',
) {
  const activeAccount = state === 'ONLINE_READY' ? { ...account, role } : null;
  return {
    state,
    capabilities: startupCapabilities(state, activeAccount?.role ?? null),
    account: activeAccount,
    session: state === 'SIGNED_OUT' ? null : session,
  };
}

function TestAccess() {
  const {
    access,
    startupState,
    capabilities,
    account: currentAccount,
    signOut,
    signOutError,
  } = useAccess();
  return (
    <>
      <p role="status">{startupState}</p>
      <p data-testid="access-state">{access.kind}</p>
      <p data-testid="projection-capability">{String(capabilities.canViewOperationalProjection)}</p>
      <p data-testid="enqueue-capability">{String(capabilities.canCreateOfflineOperation)}</p>
      <p data-testid="account-context">{currentAccount?.userId ?? 'none'}</p>
      <p data-testid="sign-out-error">{signOutError ?? 'none'}</p>
      <button onClick={() => void signOut()}>Test sign out</button>
    </>
  );
}

function renderProvider() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(['private-test-data'], { marker: 'clear-on-logout' });
  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <AccessProvider>
        <TestAccess />
      </AccessProvider>
    </QueryClientProvider>,
  );
  return { ...rendered, queryClient };
}

async function clearLocalDatabase() {
  await localDatabase.open();
  for (const table of localDatabase.tables) await table.clear();
}

describe('AccessProvider startup capabilities', () => {
  beforeEach(async () => {
    localStorage.clear();
    noteLiveAuthIdentity(userId);
    await clearLocalDatabase();
    mocks.coordinateStartup.mockReset().mockResolvedValue(startup('ONLINE_READY'));
    mocks.syncUntilBlocked.mockReset().mockResolvedValue({ processed: 0, blockReason: 'empty' });
    mocks.refreshAndRebase.mockReset().mockResolvedValue({});
    mocks.client = {
      auth: {
        onAuthStateChange: vi.fn((callback: (event: string, session: Session | null) => void) => {
          mocks.authCallback = callback;
          return { data: { subscription: { unsubscribe: vi.fn() } } };
        }),
        signOut: vi.fn(async () => ({ error: null })),
        signInWithPassword: vi.fn(),
      },
    };
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    cleanup();
    await clearLocalDatabase();
    localDatabase.close();
  });

  it('routes lifecycle bursts to one runtime refresh without a full startup or debounce starvation', async () => {
    vi.stubEnv('VITE_AVYL_E2E', 'true');
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    expect(screen.getByTestId('projection-capability')).toHaveTextContent('true');
    expect(screen.getByTestId('enqueue-capability')).toHaveTextContent('true');
    expect(screen.getByTestId('account-context')).toHaveTextContent(userId);
    expect(mocks.coordinateStartup).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect((window as Window & { __avylE2E?: unknown }).__avylE2E).toBeDefined(),
    );
    const readRuntimeCount = () =>
      (
        window as unknown as Window & {
          __avylE2E: { readRuntimeRefreshCount(): number };
        }
      ).__avylE2E.readRuntimeRefreshCount();
    const initialRuntimeCount = readRuntimeCount();

    vi.useFakeTimers();
    const burst = () => {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      document.dispatchEvent(new Event('visibilitychange'));
    };
    act(burst);
    await act(async () => vi.advanceTimersByTimeAsync(2_999));
    expect(readRuntimeCount()).toBe(initialRuntimeCount);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(readRuntimeCount()).toBe(initialRuntimeCount + 1);
    expect(mocks.coordinateStartup).toHaveBeenCalledOnce();

    for (let second = 0; second < 10; second++) {
      act(burst);
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
    }
    expect(readRuntimeCount()).toBe(initialRuntimeCount + 2);
    act(burst);
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(readRuntimeCount()).toBe(initialRuntimeCount + 3);
    expect(mocks.coordinateStartup).toHaveBeenCalledOnce();
  });

  it('retires every legacy access snapshot and never grants readiness from its age', async () => {
    for (const [label, verifiedAt] of [
      ['five-days', '2026-10-05T07:00:00.000Z'],
      ['one-hour', '2026-10-10T06:00:00.000Z'],
      ['fresh-looking', '2026-10-10T07:59:59.000Z'],
    ]) {
      localStorage.setItem(
        `avyl:access-snapshot:v1:${userId}`,
        JSON.stringify({ userId, shopId, role: 'owner', verifiedAt, label }),
      );
      mocks.coordinateStartup.mockResolvedValueOnce(startup('NEEDS_VERIFICATION'));
      const rendered = renderProvider();
      await waitFor(() =>
        expect(screen.getByRole('status')).toHaveTextContent('NEEDS_VERIFICATION'),
      );
      expect(screen.getByTestId('projection-capability')).toHaveTextContent('false');
      expect(screen.getByTestId('enqueue-capability')).toHaveTextContent('false');
      expect(localStorage.getItem(`avyl:access-snapshot:v1:${userId}`)).toBeNull();
      rendered.unmount();
    }
  });

  it('signs out without deleting binding history or durable business rows', async () => {
    await localDatabase.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId,
      shopId,
      membershipId,
      role: 'owner',
      deviceId,
      enrollment: 'enrolled',
      verifiedAt: '2026-10-10T07:00:00.000Z',
      status: 'active',
      statusAt: '2026-10-10T07:00:00.000Z',
    });
    await localDatabase.deviceClock.put({
      id: deviceId,
      schemaVersion: 1,
      deviceId,
      lastObservedAt: '2026-10-10T08:00:00.000Z',
    });
    await localDatabase.syncMetadata.put({
      id: `device_identity:${shopId}`,
      shopId,
      updatedAt: '2026-10-10T08:00:00.000Z',
      value: deviceId,
    });
    await localDatabase.deviceStates.put({
      id: `${shopId}:${deviceId}`,
      shopId,
      deviceId,
      nextLocalSequence: 2,
      createdAt: '2026-10-10T08:00:00.000Z',
    });
    await localDatabase.outbox.put({ id: 'durable-outbox-row' } as never);
    await localDatabase.operationResults.put({ id: 'durable-result-row' } as never);
    await localDatabase.snapshots.put({ id: 'durable-snapshot-row' } as never);

    const rendered = renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    fireEvent.click(screen.getByRole('button', { name: 'Test sign out' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('SIGNED_OUT'));
    expect(await localDatabase.accountBindings.get('current')).toMatchObject({
      status: 'signed_out',
      verifiedAt: null,
      userId,
      membershipId,
      deviceId,
    });
    expect(await localDatabase.deviceClock.get(deviceId)).toMatchObject({
      lastObservedAt: '2026-10-10T08:00:00.000Z',
    });
    expect(await localDatabase.syncMetadata.get(`device_identity:${shopId}`)).toBeDefined();
    expect(await localDatabase.deviceStates.count()).toBe(1);
    expect(await localDatabase.outbox.get('durable-outbox-row')).toBeDefined();
    expect(await localDatabase.operationResults.get('durable-result-row')).toBeDefined();
    expect(await localDatabase.snapshots.get('durable-snapshot-row')).toBeDefined();
    expect(screen.getByTestId('projection-capability')).toHaveTextContent('false');
    expect(screen.getByTestId('enqueue-capability')).toHaveTextContent('false');
    await waitFor(() =>
      expect(rendered.queryClient.getQueryData(['private-test-data'])).toBeUndefined(),
    );
  });

  it('invalidates local authority before a failed Supabase signout and stays signed out', async () => {
    await localDatabase.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId,
      shopId,
      membershipId,
      role: 'worker',
      deviceId,
      enrollment: 'enrolled',
      verifiedAt: '2026-10-10T07:00:00.000Z',
      status: 'active',
      statusAt: '2026-10-10T07:00:00.000Z',
    });
    const signOut = vi.fn(async () => {
      expect(await localDatabase.accountBindings.get('current')).toMatchObject({
        status: 'signed_out',
        verifiedAt: null,
      });
      expect(await localDatabase.authContexts.get('current')).toMatchObject({
        userId: null,
        status: 'signed_out',
      });
      return { error: new Error('offline') };
    });
    (mocks.client.auth as { signOut: typeof signOut }).signOut = signOut;
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    fireEvent.click(screen.getByRole('button', { name: 'Test sign out' }));
    await waitFor(() => expect(screen.getByTestId('sign-out-error')).not.toHaveTextContent('none'));
    expect(screen.getByRole('status')).toHaveTextContent('SIGNED_OUT');
    expect(screen.getByTestId('projection-capability')).toHaveTextContent('false');
    expect(screen.getByTestId('enqueue-capability')).toHaveTextContent('false');
  });

  it('invalidates Actor A before publishing an A to B auth transition', async () => {
    await localDatabase.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId,
      shopId,
      membershipId,
      role: 'worker',
      deviceId,
      enrollment: 'enrolled',
      verifiedAt: '2026-10-10T07:00:00.000Z',
      status: 'active',
      statusAt: '2026-10-10T07:00:00.000Z',
    });
    mocks.coordinateStartup.mockResolvedValueOnce(startup('ONLINE_READY'));
    mocks.coordinateStartup.mockResolvedValueOnce(startup('NEEDS_VERIFICATION'));
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    const nextSession = { ...session, user: { ...session.user, id: otherUserId } } as Session;
    mocks.authCallback?.('SIGNED_IN', nextSession);
    await waitFor(async () => {
      expect(await localDatabase.authContexts.get('current')).toMatchObject({
        userId: otherUserId,
        status: 'authenticated',
        operationalState: 'unready',
      });
      expect(await localDatabase.accountBindings.get('current')).toMatchObject({
        userId,
        status: 'signed_out',
        verifiedAt: null,
      });
    });
    expect(screen.getByTestId('projection-capability')).toHaveTextContent('false');
    expect(screen.getByTestId('enqueue-capability')).toHaveTextContent('false');
  });

  it('does not publish a delayed Actor A READY result after the auth event switches to B', async () => {
    await localDatabase.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId,
      shopId,
      membershipId,
      role: 'worker',
      deviceId,
      enrollment: 'enrolled',
      verifiedAt: '2026-10-10T07:00:00.000Z',
      status: 'active',
      statusAt: '2026-10-10T07:00:00.000Z',
    });
    let finishA!: (value: ReturnType<typeof startup>) => void;
    mocks.coordinateStartup
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finishA = resolve;
          }),
      )
      .mockResolvedValueOnce(startup('NEEDS_VERIFICATION'));
    renderProvider();
    await waitFor(() => expect(mocks.coordinateStartup).toHaveBeenCalledTimes(1));
    mocks.authCallback?.('SIGNED_IN', {
      ...session,
      user: { ...session.user, id: otherUserId },
    } as Session);
    await waitFor(async () => {
      expect(await localDatabase.authContexts.get('current')).toMatchObject({
        userId: otherUserId,
        operationalState: 'unready',
      });
      expect(await localDatabase.accountBindings.get('current')).toMatchObject({
        userId,
        status: 'signed_out',
        verifiedAt: null,
      });
    });
    finishA(startup('ONLINE_READY'));
    await waitFor(() => expect(mocks.coordinateStartup).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('NEEDS_VERIFICATION'));
    expect(screen.getByTestId('account-context')).toHaveTextContent('none');
    expect(screen.getByTestId('projection-capability')).toHaveTextContent('false');
    expect(screen.getByTestId('enqueue-capability')).toHaveTextContent('false');
  });

  it('does not turn focus, online, or same-user token refresh into full startup', async () => {
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.coordinateStartup).toHaveBeenCalledOnce();
    mocks.authCallback?.('TOKEN_REFRESHED', session);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(mocks.coordinateStartup).toHaveBeenCalledOnce();
  });

  it('maps an auth-path database VersionError to app_update_required', async () => {
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    const versionError = Object.assign(new Error('Database version is newer.'), {
      name: 'VersionError',
    });
    vi.spyOn(localDatabaseModule, 'openLocalDatabase').mockRejectedValue(versionError);
    act(() => mocks.authCallback?.('SIGNED_IN', session));
    await waitFor(() =>
      expect(screen.getByTestId('access-state')).toHaveTextContent('app_update_required'),
    );
  });

  it('retries coordinated startup automatically after the pull lease delay', async () => {
    mocks.coordinateStartup
      .mockResolvedValueOnce({
        state: 'MEMBERSHIP_LOADING',
        capabilities: startupCapabilities('MEMBERSHIP_LOADING', 'worker'),
        account: null,
        session,
        pullResult: 'coordinated_elsewhere',
        diagnostic: 'pull_coordinating',
        retryAfterMs: 100,
      })
      .mockResolvedValueOnce(startup('ONLINE_READY', 'worker'));
    renderProvider();
    await waitFor(() => expect(mocks.coordinateStartup).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
  });
});
