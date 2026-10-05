import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Session } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccessProvider } from './AccessProvider';
import { useAccess } from './useAccess';

const mocks = vi.hoisted(() => ({ client: {} as Record<string, unknown> }));

vi.mock('../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: mocks.client }),
}));

const userId = 'user-1';
const session = {
  access_token: 'access-token',
  refresh_token: 'refresh-token',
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
const membership = {
  id: 'membership-1',
  shop_id: 'shop-1',
  role: 'owner',
  revoked_at: null,
  shops: { name: 'Local Shop' },
};

function TestAccess() {
  const { access, signOut, signOutError, signIn } = useAccess();
  const queryClient = useQueryClient();
  return (
    <>
      <p role="status">{access.kind}</p>
      <button onClick={() => void signOut()}>Test sign out</button>
      <button onClick={() => void signIn('owner@example.test', 'long-password')}>
        Test sign in
      </button>
      {signOutError && <p role="alert">{signOutError}</p>}
      <p data-testid="membership-cache">
        {String(Boolean(queryClient.getQueryData(['identity', 'memberships', userId])))}
      </p>
    </>
  );
}

function renderProvider() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AccessProvider>
        <TestAccess />
      </AccessProvider>
    </QueryClientProvider>,
  );
}

describe('AccessProvider session restoration', () => {
  beforeEach(() => {
    localStorage.clear();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    onlineManager.setOnline(true);
    mocks.client = {
      auth: {
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
        getSession: vi.fn(async () => ({ data: { session }, error: null })),
        signInWithPassword: vi.fn(),
        signOut: vi.fn(async () => ({ error: null })),
      },
      from: vi.fn(() => ({
        select: vi.fn(() => ({ eq: vi.fn(async () => ({ data: [membership], error: null })) })),
      })),
    };
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('restores the persisted session and resolves authoritative Owner membership', async () => {
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('owner_ready'));
    expect(
      (mocks.client as { auth: { getSession: ReturnType<typeof vi.fn> } }).auth.getSession,
    ).toHaveBeenCalledOnce();
  });

  it('uses an existing verified shell snapshot offline, without signing out', async () => {
    localStorage.setItem(
      `avyl:access-snapshot:v1:${userId}`,
      JSON.stringify({
        userId,
        shopId: 'shop-1',
        role: 'owner',
        verifiedAt: '2026-10-05T00:00:00Z',
      }),
    );
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('offline_unverified'));
    expect(localStorage.getItem(`avyl:access-snapshot:v1:${userId}`)).toContain('shop-1');
  });

  it('reports an authentication restoration failure separately from network failures', async () => {
    (
      mocks.client as { auth: { getSession: ReturnType<typeof vi.fn> } }
    ).auth.getSession.mockResolvedValue({
      data: { session: null },
      error: new Error('Saved session is invalid'),
    } as never);
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('auth_failure'));
  });

  it('blocks a fresh offline sign-in when no saved session exists', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    (
      mocks.client as { auth: { getSession: ReturnType<typeof vi.fn> } }
    ).auth.getSession.mockResolvedValue({
      data: { session: null },
      error: null,
    });
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('offline_blocked'));
  });

  it('uses local-only Supabase sign-out', async () => {
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('owner_ready'));
    fireEvent.click(screen.getByRole('button', { name: 'Test sign out' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('unauthenticated'));
    expect(
      (mocks.client as { auth: { signOut: ReturnType<typeof vi.fn> } }).auth.signOut,
    ).toHaveBeenCalledWith({ scope: 'local' });
    expect(localStorage.getItem(`avyl:access-snapshot:v1:${userId}`)).toBeNull();
  });

  it('retains authenticated state and access snapshot when local sign-out fails, then allows retry', async () => {
    const auth = (mocks.client as { auth: { signOut: ReturnType<typeof vi.fn> } }).auth;
    auth.signOut
      .mockResolvedValueOnce({ error: new Error('network unavailable') })
      .mockResolvedValueOnce({ error: null });
    renderProvider();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('owner_ready'));
    const snapshotKey = `avyl:access-snapshot:v1:${userId}`;
    await waitFor(() => expect(localStorage.getItem(snapshotKey)).toContain('shop-1'));
    fireEvent.click(screen.getByRole('button', { name: 'Test sign out' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Could not sign out. Check your connection and try again.',
      ),
    );
    expect(screen.getByRole('status')).toHaveTextContent('owner_ready');
    expect(localStorage.getItem(snapshotKey)).toContain('shop-1');
    expect(screen.getByTestId('membership-cache')).toHaveTextContent('true');
    fireEvent.click(screen.getByRole('button', { name: 'Test sign out' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('unauthenticated'));
    expect(localStorage.getItem(snapshotKey)).toBeNull();
    expect(screen.getByTestId('membership-cache')).toHaveTextContent('false');
    expect(auth.signOut).toHaveBeenCalledTimes(2);
  });
});
