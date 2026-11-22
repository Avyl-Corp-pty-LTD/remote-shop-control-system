import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, Navigate, RouterProvider } from 'react-router-dom';

type Read = {
  data?: unknown;
  isLoading?: boolean;
  isError?: boolean;
  isFetching?: boolean;
  fetchStatus?: string;
};
const mocks = vi.hoisted(() => ({
  reads: {} as Record<string, Read>,
  calls: [] as { module: string; params: unknown }[],
  refresh: {} as Record<string, ReturnType<typeof vi.fn>>,
  review: vi.fn(),
  expenseForm: vi.fn(),
  custody: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: { shopId: 's1', userId: 'u1', authGeneration: 1, role: 'owner', shopName: 'Shop' },
    capabilities: { canSync: true, canAccessOwnerOnlineRoutes: true },
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({
    kind: 'ready',
    // The Opening cash panel reads the shop's setup status; answer it as a shop with no opening cash.
    client: { rpc: async () => ({ data: { openingFloatRecorded: false }, error: null }) },
  }),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: (module: string, params: unknown) => {
    mocks.calls.push({ module, params });
    mocks.refresh[module] ??= vi.fn();
    const read = mocks.reads[module] ?? {};
    return {
      data: read.data,
      isLoading: read.isLoading ?? false,
      isError: read.isError ?? false,
      isFetching: read.isFetching ?? false,
      fetchStatus: read.fetchStatus ?? 'idle',
      refresh: mocks.refresh[module],
    };
  },
}));
// The review, custody and form components keep their own tests; here only their wiring matters.
vi.mock('./CashVarianceReview', () => ({
  CashVarianceReview: (props: Record<string, unknown>) => {
    mocks.review(props);
    return <p data-testid="variance-review">Review controls</p>;
  },
}));
vi.mock('../../features/cash/CashDepositCustodyPanel', () => ({
  CashDepositCustodyPanel: (props: { sessionId: string | null }) => {
    mocks.custody(props);
    return <p data-testid="custody">Custody for {props.sessionId ?? 'no session'}</p>;
  },
}));
vi.mock('./OwnerPages', () => ({
  OwnerOperatingExpenseForm: (props: Record<string, unknown>) => {
    mocks.expenseForm(props);
    return <p data-testid="session-expense">Session expense form</p>;
  },
  OwnerOffSessionOperatingExpenseForm: () => (
    <p data-testid="off-session-expense">Off-session expense form</p>
  ),
  OwnerLastVerifiedCash: () => <p data-testid="last-verified">Last verified cash panel</p>,
  OwnerSessionHistory: () => <p data-testid="session-history">Session history panel</p>,
}));

import OwnerCashPage, {
  CashHistorySection,
  CashMovementsSection,
  CashOverviewSection,
  CashReconciliationSection,
} from './OwnerCashWorkspace';

const SESSION = '11111111-1111-4111-8111-111111111111';
const COUNT = '22222222-2222-4222-8222-222222222222';
const asOf = '2026-11-15T10:00:00.000Z';

function sessionWindows(state: 'OPEN' | 'ACTIVE' | 'CLOSING' | 'CLOSED', sessionId = SESSION) {
  return {
    asOf,
    status: 'AVAILABLE',
    currentSession: {
      sessionId,
      state,
      businessDate: '2026-11-15',
      openedAt: '2026-11-15T06:00:00.000Z',
      closedAt: state === 'CLOSED' ? '2026-11-15T16:00:00.000Z' : null,
      ordinal: 3,
      orderBasis: 'allocated',
      inProgress: state !== 'CLOSED',
      continuesPastMidnight: false,
    },
    windows: { TODAY: null, '7_TRADING_SESSIONS': null, '30_TRADING_SESSIONS': null },
    sessionCount: 3,
  };
}

