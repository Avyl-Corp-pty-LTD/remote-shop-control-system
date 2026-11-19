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
  run: vi.fn(),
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
      run: mocks.run,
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

describe('Worker action-first Home', () => {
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
    mocks.run.mockReset();
  });
  afterEach(cleanup);

  it('renders the LUNA shell with Home current and an unavailable New sale', async () => {
    renderWorkerHome();
    expect(screen.getByRole('heading', { level: 1, name: 'Today at Test Shop' })).toBeVisible();
    const nav = screen.getByRole('navigation', { name: 'Worker navigation' });
    expect(within(nav).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
    // The shell always links to New Sale; the Sale page itself decides whether a sale may start.
    expect(within(nav).getByRole('link', { name: 'New Sale' })).toHaveAttribute(
      'href',
      '/worker/sale',
    );
    expect(screen.getByRole('button', { name: 'Account' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New sale' })).toBeDisabled();
    expect(
      screen.queryByRole('link', { name: /catalogue|prices|users|recovery|analytics/i }),
    ).not.toBeInTheDocument();
    await waitFor(() =>
      expect(mocks.dataRead).toHaveBeenCalledWith(
        {},
        shopId,
        mocks.inspectSignOutWork,
        mocks.userId,
      ),
    );
  });

  it('puts New sale first, then the four quick actions, then the session step', async () => {
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
    renderWorkerHome();
    const sale = await screen.findByRole('link', { name: 'New sale' });
    expect(sale).toHaveAttribute('href', '/worker/sale');
    const quick = screen.getByRole('region', { name: 'Quick actions' });
    expect(
      within(quick)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual([
      '/worker/expense',
      '/worker/repayment',
      '/worker/register-customer',
      '/worker/receive',
    ]);
    const order = [
      sale,
      quick,
      within(screen.getByRole('main')).getByRole('link', { name: /Saved work & sync/ }),
      screen.getByRole('button', { name: 'Start closing' }),
    ];
    for (let index = 1; index < order.length; index += 1)
      expect(
        order[index - 1]!.compareDocumentPosition(order[index]!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
  });

  it('no longer lists saved items, digital sales or cash and stock summaries on Home', async () => {
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
    mocks.homeData = operationalData({ savedItemStatuses: [savedItemStatusForTest()] });
    renderWorkerHome();
    await screen.findByRole('link', { name: 'New sale' });
    expect(screen.queryByRole('heading', { name: 'Your saved items' })).not.toBeInTheDocument();
    expect(screen.queryByText('Recorded digital sales')).not.toBeInTheDocument();
    expect(screen.queryByText('R123.45')).not.toBeInTheDocument();
    expect(screen.queryByText('out of stock')).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('main')).getByRole('link', { name: /Saved work & sync/ }),
    ).toHaveAttribute('href', '/worker/saved');
  });

  it('§6.4 counts persistent faults and links to the first such item and to Saved work', async () => {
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
    expect(screen.getByRole('link', { name: 'Open Saved work & sync' })).toHaveAttribute(
      'href',
      '/worker/saved',
    );
  });

  it('shows no review notice when nothing needs review', async () => {
    renderWorkerHome();
    await waitFor(() => expect(mocks.dataRead).toHaveBeenCalled());
    await screen.findByText('No items waiting to sync.');
    expect(screen.queryByRole('heading', { name: 'Needs Owner review' })).not.toBeInTheDocument();
  });

  it('maps ACTIVE to Shop open and enables the real sale flow after local data is ready', async () => {
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
    renderWorkerHome();
    expect(screen.getAllByText('Shop open').length).toBeGreaterThan(0);
    expect(screen.getByText(/Business day 2026-10-10/)).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'New sale' })).toHaveAttribute(
      'href',
      '/worker/sale',
    );
  });

  it('makes receiving discoverable only with a current online session', async () => {
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
    renderWorkerHome();
    expect(await screen.findByRole('link', { name: 'Receive delivery' })).toHaveAttribute(
      'href',
      '/worker/receive',
    );

    cleanup();
    mocks.session = null;
    renderWorkerHome();
    expect(screen.getByRole('button', { name: 'Receive delivery' })).toBeDisabled();
    expect(
      screen.getByText('Open and start the shop session before using these actions.'),
    ).toBeInTheDocument();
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
    expect(screen.getByRole('button', { name: 'New sale' })).toBeDisabled();
    if (state === 'closing') {
      expect(screen.getByText('Sales are paused while the shop is closing.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Receive delivery' })).toBeDisabled();
      expect(
        screen.getByText(
          'Receiving and local purchases are unavailable while the shop is closing.',
        ),
      ).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(
        /ask the Owner|Owner approval|required to reopen/i,
      );
    }
  });

  it('shows Resume closing prominently and never starts a second closing attempt', async () => {
    mocks.session = { id: sessionId, state: 'closing', businessDate: '2026-10-10' };
    renderWorkerHome();
    const panel = screen.getByRole('region', { name: 'Resume closing' });
    expect(within(panel).getByRole('link', { name: 'Resume closing' })).toHaveAttribute(
      'href',
      '/worker/operations#closing',
    );
    expect(within(panel).getByRole('link', { name: /Count stock/ })).toHaveAttribute(
      'href',
      '/worker/stock-count',
    );
    expect(within(panel).getByRole('link', { name: /Count cash and close/ })).toHaveAttribute(
      'href',
      '/worker/cash-count',
    );
    expect(within(panel).getByRole('link', { name: /Bank deposit custody/ })).toHaveAttribute(
      'href',
      '/worker/cash-deposits',
    );
    expect(screen.queryByRole('button', { name: 'Start closing' })).not.toBeInTheDocument();
    expect(mocks.run).not.toHaveBeenCalled();
    expect(mocks.runAsync).not.toHaveBeenCalled();
    // Blind counts: no expected cash or stock figure is shown while closing.
    expect(screen.queryByText('R123.45')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/expected cash is|expected stock is/i);
  });

  it('keeps a stale closing session from offering count links', () => {
    mocks.session = { id: sessionId, state: 'closing', businessDate: '2026-10-10' };
    mocks.sessionStale = true;
    renderWorkerHome();
    expect(screen.queryByRole('link', { name: /Count stock/ })).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('main')).queryByRole('link', { name: 'Resume closing' }),
    ).toBeNull();
    expect(screen.getByText(/last saved status\). Connect and refresh/)).toBeInTheDocument();
  });

  it('starts closing only through the canonical begin_closing action', async () => {
    const user = userEvent.setup();
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
    renderWorkerHome();
    await user.click(screen.getByRole('button', { name: 'Start closing' }));
    expect(mocks.run).toHaveBeenCalledWith('begin_closing');
  });

  it('shows a calm offline-ready state and keeps an offline sale available', async () => {
    mocks.startupState = 'OFFLINE_READY';
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
    renderWorkerHome();
    expect(screen.getAllByText('Offline ready').length).toBeGreaterThan(0);
    expect(screen.getByText('Saved work will sync when the internet returns.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Home' })).toBeEnabled();
    expect(await screen.findByRole('link', { name: 'New sale' })).toHaveAttribute(
      'href',
      '/worker/sale',
    );
    expect(screen.getByRole('button', { name: 'Credit repayment' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Register customer' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Start closing' })).toBeDisabled();
    expect(screen.getByText('Connect to the internet before starting to close.')).toBeVisible();
  });

  it('offers credit repayment only while online in an active session', async () => {
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-10-10' };
    renderWorkerHome();
    expect(await screen.findByRole('link', { name: 'Credit repayment' })).toHaveAttribute(
      'href',
      '/worker/repayment',
    );
  });

  it('does not call an unavailable session closed or offer a sale', async () => {
    mocks.session = null;
    mocks.sessionStale = true;
    renderWorkerHome();
    expect(screen.getAllByText('Shop status unavailable').length).toBeGreaterThan(0);
    expect(screen.getByText('Check the shop status before entering a sale.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New sale' })).toBeDisabled();
    expect(
      screen.getByText(
        'Shop status is unavailable. Refresh the shop status before starting a session.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Shop closed')).not.toBeInTheDocument();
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

  it('says plainly when saved work could not be checked', async () => {
    mocks.homeData = operationalData({
      work: {
        status: 'LOCAL_RECOVERY_OR_ATTENTION',
        inspectionAvailable: false,
        unresolvedCount: null,
        pendingSyncCount: null,
        recoveryOrAttentionCount: null,
      },
    });
    renderWorkerHome();
    expect(
      await screen.findByText('Saved work status is unavailable. Ask the Owner if you are unsure.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Saved work status could not be checked.')).toBeInTheDocument();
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

    await waitFor(() => expect(screen.getByText('No items waiting to sync.')).toBeInTheDocument());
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

  it('offers a retry when local shop information is unavailable', async () => {
    mocks.homeData = operationalData({ projectionAvailable: false });
    renderWorkerHome();
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(mocks.retry).toHaveBeenCalledOnce();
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
      const link = await screen.findByRole('link', { name: 'Record expense' });
      expect(link).toHaveAttribute('href', '/worker/expense');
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
      expect(screen.getByRole('button', { name: 'Record expense' })).toBeDisabled();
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
      await waitFor(() => expect(mocks.dataRead).toHaveBeenCalled());
      await screen.findByRole('link', { name: 'New sale' });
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
      expect(screen.getByRole('link', { name: 'Review expense' })).toHaveAttribute(
        'href',
        '/worker/expense',
      );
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
