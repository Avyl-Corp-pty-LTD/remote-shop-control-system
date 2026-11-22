import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  runAsync: vi.fn(),
  sessionState: 'closed' as 'closed' | 'closing',
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      userId: '20000000-0000-4000-8000-000000000001',
      shopId: '10000000-0000-4000-8000-000000000001',
      membershipId: '40000000-0000-4000-8000-000000000001',
      role: 'owner',
      deviceId: '50000000-0000-4000-8000-000000000001',
      shopName: 'Test Shop',
      verifiedAt: '2026-10-12T08:00:00.000Z',
      authGeneration: 3,
    },
    capabilities: { canSync: true, canAccessOwnerOnlineRoutes: true },
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: { rpc: mocks.rpc } }),
}));
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({
    session: {
      id: '30000000-0000-4000-8000-000000000001',
      state: mocks.sessionState,
      businessDate: '2026-10-12',
    },
    history: [],
    isOnline: true,
    loading: false,
    run: vi.fn(),
    runAsync: mocks.runAsync,
  }),
}));
vi.mock('../../features/catalogue/CatalogueWorkspace', () => ({ CatalogueWorkspace: () => null }));
import OwnerHomePage from './OwnerHomePage';
import { outstandingSetupTasks, type SetupTask } from './owner-overview-model';

function renderOwnerHome(
  canonicalSession?: {
    sessionId: string;
    state: 'OPEN' | 'ACTIVE' | 'CLOSING' | 'CLOSED';
    businessDate: string;
    openedAt: string;
    closedAt: string | null;
    ordinal: number | null;
    orderBasis: 'allocated' | 'backfilled_proven' | 'unknown';
    inProgress: boolean;
    continuesPastMidnight: boolean;
  } | null,
  setup: { tasks?: readonly SetupTask[]; unavailable?: boolean } = {},
) {
  if (!mocks.rpc.getMockImplementation())
    mocks.rpc.mockImplementation(async (name: string) =>
      name === 'luna_owner_setup_readiness_v1'
        ? {
            data: {
              activeProducts: 0,
              fixedPriceProductsMissingPrice: 0,
              productsWithOpeningStock: 0,
              openingFloatRecorded: false,
              activeWorkers: 0,
            },
            error: null,
          }
        : { data: null, error: null },
    );
  const session =
    canonicalSession === undefined
      ? {
          sessionId: '30000000-0000-4000-8000-000000000001',
          state: (mocks.sessionState === 'closing' ? 'CLOSING' : 'CLOSED') as 'CLOSING' | 'CLOSED',
          businessDate: '2026-10-12',
          openedAt: '2026-10-12T08:00:00.000Z',
          closedAt: null,
          ordinal: 1,
          orderBasis: 'allocated' as const,
          inProgress: true,
          continuesPastMidnight: false,
        }
      : canonicalSession;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <OwnerHomePage
          canonicalSession={session}
          canonicalSessionStatus={
            canonicalSession === null ? 'NO_CURRENT_BUSINESS_SESSION' : 'AVAILABLE'
          }
          setupTasks={setup.tasks ?? []}
          setupUnavailable={setup.unavailable ?? false}
        />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  mocks.rpc.mockReset();
  mocks.runAsync.mockReset();
  mocks.sessionState = 'closed';
});

