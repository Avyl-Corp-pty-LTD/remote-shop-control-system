import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import {
  overviewHandlers,
  type OverviewScenario,
} from '../../../../../tests/e2e/support/owner-overview-fixtures';

/**
 * The Overview renders from the same strict reader shapes the browser verification uses
 * (tests/e2e/support/owner-overview-fixtures.ts), keyed by reader module and parameters.
 */
const mocks = vi.hoisted(() => ({
  reads: {} as Record<string, { data?: unknown; isError?: boolean }>,
  readiness: null as unknown,
}));
vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      shopId: '00000000-0000-4000-8000-000000000000',
      authGeneration: 1,
      role: 'owner',
      shopName: 'Corner Shop',
    },
    capabilities: { canAccessOwnerOnlineRoutes: true },
  }),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: (module: string, params: unknown) => {
    const read = mocks.reads[`${module}:${JSON.stringify(params)}`] ?? mocks.reads[module];
    return {
      data: read?.data,
      isError: read?.isError ?? false,
      isLoading: false,
      refresh: vi.fn(),
    };
  },
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({
    kind: 'ready',
    client: {
      rpc: async () =>
        mocks.readiness instanceof Error
          ? { data: null, error: mocks.readiness }
          : { data: mocks.readiness, error: null },
    },
  }),
}));
vi.mock('./OwnerHomePage', () => ({
  default: (props: { setupTasks: { label: string }[] }) => (
    <div data-testid="decisions-body">
      {props.setupTasks.map((task) => (
        <p key={task.label}>{task.label}</p>
      ))}
    </div>
  ),
}));

import { OwnerOverviewDashboard } from './OwnerOverview';

function load(scenario: OverviewScenario) {
  const { handlers } = overviewHandlers(scenario);
  const call = (name: string, body: unknown = {}) => ({ data: handlers[name]!(body) });
  mocks.readiness = handlers.luna_owner_setup_readiness_v1!({});
  mocks.reads = {
    home: call('owner_home_summary'),
    session: call('owner_session_windows'),
    'sales:"TODAY"': call('owner_sales_summary', { p_window: 'TODAY' }),
    'sales:"7_TRADING_SESSIONS"': call('owner_sales_summary', { p_window: '7_TRADING_SESSIONS' }),
    attention: call('owner_attention_page'),
    cash: call('owner_cash_summary_v2'),
    'last-verified-cash-v1': call('owner_last_verified_cash_v1'),
    stock: call('owner_stock_summary'),
    freshness: call('owner_freshness_summary'),
    'activity-v2': call('owner_activity_feed_v2'),
    'reports-profitability-v1': call('owner_report_profitability_v1', {
      p_anchor_date: '2026-11-22',
    }),
  };
}

function renderOverview() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/owner']}>
        <OwnerOverviewDashboard />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The value of one Shop pulse fact (the original translucent white fact tiles). */
const pulseFact = (label: string) =>
  within(screen.getByRole('region', { name: 'Shop pulse' }))
    .getByText(label, { selector: 'dt' })
    .closest('div')!
    .querySelector('dd') as HTMLElement;

beforeEach(() => load('trading'));
afterEach(() => cleanup());

describe('Shop pulse', () => {
  it('keeps the original SESSION presentation with the improved operational facts', () => {
    renderOverview();
    const pulse = screen.getByRole('region', { name: 'Shop pulse' });
    expect(within(pulse).getByText('Session')).toBeInTheDocument();
    expect(pulse.querySelector('.luna-session-state')).toHaveTextContent('Trading · 2026-11-20');
    expect(within(pulse).getByText('This session continues past midnight.')).toBeInTheDocument();
    expect(within(pulse).getByText('Corner Shop')).toHaveClass('luna-shop-name');
    expect(pulseFact('Cash control')).toHaveTextContent('Basis established');
    expect(pulseFact('Last confirmed sale')).toHaveTextContent(/R45\.00 · .* · Worker/);
    for (const technical of [/freshness/i, /response age/i, /data quality/i])
      expect(within(pulse).queryByText(technical)).toBeNull();
    // Shop status is the session block itself, never a duplicate tile.
    expect(within(pulse).queryByText('Shop status')).toBeNull();
  });

  it('makes Needs action a keyboard-reachable link to Attention', () => {
    renderOverview();
    const link = screen.getByRole('link', { name: 'Needs action: 1 item. Open Attention' });
    expect(link).toHaveAttribute('href', '/owner/attention');
    link.focus();
    expect(link).toHaveFocus();
  });

  it('counts only actionable attention, not every open item', () => {
    load('trading');
    const page = mocks.reads.attention!.data as {
      totals: { actionable: number; openParents: number };
    };
    page.totals = { ...page.totals, actionable: 0, openParents: 3 };
    renderOverview();
    expect(
      screen.getByRole('link', { name: 'Needs action: 0 items. Open Attention' }),
    ).toBeVisible();
  });

  it('says Unavailable instead of inventing values when readers fail', () => {
    mocks.reads.session = { isError: true };
    mocks.reads['sales:"7_TRADING_SESSIONS"'] = { isError: true };
    mocks.reads.home = { isError: true };
    mocks.reads.attention = { isError: true };
    renderOverview();
    const pulse = screen.getByRole('region', { name: 'Shop pulse' });
    expect(pulse.querySelector('.luna-session-state')).toHaveTextContent(
      'Session status unavailable',
    );
    expect(pulseFact('Last confirmed sale')).toHaveTextContent(/^Unavailable/);
    expect(pulseFact('Cash control')).toHaveTextContent(/^Unavailable/);
    expect(
      screen.getByRole('link', { name: 'Needs action: count unavailable. Open Attention' }),
    ).toBeInTheDocument();
  });

  it('shows an empty state when the shop has never sold', () => {
    load('new-shop');
    renderOverview();
    expect(pulseFact('Last confirmed sale')).toHaveTextContent(/^No sales yet/);
    expect(
      screen.getByRole('region', { name: 'Shop pulse' }).querySelector('.luna-session-state'),
    ).toHaveTextContent('No current business session');
  });
});

