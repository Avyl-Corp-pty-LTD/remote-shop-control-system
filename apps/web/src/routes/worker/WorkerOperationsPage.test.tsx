import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkerHomeData } from './worker-home-data';
import { savedItemStatusForTest } from '../../test/support/saved-item-status';

const mocks = vi.hoisted(() => ({
  startupState: 'ONLINE_READY',
  role: 'worker',
  session: null as null | { id: string; state: string; businessDate: string },
  stale: false,
  homeData: null as WorkerHomeData | null,
  stockVisibility: 'VISIBLE_CONFIRMED_ACTIVE',
  run: vi.fn(),
  runAsync: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    startupState: mocks.startupState,
    capabilities: { canCreateOfflineOperation: true, canViewOperationalProjection: true },
    account: {
      userId: '20000000-0000-4000-8000-000000000001',
      shopId: '10000000-0000-4000-8000-000000000001',
      role: mocks.role,
      shopName: 'Test Shop',
    },
    inspectSignOutWork: vi.fn(),
  }),
}));
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({
    session: mocks.session,
    loading: false,
    stale: mocks.stale,
    isOnline: mocks.startupState === 'ONLINE_READY',
    busy: false,
    error: null,
    run: mocks.run,
    runAsync: mocks.runAsync,
  }),
}));
vi.mock('../../features/inventory/useWorkerStockVisibility', () => ({
  useWorkerStockVisibility: () => ({ state: mocks.stockVisibility }),
}));
vi.mock('../../data/local/database', () => ({ localDatabase: {} }));
vi.mock('./worker-home-data', () => ({
  readWorkerHomeData: () => Promise.resolve(mocks.homeData),
}));
vi.mock('./useWorkerShellStatus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./useWorkerShellStatus')>()),
  useWorkerSyncInspection: () => ({ inspection: null, syncing: false }),
}));

import WorkerOperationsPage from './WorkerOperationsPage';

const sessionId = '30000000-0000-4000-8000-000000000001';
const inspection = {
  status: 'CLEAR',
  inspectionAvailable: true,
  unresolvedCount: 0,
  pendingSyncCount: 0,
  recoveryOrAttentionCount: 0,
} as const;

function data(overrides: Partial<WorkerHomeData> = {}): WorkerHomeData {
  return {
    projectionAvailable: true,
    cash: {
      sessionId,
      projectedCurrentCashCents: '12345',
      currentUnresolvedCashCents: '0',
      historicalUnresolvedCashCents: '0',
    },
    unfinishedExpenseDrafts: 0,
    stock: { available: true, tracked: 4, outOfStock: 1 },
    work: inspection,
    savedItems: [],
    savedItemStatuses: [],
    ...overrides,
  } as WorkerHomeData;
}

function renderPage(path = '/worker/operations') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <WorkerOperationsPage />
    </MemoryRouter>,
  );
}

function group(name: string) {
  return screen.getByRole('region', { name });
}