describe('Owner close result money', () => {
  it('offers explicit open and start-trading actions through the canonical session RPCs', async () => {
    const user = userEvent.setup();
    renderOwnerHome({
      sessionId: '30000000-0000-4000-8000-000000000001',
      state: 'CLOSED',
      businessDate: '2026-10-12',
      openedAt: '2026-10-12T08:00:00.000Z',
      closedAt: '2026-10-12T20:00:00.000Z',
      ordinal: 1,
      orderBasis: 'allocated',
      inProgress: false,
      continuesPastMidnight: false,
    });
    const open = screen.getByRole('button', { name: 'Open shop session' });
    expect(mocks.runAsync).not.toHaveBeenCalled();
    await user.click(open);
    expect(mocks.runAsync).toHaveBeenCalledWith('open');

    cleanup();
    renderOwnerHome({
      sessionId: '30000000-0000-4000-8000-000000000002',
      state: 'OPEN',
      businessDate: '2026-10-13',
      openedAt: '2026-10-13T08:00:00.000Z',
      closedAt: null,
      ordinal: 2,
      orderBasis: 'allocated',
      inProgress: true,
      continuesPastMidnight: false,
    });
    await user.click(screen.getByRole('button', { name: 'Start trading' }));
    expect(mocks.runAsync).toHaveBeenLastCalledWith(
      'activate',
      '30000000-0000-4000-8000-000000000002',
    );
  });

  it('renders exact integer cents, including beyond 2^53 and negative values, never rounded', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        closeId: '70000000-0000-4000-8000-000000000001',
        mode: 'normal',
        countedCents: '9007199254740993',
        expectedCents: '9007199254740995',
        varianceCents: '-2',
        exception: false,
        closedAt: '2026-10-12T20:00:00.000Z',
      },
      error: null,
    });
    renderOwnerHome();
    await userEvent.click(screen.getByRole('button', { name: 'Load close details' }));
    await waitFor(() => expect(screen.getByText('R90071992547409.93')).toBeTruthy());
    expect(screen.getByText('R90071992547409.95')).toBeTruthy();
    expect(screen.getByText('-R0.02')).toBeTruthy();
  });

  it('shows unavailable for NULL and for malformed money rather than inventing a value', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        closeId: '70000000-0000-4000-8000-000000000002',
        mode: 'exception',
        countedCents: null,
        expectedCents: '12.5',
        varianceCents: null,
        exception: true,
        closedAt: '2026-10-12T20:00:00.000Z',
      },
      error: null,
    });
    renderOwnerHome();
    await userEvent.click(screen.getByRole('button', { name: 'Load close details' }));
    await waitFor(() => expect(screen.getByText('Not counted')).toBeTruthy());
    expect(screen.getAllByText('Not available').length).toBe(2);
  });
});

describe('Owner exception-close outcome copy', () => {
  async function runExceptionClose(
    canonicalCloseId: (sentCloseId: string) => string,
    mode: string,
  ) {
    mocks.sessionState = 'closing';
    let sentCloseId = '';
    mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
      if (name === 'get_session_close_prerequisites')
        return {
          data: { state: 'closing', closingAttemptSeq: 3, missingItems: ['cash_count_missing'] },
          error: null,
        };
      if (name === 'close_shop_session_with_exception') {
        sentCloseId = String(args.p_close_id);
        return { data: null, error: null };
      }
      return {
        data: {
          closeId: canonicalCloseId(sentCloseId),
          mode,
          countedCents: null,
          expectedCents: null,
          varianceCents: null,
          exception: mode === 'exception',
          closedAt: '2026-10-12T20:00:00.000Z',
        },
        error: null,
      };
    });
    renderOwnerHome();
    await userEvent.click(await screen.findByLabelText(/these exact items will stay missing/u));
    await userEvent.click(screen.getByRole('button', { name: 'Close with missing evidence' }));
  }

  it('claims the close only when the canonical result is this request exception close', async () => {
    await runExceptionClose((sent) => sent, 'exception');
    expect(
      await screen.findByText('The session closed with the missing evidence recorded.'),
    ).toBeTruthy();
  });

  it('does not claim the close when the canonical result belongs to another close', async () => {
    await runExceptionClose(() => '70000000-0000-4000-8000-0000000000ff', 'normal');
    expect(await screen.findByText(/already closed by another action/u)).toBeTruthy();
    expect(screen.queryByText('The session closed with the missing evidence recorded.')).toBeNull();
  });

  it.each([
    ['no_exception_needed', 'Nothing is missing now. The Worker can finish closing.'],
    ['closing_regime_not_active', "Closing with missing evidence isn't available for this shop."],
    [
      'missing_items_changed',
      'Closing status changed. Refresh and review the missing items again.',
    ],
    ['attempt_stale', 'Closing status changed. Refresh and review the missing items again.'],
    ['close_id_conflict', "We couldn't safely match this closing request. Refresh and try again."],
  ])('maps exception close %s to approved copy', async (code, copy) => {
    mocks.sessionState = 'closing';
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === 'get_session_close_prerequisites')
        return {
          data: { state: 'closing', closingAttemptSeq: 3, missingItems: ['cash_count_missing'] },
          error: null,
        };
      if (name === 'owner_closing_context')
        return {
          data: {
            asOf: '2026-10-12T08:00:00.000Z',
            sessionId: '30000000-0000-4000-8000-000000000001',
            state: 'closing',
            closingAttemptSeq: 3,
            closingStartedAt: '2026-10-12T08:00:00.000Z',
          },
          error: null,
        };
      if (name === 'close_shop_session_with_exception')
        return { data: null, error: { message: code } };
      if (name === 'get_session_close_result') return { data: null, error: null };
      return { data: null, error: null };
    });
    renderOwnerHome();
    await userEvent.click(await screen.findByLabelText(/these exact items will stay missing/u));
    await userEvent.click(screen.getByRole('button', { name: 'Close with missing evidence' }));
    expect(await screen.findByText(copy)).toBeTruthy();
    expect(document.body.textContent).not.toContain(code);
  });
});