describe('Sales performance', () => {
  it('labels the session context and leads with gross sales for that session', () => {
    renderOverview();
    const sales = screen.getByRole('region', { name: 'Sales Data' });
    expect(within(sales).getByText(/Current session · business day/)).toBeInTheDocument();
    expect(sales.querySelector('.luna-ov-headline-value')).toHaveTextContent('R200.00');
    expect(within(sales).getByText('R66.67')).toBeInTheDocument();
    expect(within(sales).getByText('Credit (owed)')).toBeInTheDocument();
  });

  it('hides net sales unless a report covers exactly this session', () => {
    renderOverview();
    expect(screen.queryByText('Net after refunds')).toBeNull();
  });

  it('describes the chart for assistive technology, oldest first, marking the live session', () => {
    renderOverview();
    const rows = screen.getByRole('table', { hidden: true }).querySelectorAll('tbody tr');
    expect([...rows].map((row) => row.textContent)).toEqual([
      expect.stringMatching(/18 Nov 2026R315\.009/),
      expect.stringMatching(/19 Nov 2026R0\.000/),
      expect.stringMatching(/20 Nov 2026 \(in progress\)R200\.003/),
    ]);
  });

  it('treats NO_TRADING_SESSIONS as an empty state, not a failure', () => {
    const today = mocks.reads['sales:"TODAY"']!.data as Record<string, unknown>;
    today.status = 'NO_TRADING_SESSIONS';
    renderOverview();
    const sales = screen.getByRole('region', { name: 'Sales Data' });
    expect(within(sales).getByText(/No sessions yet/)).toBeInTheDocument();
    expect(within(sales).queryByText(/unavailable/i)).toBeNull();
  });

  it('says plainly when recent sessions have no sales instead of drawing an empty chart', () => {
    load('setup-open');
    renderOverview();
    expect(screen.getByText('No sales recorded in this session yet.')).toBeInTheDocument();
    expect(screen.queryByText('Payment mix')).toBeNull();
  });
});

describe('Cash and stock', () => {
  it('shows Unknown, never R0.00, when the opening cash basis is missing', () => {
    load('attention-heavy');
    renderOverview();
    const cash = screen.getByRole('region', { name: 'Cash' });
    expect(within(cash).getByText('Unknown')).toBeInTheDocument();
    expect(within(cash).queryByText('R0.00')).toBeNull();
    expect(
      within(cash).getByText(/opening cash for this session has not been recorded/),
    ).toBeVisible();
  });

  it('shows a known R0.00 expected amount as a real figure', () => {
    const home = mocks.reads.home!.data as { cash: Record<string, unknown> };
    home.cash = { ...home.cash, basisState: 'ESTABLISHED', expectedCents: '0' };
    renderOverview();
    const cash = screen.getByRole('region', { name: 'Cash' });
    expect(within(cash).getByText('R0.00')).toBeInTheDocument();
  });

  it('shows a verified count difference with its review state', () => {
    load('closing');
    renderOverview();
    const cash = screen.getByRole('region', { name: 'Cash' });
    expect(within(cash).getByText(/R50\.00 short · not reviewed/)).toBeInTheDocument();
  });

  it('never shows "Not counted yet" when the cash count reader failed', () => {
    mocks.reads.cash = { isError: true };
    renderOverview();
    const cash = screen.getByRole('region', { name: 'Cash' });
    expect(within(cash).queryByText('Not counted yet')).toBeNull();
    expect(within(cash).queryByText('Needs a count')).toBeNull();
    expect(within(cash).getAllByText('Unavailable')).toHaveLength(2);
    expect(pulseFact('Cash control')).toHaveTextContent('Count status unavailable');
  });

  it('warns that zero low stock is incomplete while thresholds are missing', () => {
    renderOverview();
    const stock = screen.getByRole('region', { name: 'Stock' });
    expect(
      within(stock).getByText(/Low stock only counts products with a low-stock level/),
    ).toBeVisible();
    expect(within(stock).getByRole('link', { name: 'Stock' })).toHaveAttribute(
      'href',
      '/owner/stock',
    );
  });
});

