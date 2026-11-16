import { useEffect, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseOwnerAttentionItemsPage } from '@avyl/sync-contracts';

const shopId = '3b000000-0000-4000-8000-000000000001';
const id = (n: number) => `3b000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const base = {
  status: 'OPEN',
  openedAt: '2026-11-16T08:00:00.000Z',
  childReasons: [],
  quality: 'NEEDS_ATTENTION',
  sourceLatestAt: null,
  effectRisk: null,
};
const operation = (n: number) => ({
  ...base,
  attentionId: `operation:${id(n)}`,
  type: 'C1',
  titleCode: 'C1',
  severity: 'CRITICAL',
  effectRisk: 'POSSIBLE_CASH_CUSTODY',
  canonicalRef: { kind: 'operation', id: id(n), sessionId: id(90) },
  params: { reasonCode: 'operation_needs_attention', payloadVersion: 2 },
  actionRoute: 'attention',
});
const cashVariance = (n: number) => ({
  ...base,
  attentionId: `cash_variance:${id(n)}`,
  type: 'A4',
  titleCode: 'A4',
  severity: 'ACTION_REQUIRED',
  canonicalRef: { kind: 'cash_count', id: id(n), sessionId: id(90), attemptSeq: 2 },
  params: { amountCents: '-5000', reasonCode: 'cash_variance_unreviewed' },
  actionRoute: 'cash',
});
const lowStock = (n: number) => ({
  ...base,
  attentionId: `stock_level:${id(n)}:low`,
  type: 'W2',
  titleCode: 'W2',
  severity: 'WARNING',
  canonicalRef: { kind: 'product', id: id(n) },
  params: { quantityThousandths: '2000', reasonCode: 'low_stock', productName: `Bread ${n}` },
  actionRoute: 'stock',
});
const device = {
  ...base,
  attentionId: `device_freshness:${id(70)}`,
  type: 'W5',
  titleCode: 'W5',
  severity: 'WARNING',
  openedAt: '2026-11-16T06:00:00.000Z',
  sourceLatestAt: '2026-11-16T06:00:00.000Z',
  canonicalRef: { kind: 'device', id: id(70) },
  params: { reasonCode: 'worker_pending_work', smallInteger: 3 },
  actionRoute: 'system',
};
const totals = (overrides: Record<string, unknown> = {}) => ({
  openParents: 60,
  critical: 7,
  actionRequired: 5,
  warning: 40,
  informational: 8,
  actionable: 12,
  categories: {
    cashIntegrity: 9,
    stockIntegrity: 0,
    unresolvedOperations: 3,
    credit: 0,
    stockLevel: 40,
    freshness: 8,
  },
  effectRisk: {
    NO_EXTERNAL_EFFECT: 0,
    POSSIBLE_CASH_CUSTODY: 9,
    POSSIBLE_EXTERNAL_PAYMENT: 0,
    POSSIBLE_PHYSICAL_GOODS: 0,
    POSSIBLE_COMBINED: 0,
    UNKNOWN_EFFECT: 0,
  },
  ...overrides,
});
const page = (items: unknown[], extra: Record<string, unknown> = {}) =>
  parseOwnerAttentionItemsPage({
    asOf: '2026-11-16T08:05:00.000Z',
    status: 'AVAILABLE',
    items,
    count: 60,
    totals: totals(),
    hasMore: false,
    nextCursor: null,
    ...extra,
  });
const quality = (overrides: Record<string, unknown> = {}) => ({
  definitionVersion: 1,
  asOf: '2026-11-16T08:05:01.000Z',
  status: 'AVAILABLE',
  freshness: 'CURRENT',
  openParents: 60,
  assessedCount: 60,
  couldNotBeFullyAssessed: 0,
  qualityCounts: { GOOD: 8, INCOMPLETE: 0, NEEDS_ATTENTION: 52, UNKNOWN: 0 },
  severityCounts: { critical: 7, actionRequired: 5, warning: 40, informational: 8, actionable: 12 },
  categoryCounts: totals().categories,
  allClear: false,
  itemsTruncated: false,
  ...overrides,
});

const mocks = vi.hoisted(() => ({
  attention: undefined as unknown,
  attentionError: false,
  attentionLoading: false,
  quality: undefined as unknown,
  qualityError: false,
  refresh: vi.fn(),
  nextPage: vi.fn(),
  rpc: vi.fn(),
}));
vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: { shopId, authGeneration: 3, role: 'owner' },
    capabilities: { canSync: true, canAccessOwnerOnlineRoutes: true },
  }),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: (module: string) =>
    module === 'attention-quality-totals'
      ? {
          data: mocks.quality,
          dataUpdatedAt: 1,
          isError: mocks.qualityError,
          isLoading: false,
          refresh: mocks.refresh,
        }
      : {
          data: module === 'attention' ? mocks.attention : undefined,
          dataUpdatedAt: 1,
          isError: module === 'attention' ? mocks.attentionError : false,
          isLoading: module === 'attention' ? mocks.attentionLoading : false,
          refresh: mocks.refresh,
        },
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: { rpc: mocks.rpc } }),
}));
vi.mock('../../data/remote/owner-dashboard', async (original) => {
  const actual = await original<typeof import('../../data/remote/owner-dashboard')>();
  return {
    ...actual,
    ownerDashboardReads: { ...actual.ownerDashboardReads, attention: mocks.nextPage },
  };
});
vi.mock('./ResolutionPanel', () => ({
  ResolutionPanel: ({ item }: { item: { attentionId: string } }) => (
    <section aria-label="Operation review">Review panel for {item.attentionId}</section>
  ),
}));
vi.mock('./CashVarianceReview', () => ({
  CashVarianceReview: ({ countId }: { countId: string }) => (
    <section className="cash-variance-review" aria-label="Cash difference review">
      Cash review for {countId}
    </section>
  ),
}));

const { OwnerAttentionPage } = await import('./OwnerPages');
const { acceptOwnerSnapshot, ownerQueryKey, recordOwnerReceipt } =
  await import('../../data/remote/owner-dashboard');
/** The page reads freshness from the receipt the real read hook records. */
function recordFreshSnapshot() {
  const key = ownerQueryKey(shopId, 3, 'attention', { limit: 50 });
  const value = mocks.attention as { asOf: string };
  acceptOwnerSnapshot(key, value, undefined);
  recordOwnerReceipt(key, value.asOf);
}

const probe = { location: '' };
const selectedItem = () => new URLSearchParams(probe.location.split('?')[1] ?? '').get('item');
function LocationProbe() {
  const current = useLocation();
  useEffect(() => {
    probe.location = `${current.pathname}${current.search}`;
  });
  return null;
}
function HistoryButtons() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => void navigate(-1)}>
        Browser back
      </button>
      <button type="button" onClick={() => void navigate(1)}>
        Browser forward
      </button>
    </>
  );
}
function renderAt(path: string): ReturnType<typeof render> {
  const tree = (node: ReactNode) => (
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="*" element={node} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
  return render(
    tree(
      <>
        <OwnerAttentionPage />
        <LocationProbe />
        <HistoryButtons />
      </>,
    ),
  );
}
function stubDesktop(matches: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}
const expensePage = (rows: unknown[]) => ({
  data: { rows, hasMore: false, totalCount: String(rows.length), nextCursor: null },
  error: null,
});
const expenseRow = {
  operationId: id(1),
  amountCents: '1250',
  categoryCode: 'supplies',
  categoryLabel: 'Supplies',
  sessionId: id(90),
  businessDate: '2026-11-15',
  state: 'needs_attention',
  resultCode: 'session_not_active',
  clientCreatedAt: '2026-11-15T16:00:00+00:00',
  receivedAt: '2026-11-16T07:00:00+00:00',
  processedAt: '2026-11-16T07:00:01+00:00',
};

describe('Shop Attention workspace', () => {
  beforeEach(() => {
    stubDesktop(false);
    mocks.attention = page([operation(1), cashVariance(2), lowStock(3), device]);
    mocks.attentionError = false;
    mocks.attentionLoading = false;
    mocks.quality = quality();
    mocks.qualityError = false;
    mocks.refresh.mockReset();
    mocks.nextPage.mockReset();
    mocks.rpc.mockReset();
    mocks.rpc.mockResolvedValue(expensePage([]));
    recordFreshSnapshot();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows whole-shop severity totals from the reader, not counts of the loaded rows', () => {
    renderAt('/owner/attention');
    const card = (name: string) => screen.getByRole('article', { name });
    expect(within(card('Critical')).getByText('7')).toBeInTheDocument();
    expect(within(card('Action required')).getByText('5')).toBeInTheDocument();
    expect(within(card('Warnings')).getByText('40')).toBeInTheDocument();
    expect(within(card('Information')).getByText('8')).toBeInTheDocument();
    expect(screen.getByText('12 items need action')).toBeInTheDocument();
    expect(screen.getByText('60 open items in total')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Stock levels: 40' })).toHaveAttribute(
      'href',
      '/owner/stock?view=products',
    );
  });

  it('never shows zero counts while the reader is loading or after it fails', () => {
    mocks.attention = undefined;
    mocks.attentionLoading = true;
    const view = renderAt('/owner/attention');
    expect(screen.getByText('Loading Shop Attention…')).toBeInTheDocument();
    expect(screen.queryByRole('article', { name: 'Critical' })).toBeNull();
    view.unmount();

    mocks.attentionLoading = false;
    mocks.attentionError = true;
    renderAt('/owner/attention');
    const failure = screen.getByRole('heading', { name: 'Attention is unavailable' });
    expect(failure.closest('section')).toHaveTextContent('This does not mean there are no issues.');
    expect(screen.queryByRole('article', { name: 'Critical' })).toBeNull();
    expect(screen.queryByText(/No open attention items/u)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it('splits loaded items by the review available here and keeps server order inside each group', () => {
    mocks.attention = page([operation(1), cashVariance(2), lowStock(3), device], {
      hasMore: true,
      nextCursor: {
        severityRank: 3,
        categoryRank: 6,
        openedAt: '2026-11-16T08:00:00.000Z',
        attentionId: 'x',
      },
    });
    renderAt('/owner/attention');
    const list = screen.getByRole('region', { name: 'Open attention items' });
    const decisions = within(list).getByRole('group', { name: /Needs Owner Action/u });
    const issues = within(list).getByRole('group', { name: /Operational Issues/u });
    expect(
      within(decisions)
        .getAllByRole('heading', { level: 4 })
        .map((node) => node.textContent),
    ).toEqual(['Operation needs attention', 'Cash count short R50.00 — not yet reviewed']);
    expect(
      within(issues)
        .getAllByRole('heading', { level: 4 })
        .map((node) => node.textContent),
    ).toEqual(['Stock is low', 'Worker tablet needs attention']);
    expect(
      within(decisions).getByText(/Counted from the loaded items only\./u),
    ).toBeInTheDocument();
    expect(screen.getByText('4 of 60 loaded')).toBeInTheDocument();
  });

  it('states that a cash review does not change the cash balance', () => {
    renderAt('/owner/attention');
    const list = screen.getByRole('region', { name: 'Open attention items' });
    expect(
      within(list).getByText(
        /Review records your acknowledgement of the variance\. It does not change the cash balance/u,
      ),
    ).toBeInTheDocument();
    expect(within(list).getByText(`Cash review for ${id(2)}`)).toBeInTheDocument();
  });

  it('expands a device item into evidence without claiming its work has synced', () => {
    renderAt(`/owner/attention?item=device_freshness:${id(70)}`);
    const list = screen.getByRole('region', { name: 'Open attention items' });
    const row = within(list)
      .getByRole('heading', { name: 'Worker tablet needs attention' })
      .closest('li')!;
    expect(within(row).getByRole('button', { name: /Hide details/u })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(within(row).getByText('Last check-in')).toBeInTheDocument();
    expect(within(row).getByText('Items the tablet reported waiting')).toBeInTheDocument();
    expect(within(row).getByText('3')).toBeInTheDocument();
    expect(within(row).getByText(/does not prove that every sale or expense/u)).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Open System status' })).toHaveAttribute(
      'href',
      '/owner#system',
    );
    expect(row.textContent).not.toContain(id(70));
  });

  it('opens the operation review in place and offers no generic resolve control', () => {
    renderAt('/owner/attention');
    const list = screen.getByRole('region', { name: 'Open attention items' });
    fireEvent.click(within(list).getByRole('button', { name: 'Review' }));
    expect(selectedItem()).toBe(`operation:${id(1)}`);
    expect(within(list).getByRole('region', { name: 'Operation review' })).toBeInTheDocument();
    expect(
      within(list).getByText(/Acknowledging records that you have seen the issue/u),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^(Resolve|Approve|Dismiss|Snooze|Close)$/iu }),
    ).toBeNull();
  });

  it('shows the desktop detail with what happened, evidence and the owning workspace', () => {
    stubDesktop(true);
    renderAt(`/owner/attention?item=stock_level:${id(3)}:low`);
    const master = screen.getByRole('list', { name: 'Open attention items' });
    expect(within(master).getAllByRole('button')).toHaveLength(4);
    expect(within(master).getByRole('button', { name: /Stock is low/u })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const detail = screen.getByRole('region', { name: 'Stock is low' });
    expect(within(detail).getByText('What happened')).toBeInTheDocument();
    expect(
      within(detail).getByText('Expected stock is at or below the low-stock threshold.'),
    ).toBeInTheDocument();
    expect(within(detail).getByText('Bread 3')).toBeInTheDocument();
    expect(within(detail).getByRole('link', { name: 'Open Stock products' })).toHaveAttribute(
      'href',
      '/owner/stock?view=products',
    );
    fireEvent.click(within(master).getByRole('button', { name: /Operation needs attention/u }));
    expect(selectedItem()).toBe(`operation:${id(1)}`);
  });

  it('lets Back and Forward step through the Owner’s own selections and keeps focus on the row', () => {
    stubDesktop(true);
    renderAt('/owner/attention');
    const master = screen.getByRole('list', { name: 'Open attention items' });
    const stock = within(master).getByRole('button', { name: /Stock is low/u });
    stock.focus();
    fireEvent.click(stock);
    expect(selectedItem()).toBe(`stock_level:${id(3)}:low`);
    fireEvent.click(within(master).getByRole('button', { name: /Worker tablet needs attention/u }));
    expect(selectedItem()).toBe(`device_freshness:${id(70)}`);
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(selectedItem()).toBe(`stock_level:${id(3)}:low`);
    expect(
      within(screen.getByRole('list', { name: 'Open attention items' })).getByRole('button', {
        name: /Stock is low/u,
      }),
    ).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('region', { name: 'Stock is low' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
    expect(selectedItem()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Browser forward' }));
    expect(selectedItem()).toBe(`stock_level:${id(3)}:low`);
  });

  it('shows a partial assessment as an alert and never an all-clear', () => {
    mocks.quality = quality({
      status: 'PARTIAL',
      couldNotBeFullyAssessed: 4,
      itemsTruncated: true,
    });
    renderAt('/owner/attention');
    const notice = screen.getByText('Partial assessment').closest('[role="alert"]');
    expect(notice).toHaveTextContent(
      '4 items could not be fully assessed. All-clear status is unavailable.',
    );
  });

  it('still states a partial quality read while showing an earlier snapshot offline', () => {
    mocks.quality = quality({ couldNotBeFullyAssessed: 2 });
    vi.stubGlobal('navigator', { ...navigator, onLine: false });
    renderAt('/owner/attention');
    const notice = screen.getByText('Earlier snapshot').closest('[role="alert"]');
    expect(notice).toHaveTextContent('Showing the last loaded attention snapshot');
    expect(notice).toHaveTextContent(
      '2 items could not be fully assessed. All-clear status is unavailable.',
    );
  });

  it('declares no open issues only for a complete, current, empty assessment', async () => {
    mocks.attention = page([], { count: 0, totals: totals({ ...zeroTotals() }) });
    mocks.quality = quality({
      openParents: 0,
      assessedCount: 0,
      allClear: true,
      qualityCounts: { GOOD: 0, INCOMPLETE: 0, NEEDS_ATTENTION: 0, UNKNOWN: 0 },
    });
    recordFreshSnapshot();
    renderAt('/owner/attention');
    const notice = screen.getByText('No open issues found').closest('[role="status"]')!;
    expect(notice).toHaveTextContent('This covers records that have reached LUNA.');
    expect(screen.getAllByText(/No open attention items as of/u).length).toBeGreaterThan(0);
    expect(screen.queryByRole('heading', { name: 'Needs Owner Action' })).toBeNull();
  });

  it('mounts rejected Worker expense attempts and links one to its operation in the queue', async () => {
    mocks.rpc.mockResolvedValue(expensePage([expenseRow]));
    renderAt('/owner/attention');
    const section = await screen.findByRole('region', { name: 'Rejected Worker Expense Attempts' });
    expect(
      within(section).getByText(/Nothing here has been added to the cash ledger/u),
    ).toBeInTheDocument();
    await within(section).findByText('R12.50');
    expect(mocks.rpc).toHaveBeenCalledWith('list_owner_expense_attention', {
      p_shop_id: shopId,
      p_limit: 50,
    });
    await waitFor(() =>
      expect(screen.getByRole('link', { name: /Rejected expense attempts/u })).toHaveTextContent(
        '1',
      ),
    );
    fireEvent.click(within(section).getByRole('link', { name: 'Find in the issue list' }));
    expect(selectedItem()).toBe(`operation:${id(1)}`);
    const list = screen.getByRole('region', { name: 'Open attention items' });
    expect(within(list).getByRole('region', { name: 'Operation review' })).toBeInTheDocument();
  });

  it('keeps the queue visible when the rejected-expense reader fails, and says it is unavailable', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'down' } });
    renderAt('/owner/attention');
    const section = await screen.findByRole('region', { name: 'Rejected Worker Expense Attempts' });
    expect(await within(section).findByRole('alert')).toHaveTextContent(
      'This does not mean there are none.',
    );
    await waitFor(() =>
      expect(screen.getByRole('link', { name: /Rejected expense attempts/u })).toHaveTextContent(
        'unavailable',
      ),
    );
    expect(screen.queryByText('No rejected Worker expense attempts.')).toBeNull();
    expect(screen.getByRole('region', { name: 'Open attention items' })).toBeInTheDocument();
  });

  it('appends the next cursor page without duplicating items', async () => {
    const cursor = {
      severityRank: 3,
      categoryRank: 5,
      openedAt: '2026-11-16T08:00:00.000Z',
      attentionId: `stock_level:${id(3)}:low`,
    };
    mocks.attention = page([operation(1), lowStock(3)], { hasMore: true, nextCursor: cursor });
    mocks.nextPage.mockResolvedValue(page([lowStock(3), lowStock(4)]));
    renderAt('/owner/attention');
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    const list = screen.getByRole('region', { name: 'Open attention items' });
    await within(list).findByText('Bread 4 · 2 units');
    expect(mocks.nextPage).toHaveBeenCalledWith(expect.anything(), shopId, 50, cursor);
    expect(within(list).getAllByText('Bread 3 · 2 units')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });
});

function zeroTotals() {
  return {
    openParents: 0,
    critical: 0,
    actionRequired: 0,
    warning: 0,
    informational: 0,
    actionable: 0,
    categories: {
      cashIntegrity: 0,
      stockIntegrity: 0,
      unresolvedOperations: 0,
      credit: 0,
      stockLevel: 0,
      freshness: 0,
    },
  };
}
