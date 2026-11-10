import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  cash: vi.fn(),
  stock: vi.fn(),
  attention: vi.fn(),
  workforce: vi.fn(),
}));
vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      shopId: '10000000-0000-4000-8000-000000000001',
      shopName: 'Demo Shop',
      authGeneration: 1,
      role: 'owner',
    },
    capabilities: { canAccessOwnerOnlineRoutes: true },
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('../../data/remote/owner-dashboard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../data/remote/owner-dashboard')>();
  return {
    ...actual,
    ownerDashboardReads: {
      ...actual.ownerDashboardReads,
      session: mocks.session,
      cash: mocks.cash,
      stock: mocks.stock,
      attention: mocks.attention,
      operationsWorkforceV1: mocks.workforce,
    },
  };
});

import OwnerOperationsPage from './OwnerOperationsPage';

const asOf = '2026-11-10T08:00:00.000Z';
const currentSession = {
  sessionId: 'e2c6db93-c310-4e1c-bfc2-420cc26259a5',
  state: 'ACTIVE' as const,
  businessDate: '2026-11-10',
  openedAt: '2026-11-10T06:00:00.000Z',
  closedAt: null,
  ordinal: 3,
  orderBasis: 'allocated' as const,
  inProgress: true,
  continuesPastMidnight: false,
};

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/owner?view=operations']}>
        <OwnerOperationsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.session.mockResolvedValue({
    asOf,
    status: 'AVAILABLE',
    currentSession,
    windows: { TODAY: null, '7_TRADING_SESSIONS': null, '30_TRADING_SESSIONS': null },
    sessionCount: 1,
  });
  mocks.cash.mockResolvedValue({
    asOf,
    status: 'AVAILABLE',
    quality: 'INCOMPLETE',
    sessionId: currentSession.sessionId,
    basisState: 'EXPECTED_UNKNOWN',
    expectedCents: null,
    countState: 'NOT_SUBMITTED',
    openRefundLifecycleItems: 0,
    awaitingCashOperations: 0,
  });
  mocks.stock.mockResolvedValue({
    asOf,
    sourceAsOf: asOf,
    status: 'AVAILABLE',
    quality: 'NEEDS_ATTENTION',
    countState: 'NO_CLOSING_IN_PROGRESS',
    countSessionId: currentSession.sessionId,
    closingAttemptSeq: null,
    counts: {
      physical: 2,
      active: 2,
      inactive: 0,
      negative: 0,
      notInitialized: 0,
      sellable: 2,
      inStockWithThreshold: 0,
      outOfStock: 0,
      lowStock: 0,
      missingThreshold: 2,
    },
    unresolvedDiscrepancyCount: 1,
    reconciliationRequiredCount: 1,
    receivingExceptionCount: 0,
    inTransitThousandths: '0',
    possibleUnsynced: false,
  });
  mocks.attention.mockResolvedValue({
    asOf,
    status: 'AVAILABLE',
    items: [
      {
        kind: 'envelope',
        attentionId: 'basis-unverified:test',
        severity: 'CRITICAL',
        value: {
          attentionId: 'basis-unverified:test',
          type: 'W6',
          severity: 'CRITICAL',
          effectRisk: null,
          status: 'OPEN',
          openedAt: asOf,
          canonicalRef: {
            kind: 'shop_session',
            id: currentSession.sessionId,
            sessionId: currentSession.sessionId,
          },
          titleCode: 'W6',
          params: { reasonCode: 'basis_unverified' },
          childReasons: [],
          actionRoute: 'cash',
          quality: 'NEEDS_ATTENTION',
          sourceLatestAt: asOf,
        },
      },
    ],
    count: 1,
    totals: {
      openParents: 1,
      critical: 1,
      actionRequired: 0,
      warning: 0,
      informational: 0,
      actionable: 1,
      categories: {
        cashIntegrity: 1,
        stockIntegrity: 0,
        unresolvedOperations: 0,
        credit: 0,
        stockLevel: 0,
        freshness: 0,
      },
      effectRisk: {
        NO_EXTERNAL_EFFECT: 0,
        POSSIBLE_CASH_CUSTODY: 0,
        POSSIBLE_EXTERNAL_PAYMENT: 0,
        POSSIBLE_PHYSICAL_GOODS: 0,
        POSSIBLE_COMBINED: 0,
        UNKNOWN_EFFECT: 0,
      },
    },
    limit: 100,
    hasMore: false,
    nextCursor: null,
  });
  mocks.workforce.mockResolvedValue({
    asOf,
    status: 'AVAILABLE',
    shopId: '10000000-0000-4000-8000-000000000001',
    workers: [
      {
        workerUserId: '20000000-0000-4000-8000-000000000001',
        displayName: 'Demo Worker',
        lastSignedInAt: asOf,
        latestSession: {
          sessionId: currentSession.sessionId,
          state: 'ACTIVE',
          openedAt: currentSession.openedAt,
        },
        lastActivityAt: null,
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Owner Operations page', () => {
  it('shows recorded freshness and session facts without claiming presence or cash certainty', async () => {
    renderPage();
    expect(await screen.findByText('Demo Worker')).toBeVisible();
    expect(screen.getByText('Last signed in')).toBeVisible();
    expect(screen.getByText('Last activity recorded')).toBeVisible();
    expect(screen.getByText('Activity not available')).toBeVisible();
    expect(screen.queryByText('Online')).not.toBeInTheDocument();
    expect(screen.getByText(/open session does not establish current presence/u)).toBeVisible();
    expect(screen.getByText('Trusted opening cash basis missing')).toBeVisible();
    expect(screen.getByText(/not a verified physical count/u)).toBeVisible();
    expect(screen.getAllByText('1', { selector: 'dd' }).length).toBeGreaterThanOrEqual(1);
  });

  it('groups canonical Attention items and links to existing workflows', async () => {
    renderPage();
    const item = await screen.findByText('Basis unverified');
    const row = item.closest('li')!;
    expect(row).toHaveAttribute('data-severity', 'critical');
    expect(within(row).getByRole('link', { name: /Open cash/u })).toHaveAttribute(
      'href',
      '/owner/cash',
    );
  });

  it('shows specific read failures instead of deriving an all-clear state', async () => {
    mocks.cash.mockRejectedValue(new Error('unavailable'));
    renderPage();
    expect(
      await screen.findByText(/This information could not be loaded/u, {}, { timeout: 5000 }),
    ).toBeVisible();
    await waitFor(() => expect(mocks.cash).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Some operating information is unavailable')).toBeVisible();
  });

  it('shows genuine empty workforce, session and action states', async () => {
    mocks.session.mockResolvedValueOnce({
      asOf,
      status: 'NO_CURRENT_BUSINESS_SESSION',
      currentSession: null,
      windows: { TODAY: null, '7_TRADING_SESSIONS': null, '30_TRADING_SESSIONS': null },
      sessionCount: 0,
    });
    mocks.workforce.mockResolvedValueOnce({
      asOf,
      status: 'AVAILABLE',
      shopId: '10000000-0000-4000-8000-000000000001',
      workers: [],
    });
    mocks.attention.mockResolvedValueOnce({
      asOf,
      status: 'AVAILABLE',
      items: [],
      count: 0,
      totals: {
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
        effectRisk: {
          NO_EXTERNAL_EFFECT: 0,
          POSSIBLE_CASH_CUSTODY: 0,
          POSSIBLE_EXTERNAL_PAYMENT: 0,
          POSSIBLE_PHYSICAL_GOODS: 0,
          POSSIBLE_COMBINED: 0,
          UNKNOWN_EFFECT: 0,
        },
      },
      limit: 100,
      hasMore: false,
      nextCursor: null,
    });

    renderPage();

    expect(
      await screen.findByText('No active Worker memberships are recorded for this shop.'),
    ).toBeVisible();
    expect(screen.getByText('No current business session is recorded.')).toBeVisible();
    expect(screen.getByText('No urgent items are reported by the Attention reader.')).toBeVisible();
  });
});
