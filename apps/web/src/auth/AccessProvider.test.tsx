import 'fake-indexeddb/auto';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import Dexie from 'dexie';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Session } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { startupCapabilities } from '@avyl/sync';
import { localDatabase } from '../data/local/database';
import {
  readPendingRegistration,
  writePendingRegistration,
} from '../features/setup/registration-session';
import * as localDatabaseModule from '../data/local/database';
import {
  beginDurableLogout,
  beginExplicitSignIn,
  completeExplicitSignIn,
  noteLiveAuthIdentity,
} from '../data/local/auth-context';
import { enqueueOperation } from '../data/local/outbox-repository';
import { enqueueAuthorizedTestOperation } from '../test/support/enqueue';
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
  authGeneration: 1,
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
    signIn,
    inspectSignOutWork,
    signOutError,
    applyConfirmedShopName,
  } = useAccess();
  const [inspection, setInspection] = useState('not_checked');
  const [signInResult, setSignInResult] = useState('not_started');
  const queryClient = useQueryClient();
  return (
    <>
      <p role="status">{startupState}</p>
      <p data-testid="access-state">{access.kind}</p>
      <p data-testid="projection-capability">{String(capabilities.canViewOperationalProjection)}</p>
      <p data-testid="enqueue-capability">{String(capabilities.canCreateOfflineOperation)}</p>
      <p data-testid="account-context">{currentAccount?.userId ?? 'none'}</p>
      <p data-testid="shop-name">{currentAccount?.shopName ?? 'none'}</p>
      <button onClick={() => applyConfirmedShopName(shopId, 'Renamed Shop')}>
        Test apply shop name
      </button>
      <button onClick={() => applyConfirmedShopName('other-shop', 'Wrong Shop')}>
        Test apply other shop name
      </button>
      <p data-testid="sign-out-error">{signOutError ?? 'none'}</p>
      <p data-testid="sign-out-inspection">{inspection}</p>
      <p data-testid="sign-in-result">{signInResult}</p>
      <p data-testid="private-cache">
        {String(Boolean(queryClient.getQueryData(['private-test-data'])))}
      </p>
      <button
        onClick={() => void inspectSignOutWork().then((result) => setInspection(result.status))}
      >
        Test inspect sign out
      </button>
      <button onClick={() => void signOut()}>Test sign out</button>
      <button
        onClick={() =>
          void signIn('worker@example.test', 'secret').then((result) => setSignInResult(result))
        }
      >
        Test sign in
      </button>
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
  localDatabase.close();
  await localDatabase.delete();
  await localDatabase.open();
}

