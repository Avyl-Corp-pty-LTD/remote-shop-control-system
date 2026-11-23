import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SignOutWorkInspection } from '../data/local/sign-out-inspection';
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
  inspectSignOutWork: vi.fn(
    async (): Promise<SignOutWorkInspection> => ({
      status: 'CLEAR' as 'CLEAR' | 'PENDING_SYNC' | 'LOCAL_RECOVERY_OR_ATTENTION',
      inspectionAvailable: true,
      unresolvedCount: 0,
      pendingSyncCount: 0,
      recoveryOrAttentionCount: 0,
    }),
  ),
  confirm: vi.fn(() => true),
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
      account:
        online || offline
          ? {
              role,
              shopId,
              userId: 'test-user',
              shopName: 'Test Shop',
              membershipId: 'test-membership',
              deviceId: 'test-device',
              verifiedAt: '2026-10-05T00:00:00Z',
            }
          : null,
      session: null,
      signIn: mocks.signIn,
      signOut: mocks.signOut,
      inspectSignOutWork: mocks.inspectSignOutWork,
      signOutError: null,
      retry: mocks.retry,
      applyConfirmedShopName: vi.fn(),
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

vi.mock('../routes/worker/worker-home-data', () => ({
  readWorkerHomeData: async () => ({
    cash: { sessionId: null, projectedCurrentCashCents: null },
    stock: { available: false, tracked: 0, outOfStock: 0 },
    work: {
      status: 'CLEAR',
      inspectionAvailable: true,
      unresolvedCount: 0,
      pendingSyncCount: 0,
      recoveryOrAttentionCount: 0,
    },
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
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  beforeEach(() => {
    mocks.access = { kind: 'unauthenticated' };
    mocks.signIn.mockReset();
    mocks.signIn.mockResolvedValue('invalid_credentials');
    mocks.signOut.mockReset();
    mocks.inspectSignOutWork.mockReset().mockResolvedValue({
      status: 'CLEAR',
      inspectionAvailable: true,
      unresolvedCount: 0,
      pendingSyncCount: 0,
      recoveryOrAttentionCount: 0,
    });
    mocks.confirm.mockReset().mockReturnValue(true);
    vi.stubGlobal('confirm', mocks.confirm);
  });

  it('shows the authentication restoration loading state', async () => {
    mocks.access = { kind: 'loading' };
    renderAt('/owner');
    expect(await screen.findByRole('heading', { name: 'Checking your access…' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Preparing your LUNA workspace.');
  });

  it('redirects unauthenticated protected navigation to sign in', async () => {
    renderAt('/owner');
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('keeps the Worker route behind the startup authority gate', async () => {
    mocks.access = { kind: 'loading' };
    renderAt('/worker');
    expect(await screen.findByRole('heading', { name: 'Starting LUNA…' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Today at/ })).not.toBeInTheDocument();
  });

  it('explains that a fresh sign-in needs internet access', async () => {
    mocks.access = { kind: 'offline_blocked' };
    renderAt('/worker');
    expect(
      await screen.findByRole('heading', { name: 'Internet needed to sign in' }),
    ).toBeInTheDocument();
  });

  it('shows only the resolved Owner or Worker surface', async () => {
    mocks.access = {
      kind: 'owner_ready',
      membership: { id: 'm1', shopId: 's1', shopName: 'Test Shop', role: 'owner', revokedAt: null },
    };
    const owner = renderAt('/owner');
    expect(
      await screen.findByRole('heading', { name: 'Shop Overview' }, { timeout: 5000 }),
    ).toBeInTheDocument();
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
    expect(
      await screen.findByRole('heading', { name: 'Today at Test Shop' }, { timeout: 5000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Shop Overview' })).not.toBeInTheDocument();
  });

  it('serves Account → Settings, its sections and the old Workers address in the real routes', async () => {
    const owner = {
      kind: 'owner_ready',
      membership: { id: 'm1', shopId: 's1', shopName: 'Test Shop', role: 'owner', revokedAt: null },
    };
    for (const [path, section] of [
      ['/owner/settings', 'Shop name'],
      ['/owner/settings/shop', 'Shop name'],
      ['/owner/settings/workers', 'Workers'],
      ['/owner/workers', 'Workers'],
    ] as const) {
      mocks.access = owner;
      const view = renderAt(path);
      expect(
        await screen.findByRole('heading', { level: 1, name: 'Settings' }, { timeout: 5000 }),
      ).toBeInTheDocument();
      expect(
        await screen.findByRole('heading', { level: 2, name: section }, { timeout: 5000 }),
      ).toBeInTheDocument();
      expect(screen.getByRole('navigation', { name: 'Settings sections' })).toBeInTheDocument();
      view.unmount();
    }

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
    renderAt('/owner/settings/workers');
    expect(await screen.findByRole('heading', { name: 'Today at Test Shop' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Settings' })).not.toBeInTheDocument();
  });

  it('serves Credit Customers and keeps the old Customers and Credit links in their sections', async () => {
    const owner = {
      kind: 'owner_ready',
      membership: { id: 'm1', shopId: 's1', shopName: 'Test Shop', role: 'owner', revokedAt: null },
    };
    for (const [path, section] of [
      ['/owner/credit-customers', 'Overview'],
      ['/owner/credit-customers/customers', 'Customers'],
      ['/owner/customers', 'Customers'],
      ['/owner/credit', 'Credit'],
    ] as const) {
      mocks.access = owner;
      const view = renderAt(path);
      expect(
        await screen.findByRole(
          'heading',
          { level: 1, name: 'Credit Customers' },
          { timeout: 5000 },
        ),
      ).toBeInTheDocument();
      const tabs = screen.getByRole('navigation', { name: 'Credit Customers sections' });
      expect(
        await within(tabs).findByRole(
          'link',
          { name: section, current: 'page' },
          { timeout: 5000 },
        ),
      ).toBeInTheDocument();
      view.unmount();
    }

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
    renderAt('/owner/credit-customers/credit');
    expect(await screen.findByRole('heading', { name: 'Today at Test Shop' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Credit Customers' })).not.toBeInTheDocument();
  });

  it('protects Financial Position as an Owner-only route', async () => {
    mocks.access = {
      kind: 'owner_ready',
      membership: { id: 'm1', shopId: 's1', shopName: 'Test Shop', role: 'owner', revokedAt: null },
    };
    const owner = renderAt('/owner/financial-position');
    expect(await screen.findByRole('heading', { name: 'Financial Position' })).toBeInTheDocument();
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
    renderAt('/owner/financial-position');
    expect(await screen.findByRole('heading', { name: 'Today at Test Shop' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Financial Position' })).not.toBeInTheDocument();
  });

  it('selects the prior verified shell offline and blocks fresh offline sign-in', async () => {
    mocks.access = {
      kind: 'offline_unverified',
      role: 'worker',
      shopId: 's1',
      verifiedAt: '2026-10-05T00:00:00Z',
    };
    renderAt('/worker');
    expect(await screen.findAllByText('Offline ready')).not.toHaveLength(0);
    expect(
      await screen.findByText('Saved work will sync when the internet returns.'),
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
    expect(await screen.findByRole('heading', { name: 'Today at Test Shop' })).toBeInTheDocument();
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
    expect(await screen.findByText('Enter your email address.')).toBeInTheDocument();
    expect(screen.getByLabelText('Email address')).toHaveAttribute('aria-invalid', 'true');

    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'person@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Password must be at least 10 characters.')).toBeInTheDocument();
    expect(mocks.signIn).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'long-enough-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Email or password is incorrect.')).toBeInTheDocument();
  });

  it('distinguishes offline sign-in failure and explicit configuration error', async () => {
    renderAt('/sign-in');
    mocks.signIn.mockResolvedValueOnce('offline');
    fireEvent.change(await screen.findByLabelText('Email address'), {
      target: { value: 'person@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'long-enough-password' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(
      await screen.findByText('You’re offline. Connect to the internet and try again.'),
    ).toBeInTheDocument();

    mocks.access = { kind: 'configuration_error', message: 'Missing configuration.' };
    renderAt('/sign-in');
    // Technical configuration detail stays out of the customer-facing page.
    expect(
      await screen.findByText(
        'LUNA isn’t configured on this device. Contact the person who set it up.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Missing configuration.')).not.toBeInTheDocument();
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
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(mocks.inspectSignOutWork).toHaveBeenCalledOnce();
    expect(mocks.confirm).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledOnce());
  });

  it('warns about pending sync and allows the user to stay signed in', async () => {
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
    mocks.inspectSignOutWork.mockResolvedValueOnce({
      status: 'PENDING_SYNC',
      inspectionAvailable: true,
      unresolvedCount: 2,
      pendingSyncCount: 2,
      recoveryOrAttentionCount: 0,
    });
    mocks.confirm.mockReturnValue(false);
    renderAt('/worker');
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/Some work is still waiting to sync \(2\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it('warns that Owner review may be required and still permits sign-out', async () => {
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
    mocks.inspectSignOutWork.mockResolvedValueOnce({
      status: 'LOCAL_RECOVERY_OR_ATTENTION',
      inspectionAvailable: true,
      unresolvedCount: 1,
      pendingSyncCount: 0,
      recoveryOrAttentionCount: 1,
    });
    mocks.confirm.mockReturnValue(true);
    renderAt('/worker');
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText(/Some work needs Owner review/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out anyway' }));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledOnce());
  });

  it('warns and remains safe when sign-out inspection has no current actor', async () => {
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
    mocks.inspectSignOutWork.mockResolvedValueOnce({
      status: 'LOCAL_RECOVERY_OR_ATTENTION',
      inspectionAvailable: false,
      unresolvedCount: null,
      pendingSyncCount: null,
      recoveryOrAttentionCount: null,
    });
    mocks.confirm.mockReturnValue(false);
    renderAt('/worker');
    fireEvent.click(await screen.findByRole('button', { name: 'Account' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText(/AVYL could not check saved work/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
    expect(mocks.signOut).not.toHaveBeenCalled();
  });
});

describe('LUNA system screens across the application shell', () => {
  afterEach(() => {
    cleanup();
  });
  beforeEach(() => {
    mocks.access = { kind: 'unauthenticated' };
    mocks.retry.mockReset();
  });

  function expectBranded(container: HTMLElement) {
    expect(container.querySelector('.luna-system-page')).not.toBeNull();
    expect(container.querySelector('img[src="/brand/luna/luna-symbol.png"]')).not.toBeNull();
    // Nothing unstyled, development-looking or carrying the retired product name.
    expect(container.querySelector('.placeholder')).toBeNull();
    expect(document.body.textContent).not.toMatch(/AVYL/u);
    expect(screen.queryByText('Remote Shop Control')).toBeNull();
  }

  it('shows a branded Page not found for an unknown route instead of silently redirecting', async () => {
    const { container } = renderAt('/definitely-not-a-page');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Sign in' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Go to LUNA home' })).toHaveAttribute('href', '/');
    expectBranded(container);
  });

  it('shows the same Page not found for an unknown path under /owner, even when signed in as an Owner', async () => {
    mocks.access = {
      kind: 'owner_ready',
      membership: { id: 'm1', shopId: 's1', shopName: 'Test Shop', role: 'owner', revokedAt: null },
    };
    const { container } = renderAt('/owner/not-a-real-page');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expectBranded(container);
    // A 404 never exposes the shop.
    expect(screen.queryByText('Test Shop')).toBeNull();
  });

  it.each([
    '/owner',
    '/owner/stock?view=costing',
    '/owner/cash/movements',
    '/owner/settings/workers',
  ])(
    'opening the protected Owner deep link %s shows only the branded access check while loading',
    async (path) => {
      mocks.access = { kind: 'loading' };
      const { container } = renderAt(path);
      expect(await screen.findByRole('heading', { name: 'Checking your access…' })).toBeVisible();
      expect(screen.getByRole('status')).toHaveTextContent('Preparing your LUNA workspace.');
      expectBranded(container);
      // No protected workspace, navigation, shop or account detail is rendered while authority is unknown.
      expect(screen.queryByRole('navigation')).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Shop Overview' })).toBeNull();
      expect(document.body.textContent).not.toMatch(/Test Shop|Owner home|Sign out/u);
    },
  );

  it.each(['/worker', '/worker/sale', '/worker/stock', '/worker/saved'])(
    'opening the protected Worker deep link %s shows only the branded startup while loading',
    async (path) => {
      mocks.access = { kind: 'loading' };
      const { container } = renderAt(path);
      expect(await screen.findByRole('heading', { name: 'Starting LUNA…' })).toBeVisible();
      expectBranded(container);
      expect(screen.queryByRole('heading', { name: /Today at/u })).toBeNull();
      expect(document.body.textContent).not.toMatch(/Test Shop/u);
    },
  );

  it.each([
    ['configuration_error', 'LUNA is not ready'],
    ['no_active_membership', 'Shop access ended'],
    ['revoked', 'Shop access ended'],
    ['ambiguous', 'Shop access needs attention'],
    ['account_changed', 'Checking this account'],
    ['needs_verification', 'LUNA could not finish checking this tablet'],
    ['local_state_incompatible', 'This tablet needs attention'],
    ['unsupported_browser', 'LUNA needs Chrome on this tablet'],
    ['app_update_required', 'Update LUNA before continuing'],
    ['storage_unavailable', 'LUNA cannot safely save work on this tablet'],
    ['fatal_startup_error', 'Something went wrong starting LUNA'],
    ['auth_failure', 'Please sign in again'],
    ['retryable_error', 'Could not check shop access'],
  ])(
    'the %s state ends in a branded LUNA screen, never an endless loading screen',
    async (kind, heading) => {
      mocks.access = { kind };
      const { container } = renderAt('/owner');
      expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
      expectBranded(container);
      expect(screen.queryByRole('heading', { name: 'Checking your access…' })).toBeNull();
      expect(container.querySelector('[aria-busy="true"]')).toBeNull();
    },
  );

  it('access-denied screens name no shop or person', async () => {
    mocks.access = { kind: 'revoked' };
    renderAt('/owner');
    await screen.findByRole('heading', { name: 'Shop access ended' });
    expect(document.body.textContent).not.toMatch(/Test Shop|@|owner@|worker@/u);
  });

  it('a failed access read offers Try again, which asks the app to re-check (no sign-out, no guess)', async () => {
    mocks.access = { kind: 'retryable_error', message: 'x' };
    renderAt('/owner');
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(mocks.retry).toHaveBeenCalledOnce();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it('an expired session offers a link to sign in and keeps the saved-work promise', async () => {
    mocks.access = { kind: 'auth_failure' };
    renderAt('/owner');
    const link = await screen.findByRole('link', { name: 'Go to sign in' });
    expect(link).toHaveAttribute('href', '/sign-in');
    expect(screen.getByText('Your saved work remains on this tablet.')).toBeInTheDocument();
  });

  it('a signed-in person on an unknown address can still sign out, through the inspected path', async () => {
    mocks.access = {
      kind: 'owner_ready',
      membership: { id: 'm1', shopId: 's1', shopName: 'Test Shop', role: 'owner', revokedAt: null },
    };
    renderAt('/owner/not-a-real-page');
    await screen.findByRole('heading', { name: 'Page not found' });
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /sign out/iu }));
    await waitFor(() => expect(mocks.inspectSignOutWork).toHaveBeenCalled());
  });

  it('someone who is not signed in sees no sign-out on an unknown address', async () => {
    renderAt('/not-a-real-page');
    await screen.findByRole('heading', { name: 'Page not found' });
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  });

  it('the old white "AVYL Digital Labs" page header never appears', async () => {
    mocks.access = { kind: 'retryable_error', message: 'x' };
    renderAt('/owner');
    await screen.findByRole('heading', { name: 'Could not check shop access' });
    expect(screen.queryByText('AVYL Digital Labs')).toBeNull();
  });
});
