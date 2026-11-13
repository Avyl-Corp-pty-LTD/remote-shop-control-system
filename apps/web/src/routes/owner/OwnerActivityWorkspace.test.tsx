import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { OwnerActivityFeedV2 } from '@avyl/sync-contracts';
import { OwnerActivityV2Page } from './OwnerActivityWorkspace';

type Read = {
  data?: unknown;
  isLoading?: boolean;
  isPending?: boolean;
  isError?: boolean;
  isFetching?: boolean;
  fetchStatus?: string;
};
const mocks = vi.hoisted(() => ({
  activity: {} as Read,
  sessions: {} as Read,
  attention: {} as Read,
  refresh: vi.fn(),
  sessionRefresh: vi.fn(),
  filters: [] as unknown[],
  older: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({ account: { shopId: 's1', role: 'owner', shopName: 'Test Shop' } }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: (module: string, params: unknown) => {
    if (module === 'activity-v2') {
      mocks.filters.push(params);
      return { ...mocks.activity, refresh: mocks.refresh };
    }
    if (module === 'session') return { ...mocks.sessions, refresh: mocks.sessionRefresh };
    return { ...mocks.attention, refresh: vi.fn() };
  },
}));
vi.mock('../../data/remote/owner-dashboard', () => ({
  ownerDashboardReads: {
    activityFeedV2: (...args: unknown[]) => mocks.older(...args),
    session: vi.fn(),
    attention: vi.fn(),
  },
}));

type Event = OwnerActivityFeedV2['items'][number];
const uuid = (n: number) => `ac7e0000-0000-4000-8000-${String(n).padStart(12, '0')}`;
function event(n: number, serverTime: string, overrides: Partial<Event> = {}): Event {
  return {
    definitionVersion: 2,
    shopId: uuid(500),
    eventId: `e:${String(n).padStart(3, '0')}`,
    eventClass: 'BUSINESS_EVENT',
    sourceClass: 'sale',
    eventType: 'sale.recorded',
    summaryCode: 'sale_recorded',
    serverTime,
    recordedAt: serverTime,
    eventSessionId: uuid(900),
    sessionId: uuid(900),
    operationId: uuid(n),
    clientCreatedAt: serverTime,
    actorRole: 'worker',
    actorRef: null,
    effectStatus: 'BUSINESS_EFFECT_RECORDED',
    source: { table: 'sales', id: uuid(n) },
    sourceId: uuid(n),
    canonicalRef: { kind: 'sale', id: uuid(n) },
    detailRoute: `/owner/reports/sale/${uuid(n)}`,
    ...overrides,
  };
}
function feed(items: Event[], more = false): OwnerActivityFeedV2 {
  return {
    definitionVersion: 2,
    asOf: '2026-11-13T12:00:00.000Z',
    status: 'AVAILABLE',
    quality: 'COMPLETE',
    eventClassFilter: 'ALL',
    sessionFilter: null,
    from: null,
    toExclusive: null,
    items,
    count: items.length + (more ? 1 : 0),
    hasMore: more,
    nextCursor: more
      ? {
          serverTime: items.at(-1)!.serverTime,
          eventId: items.at(-1)!.eventId,
          scopeKey: 'a'.repeat(64),
        }
      : null,
  };
}

function Location() {
  const location = useLocation();
  return <p data-testid="location">{location.search}</p>;
}
function renderActivity(path = '/owner/activity') {
  window.history.replaceState(null, '', path);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <OwnerActivityV2Page />
      <Location />
    </MemoryRouter>,
  );
}

const sale = event(1, '2026-11-13T10:00:00.000Z');
const deposit = event(2, '2026-11-13T09:00:00.000Z', {
  sourceClass: 'cash',
  eventType: 'deposit.recorded',
  summaryCode: 'deposit_recorded',
  effectStatus: 'FINANCIAL_EFFECT_RECORDED',
  actorRole: 'owner',
  actorUserId: uuid(77),
  amountCents: '150000',
  canonicalRef: { kind: 'deposit', id: uuid(2) },
  detailRoute: '/owner/cash',
});
const rejected = event(3, '2026-11-12T08:00:00.000Z', {
  eventClass: 'EXCEPTION_SIGNAL',
  sourceClass: 'operation',
  eventType: 'operation.rejected',
  summaryCode: 'operation_rejected',
  effectStatus: 'COMMAND_REJECTED_EFFECT_NOT_IMPLIED',
  actorRole: 'unknown',
  clientCreatedAt: null,
  eventSessionId: null,
  sessionId: null,
  canonicalRef: { kind: 'operation', id: uuid(3) },
  detailRoute: '/owner/attention',
});

