import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerHomeData } from './worker-home-data';
import WorkerHomePage from './WorkerHomePage';
import { savedItemStatusForTest } from '../../test/support/saved-item-status';

const mocks = vi.hoisted(() => ({
  startupState: 'ONLINE_READY',
  shopId: '10000000-0000-4000-8000-000000000001',
  userId: '20000000-0000-4000-8000-000000000001',
  session: null as null | {
    id: string;
    state: 'open' | 'active' | 'closing' | 'closed';
    businessDate: string;
  },
  sessionLoading: false,
  sessionStale: false,
  homeData: null as WorkerHomeData | null,
  dataRead: vi.fn(),
  inspectSignOutWork: vi.fn(),
  signOut: vi.fn(),
  retry: vi.fn(),
  syncing: false,
  stockVisibility: 'VISIBLE_CONFIRMED_ACTIVE' as string,
  runAsync: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    access: {
      kind: mocks.startupState === 'OFFLINE_READY' ? 'offline_unverified' : 'worker_ready',
    },
    startupState: mocks.startupState,
    capabilities: { canCreateOfflineOperation: true, canViewOperationalProjection: true },
    account: {
      userId: mocks.userId,
      shopId: mocks.shopId,
      membershipId: 'membership',
      role: 'worker',
      deviceId: 'device',
      shopName: 'Test Shop',
      verifiedAt: '2026-10-10T08:00:00.000Z',
    },
    inspectSignOutWork: mocks.inspectSignOutWork,
    signOut: mocks.signOut,
    signOutError: null,
    retry: mocks.retry,
  }),
}));

vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: (options: { includeClosed?: boolean }) => {
    if (options.includeClosed !== true) throw new Error('Worker Home must read closed sessions.');
    return {
      session: mocks.session,
      loading: mocks.sessionLoading,
      stale: mocks.sessionStale,
      isOnline: mocks.startupState === 'ONLINE_READY',
      busy: false,
      error: null,
      runAsync: mocks.runAsync,
    };
  },
}));
vi.mock('../../features/inventory/useWorkerStockVisibility', () => ({
  useWorkerStockVisibility: () => ({ state: mocks.stockVisibility }),
}));

vi.mock('../../data/local/database', () => ({ localDatabase: {} }));
vi.mock('../../offline/sync-coordinator', () => ({ isSyncPassInFlight: () => mocks.syncing }));
vi.mock('./worker-home-data', () => ({
  readWorkerHomeData: (...args: unknown[]) => {
    mocks.dataRead(...args);
    return mocks.homeData ? Promise.resolve(mocks.homeData) : Promise.resolve(null);
  },
}));

const shopId = '10000000-0000-4000-8000-000000000001';
const sessionId = '30000000-0000-4000-8000-000000000001';
const inspection = {
  status: 'CLEAR',
  inspectionAvailable: true,
  unresolvedCount: 0,
  pendingSyncCount: 0,
  recoveryOrAttentionCount: 0,
} as const;

function operationalData(overrides: Partial<WorkerHomeData> = {}): WorkerHomeData {
  return {
    projectionAvailable: true,
    cash: {
      sessionId,
      projectedCurrentCashCents: '12345',
      currentUnresolvedCashCents: '0',
      historicalUnresolvedCashCents: '0',
    },
    unfinishedExpenseDrafts: 0,
    stock: { available: true, tracked: 2, outOfStock: 1 },
    work: inspection,
    savedItems: [],
    savedItemStatuses: [],
    ...overrides,
  } as WorkerHomeData;
}

function renderWorkerHome() {
  return render(
    <MemoryRouter>
      <WorkerHomePage />
    </MemoryRouter>,
  );
}