describe('AccessProvider startup capabilities', () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    localStorage.clear();
    noteLiveAuthIdentity(userId);
    await clearLocalDatabase();
    await localDatabase.authContexts.put({
      id: 'current',
      schemaVersion: 1,
      userId,
      status: 'authenticated',
      generation: 1,
      operationalState: 'ready',
      logoutIntent: 'none',
      signInAttempt: null,
    });
    await localDatabase.accountBindings.put({
      id: 'current',
      schemaVersion: 1,
      userId,
      shopId,
      membershipId,
      role: 'owner',
      deviceId,
      enrollment: 'enrolled',
      verifiedAt: account.verifiedAt,
      status: 'active',
      statusAt: account.verifiedAt,
    });
    mocks.coordinateStartup.mockReset().mockResolvedValue(startup('ONLINE_READY'));
    mocks.syncUntilBlocked.mockReset().mockResolvedValue({ processed: 0, blockReason: 'empty' });
    mocks.refreshAndRebase.mockReset().mockResolvedValue({});
    mocks.client = {
      auth: {
        onAuthStateChange: vi.fn((callback: (event: string, session: Session | null) => void) => {
          mocks.authCallback = callback;
          return { data: { subscription: { unsubscribe: vi.fn() } } };
        }),
        getSession: vi.fn(async () => ({
          data: { session: null, subscription: null },
          error: null,
        })),
        signOut: vi.fn(async () => ({ error: null })),
        signInWithPassword: vi.fn(),
      },
    };
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    cleanup();
    document.getElementById('root')?.remove();
    delete document.documentElement.dataset.identityRevalidation;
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

  it('shows a server-confirmed shop name for this shop only, without re-running startup', async () => {
    mocks.coordinateStartup.mockResolvedValueOnce(startup('ONLINE_READY'));
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    expect(screen.getByTestId('shop-name')).toHaveTextContent('Local Shop');
    const runs = mocks.coordinateStartup.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Test apply other shop name' }));
    expect(screen.getByTestId('shop-name')).toHaveTextContent('Local Shop');
    fireEvent.click(screen.getByRole('button', { name: 'Test apply shop name' }));
    expect(screen.getByTestId('shop-name')).toHaveTextContent('Renamed Shop');
    expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY');
    expect(mocks.coordinateStartup).toHaveBeenCalledTimes(runs);
  });

  it('treats a server-confirmed new account with no membership as needing first-run, not re-verification', async () => {
    mocks.coordinateStartup.mockResolvedValueOnce({
      ...startup('NEEDS_VERIFICATION'),
      diagnostic: 'zero_membership_without_prior_binding',
    });
    const rendered = renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId('access-state')).toHaveTextContent('no_active_membership'),
    );
    expect(screen.getByTestId('projection-capability')).toHaveTextContent('false');
    expect(screen.getByTestId('enqueue-capability')).toHaveTextContent('false');
    rendered.unmount();

    mocks.coordinateStartup.mockResolvedValueOnce({
      ...startup('NEEDS_VERIFICATION'),
      diagnostic: 'membership_not_verified',
    });
    renderProvider();
    await waitFor(() =>
      expect(screen.getByTestId('access-state')).toHaveTextContent('needs_verification'),
    );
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
    const durableOperation = await enqueueAuthorizedTestOperation(
      enqueueOperation,
      localDatabase,
      {
        operationId: 'a5000000-0000-4000-8000-000000000001',
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId,
        actorId: userId,
        membershipId,
        shopSessionId: 'a5000000-0000-4000-8000-000000000002',
        dependencyIds: [],
        catalogueProductKinds: {
          'a5000000-0000-4000-8000-000000000003': 'physical',
        },
        payload: {
          saleId: 'a5000000-0000-4000-8000-000000000004',
          lines: [
            {
              lineId: 'a5000000-0000-4000-8000-000000000005',
              productId: 'a5000000-0000-4000-8000-000000000003',
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: 'a5000000-0000-4000-8000-000000000006',
              expectedLineTotalCents: '250',
            },
          ],
          payments: [
            {
              paymentId: 'a5000000-0000-4000-8000-000000000007',
              method: 'cash',
              amountCents: '250',
            },
          ],
        },
      },
      '2026-10-10T08:00:00.000Z',
    );
    await localDatabase.operationResults.put({ id: 'durable-result-row' } as never);
    await localDatabase.snapshots.put({ id: 'durable-snapshot-row' } as never);
    writePendingRegistration({ email: 'owner@example.test', fullName: 'Synthetic Owner' });

    const rendered = renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    fireEvent.click(screen.getByRole('button', { name: 'Test inspect sign out' }));
    await waitFor(() =>
      expect(screen.getByTestId('sign-out-inspection')).toHaveTextContent('PENDING_SYNC'),
    );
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
    expect(await localDatabase.outbox.get(durableOperation.id)).toMatchObject({
      deliveryState: 'QUEUED',
      actorId: userId,
    });
    expect(await localDatabase.operationResults.get('durable-result-row')).toBeDefined();
    expect(await localDatabase.snapshots.get('durable-snapshot-row')).toBeDefined();
    // An unfinished registration's email and name are purged with the other drafts.
    expect(readPendingRegistration()).toBeNull();
    expect(screen.getByTestId('projection-capability')).toHaveTextContent('false');
    expect(screen.getByTestId('enqueue-capability')).toHaveTextContent('false');
    await waitFor(() =>
      expect(rendered.queryClient.getQueryData(['private-test-data'])).toBeUndefined(),
    );
  });

  it('does not report logout complete before the first durable invalidation commits', async () => {
    vi.stubEnv('VITE_AVYL_E2E', 'true');
    const transaction = localDatabase.transaction.bind(localDatabase);
    let enterBoundary!: () => void;
    let releaseBoundary!: () => void;
    const boundaryStarted = new Promise<void>((resolve) => (enterBoundary = resolve));
    const boundaryGate = new Promise<void>((resolve) => (releaseBoundary = resolve));
    const signOut = mocks.client.auth as { signOut: ReturnType<typeof vi.fn> };
    const transactionSpy = vi.spyOn(localDatabase, 'transaction').mockImplementation((...args) => {
      enterBoundary();
      return Dexie.Promise.resolve(boundaryGate).then(() => transaction(...args));
    });
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    fireEvent.click(screen.getByRole('button', { name: 'Test sign out' }));
    await boundaryStarted;
    expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY');
    expect(await localDatabase.authContexts.get('current')).toMatchObject({
      userId,
      status: 'authenticated',
      logoutIntent: 'none',
    });
    expect(signOut.signOut).not.toHaveBeenCalled();
    releaseBoundary();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('SIGNED_OUT'));
    transactionSpy.mockRestore();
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
    await waitFor(async () => {
      expect((mocks.client.auth as { signOut: typeof signOut }).signOut).toHaveBeenCalled();
      expect(await localDatabase.authContexts.get('current')).toMatchObject({
        logoutIntent: 'complete',
      });
    });
    expect(screen.getByRole('status')).toHaveTextContent('SIGNED_OUT');
    expect(screen.getByTestId('projection-capability')).toHaveTextContent('false');
    expect(screen.getByTestId('enqueue-capability')).toHaveTextContent('false');
  });

  it('rejects same-user refresh and different-user sign-in callbacks while durable logout intent exists', async () => {
    vi.stubEnv('VITE_AVYL_E2E', 'true');
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    const before = (await localDatabase.authContexts.get('current'))!;
    const logout = await beginDurableLogout(localDatabase, new Date().toISOString(), {
      userId,
      generation: before.generation,
    });
    if (!logout) throw new Error('Logout invalidation did not commit.');

    act(() => mocks.authCallback?.('TOKEN_REFRESHED', session));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ACCOUNT_CHANGED'));
    expect(await localDatabase.authContexts.get('current')).toMatchObject({
      userId: null,
      status: 'signed_out',
      generation: logout.generation,
      operationalState: 'unready',
      logoutIntent: 'pending',
    });

    const differentUserSession = {
      ...session,
      user: { ...session.user, id: otherUserId },
    } as Session;
    act(() => mocks.authCallback?.('SIGNED_IN', differentUserSession));
    await waitFor(() =>
      expect(screen.getByTestId('enqueue-capability')).toHaveTextContent('false'),
    );
    expect(await localDatabase.authContexts.get('current')).toMatchObject({
      userId: null,
      status: 'signed_out',
      generation: logout.generation,
      operationalState: 'unready',
      logoutIntent: 'pending',
    });
    expect(await localDatabase.accountBindings.get('current')).toMatchObject({
      userId,
      status: 'signed_out',
      verifiedAt: null,
    });
    expect(mocks.coordinateStartup).toHaveBeenCalledOnce();
  });

  it('preserves a live explicit sign-in session when a stale passive callback is rejected', async () => {
    vi.stubEnv('VITE_AVYL_E2E', 'true');
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    const before = (await localDatabase.authContexts.get('current'))!;
    await beginDurableLogout(localDatabase, new Date().toISOString(), {
      userId,
      generation: before.generation,
    });
    const attemptId = crypto.randomUUID();
    await beginExplicitSignIn(localDatabase, attemptId, new Date().toISOString());
    localStorage.setItem('avyl-remote-shop-auth-v1', 'legitimate-new-sign-in-session');

    act(() =>
      mocks.authCallback?.('SIGNED_IN', {
        ...session,
        user: { ...session.user, id: otherUserId },
      } as Session),
    );
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ACCOUNT_CHANGED'));
    expect(await localDatabase.authContexts.get('current')).toMatchObject({
      userId: null,
      status: 'signed_out',
      logoutIntent: 'pending',
      signInAttempt: { attemptId },
      operationalState: 'unready',
    });
    expect(localStorage.getItem('avyl-remote-shop-auth-v1')).toBe('legitimate-new-sign-in-session');
    expect(mocks.coordinateStartup).toHaveBeenCalledOnce();
    expect(screen.getByTestId('enqueue-capability')).toHaveTextContent('false');
  });

  it('refuses passive adoption of a different actor without erasing session storage', async () => {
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
    const actorAOperation = await enqueueAuthorizedTestOperation(
      enqueueOperation,
      localDatabase,
      {
        operationId: 'a5000000-0000-4000-8000-000000000011',
        operationType: 'sale.create',
        payloadVersion: 2,
        shopId,
        actorId: userId,
        shopSessionId: 'a5000000-0000-4000-8000-000000000012',
        dependencyIds: [],
        catalogueProductKinds: {
          'a5000000-0000-4000-8000-000000000013': 'physical',
        },
        payload: {
          saleId: 'a5000000-0000-4000-8000-000000000014',
          lines: [
            {
              lineId: 'a5000000-0000-4000-8000-000000000015',
              productId: 'a5000000-0000-4000-8000-000000000013',
              pricingMode: 'fixed',
              quantityThousandths: '1000',
              priceId: 'a5000000-0000-4000-8000-000000000016',
              expectedLineTotalCents: '250',
            },
          ],
          payments: [
            {
              paymentId: 'a5000000-0000-4000-8000-000000000017',
              method: 'cash',
              amountCents: '250',
            },
          ],
        },
      },
      '2026-10-10T08:00:00.000Z',
    );
    mocks.coordinateStartup.mockResolvedValueOnce(startup('ONLINE_READY'));
    mocks.coordinateStartup.mockResolvedValueOnce(startup('NEEDS_VERIFICATION'));
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    const nextSession = { ...session, user: { ...session.user, id: otherUserId } } as Session;
    localStorage.setItem('avyl-remote-shop-auth-v1', 'new-sign-in-session');
    mocks.authCallback?.('SIGNED_IN', nextSession);
    await waitFor(async () => {
      expect(await localDatabase.authContexts.get('current')).toMatchObject({
        userId,
        status: 'authenticated',
        operationalState: 'ready',
      });
    });
    expect(screen.getByTestId('projection-capability')).toHaveTextContent('false');
    expect(screen.getByTestId('enqueue-capability')).toHaveTextContent('false');
    expect(localStorage.getItem('avyl-remote-shop-auth-v1')).toBe('new-sign-in-session');
    expect(await localDatabase.outbox.get(actorAOperation.id)).toMatchObject({
      actorId: userId,
      deliveryState: 'QUEUED',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Test inspect sign out' }));
    await waitFor(() =>
      expect(screen.getByTestId('sign-out-inspection')).toHaveTextContent('PENDING_SYNC'),
    );
    expect(document.body.textContent).not.toContain(actorAOperation.operationId);
  });

  it('uses the explicit controlled sign-in transaction as the sole exit from logout intent', async () => {
    vi.stubEnv('VITE_AVYL_E2E', 'true');
    const nextSession = { ...session, user: { ...session.user, id: otherUserId } } as Session;
    mocks.coordinateStartup.mockResolvedValue(startup('ONLINE_READY'));
    const signIn = vi.fn(async () => {
      const before = await localDatabase.authContexts.get('current');
      expect(before).toMatchObject({ userId: null, logoutIntent: 'pending' });
      mocks.authCallback?.('SIGNED_IN', nextSession);
      await Promise.resolve();
      expect(await localDatabase.authContexts.get('current')).toMatchObject({
        userId: null,
        status: 'signed_out',
        logoutIntent: 'pending',
      });
      return { data: { session: nextSession }, error: null };
    });
    (mocks.client.auth as { signInWithPassword: typeof signIn }).signInWithPassword = signIn;
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    mocks.coordinateStartup.mockResolvedValue(startup('NEEDS_VERIFICATION'));
    fireEvent.click(screen.getByRole('button', { name: 'Test sign in' }));
    await waitFor(async () => {
      expect(await localDatabase.authContexts.get('current')).toMatchObject({
        userId: otherUserId,
        status: 'authenticated',
        logoutIntent: 'none',
        signInAttempt: null,
        operationalState: 'unready',
        generation: 3,
      });
    });
    expect(signIn).toHaveBeenCalledOnce();
    (
      mocks.client.auth as {
        getSession: () => Promise<{
          data: { session: Session | null; subscription: null };
          error: null;
        }>;
      }
    ).getSession = async () => ({
      data: { session: nextSession, subscription: null },
      error: null,
    });
    mocks.authCallback?.('SIGNED_OUT', null);
    await waitFor(async () => {
      expect(await localDatabase.authContexts.get('current')).toMatchObject({
        userId: otherUserId,
        status: 'authenticated',
        logoutIntent: 'none',
      });
    });
  });

  it('preserves the winner session when a concurrent explicit sign-in attempt is refused', async () => {
    vi.stubEnv('VITE_AVYL_E2E', 'true');
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    const before = (await localDatabase.authContexts.get('current'))!;
    const logout = await beginDurableLogout(localDatabase, new Date().toISOString(), {
      userId,
      generation: before.generation,
    });
    if (!logout) throw new Error('Logout invalidation did not commit.');
    const winningAttemptId = crypto.randomUUID();
    await beginExplicitSignIn(localDatabase, winningAttemptId, new Date().toISOString());
    localStorage.setItem('avyl-remote-shop-auth-v1', 'winner-session-material');
    const winningContext = await localDatabase.authContexts.get('current');
    const signedOutBinding = await localDatabase.accountBindings.get('current');

    fireEvent.click(screen.getByRole('button', { name: 'Test sign in' }));
    await waitFor(() =>
      expect(screen.getByTestId('sign-in-result')).toHaveTextContent('auth_error'),
    );

    expect(
      (mocks.client.auth as { signInWithPassword: ReturnType<typeof vi.fn> }).signInWithPassword,
    ).not.toHaveBeenCalled();
    expect(await localDatabase.authContexts.get('current')).toEqual(winningContext);
    expect(await localDatabase.accountBindings.get('current')).toEqual(signedOutBinding);
    expect(await localDatabase.authContexts.get('current')).toMatchObject({
      userId: null,
      status: 'signed_out',
      generation: logout.generation,
      logoutIntent: 'pending',
      signInAttempt: { attemptId: winningAttemptId },
    });
    expect(localStorage.getItem('avyl-remote-shop-auth-v1')).toBe('winner-session-material');

    const winnerTransition = await completeExplicitSignIn(
      localDatabase,
      winningAttemptId,
      otherUserId,
      new Date().toISOString(),
    );
    expect(winnerTransition).toMatchObject({
      userId: otherUserId,
      status: 'authenticated',
      logoutIntent: 'none',
      operationalState: 'unready',
    });
  });

  it('erases stale auth material after failed sign-in when no other live attempt exists', async () => {
    vi.stubEnv('VITE_AVYL_E2E', 'true');
    const signIn = vi.fn(async () => ({
      data: { session: null },
      error: { message: 'invalid credentials' },
    }));
    (mocks.client.auth as { signInWithPassword: typeof signIn }).signInWithPassword = signIn;
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    localStorage.setItem('avyl-remote-shop-auth-v1', 'stale-session-material');

    fireEvent.click(screen.getByRole('button', { name: 'Test sign in' }));
    await waitFor(() =>
      expect(screen.getByTestId('sign-in-result')).not.toHaveTextContent('not_started'),
    );

    expect(signIn).toHaveBeenCalledOnce();
    expect(localStorage.getItem('avyl-remote-shop-auth-v1')).toBeNull();
    expect(await localDatabase.authContexts.get('current')).toMatchObject({
      userId: null,
      status: 'signed_out',
      logoutIntent: 'complete',
      signInAttempt: null,
    });
  });

  it('conceals stale Owner UI and clears sensitive query state after a silent generation change', async () => {
    mocks.coordinateStartup.mockResolvedValue(startup('ONLINE_READY'));
    const appRoot = document.createElement('div');
    appRoot.id = 'root';
    document.body.append(appRoot);
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ONLINE_READY'));
    expect(screen.getByTestId('private-cache')).toHaveTextContent('true');
    mocks.coordinateStartup.mockResolvedValue(startup('NEEDS_VERIFICATION'));

    // Model a second tab committing a different identity while all notifications are lost.
    await localDatabase.transaction(
      'rw',
      [localDatabase.authContexts, localDatabase.accountBindings],
      async () => {
        await localDatabase.authContexts.put({
          id: 'current',
          schemaVersion: 1,
          userId: otherUserId,
          status: 'authenticated',
          generation: 2,
          operationalState: 'unready',
          logoutIntent: 'none',
          signInAttempt: null,
        });
        await localDatabase.accountBindings.put({
          id: 'current',
          schemaVersion: 1,
          userId: otherUserId,
          shopId,
          membershipId,
          role: 'worker',
          deviceId,
          enrollment: 'enrolled',
          verifiedAt: null,
          status: 'active',
          statusAt: account.verifiedAt,
        });
      },
    );
    fireEvent.focus(window);
    expect(document.documentElement.dataset.identityRevalidation).toBe('pending');
    expect(appRoot).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTestId('access-state')).toHaveTextContent('owner_ready');
    await waitFor(() => expect(screen.getByTestId('private-cache')).toHaveTextContent('false'));
    expect(screen.getByTestId('account-context')).toHaveTextContent('none');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('NEEDS_VERIFICATION'));
    appRoot.remove();
  });

  it('does not publish a delayed Actor A READY result after a passive different-user event', async () => {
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
        userId,
        operationalState: 'ready',
      });
      expect(await localDatabase.accountBindings.get('current')).toMatchObject({
        userId,
        status: 'active',
        verifiedAt: account.verifiedAt,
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
    await localDatabase.accountBindings.update('current', { role: 'worker' });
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
