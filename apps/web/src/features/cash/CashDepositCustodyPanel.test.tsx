import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  submit: vi.fn(),
  custody: vi.fn(),
  startup: 'ONLINE_READY',
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      shopId: 'a1000000-0000-4000-8000-000000000001',
      userId: 'a2000000-0000-4000-8000-000000000003',
      membershipId: 'a3000000-0000-4000-8000-000000000003',
      deviceId: 'a4000000-0000-4000-8000-000000000001',
      role: 'worker',
      shopName: 'Test shop',
      verifiedAt: new Date().toISOString(),
      authGeneration: 1,
    },
    startupState: mocks.startup,
    capabilities: { canCreateOfflineOperation: false },
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: { rpc: vi.fn() } }),
}));
vi.mock('../../data/remote/owner-dashboard', () => ({
  ownerModulePrefix: () => ['cash'],
  ownerDashboardReads: {
    cashDepositCustody: (...args: unknown[]) => mocks.custody(...args),
    cashDepositEligibleCustodians: vi.fn(async () => ({ items: [] })),
  },
}));
vi.mock('./cash-deposit-client', () => ({
  recoverCashDepositRequest: vi.fn(async () => null),
  submitCashDepositAction: (...args: unknown[]) => mocks.submit(...args),
}));

import { CashDepositCustodyPanel } from './CashDepositCustodyPanel';

const item = {
  requestId: 'a5000000-0000-4000-8000-000000000001',
  shopId: 'a1000000-0000-4000-8000-000000000001',
  sessionId: 'a4000000-0000-4000-8000-000000000002',
  amountCents: '25000',
  state: 'HANDED_OVER',
  requesterUserId: 'a2000000-0000-4000-8000-000000000002',
  custodianUserId: 'a2000000-0000-4000-8000-000000000003',
  selfReported: false,
  handoverAt: new Date().toISOString(),
  timeline: [],
} as never;

function accepted() {
  return { kind: 'result', state: 'accepted', code: 'delivery_reported' };
}

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <CashDepositCustodyPanel sessionId="a4000000-0000-4000-8000-000000000002" />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  mocks.startup = 'ONLINE_READY';
  mocks.submit.mockReset();
  mocks.custody.mockReset();
});

describe('cash custody delivery evidence retention', () => {
  it('keeps entered evidence when delivery is rejected', async () => {
    mocks.custody.mockResolvedValue({ items: [item] });
    mocks.submit.mockResolvedValue({ kind: 'result', state: 'rejected', code: 'review_required' });
    renderPanel();

    const reference = await screen.findByLabelText('Bank reference (optional)');
    const evidence = screen.getByLabelText('Evidence description (optional)');
    fireEvent.change(reference, { target: { value: 'BANK-123' } });
    fireEvent.change(evidence, { target: { value: 'Stamped receipt' } });
    fireEvent.click(screen.getByRole('button', { name: 'Report delivery to bank' }));

    await screen.findByRole('alert');
    expect(reference).toHaveValue('BANK-123');
    expect(evidence).toHaveValue('Stamped receipt');
  });

  it('keeps evidence while acceptance is pending and clears it after acceptance', async () => {
    let accept!: (value: ReturnType<typeof accepted>) => void;
    mocks.custody.mockResolvedValue({ items: [item] });
    mocks.submit.mockImplementation(() => new Promise((resolve) => (accept = resolve)));
    renderPanel();

    const reference = await screen.findByLabelText('Bank reference (optional)');
    const evidence = screen.getByLabelText('Evidence description (optional)');
    fireEvent.change(reference, { target: { value: 'BANK-456' } });
    fireEvent.change(evidence, { target: { value: 'Deposit slip photo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Report delivery to bank' }));

    await waitFor(() => expect(mocks.submit).toHaveBeenCalledTimes(1));
    expect(reference).toHaveValue('BANK-456');
    expect(evidence).toHaveValue('Deposit slip photo');
    accept(accepted());
    await waitFor(() => expect(reference).toHaveValue(''));
    expect(evidence).toHaveValue('');
  });
});