describe('Worker operational Home', () => {
  beforeEach(() => {
    mocks.startupState = 'ONLINE_READY';
    mocks.shopId = shopId;
    mocks.userId = '20000000-0000-4000-8000-000000000001';
    mocks.session = null;
    mocks.sessionLoading = false;
    mocks.sessionStale = false;
    mocks.homeData = operationalData();
    mocks.dataRead.mockReset();
    mocks.inspectSignOutWork.mockReset().mockResolvedValue(inspection);
    mocks.signOut.mockReset().mockResolvedValue(undefined);
    mocks.retry.mockReset();
    mocks.syncing = false;
    mocks.stockVisibility = 'VISIBLE_CONFIRMED_ACTIVE';
    mocks.runAsync.mockReset().mockResolvedValue(undefined);
  });
  afterEach(cleanup);

  it('renders a Worker shell with Home, unavailable New sale, and Account navigation', async () => {
    renderWorkerHome();
    expect(screen.getByRole('heading', { name: 'Today at Test Shop' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Worker navigation' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Account' })).toBeInTheDocument();
    // The shell always links to New Sale; the Sale page itself decides whether a sale may start.
    expect(
      within(screen.getByRole('navigation', { name: 'Worker navigation' })).getByRole('link', {
        name: 'New Sale',
      }),
    ).toHaveAttribute('href', '/worker/sale');
    expect(screen.getAllByRole('button', { name: 'New sale' }).length).toBe(1);
    expect(
      screen
        .getAllByRole('button', { name: 'New sale' })
        .every((button) => button.hasAttribute('disabled')),
    ).toBe(true);
    expect(
      screen.queryByRole('link', { name: /catalogue|prices|users|recovery|analytics/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /catalogue/i })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(mocks.dataRead).toHaveBeenCalledWith(
        {},
        shopId,
        mocks.inspectSignOutWork,
        mocks.userId,
      ),
    );
  });

  // Sprint 13.4 §6.1 replaces the one-line state text with the §8.3.3 chip and status sentence;
  // the list stays minimal and plain-language, and each row now links to its detail screen.
  it('shows a minimal plain-language list of the current Worker saved items', async () => {
    const item = savedItemStatusForTest();
    mocks.homeData = operationalData({ savedItemStatuses: [item] });
    renderWorkerHome();
    expect(await screen.findByRole('heading', { name: 'Your saved items' })).toBeInTheDocument();
    expect(await screen.findByText('Sale')).toBeInTheDocument();
    expect(screen.getByText('R12.00')).toBeInTheDocument();
    expect(screen.getByText('Saved on this tablet')).toBeInTheDocument();
    expect(screen.getByText('Waiting to send. Do not enter it again.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Sale, Saved on this tablet' })).toHaveAttribute(
      'href',
      `/worker/saved/${item.operationId}`,
    );
  });

  it('§6.4 the attention card counts persistent faults and links to the first such item', async () => {
    const faulted = savedItemStatusForTest({
      operationId: '40000000-0000-4000-8000-0000000000f1',
      deliveryState: 'DELIVERED',
      businessOutcome: 'ACCEPTED',
      headline: 'integrity_alarm',
      claimConflict: true,
    });
    mocks.homeData = operationalData({
      work: { ...inspection, recoveryOrAttentionCount: 1 },
      savedItemStatuses: [savedItemStatusForTest(), faulted],
    });
    renderWorkerHome();
    expect(
      await screen.findByText('2 items need review. Do not enter them again.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View items' })).toHaveAttribute(
      'href',
      `/worker/saved/${faulted.operationId}`,
    );
  });

  it('maps ACTIVE to Shop open and enables the real sale flow after local data is ready', async () => {
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
    renderWorkerHome();
    expect(screen.getAllByText('Shop open').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Online').length).toBeGreaterThan(0);
    expect(await screen.findByText('R123.45')).toBeInTheDocument();
    expect(screen.getByText('out of stock')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getAllByRole('link', { name: 'New sale' })).toHaveLength(1);
      expect(
        screen
          .getAllByRole('link', { name: 'New sale' })
          .every((link) => link.getAttribute('href') === '/worker/sale'),
      ).toBe(true);
    });
  });

  it('makes receiving and emergency purchase routes discoverable only with a current online session', async () => {
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
    renderWorkerHome();
    expect(await screen.findByRole('link', { name: 'Receive delivery' })).toHaveAttribute(
      'href',
      '/worker/receive',
    );
    expect(screen.getByRole('link', { name: 'Record emergency purchase' })).toHaveAttribute(
      'href',
      '/worker/emergency',
    );

    cleanup();
    mocks.session = null;
    renderWorkerHome();
    expect(screen.getByRole('button', { name: 'Receive delivery' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Record emergency purchase' })).toBeDisabled();
    expect(
      screen.getByText('Open and start the shop session before using these actions.'),
    ).toBeInTheDocument();
  });

  it('hides cached out-of-stock aggregate when stock visibility is unconfirmed', async () => {
    mocks.stockVisibility = 'HIDDEN_UNCONFIRMED';
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
    renderWorkerHome();
    await screen.findByText('R123.45');
    expect(screen.queryByText('out of stock')).not.toBeInTheDocument();
  });

  it.each([
    ['open', 'Shop preparing to open'],
    ['closing', 'Closing in progress'],
    ['closed', 'Shop closed'],
  ] as const)('uses Worker wording for %s session state', async (state, label) => {
    mocks.session = { id: sessionId, state, businessDate: '2026-10-10' };
    renderWorkerHome();
    expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    expect(screen.queryByText(`State: ${state}`)).not.toBeInTheDocument();
    expect(screen.queryByText(state.toUpperCase())).not.toBeInTheDocument();
    expect(
      screen
        .getAllByRole('button', { name: 'New sale' })
        .every((button) => button.hasAttribute('disabled')),
    ).toBe(true);
    if (state === 'closing') {
      expect(screen.getAllByText('Sales are paused while the shop is closing.')).toHaveLength(1);
      expect(
        screen.getByRole('region', { name: 'Deliveries and local purchases' }).textContent,
      ).not.toMatch(/ask the Owner|Owner approval|required to reopen/i);
      expect(await screen.findByText('Hidden while closing')).toBeInTheDocument();
      expect(
        screen.getByText('Expected cash stays hidden while the shop is closing.'),
      ).toBeInTheDocument();
      expect(screen.queryByText('R123.45')).not.toBeInTheDocument();
      expect(screen.queryByText('Expected cash for the current session')).not.toBeInTheDocument();
    }
    if (state === 'closed') {
      expect(screen.queryByText('R123.45')).not.toBeInTheDocument();
      expect(screen.queryByText('Expected cash for the current session')).not.toBeInTheDocument();
      expect(await screen.findByText('Available while the shop is trading.')).toBeInTheDocument();
    }
  });

  it('shows a calm offline-ready state without using navigator.onLine or disabling Home', async () => {
    mocks.startupState = 'OFFLINE_READY';
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
    renderWorkerHome();
    expect(screen.getAllByText('Offline ready').length).toBeGreaterThan(0);
    expect(screen.getByText('Saved work will sync when the internet returns.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Home' })).toBeEnabled();
    await waitFor(() => {
      expect(screen.getAllByRole('link', { name: 'New sale' })).toHaveLength(1);
    });
    expect(await screen.findByText('R123.45')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record Credit Repayment' })).toBeDisabled();
  });

  it('offers credit repayment only while online in an active session', async () => {
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
    renderWorkerHome();

    expect(await screen.findByRole('link', { name: 'Record Credit Repayment' })).toHaveAttribute(
      'href',
      '/worker/repayment',
    );
  });

  it('does not call an unavailable session closed or offer a sale', async () => {
    mocks.session = null;
    mocks.sessionStale = true;
    renderWorkerHome();
    expect(screen.getAllByText('Shop status unavailable').length).toBeGreaterThan(0);
    expect(
      screen.getAllByText('Check the shop status before entering a sale.').length,
    ).toBeGreaterThan(0);
    expect(await screen.findByText('Shop status must be checked first.')).toBeInTheDocument();
    expect(
      screen
        .getAllByRole('button', { name: 'New sale' })
        .every((button) => button.hasAttribute('disabled')),
    ).toBe(true);
  });

  it('offers explicit session opening and activation through the canonical session actions', async () => {
    const user = userEvent.setup();
    mocks.session = { id: sessionId, state: 'closed', businessDate: '2026-10-10' };
    renderWorkerHome();
    const open = await screen.findByRole('button', { name: 'Open shop session' });
    expect(mocks.runAsync).not.toHaveBeenCalled();
    await user.click(open);
    expect(mocks.runAsync).toHaveBeenCalledWith('open');

    cleanup();
    mocks.session = { id: sessionId, state: 'open', businessDate: '2026-10-10' };
    renderWorkerHome();
    await user.click(await screen.findByRole('button', { name: 'Start trading' }));
    expect(mocks.runAsync).toHaveBeenLastCalledWith('activate', sessionId);
  });

  it('keeps pending sync separate from Owner review and never renders private details', async () => {
    const privateNote = 'WORKER PRIVATE NOTE SHOULD NOT APPEAR';
    mocks.homeData = operationalData({
      work: {
        status: 'LOCAL_RECOVERY_OR_ATTENTION',
        inspectionAvailable: true,
        unresolvedCount: 3,
        pendingSyncCount: 2,
        recoveryOrAttentionCount: 1,
      },
    });
    renderWorkerHome();
    expect(await screen.findByText('2 items waiting to sync.')).toBeInTheDocument();
    expect(screen.getByText('1 item needs review. Do not enter them again.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(
      /LOCAL_RECOVERY|NEEDS_ATTENTION|outbox|leaseOwner|attemptCount|PostgREST|RPC/,
    );
    expect(document.body.textContent).not.toContain(privateNote);
  });

  it('drops the prior actor summary when the authenticated actor changes in the same shop', async () => {
    mocks.homeData = operationalData({
      work: {
        status: 'LOCAL_RECOVERY_OR_ATTENTION',
        inspectionAvailable: true,
        unresolvedCount: 1,
        pendingSyncCount: 0,
        recoveryOrAttentionCount: 1,
      },
    });
    const view = renderWorkerHome();
    expect(
      await screen.findByText('1 item needs review. Do not enter them again.'),
    ).toBeInTheDocument();

    mocks.userId = '20000000-0000-4000-8000-000000000002';
    mocks.homeData = operationalData();
    view.rerender(
      <MemoryRouter>
        <WorkerHomePage />
      </MemoryRouter>,
    );

    await waitFor(() => expect(screen.getByText('No items need review.')).toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'All clear' })).toBeInTheDocument();
    expect(
      screen.queryByText('1 item needs review. Do not enter them again.'),
    ).not.toBeInTheDocument();
  });

  it('shows actual sync activity without a fabricated progress amount', () => {
    mocks.syncing = true;
    renderWorkerHome();
    expect(screen.getByText('Syncing saved work')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\d+%/);
  });

  it('keeps cash and stock unavailable when their canonical projection is missing', async () => {
    mocks.homeData = operationalData({
      cash: {
        sessionId: null,
        projectedCurrentCashCents: null,
        currentUnresolvedCashCents: '0',
        historicalUnresolvedCashCents: '0',
      },
      stock: { available: false, tracked: 2, outOfStock: 0 },
    });
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
    renderWorkerHome();
    expect(await screen.findByText('Cash total is not available yet.')).toBeInTheDocument();
    expect(screen.getByText('Stock information is not ready yet.')).toBeInTheDocument();
  });

  it('uses a deliberate sign-out dialog and preserves the option to stay', async () => {
    mocks.inspectSignOutWork.mockResolvedValueOnce({
      status: 'PENDING_SYNC',
      inspectionAvailable: true,
      unresolvedCount: 2,
      pendingSyncCount: 2,
      recoveryOrAttentionCount: 0,
    });
    renderWorkerHome();
    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/Some work is still waiting to sync \(2\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(mocks.signOut).not.toHaveBeenCalled();
  });

  it('warns before sign-out when saved work needs Owner review and then allows sign-out', async () => {
    mocks.inspectSignOutWork.mockResolvedValueOnce({
      status: 'LOCAL_RECOVERY_OR_ATTENTION',
      inspectionAvailable: true,
      unresolvedCount: 1,
      pendingSyncCount: 0,
      recoveryOrAttentionCount: 1,
    });
    renderWorkerHome();
    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByText(/Some work needs Owner review \(1\)/)).toBeInTheDocument();
    expect(screen.queryByText(/local recovery|bound to this account/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out anyway' }));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledOnce());
  });

  it('signs out directly when inspection is clear and available', async () => {
    renderWorkerHome();
    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(mocks.signOut).toHaveBeenCalledOnce());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  describe('Sprint 11.3 expense entry and unresolved cash', () => {
    it('enables Record expense only while the shop is open and local data is ready', async () => {
      mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
      renderWorkerHome();
      await screen.findByText('R123.45');
      const links = screen.getAllByRole('link', { name: /Record expense/ });
      expect(links.length).toBe(1);
      for (const link of links) expect(link).toHaveAttribute('href', '/worker/expense');
    });

    it.each([
      ['closing', 'Expenses are paused while the shop is closing.'],
      ['closed', 'The shop must be open before an expense can be recorded.'],
    ] as const)('keeps Record expense disabled while the shop is %s', async (state, copy) => {
      mocks.session = { id: sessionId, state, businessDate: '2026-10-10' };
      renderWorkerHome();
      await waitFor(() => expect(mocks.dataRead).toHaveBeenCalled());
      expect(screen.queryByRole('link', { name: /Record expense/ })).not.toBeInTheDocument();
      expect(screen.getAllByText(copy).length).toBeGreaterThan(0);
      const buttons = screen.getAllByRole('button', { name: 'Record expense' });
      expect(buttons.every((button) => button.hasAttribute('disabled'))).toBe(true);
    });

    it('shows a visible historical unresolved warning with only an aggregate amount', async () => {
      mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
      mocks.homeData = operationalData({
        cash: {
          sessionId,
          projectedCurrentCashCents: '12345',
          currentUnresolvedCashCents: '0',
          historicalUnresolvedCashCents: '-35000',
        },
      });
      renderWorkerHome();
      expect(
        await screen.findByText('Previous cash still needs Owner review.'),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/R350\.00\s+from an earlier shop day is still unresolved\./),
      ).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Cash needs Owner review' })).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/Transport|Supplies|description|actor/i);
    });

    it('explains current-session unresolved cash and that expected cash includes it', async () => {
      mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
      mocks.homeData = operationalData({
        cash: {
          sessionId,
          projectedCurrentCashCents: '12345',
          currentUnresolvedCashCents: '-500',
          historicalUnresolvedCashCents: '0',
        },
      });
      renderWorkerHome();
      expect(
        await screen.findByText(
          /Some cash from today needs Owner review\. Expected cash includes R5\.00\./,
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText('Previous cash still needs Owner review.')).not.toBeInTheDocument();
    });

    it('shows no cash review card when nothing is unresolved', async () => {
      mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
      renderWorkerHome();
      await screen.findByText('R123.45');
      expect(
        screen.queryByRole('heading', { name: 'Cash needs Owner review' }),
      ).not.toBeInTheDocument();
    });

    it("surfaces this Worker's unfinished expense drafts as not saved", async () => {
      mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
      mocks.homeData = operationalData({ unfinishedExpenseDrafts: 1 });
      renderWorkerHome();
      expect(
        await screen.findByText(
          /You have 1 unfinished expense\. Not saved yet — do not take cash for it\./,
        ),
      ).toBeInTheDocument();
      expect(
        screen.getAllByRole('link', { name: /Review expense|Record expense/ }).length,
      ).toBeGreaterThan(0);
    });

    it('warns before sign-out when an expense draft is not saved yet', async () => {
      mocks.inspectSignOutWork.mockResolvedValueOnce({
        status: 'UNSAVED_DRAFT',
        inspectionAvailable: true,
        unresolvedCount: 0,
        pendingSyncCount: 0,
        recoveryOrAttentionCount: 0,
        unsavedDraftCount: 1,
      });
      renderWorkerHome();
      fireEvent.click(screen.getByRole('button', { name: 'Account' }));
      fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
      expect(
        await screen.findByText(/An expense is not saved yet\. Do not take cash/),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
      expect(mocks.signOut).not.toHaveBeenCalled();
    });
  });
});