describe('Owner canonical session authority', () => {
  it('discards Resume confirmation when the canonical attempt changes before submit', async () => {
    mocks.sessionState = 'closing';
    let contextReads = 0;
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === 'owner_closing_context') {
        contextReads += 1;
        return {
          data: {
            asOf: `2026-10-12T08:00:0${Math.min(contextReads, 9)}.000Z`,
            sessionId: '30000000-0000-4000-8000-000000000002',
            state: 'closing',
            closingAttemptSeq: contextReads >= 3 ? 4 : 3,
            closingStartedAt: '2026-10-12T08:00:00.000Z',
          },
          error: null,
        };
      }
      if (name === 'get_session_close_prerequisites')
        return {
          data: { state: 'closing', closingAttemptSeq: 3, missingItems: [] },
          error: null,
        };
      return { data: null, error: null };
    });
    renderOwnerHome({
      sessionId: '30000000-0000-4000-8000-000000000002',
      state: 'CLOSING',
      businessDate: '2026-10-12',
      openedAt: '2026-10-12T08:00:00.000Z',
      closedAt: null,
      ordinal: 1,
      orderBasis: 'allocated',
      inProgress: true,
      continuesPastMidnight: false,
    });
    const resume = await screen.findByRole('button', { name: 'Resume shop trading' });
    await waitFor(() => expect(contextReads).toBeGreaterThanOrEqual(1));
    await userEvent.click(resume);
    expect(
      await screen.findByRole('heading', { name: 'Resume this closing attempt?' }),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Confirm resume' }));
    expect(
      await screen.findByText('A new closing attempt started. Review it before resuming.'),
    ).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Resume this closing attempt?' })).toBeNull();
    expect(mocks.runAsync).not.toHaveBeenCalled();
  });

  it('requires a new deliberate Resume after an online confirmation goes offline', async () => {
    mocks.sessionState = 'closing';
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === 'owner_closing_context')
        return {
          data: {
            asOf: '2026-10-12T08:00:00.000Z',
            sessionId: '30000000-0000-4000-8000-000000000001',
            state: 'closing',
            closingAttemptSeq: 3,
            closingStartedAt: '2026-10-12T08:00:00.000Z',
          },
          error: null,
        };
      if (name === 'get_session_close_prerequisites')
        return { data: { state: 'closing', closingAttemptSeq: 3, missingItems: [] }, error: null };
      return { data: null, error: null };
    });
    mocks.runAsync.mockResolvedValue(undefined);
    renderOwnerHome();

    await userEvent.click(await screen.findByRole('button', { name: 'Resume shop trading' }));
    await screen.findByRole('button', { name: 'Confirm resume' });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm resume' }));
    await screen.findByText('Connect to make this change.');
    expect(mocks.runAsync).not.toHaveBeenCalled();

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mocks.runAsync).not.toHaveBeenCalled();

    await userEvent.click(await screen.findByRole('button', { name: 'Resume shop trading' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm resume' }));
    await screen.findByText('Trading resumed.');
    expect(mocks.runAsync).toHaveBeenCalledTimes(1);
    expect(mocks.runAsync).toHaveBeenCalledWith(
      'resume',
      '30000000-0000-4000-8000-000000000001',
      3,
    );
  });

  it('reports an ambiguous Resume as still closing without claiming success', async () => {
    mocks.sessionState = 'closing';
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === 'owner_closing_context')
        return {
          data: {
            asOf: '2026-10-12T08:00:00.000Z',
            sessionId: '30000000-0000-4000-8000-000000000001',
            state: 'closing',
            closingAttemptSeq: 3,
            closingStartedAt: '2026-10-12T08:00:00.000Z',
          },
          error: null,
        };
      if (name === 'get_session_close_prerequisites')
        return { data: { state: 'closing', closingAttemptSeq: 3, missingItems: [] }, error: null };
      return { data: null, error: null };
    });
    mocks.runAsync.mockRejectedValue(new Error('network timeout'));
    renderOwnerHome();
    await userEvent.click(await screen.findByRole('button', { name: 'Resume shop trading' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm resume' }));

    expect(await screen.findByText('Not confirmed. The session is still closing.')).toBeTruthy();
    expect(screen.queryByText('Trading resumed.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
    expect(mocks.runAsync).toHaveBeenCalledTimes(1);
  });

  it('offers a read-only Check status after Resume reconciliation fails', async () => {
    mocks.sessionState = 'closing';
    let failNextContext = false;
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === 'owner_closing_context') {
        if (failNextContext) {
          failNextContext = false;
          return { data: null, error: { message: 'temporary read failure' } };
        }
        return {
          data: {
            asOf: '2026-10-12T08:00:00.000Z',
            sessionId: '30000000-0000-4000-8000-000000000001',
            state: 'closing',
            closingAttemptSeq: 3,
            closingStartedAt: '2026-10-12T08:00:00.000Z',
          },
          error: null,
        };
      }
      if (name === 'get_session_close_prerequisites')
        return { data: { state: 'closing', closingAttemptSeq: 3, missingItems: [] }, error: null };
      return { data: null, error: null };
    });
    mocks.runAsync.mockImplementation(async () => {
      failNextContext = true;
      throw new Error('network timeout');
    });
    renderOwnerHome();
    await userEvent.click(await screen.findByRole('button', { name: 'Resume shop trading' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm resume' }));

    expect(await screen.findByText("We couldn't check the session. Try again.")).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Check status' }));
    expect(await screen.findByText('Not confirmed. The session is still closing.')).toBeTruthy();
    expect(mocks.runAsync).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Check status' })).toBeNull();
  });

  it('maps illegal_transition to canonical ACTIVE state without attributing Resume', async () => {
    mocks.sessionState = 'closing';
    let resumeFailed = false;
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === 'owner_closing_context')
        return {
          data: {
            asOf: '2026-10-12T08:00:00.000Z',
            sessionId: '30000000-0000-4000-8000-000000000001',
            state: resumeFailed ? 'active' : 'closing',
            closingAttemptSeq: resumeFailed ? null : 3,
            closingStartedAt: resumeFailed ? null : '2026-10-12T08:00:00.000Z',
          },
          error: null,
        };
      if (name === 'get_session_close_prerequisites')
        return { data: { state: 'closing', closingAttemptSeq: 3, missingItems: [] }, error: null };
      return { data: null, error: null };
    });
    mocks.runAsync.mockImplementation(async () => {
      resumeFailed = true;
      throw new Error('illegal_transition');
    });
    renderOwnerHome();
    await userEvent.click(await screen.findByRole('button', { name: 'Resume shop trading' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm resume' }));

    expect(await screen.findByText('Trading is already active.')).toBeTruthy();
    expect(screen.queryByText('Trading resumed.')).toBeNull();
  });

  it('shows canonical CLOSED after rejected Resume without retry or causal attribution', async () => {
    mocks.sessionState = 'closing';
    let resumeFailed = false;
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === 'owner_closing_context')
        return {
          data: {
            asOf: '2026-10-12T08:00:00.000Z',
            sessionId: '30000000-0000-4000-8000-000000000001',
            state: resumeFailed ? 'closed' : 'closing',
            closingAttemptSeq: resumeFailed ? null : 3,
            closingStartedAt: resumeFailed ? null : '2026-10-12T08:00:00.000Z',
          },
          error: null,
        };
      if (name === 'get_session_close_prerequisites')
        return { data: { state: 'closing', closingAttemptSeq: 3, missingItems: [] }, error: null };
      return { data: null, error: null };
    });
    mocks.runAsync.mockImplementation(async () => {
      resumeFailed = true;
      throw new Error('illegal_transition');
    });
    renderOwnerHome();
    await userEvent.click(await screen.findByRole('button', { name: 'Resume shop trading' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Confirm resume' }));

    expect(await screen.findByText('This session is closed.')).toBeTruthy();
    expect(screen.queryByText('Trading resumed.')).toBeNull();
    expect(screen.queryByText('You closed the shop.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Resume shop trading' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Confirm resume' })).toBeNull();
    expect(mocks.runAsync).toHaveBeenCalledTimes(1);
  });

  it('does not display or gate controls from a divergent legacy/local closing session', () => {
    mocks.sessionState = 'closing';
    renderOwnerHome(null);
    // Session status is shown once, in Shop pulse; here only the canonical decision is offered.
    expect(screen.getByRole('button', { name: 'Open shop session' })).toBeInTheDocument();
    expect(screen.queryByText('Closing', { exact: true })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Closing support' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume shop trading' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close with missing evidence' })).toBeNull();
  });

  it('shows the canonical trading state when the local projection still says closing', () => {
    mocks.sessionState = 'closing';
    renderOwnerHome({
      sessionId: '30000000-0000-4000-8000-000000000002',
      state: 'ACTIVE',
      businessDate: '2026-10-13',
      openedAt: '2026-10-13T08:00:00.000Z',
      closedAt: null,
      ordinal: 2,
      orderBasis: 'allocated',
      inProgress: true,
      continuesPastMidnight: false,
    });
    expect(screen.queryByRole('heading', { name: 'Closing support' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start trading' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume shop trading' })).toBeNull();
  });
});

describe('Decisions and closing support layout', () => {
  it('lists only outstanding setup work, required items first, with their destinations', () => {
    const tasks = outstandingSetupTasks({
      products: 2,
      missingPrices: 1,
      openingStock: 0,
      openingFloat: false,
      workers: 0,
    });
    const { container } = renderOwnerHome(null, { tasks });
    const setup = screen.getByRole('complementary', { name: 'Still to set up' });
    expect(
      within(setup)
        .getAllByRole('listitem')
        .map((item) => [
          item.querySelector('.luna-ov-setup-kind')?.textContent,
          item.querySelector('strong')?.textContent,
          item.querySelector('a')?.getAttribute('href'),
        ]),
    ).toEqual([
      ['Required', 'Set a price for 1 product', '/owner/catalogue'],
      ['Required', 'Record the opening cash', '/owner/cash/movements'],
      ['Recommended', 'Record opening stock for the products you carry', '/owner/stock'],
      ['Recommended', 'Invite the Workers who run the shop', '/owner/settings/workers'],
    ]);
    const session = container.querySelector('.luna-decisions-session')!;
    expect(
      within(session as HTMLElement).getByRole('button', { name: 'Open shop session' }),
    ).toBeInTheDocument();
  });

  it('shows no setup list at all once every step is done', () => {
    const tasks = outstandingSetupTasks({
      products: 3,
      missingPrices: 0,
      openingStock: 2,
      openingFloat: true,
      workers: 1,
    });
    expect(tasks).toEqual([]);
    renderOwnerHome(null, { tasks });
    expect(screen.queryByRole('complementary', { name: 'Still to set up' })).toBeNull();
    expect(screen.queryByText(/✓|Complete/)).toBeNull();
  });

  it('never embeds the opening cash form on the Overview', () => {
    renderOwnerHome(null, {
      tasks: outstandingSetupTasks({
        products: 1,
        missingPrices: 0,
        openingStock: 1,
        openingFloat: false,
        workers: 1,
      }),
    });
    expect(screen.queryByLabelText(/Cash counted/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Record opening float/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'Open Cash movements' })).toHaveAttribute(
      'href',
      '/owner/cash/movements',
    );
  });

  it('puts closing tools in a full-width row below the checklist and session', () => {
    mocks.sessionState = 'closing';
    const { container } = renderOwnerHome(undefined);
    const tools = screen.getByRole('heading', { name: 'Closing support' }).closest('section')!;
    expect(tools).toHaveClass('luna-decisions-wide');
    expect(tools.parentElement).toBe(container.querySelector('.luna-decisions-body'));
  });
});

describe('Setup checklist read failures', () => {
  it('says when setup progress could not be checked, outside trading', () => {
    renderOwnerHome(null, { unavailable: true });
    expect(screen.getByText(/Setup progress could not be checked/)).toBeInTheDocument();
  });
});
