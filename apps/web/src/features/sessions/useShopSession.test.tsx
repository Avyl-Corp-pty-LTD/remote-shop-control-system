import 'fake-indexeddb/auto';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localDatabase } from '../../data/local/database';

const mocks = vi.hoisted(() => ({
  access: {
    kind: 'offline_unverified',
    role: 'worker',
    shopId: 'shop-session-test',
    verifiedAt: '2026-10-05T00:00:00Z',
  } as {
    kind: 'offline_unverified' | 'worker_ready' | 'owner_ready';
    role: 'worker' | 'owner';
    shopId: string;
    verifiedAt?: string;
    membership?: { shopId: string; role: 'worker' | 'owner' };
  },
  account: { shopId: 'shop-session-test', role: 'worker' } as {
    shopId: string;
    role: string;
  } | null,
  capabilities: {
    canViewOperationalProjection: true,
    canSync: false,
    canUseCachedWorkerShell: true,
  } as {
    canViewOperationalProjection: boolean;
    canSync: boolean;
    canUseCachedWorkerShell: boolean;
  },
  clientState: { kind: 'configuration_error', message: 'not configured' } as
    | { kind: 'configuration_error'; message: string }
    | {
        kind: 'ready';
        client: { from: (table: string) => unknown; rpc: (name: string, args: object) => unknown };
      },
  remoteSession: null as null | {
    id: string;
    shop_id: string;
    state: 'open' | 'active' | 'closing' | 'closed';
    business_date: string;
    opened_at: string;
  },
  from: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    access: mocks.access,
    account: mocks.account,
    capabilities: mocks.capabilities,
  }),
}));
vi.mock('../../data/remote/client', () => ({ getSupabaseClient: () => mocks.clientState }));