describe('No deposit — continue closing', () => {
  const SESSION = 'a4000000-0000-4000-8000-000000000002';
  function renderClosing() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <CashDepositCustodyPanel
            continueWithoutDeposit={{ to: '/worker/cash-count' }}
            sessionId={SESSION}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
  }
  const request = (state: string, over: Record<string, unknown> = {}) =>
    ({
      ...(item as object),
      state,
      requesterUserId: 'a2000000-0000-4000-8000-000000000003',
      custodianUserId: null,
      ...over,
    }) as never;

  it('is a plain link to the next closing step that records nothing', async () => {
    mocks.custody.mockResolvedValue({ items: [] });
    renderClosing();
    const link = await screen.findByRole('link', { name: 'No deposit — continue closing' });
    expect(link.getAttribute('href')).toBe('/worker/cash-count');
    fireEvent.click(link);
    expect(mocks.submit).not.toHaveBeenCalled();
    expect(
      screen.getByText(/Nothing is recorded and no cash is removed from the till/),
    ).toBeTruthy();
  });

  it('sits beneath Request owner approval and leaves that path unchanged', async () => {
    mocks.custody.mockResolvedValue({ items: [] });
    renderClosing();
    const none = await screen.findByRole('link', { name: 'No deposit — continue closing' });
    const request = screen.getByRole('button', { name: 'Request owner approval' });
    expect(request.compareDocumentPosition(none) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((request as HTMLButtonElement).disabled).toBe(false);
  });

  it.each(['REQUESTED', 'APPROVED', 'HANDED_OVER'])(
    'is not offered while a %s request is open, so nothing is silently abandoned',
    async (state) => {
      mocks.custody.mockResolvedValue({ items: [request(state, { sessionId: SESSION })] });
      renderClosing();
      expect(await screen.findByText(/A deposit request is still open/)).toBeTruthy();
      const button = screen.getByRole('button', { name: 'No deposit — continue closing' });
      expect((button as HTMLButtonElement).disabled).toBe(true);
      expect(screen.queryByRole('link', { name: 'No deposit — continue closing' })).toBeNull();
    },
  );

  it.each(['CANCELLED', 'REJECTED', 'DELIVERY_REPORTED'])(
    'is offered again once the request is %s',
    async (state) => {
      mocks.custody.mockResolvedValue({ items: [request(state, { sessionId: SESSION })] });
      renderClosing();
      expect(
        await screen.findByRole('link', { name: 'No deposit — continue closing' }),
      ).toBeTruthy();
    },
  );

  it('is not offered until the custody read has succeeded', async () => {
    let finish: (value: unknown) => void = () => undefined;
    mocks.custody.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderClosing();
    const button = await screen.findByRole('button', { name: 'No deposit — continue closing' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Checking for an open deposit request/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'No deposit — continue closing' })).toBeNull();
    finish({ items: [] });
    expect(await screen.findByRole('link', { name: 'No deposit — continue closing' })).toBeTruthy();
  });

  it('is not offered when the custody read fails', async () => {
    mocks.custody.mockRejectedValue(new Error('network'));
    renderClosing();
    const button = await screen.findByRole('button', { name: 'No deposit — continue closing' });
    await waitFor(() =>
      expect(screen.getByText(/Deposit requests could not be checked/)).toBeTruthy(),
    );
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('link', { name: 'No deposit — continue closing' })).toBeNull();
  });

  it('goes back to disabled while a refresh is in flight or after a refresh fails, despite cached data', async () => {
    mocks.custody.mockResolvedValueOnce({ items: [] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <CashDepositCustodyPanel
            continueWithoutDeposit={{ to: '/worker/cash-count' }}
            sessionId={SESSION}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('link', { name: 'No deposit — continue closing' })).toBeTruthy();
    let fail: (reason: unknown) => void = () => undefined;
    mocks.custody.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    const refetch = client.refetchQueries({ queryKey: ['cash-custody'] });
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'No deposit — continue closing' })).toBeNull(),
    );
    expect(screen.getByRole('button', { name: 'No deposit — continue closing' })).toBeTruthy();
    fail(new Error('network'));
    await refetch;
    await waitFor(() =>
      expect(screen.getByText(/Deposit requests could not be checked/)).toBeTruthy(),
    );
    expect(screen.queryByRole('link', { name: 'No deposit — continue closing' })).toBeNull();
  });

  it('stops offering the link when the app goes offline, whatever the cached read says', async () => {
    mocks.custody.mockResolvedValue({ items: [] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = () => (
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <CashDepositCustodyPanel
            continueWithoutDeposit={{ to: '/worker/cash-count' }}
            sessionId={SESSION}
          />
        </QueryClientProvider>
      </MemoryRouter>
    );
    const { rerender } = render(view());
    expect(await screen.findByRole('link', { name: 'No deposit — continue closing' })).toBeTruthy();
    mocks.startup = 'OFFLINE_READY';
    rerender(view());
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'No deposit — continue closing' })).toBeNull(),
    );
    expect(screen.getByRole('button', { name: 'No deposit — continue closing' })).toBeTruthy();
    expect(screen.getByText(/Deposit requests could not be checked/)).toBeTruthy();
  });

  it('requires a fresh read when the session changes while the panel stays mounted', async () => {
    mocks.custody.mockResolvedValueOnce({ items: [] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (session: string) => (
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <CashDepositCustodyPanel
            continueWithoutDeposit={{ to: '/worker/cash-count' }}
            sessionId={session}
          />
        </QueryClientProvider>
      </MemoryRouter>
    );
    const { rerender } = render(view(SESSION));
    expect(await screen.findByRole('link', { name: 'No deposit — continue closing' })).toBeTruthy();
    let finish: (value: unknown) => void = () => undefined;
    mocks.custody.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    rerender(view('a4000000-0000-4000-8000-0000000000ff'));
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'No deposit — continue closing' })).toBeNull(),
    );
    finish({ items: [] });
    expect(await screen.findByRole('link', { name: 'No deposit — continue closing' })).toBeTruthy();
  });

  it('is not shown where the panel is not part of closing', async () => {
    mocks.custody.mockResolvedValue({ items: [] });
    renderPanel();
    await screen.findByRole('button', { name: 'Request owner approval' });
    expect(screen.queryByText('No deposit — continue closing')).toBeNull();
  });
});
