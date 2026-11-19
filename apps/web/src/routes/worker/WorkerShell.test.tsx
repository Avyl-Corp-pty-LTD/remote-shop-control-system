import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SignOutWorkInspection } from '../../data/local/sign-out-inspection';

const mocks = vi.hoisted(() => ({
  startupState: 'ONLINE_READY',
  role: 'worker' as 'worker' | 'owner',
  shopName: 'Test Shop' as string | undefined,
  session: null as null | { id: string; state: string; businessDate: string },
  sessionLoading: false,
  sessionStale: false,
  inspection: null as SignOutWorkInspection | null,
  inspect: vi.fn(),
  syncing: false,
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    startupState: mocks.startupState,
    capabilities: { canCreateOfflineOperation: true, canViewOperationalProjection: true },
    account: {
      userId: '20000000-0000-4000-8000-000000000001',
      shopId: '10000000-0000-4000-8000-000000000001',
      role: mocks.role,
      shopName: mocks.shopName,
    },
    inspectSignOutWork: vi.fn(),
    signOut: vi.fn(),
    signOutError: null,
  }),
}));
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: (options: { includeClosed?: boolean }) => {
    if (options.includeClosed !== true) throw new Error('The shell must read closed sessions.');
    return { session: mocks.session, loading: mocks.sessionLoading, stale: mocks.sessionStale };
  },
}));
vi.mock('../../data/local/database', () => ({ localDatabase: {} }));
vi.mock('../../data/local/sign-out-inspection', () => ({
  inspectCurrentActorSignOutWork: (...args: unknown[]) => {
    mocks.inspect(...args);
    return Promise.resolve(mocks.inspection);
  },
}));
vi.mock('../../offline/sync-coordinator', () => ({ isSyncPassInFlight: () => mocks.syncing }));

import { WorkerShell } from './WorkerShell';

// jsdom has <dialog> but not its modal API; mirror the browser's open-attribute behaviour.
if (!HTMLDialogElement.prototype.showModal) {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
    this.dispatchEvent(new Event('close'));
  };
}

const sessionId = '30000000-0000-4000-8000-000000000001';
const clear: SignOutWorkInspection = {
  status: 'CLEAR',
  inspectionAvailable: true,
  unresolvedCount: 0,
  pendingSyncCount: 0,
  recoveryOrAttentionCount: 0,
};

function renderShell(path = '/worker', surface: 'branded' | 'task' = 'task') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <WorkerShell surface={surface}>
        <h1>Page body</h1>
      </WorkerShell>
    </MemoryRouter>,
  );
}

function sidebar() {
  return screen.getByRole('navigation', { name: 'Worker navigation' });
}