import { useShopSession } from './useShopSession';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
function wrapper({ children }: { children: React.ReactNode }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

describe('useShopSession projection restoration', () => {
  beforeEach(async () => {
    onlineManager.setOnline(true);
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    mocks.access = {
      kind: 'offline_unverified',
      role: 'worker',
      shopId: 'shop-session-test',
      verifiedAt: '2026-10-05T00:00:00Z',
    };
    mocks.account = { shopId: 'shop-session-test', role: 'worker' };
    mocks.capabilities = {
      canViewOperationalProjection: true,
      canSync: false,
      canUseCachedWorkerShell: true,
    };
    mocks.clientState = { kind: 'configuration_error', message: 'not configured' };
    mocks.remoteSession = null;
    mocks.rpc.mockReset();
    await localDatabase.open();
    await localDatabase.sessions.clear();
    mocks.from.mockReset();
  });
  afterEach(async () => {
    await localDatabase.sessions.clear();
    localDatabase.close();
    queryClient.clear();
  });

  it('restores Dexie last-known session and keeps online query results out of canonical cache', async () => {
    await localDatabase.sessions.put({
      id: 'cached-session',
      shopId: 'shop-session-test',
      state: 'active',
      businessDate: '2026-10-05',
      openedAt: '2026-10-05T16:00:00Z',
      updatedAt: '2026-10-05T16:00:00Z',
      serverSyncedAt: '2026-10-05T16:00:00Z',
    });
    const { result, rerender } = renderHook(() => useShopSession(), { wrapper });
    await waitFor(() => expect(result.current.session?.id).toBe('cached-session'));
    expect(result.current.session?.state).toBe('active');
    expect(result.current.stale).toBe(true);

    const sessionQuery = {
      select: vi.fn(),
      eq: vi.fn(),
      neq: vi.fn(),
      order: vi.fn(),
      limit: vi.fn(),
      maybeSingle: vi.fn(),
    };
    sessionQuery.select.mockReturnValue(sessionQuery);
    sessionQuery.eq.mockReturnValue(sessionQuery);
    sessionQuery.neq.mockReturnValue(sessionQuery);
    sessionQuery.order.mockReturnValue(sessionQuery);
    sessionQuery.limit.mockReturnValue(sessionQuery);
    const historyQuery = {
      select: vi.fn(),
      eq: vi.fn(),
      order: vi.fn().mockResolvedValue({ data: [], error: null }),
    };
    historyQuery.select.mockReturnValue(historyQuery);
    historyQuery.eq.mockReturnValue(historyQuery);
    mocks.from.mockImplementation((table: string) =>
      table === 'shop_sessions' ? sessionQuery : historyQuery,
    );
    mocks.remoteSession = {
      id: 'server-session',
      shop_id: 'shop-session-test',
      state: 'active',
      business_date: '2026-10-06',
      opened_at: '2026-10-05T21:30:00Z',
    };
    sessionQuery.maybeSingle.mockResolvedValue({ data: mocks.remoteSession, error: null });
    mocks.clientState = {
      kind: 'ready',
      client: { from: mocks.from, rpc: mocks.rpc },
    };
    mocks.access = {
      kind: 'worker_ready',
      role: 'worker',
      shopId: 'shop-session-test',
      membership: { shopId: 'shop-session-test', role: 'worker' },
    };
    mocks.account = { shopId: 'shop-session-test', role: 'worker' };
    mocks.capabilities = {
      canViewOperationalProjection: true,
      canSync: true,
      canUseCachedWorkerShell: false,
    };
    rerender();
    await waitFor(() => expect(mocks.from).toHaveBeenCalled());
    await waitFor(() => expect(result.current.session?.id).toBe('server-session'));
    expect(result.current.session?.state).toBe('active');
    expect(result.current.stale).toBe(false);
    expect(await localDatabase.sessions.get('server-session')).toBeUndefined();
    expect(await localDatabase.sessions.get('cached-session')).toMatchObject({ state: 'active' });
  });

  it('retains an explicitly stale projection when the authoritative read fails', async () => {
    await localDatabase.sessions.put({
      id: 'cached-session',
      shopId: 'shop-session-test',
      state: 'active',
      businessDate: '2026-10-05',
      openedAt: '2026-10-05T16:00:00Z',
      updatedAt: '2026-10-05T16:00:00Z',
      serverSyncedAt: '2026-10-05T16:00:00Z',
    });
    const sessionQuery = {
      select: vi.fn(),
      eq: vi.fn(),
      neq: vi.fn(),
      order: vi.fn(),
      limit: vi.fn(),
      maybeSingle: vi.fn().mockResolvedValue({ data: null, error: new Error('offline') }),
    };
    sessionQuery.select.mockReturnValue(sessionQuery);
    sessionQuery.eq.mockReturnValue(sessionQuery);
    sessionQuery.neq.mockReturnValue(sessionQuery);
    sessionQuery.order.mockReturnValue(sessionQuery);
    sessionQuery.limit.mockReturnValue(sessionQuery);
    mocks.from.mockReturnValue(sessionQuery);
    mocks.clientState = {
      kind: 'ready',
      client: { from: mocks.from, rpc: mocks.rpc },
    };
    mocks.access = {
      kind: 'worker_ready',
      role: 'worker',
      shopId: 'shop-session-test',
      membership: { shopId: 'shop-session-test', role: 'worker' },
    };
    mocks.account = { shopId: 'shop-session-test', role: 'worker' };
    mocks.capabilities = {
      canViewOperationalProjection: true,
      canSync: true,
      canUseCachedWorkerShell: false,
    };
    const { result } = renderHook(() => useShopSession(), { wrapper });
    await waitFor(() => expect(result.current.stale).toBe(true));
    expect(result.current.session?.id).toBe('cached-session');
  });

  it('does not expose a cached closed session as the current offline session', async () => {
    await localDatabase.sessions.put({
      id: 'historical-session',
      shopId: 'shop-session-test',
      state: 'closed',
      businessDate: '2026-10-04',
      openedAt: '2026-10-04T16:00:00Z',
      updatedAt: '2026-10-04T18:00:00Z',
      serverSyncedAt: '2026-10-04T18:00:00Z',
    });
    const { result } = renderHook(() => useShopSession(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.session).toBeNull();
  });

  it('makes the latest closed session available to the Worker status view', async () => {
    await localDatabase.sessions.put({
      id: 'latest-closed-session',
      shopId: 'shop-session-test',
      state: 'closed',
      businessDate: '2026-10-05',
      openedAt: '2026-10-05T16:00:00Z',
      updatedAt: '2026-10-05T18:00:00Z',
      serverSyncedAt: '2026-10-05T18:00:00Z',
    });
    const { result } = renderHook(() => useShopSession({ includeClosed: true }), { wrapper });
    await waitFor(() => expect(result.current.session?.state).toBe('closed'));
    expect(result.current.session).toMatchObject({ id: 'latest-closed-session', state: 'closed' });
  });
});

describe('useShopSession actions', () => {
  const shopId = 'shop-session-test';
  const sessionId = 'current-session-id';

  function configureReady(
    session: typeof mocks.remoteSession = {
      id: sessionId,
      shop_id: shopId,
      state: 'active',
      business_date: '2026-10-05',
      opened_at: '2026-10-05T16:00:00Z',
    },
  ) {
    const sessionQuery = {
      select: vi.fn(),
      eq: vi.fn(),
      neq: vi.fn(),
      order: vi.fn(),
      limit: vi.fn(),
      maybeSingle: vi.fn().mockResolvedValue({ data: session, error: null }),
    };
    sessionQuery.select.mockReturnValue(sessionQuery);
    sessionQuery.eq.mockReturnValue(sessionQuery);
    sessionQuery.neq.mockReturnValue(sessionQuery);
    sessionQuery.order.mockReturnValue(sessionQuery);
    sessionQuery.limit.mockReturnValue(sessionQuery);
    const historyQuery = {
      select: vi.fn(),
      eq: vi.fn(),
      order: vi.fn().mockResolvedValue({ data: [], error: null }),
    };
    historyQuery.select.mockReturnValue(historyQuery);
    historyQuery.eq.mockReturnValue(historyQuery);
    mocks.from.mockImplementation((table: string) =>
      table === 'shop_sessions' ? sessionQuery : historyQuery,
    );
    mocks.access = {
      kind: 'worker_ready',
      role: 'worker',
      shopId,
      membership: { shopId, role: 'worker' },
    };
    mocks.account = { shopId, role: 'worker' };
    mocks.capabilities = {
      canViewOperationalProjection: true,
      canSync: true,
      canUseCachedWorkerShell: false,
    };
    mocks.clientState = { kind: 'ready', client: { from: mocks.from, rpc: mocks.rpc } };
  }

  beforeEach(async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    queryClient.clear();
    mocks.rpc.mockReset().mockResolvedValue({ data: null, error: null });
    mocks.from.mockReset();
    configureReady();
    await localDatabase.open();
    await localDatabase.sessions.clear();
  });

  it('opens with a newly generated UUID, the active shop, and no stale session ID', async () => {
    const generatedId = '9db2a00e-ea6e-4c04-8c37-a106c2fe0455';
    await localDatabase.sessions.put({
      id: 'unrelated-stale-session',
      shopId,
      state: 'closed',
      businessDate: '2026-10-04',
      openedAt: '2026-10-04T16:00:00Z',
      updatedAt: '2026-10-04T16:00:00Z',
      serverSyncedAt: '2026-10-04T16:00:00Z',
    });
    const uuid = vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(generatedId);
    const { result } = renderHook(() => useShopSession(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.run('open'));
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith('open_shop_session', {
        p_session_id: generatedId,
        p_shop_id: shopId,
      }),
    );
    expect(uuid).toHaveBeenCalledOnce();
    expect(mocks.rpc).not.toHaveBeenCalledWith(
      'open_shop_session',
      expect.objectContaining({
        p_session_id: 'unrelated-stale-session',
      }),
    );
    uuid.mockRestore();
  });

  it.each([
    ['session_already_open', 'A session is already open. Refresh to see its state.'],
    ['not_authorized', 'Shop access is no longer active.'],
  ])('keeps an open-session %s rejection canonical without retrying', async (code, message) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: code } });
    const { result } = renderHook(() => useShopSession(), { wrapper });
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await expect(result.current.runAsync('open')).rejects.toBeTruthy();
    });
    await waitFor(() => expect(result.current.error).toBe(message));
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.rpc).toHaveBeenCalledWith('open_shop_session', {
      p_session_id: expect.any(String),
      p_shop_id: shopId,
    });
  });

  it.each([
    ['activate', 'activate_shop_session'],
    ['begin_closing', 'begin_shop_closing_v2'],
    ['resume', 'resume_shop_trading'],
    ['close', 'close_shop_session'],
  ] as const)('%s sends the required session transition context to %s', async (action, rpcName) => {
    const { result } = renderHook(() => useShopSession(), { wrapper });
    await waitFor(() => expect(result.current.session?.id).toBe(sessionId));
    act(() =>
      action === 'resume' ? result.current.run('resume', sessionId, 3) : result.current.run(action),
    );
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith(
        rpcName,
        action === 'begin_closing'
          ? { p_session_id: sessionId, p_blind_contract: 3 }
          : action === 'resume'
            ? { p_session_id: sessionId, p_expected_closing_attempt_seq: 3 }
            : { p_session_id: sessionId },
      ),
    );
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['session_already_open', 'A session is already open. Refresh to see its state.'],
    ['illegal_transition', 'The session changed. Refresh and try again.'],
    ['close_blocked', 'The session cannot close yet.'],
    ['not_authorized', 'Shop access is no longer active.'],
    ['session_not_found', 'The session could not be updated. Check your connection and try again.'],
  ])('maps %s to its production user message', async (code, expectedMessage) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: code } });
    const { result } = renderHook(() => useShopSession(), { wrapper });
    await waitFor(() => expect(result.current.session?.id).toBe(sessionId));
    act(() => result.current.run('activate'));
    await waitFor(() => expect(result.current.error).toBe(expectedMessage));
  });

  it('does not call the RPC when run is invoked offline and surfaces the reconnect message', async () => {
    configureReady(null);
    mocks.capabilities = {
      canViewOperationalProjection: true,
      canSync: false,
      canUseCachedWorkerShell: true,
    };
    const { result } = renderHook(() => useShopSession(), { wrapper });
    act(() => result.current.run('open'));
    await waitFor(() => expect(result.current.error).toBe('Connect to make this change.'));
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('rejects Resume attempted offline and does not submit it after reconnect', async () => {
    configureReady({
      id: sessionId,
      shop_id: shopId,
      state: 'closing',
      business_date: '2026-10-05',
      opened_at: '2026-10-05T16:00:00Z',
    });
    mocks.access = {
      kind: 'owner_ready',
      role: 'owner',
      shopId,
      membership: { shopId, role: 'owner' },
    };
    mocks.account = { shopId, role: 'owner' };
    const { result } = renderHook(() => useShopSession(), { wrapper });
    await waitFor(() => expect(result.current.session?.state).toBe('closing'));

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    onlineManager.setOnline(false);
    act(() => result.current.run('resume', sessionId, 3));
    await new Promise((resolve) => setTimeout(resolve, 30));
    const immediateOfflineRejection =
      result.current.error === 'Connect to make this change.' && !result.current.busy;
    const resumeCalls = () =>
      mocks.rpc.mock.calls.filter(([name]) => name === 'resume_shop_trading').length;
    const callsBeforeReconnect = resumeCalls();

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    onlineManager.setOnline(true);
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect({
      immediateOfflineRejection,
      callsBeforeReconnect,
      callsAfterReconnect: resumeCalls(),
    }).toEqual({
      immediateOfflineRejection: true,
      callsBeforeReconnect: 0,
      callsAfterReconnect: 0,
    });
    expect(result.current.session?.state).toBe('closing');

    act(() => result.current.run('resume', sessionId, 3));
    await waitFor(() => expect(resumeCalls()).toBe(1));
    expect(resumeCalls()).toBe(1);
  });
});
