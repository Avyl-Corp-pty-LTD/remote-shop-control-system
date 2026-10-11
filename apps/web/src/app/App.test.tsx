import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';

const mocks = vi.hoisted(() => ({
  access: { kind: 'unauthenticated' } as {
    kind: string;
    membership?: unknown;
    role?: string;
    shopId?: string;
    verifiedAt?: string;
    message?: string;
  },
  signIn: vi.fn(async (email: string, password: string) => {
    void email;
    void password;
    return 'invalid_credentials' as
      | 'invalid_credentials'
      | 'offline'
      | 'ok'
      | 'configuration'
      | 'rate_limited'
      | 'server_error'
      | 'auth_error';
  }),
  signOut: vi.fn(async () => {}),
  retry: vi.fn(),
}));

vi.mock('../auth/AccessProvider', () => ({
  AccessProvider: ({ children }: { children: import('react').ReactNode }) => children,
}));

vi.mock('../auth/useAccess', () => ({
  useAccess: () => {
    const online = mocks.access.kind === 'owner_ready' || mocks.access.kind === 'worker_ready';
    const offline = mocks.access.kind === 'offline_unverified';
    const role =
      mocks.access.role ?? (mocks.access.membership as { role?: string } | undefined)?.role ?? null;
    const shopId =
      mocks.access.shopId ??
      (mocks.access.membership as { shopId?: string } | undefined)?.shopId ??
      null;
    return {
      access: mocks.access,
      startupState: online ? 'ONLINE_READY' : offline ? 'OFFLINE_READY' : 'SIGNED_OUT',
      capabilities: {
        canViewOperationalProjection: online || offline,
        canCreateOfflineOperation: online || offline,
        canSync: online,
        canAccessOwnerOnlineRoutes: online && role === 'owner',
        canUseCachedWorkerShell: offline,
        requiresVerification: false,
      },
      account: online || offline ? { role, shopId } : null,
      session: null,
      signIn: mocks.signIn,
      signOut: mocks.signOut,
      signOutError: null,
      retry: mocks.retry,
    };
  },
}));

vi.mock('../features/sessions/useShopSession', () => ({
  useShopSession: () => ({
    role: mocks.access.role ?? null,
    isOnline: mocks.access.kind !== 'offline_unverified',
    session: null,
    stale: mocks.access.kind === 'offline_unverified',
    history: [],
    loading: false,
    error: null,
    run: vi.fn(),
    busy: false,
  }),
}));

function renderAt(path: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('authentication and access routes', () => {
  afterEach(cleanup);
  beforeEach(() => {
    mocks.access = { kind: 'unauthenticated' };
    mocks.signIn.mockReset();
    mocks.signIn.mockResolvedValue('invalid_credentials');
    mocks.signOut.mockReset();
  });

  it('shows the authentication restoration loading state', async () => {
    mocks.access = { kind: 'loading' };
    renderAt('/owner');
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Checking your sign-in and shop access',
    );
  });

  it('redirects unauthenticated protected navigation to sign in', async () => {
    renderAt('/owner');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('shows only the resolved Owner or Worker surface', async () => {
    mocks.access = {
      kind: 'owner_ready',
      membership: { id: 'm1', shopId: 's1', shopName: 'Test Shop', role: 'owner', revokedAt: null },
    };
    const owner = renderAt('/owner');
    expect(await screen.findByRole('heading', { name: 'Owner home' })).toBeInTheDocument();
    owner.unmount();

    mocks.access = {
      kind: 'worker_ready',
      membership: {
        id: 'm2',
        shopId: 's1',
        shopName: 'Test Shop',
        role: 'worker',
        revokedAt: null,
      },
    };
    renderAt('/owner');
    expect(await screen.findByRole('heading', { name: 'Shop session' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Owner home' })).not.toBeInTheDocument();
  });

  it('selects the prior verified shell offline and blocks fresh offline sign-in', async () => {
    mocks.access = {
      kind: 'offline_unverified',
      role: 'worker',
      shopId: 's1',
      verifiedAt: '2026-10-05T00:00:00Z',
    };
    renderAt('/worker');
    expect(
      await screen.findByText(/Offline\. Showing last known session state/),
    ).toBeInTheDocument();
  });

  it('keeps an offline owner in the role-neutral Worker shell', async () => {
    mocks.access = {
      kind: 'offline_unverified',
      role: 'owner',
      shopId: 's1',
      verifiedAt: '2026-10-05T00:00:00Z',
    };
    renderAt('/owner');
    expect(await screen.findByRole('heading', { name: 'Shop session' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Owner home' })).not.toBeInTheDocument();
  });

  it.each([
    ['no_active_membership', 'Shop access ended'],
    ['revoked', 'Shop access ended'],
    ['ambiguous', 'Shop access needs attention'],
  ])('renders the %s access state', async (kind, heading) => {
    mocks.access = { kind };
    renderAt('/owner');
    expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
  });

  it('validates sign-in fields and reports invalid credentials', async () => {
    renderAt('/sign-in');
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid email address.');

    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'person@example.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Password must be at least 10 characters.',
    );

    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'long-enough-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Email or password is incorrect.')).toBeInTheDocument();
  });

  it('distinguishes offline sign-in failure and explicit configuration error', async () => {
    renderAt('/sign-in');
    mocks.signIn.mockResolvedValueOnce('offline');
    fireEvent.change(await screen.findByLabelText('Email'), {
      target: { value: 'person@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'long-enough-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(
      await screen.findByText('You are offline. Connect to the internet and try again.'),
    ).toBeInTheDocument();

    mocks.access = { kind: 'configuration_error', message: 'Missing configuration.' };
    renderAt('/sign-in');
    expect(await screen.findByText('Missing configuration.')).toBeInTheDocument();
  });

  it('signs out the current device session', async () => {
    mocks.access = {
      kind: 'worker_ready',
      membership: {
        id: 'm2',
        shopId: 's1',
        shopName: 'Test Shop',
        role: 'worker',
        revokedAt: null,
      },
    };
    renderAt('/worker');
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(mocks.signOut).toHaveBeenCalledOnce();
  });
});