beforeEach(() => {
  mocks.activity = { data: feed([sale, deposit, rejected]) };
  mocks.sessions = {
    data: {
      currentSession: { sessionId: uuid(900), businessDate: '2026-11-13' },
      windows: {
        TODAY: { sessionIds: [uuid(900)] },
        '7_TRADING_SESSIONS': null,
        '30_TRADING_SESSIONS': null,
      },
    },
  };
  mocks.attention = { data: { totals: { actionable: 2 } } };
  mocks.filters = [];
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Shop Activity workspace', () => {
  it('lists events newest first under Johannesburg day headings', () => {
    renderActivity();
    const history = screen.getByRole('region', { name: 'Activity history' });
    const days = within(history).getAllByRole('heading', { level: 3 });
    expect(days.map((day) => day.textContent)).toEqual([
      'Friday, 13 November 2026',
      'Thursday, 12 November 2026',
    ]);
    expect(
      within(history)
        .getAllByRole('link', { name: /recorded|Rejected/u })
        .filter((link) => link.closest('.luna-activity-title'))
        .map((link) => link.textContent),
    ).toEqual(['Sale recorded', 'Bank deposit recorded', 'Operation Rejected']);
  });

  it('shows what happened, when, who and where in words, with the server time', () => {
    renderActivity();
    const row = screen.getByRole('listitem', { name: 'Sale recorded' });
    expect(row).toHaveTextContent('12:00 · Worker · Sales');
    expect(within(row).getByText('12:00').closest('time')).toHaveAttribute(
      'datetime',
      '2026-11-13T10:00:00.000Z',
    );
    expect(within(row).getByText('Completed', { selector: '.luna-ws-status' })).toBeVisible();
    expect(within(row).getByRole('link', { name: 'Sale recorded' })).toHaveAttribute(
      'href',
      `/owner/reports/sale/${uuid(1)}`,
    );
  });

  it('shows money only where the event carries an amount, formatted exactly', () => {
    renderActivity();
    expect(document.querySelectorAll('.luna-activity-amount')).toHaveLength(1);
    expect(
      screen
        .getByRole('listitem', { name: 'Bank deposit recorded' })
        .querySelector('.luna-activity-amount'),
    ).toHaveTextContent('R1,500.00');
    expect(screen.queryByText(/Total/u)).toBeNull();
  });

  it('marks rejected work in words and never invents an unknown actor or session', () => {
    renderActivity();
    const row = screen.getByRole('listitem', { name: 'Operation Rejected' });
    expect(row).toHaveAttribute('data-tone', 'bad');
    expect(within(row).getByText('Rejected', { selector: '.luna-ws-status' })).toBeVisible();
    expect(row).toHaveTextContent('Actor not recorded');
    fireEvent.click(within(row).getByText('Details'));
    expect(row).toHaveTextContent('No session recorded');
    expect(row).not.toHaveTextContent('Device time');
    expect(within(row).getByRole('link', { name: 'Open Attention' })).toHaveAttribute(
      'href',
      '/owner/attention',
    );
  });

  it('discloses details: recorded and device times, actor reference, session, amount and reference', () => {
    renderActivity();
    const row = screen.getByRole('listitem', { name: 'Bank deposit recorded' });
    const details = row.querySelector('details')!;
    expect(details.open).toBe(false);
    fireEvent.click(within(row).getByText('Details'));
    expect(details.open).toBe(true);
    expect(details).toHaveTextContent(/Recorded by LUNA\s*13 Nov 2026, 11:00/u);
    expect(details).toHaveTextContent('Device time');
    expect(details).toHaveTextContent('Owner · account …00000077');
    expect(details).not.toHaveTextContent(uuid(77));
    expect(details).toHaveTextContent(`Session ${uuid(900).slice(0, 8)}`);
    expect(details).toHaveTextContent(/Amount\s*R1,500\.00/u);
    expect(details).toHaveTextContent('deposit · Record 00000002');
    expect(within(row).getByRole('link', { name: 'Open Cash' })).toBeVisible();
  });

  it('states what is shown without a fake total, and links to Attention’s own count', () => {
    mocks.activity = { data: { ...feed([sale, deposit], true), count: 51 } };
    renderActivity();
    expect(
      screen.getByText(/Showing 2 events, newest first · older activity available/u),
    ).toBeInTheDocument();
    expect(screen.queryByText(/51/u)).toBeNull();
    expect(screen.getByText(/2 items need action in Attention\./u)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Attention' })).toHaveAttribute(
      'href',
      '/owner/attention',
    );
  });

  it('sends the event type to the server and keeps the URL as the filter state', () => {
    renderActivity();
    const group = screen.getByRole('group', { name: 'Event type' });
    fireEvent.click(within(group).getByRole('radio', { name: 'Owner decisions' }));
    expect(screen.getByTestId('location')).toHaveTextContent('?class=OWNER_DECISION');
    expect(mocks.filters.at(-1)).toEqual({
      eventClass: 'OWNER_DECISION',
      sessionId: null,
      from: null,
      to: null,
    });
  });

  it('keeps an earlier filter when the next one changes quickly', () => {
    renderActivity('/owner/activity?class=OWNER_DECISION');
    window.history.replaceState(null, '', '/owner/activity?class=OWNER_DECISION');
    fireEvent.change(screen.getByLabelText('Shop session'), { target: { value: uuid(900) } });
    expect(screen.getByTestId('location')).toHaveTextContent(
      `?class=OWNER_DECISION&session=${uuid(900)}`,
    );
  });

  it('names the current session by its business date', () => {
    renderActivity();
    expect(
      within(screen.getByLabelText('Shop session')).getByRole('option', {
        name: 'Current session · 2026-11-13',
      }),
    ).toBeInTheDocument();
  });

  it('refuses a reversed time range before reading', () => {
    renderActivity('/owner/activity?from=2026-11-13T10:00:00.000Z&to=2026-11-13T08:00:00.000Z');
    expect(screen.getByRole('alert')).toHaveTextContent('Check the filters');
    expect(screen.queryByRole('region', { name: 'Activity history' })).toBeNull();
  });

  it('distinguishes no activity yet from no matching results', () => {
    mocks.activity = { data: feed([]) };
    const fresh = renderActivity();
    expect(screen.getByRole('heading', { name: 'No activity recorded yet' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    fresh.unmount();

    renderActivity('/owner/activity?class=EXCEPTION_SIGNAL');
    expect(
      screen.getByRole('heading', { name: 'No activity matches these filters' }),
    ).toBeVisible();
    const panel = screen
      .getByRole('heading', { name: 'No activity matches these filters' })
      .closest('section')!;
    window.history.replaceState(null, '', '/owner/activity?class=EXCEPTION_SIGNAL');
    fireEvent.click(within(panel).getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByTestId('location')).toHaveTextContent(/^$/u);
  });

  it('shows loading, offline and reader failure distinctly from an empty history', () => {
    mocks.activity = { isLoading: true, isPending: true, fetchStatus: 'fetching' };
    const loading = renderActivity();
    expect(screen.getByText('Loading activity…')).toBeInTheDocument();
    expect(screen.queryByText(/No activity/u)).toBeNull();
    loading.unmount();

    mocks.activity = { isPending: true, fetchStatus: 'paused' };
    const offline = renderActivity();
    expect(screen.getByRole('heading', { name: 'You are offline' })).toBeVisible();
    offline.unmount();

    mocks.activity = { isError: true };
    renderActivity();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Activity could not be loaded');
    expect(alert).toHaveTextContent('This is not an empty history.');
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry loading Activity' }));
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it('keeps the last good page and says so when a refresh fails', () => {
    mocks.activity = { data: feed([sale]), isError: true };
    renderActivity();
    expect(screen.getByRole('alert')).toHaveTextContent('The latest update did not load');
    expect(screen.getByRole('listitem', { name: 'Sale recorded' })).toBeInTheDocument();
  });

  it('appends older activity once using the server cursor, and reports a failed load', async () => {
    mocks.activity = { data: feed([sale, deposit], true) };
    mocks.older
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(feed([rejected], false));
    renderActivity();
    const more = screen.getByRole('button', { name: 'Show older activity' });
    await act(async () => {
      fireEvent.click(more);
    });
    expect(await screen.findByText('Older activity couldn’t be loaded. Try again.')).toBeVisible();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Show older activity' }));
    });
    await waitFor(() => expect(screen.getAllByRole('listitem')).toHaveLength(3));
    expect(mocks.older).toHaveBeenLastCalledWith(
      {},
      's1',
      50,
      { serverTime: deposit.serverTime, eventId: deposit.eventId, scopeKey: 'a'.repeat(64) },
      null,
      null,
      null,
      null,
    );
    expect(screen.queryByRole('button', { name: 'Show older activity' })).toBeNull();
    expect(screen.getByText('End of recorded activity for these filters.')).toBeVisible();
  });
});