function cash(overrides: Record<string, unknown> = {}) {
  return {
    asOf,
    status: 'AVAILABLE',
    quality: 'GOOD',
    sessionId: SESSION,
    basisState: 'ESTABLISHED',
    basisSource: 'opening_float',
    expectedCents: '57000',
    retainedTargetCents: '20000',
    expectedDepositCents: '37000',
    movementNetCents: '7000',
    countState: 'NOT_SUBMITTED',
    possibleUnsynced: false,
    latestCount: null,
    deposits: [],
    movementTotals: {
      cashSalesCents: '9000',
      cashExpensesCents: '-2000',
      depositsCents: '-10000',
      repaymentsCents: '2500',
      cashCorrectionsNetCents: '-500',
      cashRefundsNetCents: '1500',
    },
    openRefundLifecycleItems: 2,
    awaitingCashOperations: 0,
    contractVersion: 2,
    custody: { outstandingHandoverCents: '10000', items: [] },
    ...overrides,
  };
}

type Review = {
  status: 'OPEN' | 'CLOSED' | 'NOT_APPLICABLE';
  disposition: 'REVIEWED' | 'REOPENED' | null;
};
function count(
  varianceCents: string | null,
  review: Review = { status: 'OPEN', disposition: null },
) {
  return {
    countId: COUNT,
    attemptSeq: 2,
    countedCents: '46000',
    expectedCents: varianceCents === null ? null : '47000',
    varianceCents,
    recordedAt: '2026-11-15T15:30:00.000Z',
    review,
  };
}