describe('Decisions', () => {
  it('disappears completely while trading normally with setup complete', async () => {
    renderOverview();
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Decisions and closing support' })).toBeNull(),
    );
    expect(screen.queryByText(/Get your shop ready|Everything complete/)).toBeNull();
  });

  it('keeps a genuine outstanding requirement visible even while trading', async () => {
    load('attention-heavy');
    renderOverview();
    const decisions = await screen.findByRole('region', { name: 'Decisions and closing support' });
    expect(within(decisions).getByText('Record the opening cash')).toBeInTheDocument();
    expect(within(decisions).queryByText(/Set a price/)).toBeNull();
  });

  it('shows Worker-led closing progress from the server count states', async () => {
    load('closing');
    renderOverview();
    const decisions = await screen.findByRole('region', { name: 'Decisions and closing support' });
    expect(within(decisions).getByText(/The Worker counts the till and the stock/)).toBeVisible();
    expect(within(decisions).getByText('Cash count').nextSibling).toHaveTextContent('Submitted');
  });

  it('stays out of the way when setup progress cannot be read during trading', async () => {
    mocks.readiness = new Error('offline');
    renderOverview();
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Decisions and closing support' })).toBeNull(),
    );
  });
});

describe('Performance, system and activity', () => {
  it('explains why the current report day differs from the session business day', () => {
    renderOverview();
    const performance = screen.getByRole('region', { name: 'Performance' });
    expect(within(performance).getByText(/session in progress is dated 20 Nov/)).toBeVisible();
    expect(within(performance).getByRole('link', { name: 'View 20 Nov' })).toHaveAttribute(
      'href',
      '/owner/reports?period=DAY&date=2026-11-20',
    );
  });

  it('withholds gross profit when costs are missing instead of showing a partial figure', () => {
    const report = mocks.reads['reports-profitability-v1']!.data as Record<string, unknown>;
    Object.assign(report, {
      status: 'AVAILABLE',
      period: { ...(report.period as object), status: 'IN_PROGRESS' },
      revenue: {
        physicalNetSalesCents: '6000',
        digitalNetSalesCents: '0',
        netCompletedSalesCents: '6000',
      },
      cost: {
        availability: 'PARTIAL_COST_COVERAGE',
        physicalCogsCents: null,
        exactSubminor: null,
        exactMinusRoundedSubminor: null,
        requiredEventCount: 5,
        coveredEventCount: 3,
        missingEventCount: 2,
        missingReasons: [],
        noCogsReversalPostedCount: 0,
      },
      grossProfit: {
        availability: 'PARTIAL_COST_COVERAGE',
        physicalProductGrossProfitCents: null,
        physicalGrossMarginPercent: null,
        disclosure: 'Excludes digital services',
      },
    });
    renderOverview();
    const performance = screen.getByRole('region', { name: 'Performance' });
    expect(within(performance).getByText('Withheld: costs missing')).toBeInTheDocument();
    expect(within(performance).getByText('3 of 5')).toBeInTheDocument();
  });

  it('summarises tablets without ever claiming everything is synced', () => {
    renderOverview();
    const system = screen.getByRole('region', { name: 'System' });
    expect(within(system).getByText('1 of 2 tablets have not reported recently')).toBeVisible();
    expect(within(system).getByText(/offline can still hold unsent work/)).toBeVisible();
    expect(within(system).queryByText(/all synced|fully synced|up to date/i)).toBeNull();
  });

  it('names activity events from the authoritative feed and keeps unknown actors unknown', () => {
    renderOverview();
    const activity = screen.getByRole('region', { name: 'Recent activity' });
    const links = within(activity).getAllByRole('link');
    expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual(
      expect.arrayContaining([
        ['Sale recorded', '/owner/sales'],
        ['Stock received', '/owner/stock'],
        ['Expense recorded', '/owner/cash'],
        ['Trading started', '/owner'],
      ]),
    );
    expect(within(activity).getByText(/Actor not recorded/)).toBeInTheDocument();
    expect(within(activity).queryByText('Shop activity recorded')).toBeNull();
  });
});