describe('Worker Operations workspace', () => {
  beforeEach(() => {
    mocks.startupState = 'ONLINE_READY';
    mocks.role = 'worker';
    mocks.session = { id: sessionId, state: 'active', businessDate: '2026-11-19' };
    mocks.stale = false;
    mocks.homeData = data();
    mocks.stockVisibility = 'VISIBLE_CONFIRMED_ACTIVE';
    mocks.run.mockReset();
    mocks.runAsync.mockReset();
  });
  afterEach(cleanup);

  it('groups every Worker operational route under session, stock and cash', async () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Operations' })).toBeVisible();
    const nav = screen.getByRole('navigation', { name: 'Worker navigation' });
    expect(within(nav).getByRole('link', { name: 'Operations' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const stock = group('Stock operations');
    expect(within(stock).getByRole('link', { name: 'View stock' })).toHaveAttribute(
      'href',
      '/worker/stock',
    );
    expect(within(stock).getByRole('link', { name: 'Receive stock' })).toHaveAttribute(
      'href',
      '/worker/receive',
    );
    // The standalone emergency-purchase entry is retired: one Receive stock action replaces both.
    expect(within(stock).queryByRole('link', { name: 'Record emergency purchase' })).toBeNull();
    expect(within(stock).queryByRole('link', { name: 'Receive delivery' })).toBeNull();
    // Counting is a closing-only action and stays unavailable while trading.
    expect(within(stock).getByRole('button', { name: 'Count stock' })).toBeDisabled();
    const cash = group('Cash operations');
    expect(await within(cash).findByRole('link', { name: 'Record expense' })).toHaveAttribute(
      'href',
      '/worker/expense',
    );
    expect(within(cash).getByRole('button', { name: 'Count cash' })).toBeDisabled();
    expect(within(cash).getByRole('link', { name: 'Cash deposit custody' })).toHaveAttribute(
      'href',
      '/worker/cash-deposits',
    );
    expect(
      within(group('Shop session')).getByRole('button', { name: 'Start closing' }),
    ).toBeEnabled();
  });

  it('shows the trading stock and expected-cash summaries moved from Home', async () => {
    renderPage();
    expect(await screen.findByText('R123.45')).toBeInTheDocument();
    expect(within(group('Stock operations')).getByText('1')).toBeInTheDocument();
    expect(screen.getByText(/4 active stock products/)).toBeInTheDocument();
  });

  it('never shows expected stock or cash while closing, and offers the counts', async () => {
    mocks.session = { id: sessionId, state: 'closing', businessDate: '2026-11-19' };
    mocks.stockVisibility = 'BLIND_CLOSING';
    renderPage();
    await screen.findByText('Expected cash stays hidden while the shop is closing.');
    expect(screen.queryByText('R123.45')).not.toBeInTheDocument();
    expect(
      screen.getByText('Expected stock stays hidden until your count is confirmed.'),
    ).toBeVisible();
    expect(
      within(group('Stock operations')).getByRole('link', { name: 'Count stock' }),
    ).toHaveAttribute('href', '/worker/stock-count');
    expect(
      within(group('Cash operations')).getByRole('link', { name: 'Count cash' }),
    ).toHaveAttribute('href', '/worker/cash-count');
    expect(screen.getByRole('button', { name: 'Receive stock' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Start closing' })).not.toBeInTheDocument();
    expect(mocks.run).not.toHaveBeenCalled();
    expect(screen.getByText('Stock count')).toBeVisible();
    expect(screen.getByText('Not confirmed yet. Open Count stock to continue.')).toBeVisible();
  });

  it('reports a stock count as confirmed only from the authoritative post-count reveal', async () => {
    mocks.session = { id: sessionId, state: 'closing', businessDate: '2026-11-19' };
    mocks.stockVisibility = 'REVEALED_POST_WINDOW';
    renderPage();
    expect(await screen.findByText('Confirmed by the server for this closing.')).toBeVisible();
  });

  it('is the #closing target and focuses the session group', async () => {
    mocks.session = { id: sessionId, state: 'closing', businessDate: '2026-11-19' };
    renderPage('/worker/operations#closing');
    const target = document.getElementById('closing');
    expect(target).toHaveAccessibleName('Shop session');
    await waitFor(() => expect(target).toHaveFocus());
  });

  it('keeps every action unavailable with a reason when the session is unread', async () => {
    mocks.session = null;
    mocks.stale = true;
    renderPage();
    expect(screen.getByRole('button', { name: 'Receive stock' })).toBeDisabled();
    expect(
      screen.getAllByText('Shop session status is unavailable. Check the shop status first.')
        .length,
    ).toBeGreaterThan(0);
    expect(await screen.findByRole('button', { name: 'Record expense' })).toBeDisabled();
  });

  it('lists only Worker-actionable saved work, linking to each existing detail', async () => {
    const kept = savedItemStatusForTest({
      operationId: '40000000-0000-4000-8000-0000000000a1',
      deliveryState: 'LOCAL_RECOVERY',
      headline: 'local_recovery',
      countedAsAttention: true,
    });
    const pending = savedItemStatusForTest({
      operationId: '40000000-0000-4000-8000-0000000000a2',
    });
    mocks.homeData = data({
      savedItemStatuses: [kept, pending],
      unfinishedExpenseDrafts: 1,
      work: { ...inspection, unrecordedApprovedCardSaleCount: 1 },
    });
    renderPage();
    const exceptions = group('Needs your action');
    expect(
      await within(exceptions).findByRole('link', { name: /Kept on this tablet/ }),
    ).toHaveAttribute('href', `/worker/saved/${kept.operationId}`);
    expect(within(exceptions).queryByRole('link', { name: /Saved on this tablet/ })).toBeNull();
    expect(within(exceptions).getByRole('link', { name: /unfinished expense/ })).toHaveAttribute(
      'href',
      '/worker/expense',
    );
    expect(
      within(exceptions).getByRole('link', { name: /approved card sale is not confirmed/ }),
    ).toHaveAttribute('href', '/worker/sale');
    expect(within(exceptions).getByText(/Do not process the card again/)).toBeVisible();
  });

  it('offers no Owner-only controls', async () => {
    renderPage();
    await screen.findByText('R123.45');
    expect(
      screen.queryByRole('button', { name: /approve|variance|incident|authorize|resolve/i }),
    ).not.toBeInTheDocument();
    for (const link of screen.getAllByRole('link'))
      expect(link.getAttribute('href') ?? '').not.toMatch(/^\/owner/);
  });
});