function renderCash(path: string) {
  const router = createMemoryRouter(
    [
      {
        path: '/owner/cash',
        element: <OwnerCashPage />,
        children: [
          { index: true, element: <Navigate to="overview" replace /> },
          { path: 'overview', element: <CashOverviewSection /> },
          { path: 'movements', element: <CashMovementsSection /> },
          { path: 'reconciliation', element: <CashReconciliationSection /> },
          { path: 'history', element: <CashHistorySection /> },
          { path: '*', element: <Navigate to="/owner/cash/overview" replace /> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const tab = (name: string) =>
  within(screen.getByRole('navigation', { name: 'Shop Cash sections' })).getByRole('link', {
    name,
  });
const card = (name: string) => screen.getByRole('article', { name });

beforeEach(() => {
  mocks.reads = { cash: { data: cash() }, session: { data: sessionWindows('ACTIVE') } };
});
afterEach(() => {
  cleanup();
  mocks.calls = [];
  mocks.refresh = {};
  vi.clearAllMocks();
});

describe('Shop Cash workspace navigation', () => {
  it('opens on Overview with the purple pill selected and four sections in order', () => {
    const router = renderCash('/owner/cash');
    expect(router.state.location.pathname).toBe('/owner/cash/overview');
    const links = within(
      screen.getByRole('navigation', { name: 'Shop Cash sections' }),
    ).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual([
      'Overview',
      'Movements',
      'Reconciliation',
      'History',
    ]);
    expect(tab('Overview')).toHaveAttribute('aria-current', 'page');
    expect(tab('Movements')).not.toHaveAttribute('aria-current');
    expect(screen.getByText(/Monitor cash in the till, review movements/u)).toBeInTheDocument();
  });

  it('switches sections, keeps back/forward history and supports direct links', async () => {
    const user = userEvent.setup();
    const router = renderCash('/owner/cash/overview');
    await user.click(tab('Movements'));
    expect(router.state.location.pathname).toBe('/owner/cash/movements');
    expect(tab('Movements')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { name: 'Cash movements this session' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Cash record quality' })).not.toBeInTheDocument();
    await user.click(tab('History'));
    expect(screen.getByTestId('session-history')).toBeInTheDocument();
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).toBe('/owner/cash/movements');
    await act(() => router.navigate(1));
    expect(router.state.location.pathname).toBe('/owner/cash/history');
  });

  it('opens a direct section link and sends unknown sections to Overview', () => {
    renderCash('/owner/cash/reconciliation');
    expect(tab('Reconciliation')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { name: 'Count status' })).toBeInTheDocument();
    cleanup();
    const router = renderCash('/owner/cash/not-a-section');
    expect(router.state.location.pathname).toBe('/owner/cash/overview');
  });
});

describe('Shop Cash overview', () => {
  it('names the current session and keeps expected cash separate from a count', () => {
    renderCash('/owner/cash/overview');
    const identity = screen.getByRole('region', { name: 'Current session' });
    expect(identity).toHaveTextContent('Sun, 15 Nov 2026');
    expect(identity).toHaveTextContent('Trading');
    expect(card('Expected cash')).toHaveTextContent('R570.00');
    expect(card('Expected cash')).toHaveTextContent(/It is not a count of the till/u);
    expect(card('Physical cash count')).toHaveTextContent('Not counted');
    expect(card('Physical cash count')).toHaveTextContent('No count yet — no closing in progress');
    expect(card('Cash difference')).toHaveTextContent('No count yet');
    expect(card('Cash difference')).not.toHaveTextContent('R0.00');
    expect(card('Opening cash basis')).toHaveTextContent('Opening float');
    expect(screen.queryByText('No session is open')).not.toBeInTheDocument();
  });

  it('labels a closed latest session as that session’s final position, not live cash', () => {
    mocks.reads.session = { data: sessionWindows('CLOSED') };
    mocks.reads.cash = {
      data: cash({ countState: 'SUBMITTED', latestCount: count('-1000') }),
    };
    renderCash('/owner/cash/overview');
    expect(screen.getByRole('region', { name: 'Latest closed session' })).toHaveTextContent(
      /Closed · not live/u,
    );
    expect(screen.getByText('No session is open')).toBeInTheDocument();
    expect(screen.getByText(/not live till cash/u)).toBeInTheDocument();
    expect(card('Expected cash at close')).toHaveTextContent('R570.00');
    expect(card('Physical cash count')).toHaveTextContent('R460.00');
    expect(card('Cash difference')).toHaveTextContent('R10.00 short');
  });

  it('does not invent a session when the session reader names a different one', () => {
    mocks.reads.session = {
      data: sessionWindows('ACTIVE', '99999999-9999-4999-8999-999999999999'),
    };
    renderCash('/owner/cash/overview');
    expect(screen.getByText('Session details unavailable')).toBeInTheDocument();
    expect(screen.getByText('LUNA couldn’t confirm which session this is')).toBeInTheDocument();
    expect(screen.queryByText('Sun, 15 Nov 2026')).not.toBeInTheDocument();
  });

  it('shows an unknown basis as unknown, never as R0.00, and prompts for the float', () => {
    mocks.reads.session = { data: sessionWindows('OPEN') };
    mocks.reads.cash = {
      data: cash({
        quality: 'UNKNOWN',
        basisState: 'EXPECTED_UNKNOWN',
        basisSource: 'no_basis',
        expectedCents: null,
        expectedDepositCents: null,
      }),
    };
    renderCash('/owner/cash/overview');
    expect(card('Expected cash')).toHaveTextContent('Unknown');
    expect(card('Expected cash')).not.toHaveTextContent('R0.00');
    expect(card('Opening cash basis')).toHaveTextContent('Not established');
    expect(
      screen.getByText('Expected cash is unknown: no opening basis is recorded for this session.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Opening cash is not set')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Cash operations' })).toHaveTextContent(
      /Expected to bank \(estimate\)Unavailable/u,
    );
  });

  it('explains GOOD quality as record integrity, not a physical count', () => {
    renderCash('/owner/cash/overview');
    const quality = screen.getByRole('region', { name: 'Cash record quality' });
    expect(within(quality).getByText('Complete')).toBeInTheDocument();
    expect(quality).toHaveTextContent(/does not mean the cash was counted/u);
    expect(quality).toHaveTextContent('No cash issues reported for this session.');
    expect(quality).not.toHaveTextContent(/verified/iu);
    expect(quality).toHaveTextContent(/can’t report work it hasn’t sent/u);
    expect(within(quality).queryByRole('link', { name: 'Open Attention' })).not.toBeInTheDocument();
  });

  it('lists every supported warning, including possible unsynced Worker activity', () => {
    mocks.reads.session = { data: sessionWindows('CLOSING') };
    mocks.reads.cash = {
      data: cash({ quality: 'INCOMPLETE', possibleUnsynced: true, awaitingCashOperations: 2 }),
    };
    renderCash('/owner/cash/overview');
    const quality = screen.getByRole('region', { name: 'Cash record quality' });
    expect(within(quality).getByText('Incomplete')).toBeInTheDocument();
    expect(quality).toHaveTextContent(/may not be included yet/u);
    expect(quality).toHaveTextContent(
      'Closing is in progress, but no cash count has been submitted.',
    );
    expect(quality).toHaveTextContent('2 cash-affecting operations are waiting or need attention.');
    expect(within(quality).getByRole('link', { name: 'Open Attention' })).toHaveAttribute(
      'href',
      '/owner/attention',
    );
  });

  it('labels open refunds as shop-wide and expected-to-bank as an estimate', () => {
    renderCash('/owner/cash/overview');
    const ops = screen.getByRole('region', { name: 'Cash operations' });
    expect(ops).toHaveTextContent(/Open refunds \(whole shop\)2/u);
    expect(ops).toHaveTextContent(/not only this session/u);
    expect(ops).toHaveTextContent(/Expected to bank \(estimate\)R370.00/u);
    expect(ops).toHaveTextContent(/is not money deposited/u);
  });

  it('shows a reader failure with a working retry instead of an empty position', async () => {
    const user = userEvent.setup();
    mocks.reads.cash = { isError: true };
    renderCash('/owner/cash/overview');
    expect(screen.getByRole('alert')).toHaveTextContent('Cash information couldn’t be loaded');
    expect(screen.queryByText('R0.00')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(mocks.refresh.cash).toHaveBeenCalledTimes(1);
  });

  it('marks stale data after a failed refresh and keeps the last confirmed figures', () => {
    mocks.reads.cash = { data: cash(), isError: true };
    renderCash('/owner/cash/overview');
    expect(screen.getByText('The latest update did not load')).toBeInTheDocument();
    expect(card('Expected cash')).toHaveTextContent('R570.00');
  });

  it('separates UNAVAILABLE, offline, loading and no-session states', () => {
    mocks.reads.cash = {
      data: {
        asOf,
        status: 'UNAVAILABLE',
        quality: 'UNKNOWN',
        contractVersion: 2,
        custody: { outstandingHandoverCents: '0', items: [] },
      },
    };
    renderCash('/owner/cash/overview');
    expect(screen.getByRole('alert')).toHaveTextContent('Cash information unavailable');
    cleanup();
    mocks.reads.cash = { fetchStatus: 'paused' };
    renderCash('/owner/cash/overview');
    expect(screen.getByText('You are offline')).toBeInTheDocument();
    cleanup();
    mocks.reads.cash = { isLoading: true };
    renderCash('/owner/cash/overview');
    expect(screen.getByLabelText('Loading the cash overview')).toBeInTheDocument();
    cleanup();
    mocks.reads.cash = {
      data: {
        asOf,
        status: 'NO_CURRENT_BUSINESS_SESSION',
        quality: 'UNKNOWN',
        contractVersion: 2,
        custody: { outstandingHandoverCents: '0', items: [] },
      },
    };
    renderCash('/owner/cash/overview');
    expect(screen.getByText('No current business session')).toBeInTheDocument();
    expect(screen.getByText(/confirmed result, not a failed read/u)).toBeInTheDocument();
  });

  it('refreshes both the cash and session readers from the session panel', async () => {
    const user = userEvent.setup();
    renderCash('/owner/cash/overview');
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(mocks.refresh.cash).toHaveBeenCalledTimes(1);
    expect(mocks.refresh.session).toHaveBeenCalledTimes(1);
  });
});

describe('Shop Cash movements', () => {
  it('shows each movement with its direction and sign, refunds as an outflow', () => {
    renderCash('/owner/cash/movements');
    const panel = screen.getByRole('region', { name: 'Cash movements this session' });
    const row = (label: string) => within(panel).getByText(label).closest('.luna-fp-row');
    expect(row('Cash sales')).toHaveTextContent('+R90.00');
    expect(row('Credit repayments in cash')).toHaveTextContent('+R25.00');
    expect(row('Credit repayments in cash')).toHaveTextContent(/Not new sales revenue/u);
    expect(row('Expenses paid from the till')).toHaveTextContent('−R20.00');
    expect(row('Cash refunds paid')).toHaveTextContent('−R15.00');
    expect(row('Cash refunds paid')).toHaveTextContent('removes R15.00 from expected cash');
    expect(row('Cash removed for banking')).toHaveTextContent('−R100.00');
    expect(row('Cash removed for banking')).toHaveTextContent(/not an expense/u);
    expect(row('Cash corrections (net)')).toHaveTextContent('−R5.00');
    expect(row('Net change from movements')).toHaveTextContent('+R70.00');
    expect(row('Expected cash now')).toHaveTextContent('R570.00');
    expect(panel).toHaveTextContent(/Pending refunds don’t reduce cash/u);
    expect(panel).toHaveTextContent(
      /Bookkeeping corrections to expenses don’t create cash movements/u,
    );
  });

  it('keeps the expense writers and custody workflow, attributed to the current session', () => {
    renderCash('/owner/cash/movements');
    expect(screen.getByTestId('session-expense')).toBeInTheDocument();
    expect(mocks.expenseForm).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: SESSION,
        sessionState: 'ACTIVE',
        businessDate: '2026-11-15',
      }),
    );
    expect(screen.getByTestId('off-session-expense')).toBeInTheDocument();
    expect(mocks.custody).toHaveBeenCalledWith({ sessionId: SESSION });
  });

  it('puts Opening cash and the record guide first, and gives each existing action an anchor target', () => {
    mocks.reads.session = { data: sessionWindows('OPEN') };
    const { container } = (() => {
      renderCash('/owner/cash/movements');
      return { container: document.body };
    })();
    expect(screen.getByRole('region', { name: 'Opening cash' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'What do you want to record?' })).toBeInTheDocument();
    // Opening cash comes before every cash-out action: setting it later may no longer be possible.
    const order = [
      'cash-opening',
      'cash-guide',
      'cash-till-expense',
      'cash-off-till-expense',
      'cash-custody',
    ].map((id) => container.querySelector(`#${id}`));
    for (const element of order) expect(element).not.toBeNull();
    for (let index = 1; index < order.length; index += 1) {
      expect(
        order[index - 1]!.compareDocumentPosition(order[index]!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    expect(container.querySelector('#cash-till-expense')).toContainElement(
      screen.getByTestId('session-expense'),
    );
    expect(container.querySelector('#cash-off-till-expense')).toContainElement(
      screen.getByTestId('off-session-expense'),
    );
    expect(container.querySelector('#cash-custody')).toContainElement(
      screen.getByTestId('custody'),
    );
  });

  it('scrolls to the section named in the link hash (Overview links to #cash-opening)', () => {
    mocks.reads.session = { data: sessionWindows('OPEN') };
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    renderCash('/owner/cash/movements#cash-opening');
    expect(scroll).toHaveBeenCalled();
    const target = scroll.mock.contexts[0] as HTMLElement;
    expect(target.id).toBe('cash-opening');
  });

  it('does not offer opening cash when the summary already shows cash activity', async () => {
    mocks.reads.session = { data: sessionWindows('OPEN') };
    mocks.reads.cash = { data: cash({ basisState: 'EXPECTED_UNKNOWN', basisSource: 'no_basis' }) };
    renderCash('/owner/cash/movements');
    expect(
      await screen.findByText(
        /Cash has already been recorded for this shop/u,
        {},
        { timeout: 4000 },
      ),
    ).toBeVisible();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('still offers opening cash when there is no session, so a new shop can be set up before trading', () => {
    mocks.reads.session = {
      data: {
        ...sessionWindows('OPEN'),
        status: 'NO_CURRENT_BUSINESS_SESSION',
        currentSession: null,
      },
    };
    mocks.reads.cash = {
      data: { asOf, status: 'NO_CURRENT_BUSINESS_SESSION', quality: 'UNKNOWN' },
    };
    renderCash('/owner/cash/movements');
    expect(screen.getByRole('region', { name: 'Opening cash' })).toBeInTheDocument();
  });

  it('keeps off-session expenses and custody available when no session exists', () => {
    mocks.reads.session = {
      data: {
        ...sessionWindows('ACTIVE'),
        status: 'NO_CURRENT_BUSINESS_SESSION',
        currentSession: null,
      },
    };
    mocks.reads.cash = {
      data: {
        asOf,
        status: 'NO_CURRENT_BUSINESS_SESSION',
        quality: 'UNKNOWN',
        contractVersion: 2,
        custody: { outstandingHandoverCents: '0', items: [] },
      },
    };
    renderCash('/owner/cash/movements');
    expect(screen.queryByTestId('session-expense')).not.toBeInTheDocument();
    expect(screen.getByTestId('off-session-expense')).toBeInTheDocument();
    expect(mocks.custody).toHaveBeenCalledWith({ sessionId: null });
  });

  it('lists deposits recorded outside custody when the reader returns them', () => {
    mocks.reads.cash = {
      data: cash({
        deposits: [
          {
            depositId: '33333333-3333-4333-8333-333333333333',
            recordedAt: asOf,
            bankedOn: '2026-11-14',
            expectedCents: '30000',
            actualCents: '29500',
            varianceCents: '-500',
          },
        ],
      }),
    };
    renderCash('/owner/cash/movements');
    const deposits = screen.getByRole('region', { name: 'Recorded bank deposits' });
    expect(deposits).toHaveTextContent('Sat, 14 Nov 2026');
    expect(deposits).toHaveTextContent('R5.00 short');
  });
});

describe('Shop Cash overview stays read-only', () => {
  it('has no input or cash-changing action, and links an unset opening cash to Movements', () => {
    mocks.reads.session = { data: sessionWindows('OPEN') };
    mocks.reads.cash = {
      data: cash({
        quality: 'UNKNOWN',
        basisState: 'EXPECTED_UNKNOWN',
        basisSource: 'no_basis',
        expectedCents: null,
        expectedDepositCents: null,
      }),
    };
    renderCash('/owner/cash/overview');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /set opening cash|add cash|record/iu })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Opening cash' })).toBeNull();
    const link = screen.getByRole('link', { name: 'Set opening cash' });
    expect(link).toHaveAttribute('href', '/owner/cash/movements#cash-opening');
    expect(
      screen.getByText(/You set it on the Movements tab, before trading starts/u),
    ).toBeVisible();
  });

  it('shows no setup prompt when opening cash is established', () => {
    mocks.reads.session = { data: sessionWindows('OPEN') };
    renderCash('/owner/cash/overview');
    expect(screen.queryByText('Opening cash is not set')).toBeNull();
  });
});

describe('Shop Cash reconciliation', () => {
  it('shows a closing session without a count as expected, not reconciled', () => {
    mocks.reads.session = { data: sessionWindows('CLOSING') };
    renderCash('/owner/cash/reconciliation');
    const status = screen.getByRole('region', { name: 'Count status' });
    expect(status).toHaveTextContent('Count expected');
    expect(status).toHaveTextContent(/not a matched or reconciled session/u);
    expect(screen.queryByTestId('variance-review')).not.toBeInTheDocument();
    expect(screen.queryByText(/R0\.00/u)).not.toBeInTheDocument();
  });

  it('shows a non-zero difference for review and passes the exact count to the review', () => {
    mocks.reads.cash = { data: cash({ countState: 'SUBMITTED', latestCount: count('-1000') }) };
    renderCash('/owner/cash/reconciliation');
    expect(screen.getByRole('region', { name: 'Count status' })).toHaveTextContent(
      'Difference to review',
    );
    expect(card('Expected at count')).toHaveTextContent('R470.00');
    expect(card('Counted cash')).toHaveTextContent('R460.00');
    expect(card('Difference')).toHaveTextContent('R10.00 short');
    expect(screen.getByRole('region', { name: 'Owner review' })).toHaveTextContent(
      /doesn’t change the count, expected cash or any ledger/u,
    );
    expect(mocks.review).toHaveBeenCalledWith({
      countId: COUNT,
      sessionId: SESSION,
      attemptSeq: 2,
      referenceVarianceCents: '-1000',
    });
  });

  it('labels reviewed and reopened differences from the reader’s review state', () => {
    mocks.reads.cash = {
      data: cash({
        countState: 'SUBMITTED',
        latestCount: count('250', { status: 'CLOSED', disposition: 'REVIEWED' }),
      }),
    };
    renderCash('/owner/cash/reconciliation');
    expect(screen.getByRole('region', { name: 'Count status' })).toHaveTextContent(
      'Difference reviewed',
    );
    expect(card('Difference')).toHaveTextContent('R2.50 over');
    cleanup();
    mocks.reads.cash = {
      data: cash({
        countState: 'SUBMITTED',
        latestCount: count('250', { status: 'OPEN', disposition: 'REOPENED' }),
      }),
    };
    renderCash('/owner/cash/reconciliation');
    expect(screen.getByRole('region', { name: 'Count status' })).toHaveTextContent(
      'Review reopened',
    );
  });

  it('needs no review when the count matched expected cash', () => {
    mocks.reads.cash = {
      data: cash({
        countState: 'SUBMITTED',
        latestCount: count('0', { status: 'NOT_APPLICABLE', disposition: null }),
      }),
    };
    renderCash('/owner/cash/reconciliation');
    expect(screen.getByRole('region', { name: 'Count status' })).toHaveTextContent(
      'Counted · no difference',
    );
    expect(card('Difference')).toHaveTextContent('No difference');
    expect(screen.getByText(/No review needed/u)).toBeInTheDocument();
    expect(mocks.review).not.toHaveBeenCalled();
  });

  it('shows a count without an expected amount as unknown, not zero', () => {
    mocks.reads.cash = {
      data: cash({ countState: 'SUBMITTED', expectedCents: null, latestCount: count(null) }),
    };
    renderCash('/owner/cash/reconciliation');
    expect(screen.getByRole('region', { name: 'Count status' })).toHaveTextContent(
      'Counted · expected unknown',
    );
    expect(card('Expected at count')).toHaveTextContent('Unknown');
    expect(card('Difference')).toHaveTextContent('Unknown');
  });

  it('explains an exception close from the session history reader', () => {
    mocks.reads.session = { data: sessionWindows('CLOSED') };
    mocks.reads['session-history-v1'] = {
      data: {
        asOf,
        status: 'AVAILABLE',
        contractVersion: 1,
        hasMore: false,
        nextCursor: null,
        items: [{ sessionId: SESSION, closeMode: 'exception', state: 'CLOSED' }],
      },
    };
    renderCash('/owner/cash/reconciliation');
    expect(screen.getByRole('region', { name: 'Count status' })).toHaveTextContent(
      /closed through an exception, without a cash count/u,
    );
  });

  it('keeps counting with Workers and gives the Owner no count writer', () => {
    renderCash('/owner/cash/reconciliation');
    const boundary = screen.getByRole('region', { name: 'How cash is counted' });
    expect(boundary).toHaveTextContent(/without seeing the expected amount/u);
    expect(boundary).toHaveTextContent(/This page doesn’t record counts/u);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });
});

describe('Shop Cash history', () => {
  it('shows the verified cash and session history readers with deeper links', () => {
    renderCash('/owner/cash/history');
    expect(screen.getByTestId('last-verified')).toBeInTheDocument();
    expect(screen.getByTestId('session-history')).toBeInTheDocument();
    expect(screen.getByText(/Each row belongs to its own session/u)).toBeInTheDocument();
    const related = screen.getByRole('navigation', { name: 'Related pages' });
    expect(within(related).getByRole('link', { name: /Cash & Expenses/u })).toHaveAttribute(
      'href',
      '/owner/reports?view=cash',
    );
    expect(within(related).getByRole('link', { name: 'Financial Performance' })).toHaveAttribute(
      'href',
      '/owner?view=performance',
    );
    expect(within(related).getByRole('link', { name: 'Shop Activity' })).toHaveAttribute(
      'href',
      '/owner/activity',
    );
    expect(within(related).getByRole('link', { name: 'Refunds' })).toHaveAttribute(
      'href',
      '/owner/refunds',
    );
  });
});