describe('LUNA Worker shell', () => {
  beforeEach(() => {
    mocks.startupState = 'ONLINE_READY';
    mocks.role = 'worker';
    mocks.shopName = 'Test Shop';
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-11-19' };
    mocks.sessionLoading = false;
    mocks.sessionStale = false;
    mocks.inspection = clear;
    mocks.inspect.mockReset();
    mocks.syncing = false;
  });
  afterEach(cleanup);

  it('shows the LUNA logo, shop identity and a permanently labelled navigation', () => {
    renderShell();
    expect(screen.getAllByRole('img', { name: 'LUNA home' }).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Test Shop').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Worker').length).toBeGreaterThan(0);
    const links = within(sidebar()).getAllByRole('link');
    // Every destination is a labelled link: text is visible, never an icon-only rail.
    for (const link of links) expect(link.textContent?.trim()).not.toBe('');
    expect(within(sidebar()).getByRole('link', { name: 'Home' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getByRole('main')).toHaveAttribute('id', 'worker-main');
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveAttribute(
      'href',
      '#worker-main',
    );
  });

  it.each([
    ['/worker/register-customer', 'Customers & Credit'],
    ['/worker/repayment', 'Customers & Credit'],
    ['/worker/customers', 'Customers & Credit'],
    ['/worker/refunds', 'Refunds'],
    ['/worker/stock-count', 'Operations'],
    ['/worker/expense', 'Operations'],
    ['/worker/sale', 'New Sale'],
  ])('marks the owning destination current for %s', (path, label) => {
    renderShell(path);
    const current = within(sidebar())
      .getAllByRole('link')
      .filter((link) => link.getAttribute('aria-current') === 'page');
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveTextContent(label);
  });

  it('never offers Owner-only destinations', () => {
    renderShell();
    expect(
      screen.queryByRole('link', {
        name: /catalogue|prices|analytics|financial|reports|attention|settings|costing/i,
      }),
    ).not.toBeInTheDocument();
    for (const link of screen.getAllByRole('link'))
      expect(link.getAttribute('href') ?? '').not.toMatch(/^\/owner/);
  });

  it('reads the shop name from the authorized account, never a placeholder', () => {
    mocks.shopName = 'Mama Thandi’s Spaza and General Dealer — Khayelitsha Site C';
    renderShell();
    const names = screen.getAllByText(mocks.shopName);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) expect(name).toHaveAttribute('title', mocks.shopName);
    expect(screen.queryByText('Shop', { exact: true })).not.toBeInTheDocument();
  });

  it('states the session from the authoritative session reader', () => {
    renderShell();
    expect(screen.getByRole('status', { name: 'Shop status: Shop open' })).toBeInTheDocument();
    expect(screen.getByRole('status', { name: 'Connection: Online' })).toBeInTheDocument();
  });

  it('labels a stale session as the last saved status and an unread one as unavailable', () => {
    mocks.sessionStale = true;
    renderShell();
    expect(
      screen.getByRole('status', { name: 'Shop status: Shop open (last saved)' }),
    ).toBeInTheDocument();
    cleanup();
    mocks.session = null;
    renderShell();
    expect(
      screen.getByRole('status', { name: 'Shop status: Shop status unavailable' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Shop closed')).not.toBeInTheDocument();
  });

  it('shows checking while the first session read is in flight', () => {
    mocks.session = null;
    mocks.sessionLoading = true;
    renderShell();
    expect(screen.getByRole('status', { name: 'Shop status: Checking shop…' })).toBeInTheDocument();
  });

  it('describes offline as offline-ready without claiming the server accepted anything', async () => {
    mocks.startupState = 'OFFLINE_READY';
    mocks.inspection = {
      ...clear,
      status: 'PENDING_SYNC',
      pendingSyncCount: 3,
      unresolvedCount: 3,
    };
    renderShell();
    expect(screen.getByRole('status', { name: 'Connection: Offline ready' })).toBeInTheDocument();
    const sync = await screen.findByRole('link', { name: /3 waiting to sync/ });
    expect(sync).toHaveAttribute('href', '/worker/saved');
    expect(document.body.textContent).not.toMatch(/synced|accepted|recorded by the server/i);
  });

  it('puts work needing attention ahead of work waiting to sync', async () => {
    mocks.inspection = {
      ...clear,
      status: 'LOCAL_RECOVERY_OR_ATTENTION',
      pendingSyncCount: 2,
      recoveryOrAttentionCount: 1,
    };
    renderShell();
    expect(await screen.findByRole('link', { name: /1 needs attention/ })).toBeInTheDocument();
  });

  it('says saved work was not checked when the tablet inspection is unavailable', async () => {
    mocks.inspection = {
      ...clear,
      status: 'LOCAL_RECOVERY_OR_ATTENTION',
      inspectionAvailable: false,
    };
    renderShell();
    expect(await screen.findByRole('link', { name: /Saved work not checked/ })).toBeInTheDocument();
    expect(screen.queryByText('Nothing waiting to sync')).not.toBeInTheDocument();
  });

  it('re-reads saved work when an operation is enqueued', async () => {
    renderShell();
    await screen.findByText('Nothing waiting to sync');
    mocks.inspection = { ...clear, status: 'PENDING_SYNC', pendingSyncCount: 1 };
    act(() => {
      window.dispatchEvent(new Event('avyl:operation-enqueued'));
    });
    expect(await screen.findByText('1 waiting to sync')).toBeInTheDocument();
  });

  it('keeps New Sale one tap away, and Resume closing instead while the shop is closing', () => {
    renderShell('/worker/refunds');
    expect(
      within(screen.getByRole('banner')).getByRole('link', { name: 'New Sale' }),
    ).toHaveAttribute('href', '/worker/sale');
    cleanup();
    mocks.session = { id: sessionId, state: 'closing', businessDate: '2026-11-19' };
    renderShell('/worker/refunds');
    const banner = screen.getByRole('banner');
    expect(within(banner).getByRole('link', { name: 'Resume closing' })).toHaveAttribute(
      'href',
      '/worker/operations#closing',
    );
    expect(within(banner).queryByRole('link', { name: 'New Sale' })).not.toBeInTheDocument();
  });

  it('does not repeat the New Sale shortcut on the sale page itself', () => {
    renderShell('/worker/sale');
    expect(
      within(screen.getByRole('banner')).queryByRole('link', { name: 'New Sale' }),
    ).not.toBeInTheDocument();
  });

  it('opens a labelled drawer, closes it, and returns focus to the menu button', async () => {
    renderShell('/worker/refunds');
    const menu = screen.getByRole('button', { name: 'Menu' });
    expect(menu).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(menu);
    expect(menu).toHaveAttribute('aria-expanded', 'true');
    const drawerNav = screen.getByRole('navigation', { name: 'Worker menu navigation' });
    expect(within(drawerNav).getByRole('link', { name: 'Refunds' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(within(drawerNav).getByRole('link', { name: 'Customers & Credit' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close menu' }));
    expect(screen.queryByRole('navigation', { name: 'Worker menu navigation' })).toBeNull();
    await waitFor(() => expect(menu).toHaveFocus());
  });

  it('closes the drawer on Escape (dialog cancel) and after choosing a destination', () => {
    renderShell('/worker/refunds');
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    const dialog = document.getElementById('worker-drawer')!;
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(screen.queryByRole('navigation', { name: 'Worker menu navigation' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
    fireEvent.click(
      within(screen.getByRole('navigation', { name: 'Worker menu navigation' })).getByRole('link', {
        name: 'Home',
      }),
    );
    expect(screen.queryByRole('navigation', { name: 'Worker menu navigation' })).toBeNull();
  });

  it('uses the branded backdrop only on branded surfaces', () => {
    const { container } = renderShell('/worker', 'branded');
    expect(container.querySelector('.worker-app')).toHaveAttribute('data-surface', 'branded');
    expect(container.querySelector('.worker-backdrop')).not.toBeNull();
    cleanup();
    const task = renderShell('/worker/sale');
    expect(task.container.querySelector('.worker-app')).toHaveAttribute('data-surface', 'task');
    expect(task.container.querySelector('.worker-backdrop')).toBeNull();
  });

  it('labels an Owner using the cached Worker shell offline', () => {
    mocks.role = 'owner';
    renderShell();
    expect(screen.getAllByText('Owner · offline').length).toBeGreaterThan(0);
  });
});
