import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SESSION_ID = '30000000-0000-4000-8000-000000000001';
const COUNT_ID = '60000000-0000-4000-8000-000000000001';

const mocks = vi.hoisted(() => ({
  loadResult: vi.fn(),
  loadContext: vi.fn(),
  loadVisibility: vi.fn(),
  submitCount: vi.fn(),
  pendingCount: vi.fn(),
  startupState: 'ONLINE_READY',
  sessionStale: false,
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    startupState: mocks.startupState,
    account: {
      userId: '20000000-0000-4000-8000-000000000001',
      shopId: '10000000-0000-4000-8000-000000000001',
      membershipId: '40000000-0000-4000-8000-000000000001',
      role: 'worker',
      deviceId: '50000000-0000-4000-8000-000000000001',
      shopName: 'Test Shop',
      verifiedAt: '2026-10-12T08:00:00.000Z',
      authGeneration: 3,
    },
  }),
}));
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({
    session: { id: SESSION_ID, state: 'closing' },
    loading: false,
    stale: mocks.sessionStale,
  }),
}));
vi.mock('../../features/cash/useWorkerCashVisibility', () => ({
  useWorkerCashVisibility: () => ({
    authorized: true,
    state: { state: 'CASH_REVEALED_POST_COUNT', closingAttemptSeq: 2, leaseSeconds: 30 },
    refresh: vi.fn(),
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: {} }),
}));
vi.mock('../../data/local/database', () => ({
  localDatabase: {
    inventoryOperationAttempts: { filter: () => ({ toArray: async () => [] }) },
  },
}));
vi.mock('../../features/cash/cash-count-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/cash/cash-count-client')>()),
  loadCashContext: (...args: unknown[]) => mocks.loadContext(...args),
  countLocalPendingCashOperations: (...args: unknown[]) => mocks.pendingCount(...args),
  loadCashVisibility: (...args: unknown[]) => mocks.loadVisibility(...args),
  submitCashCount: (...args: unknown[]) => mocks.submitCount(...args),
  loadCashResult: (...args: unknown[]) => mocks.loadResult(...args),
}));

import WorkerCashCountPage from './WorkerCashCountPage';

function revealed(overrides: Record<string, string | null>) {
  return {
    visibility: 'revealed_post_count',
    sessionId: SESSION_ID,
    closingAttemptSeq: 2,
    countId: COUNT_ID,
    expectedCents: '0',
    countedCents: '0',
    varianceCents: '0',
    retainedCents: '0',
    expectedDepositCents: '0',
    ...overrides,
  };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <WorkerCashCountPage />
    </MemoryRouter>,
  );
}

const valueOf = (label: string) => screen.getByText(label).nextElementSibling?.textContent;

describe('Worker cash count', () => {
  beforeEach(() => {
    mocks.loadResult.mockReset();
    mocks.loadResult.mockResolvedValue(null);
    mocks.loadContext.mockReset().mockResolvedValue({
      sessionId: SESSION_ID,
      closingAttemptSeq: 2,
      visibilityGeneration: 1,
      contextId: '70000000-0000-4000-8000-000000000001',
    });
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionStale = false;
    mocks.pendingCount.mockReset().mockResolvedValue({
      queued: 0,
      leased: 0,
      awaitingDependencies: 0,
      needsAttention: 0,
      rejected: 0,
      localRecovery: 0,
    });
    mocks.submitCount.mockReset();
    mocks.loadVisibility.mockReset().mockResolvedValue({
      state: 'CASH_REVEALED_POST_COUNT',
      closingAttemptSeq: 2,
      visibilityGeneration: 1,
      leaseSeconds: 30,
    });
  });
  afterEach(cleanup);

  it('renders exact cents above Number.MAX_SAFE_INTEGER and negative values without rounding', async () => {
    mocks.loadResult.mockResolvedValue(
      revealed({
        expectedCents: '9007199254740995',
        countedCents: '9007199254740993',
        varianceCents: '-2',
        retainedCents: '9007199254740993',
        expectedDepositCents: '9007199254740991',
      }),
    );
    renderPage();
    await waitFor(() => expect(valueOf('Cash counted')).toBe('R90071992547409.93'));
    expect(valueOf('Expected cash')).toBe('R90071992547409.95');
    expect(valueOf('Difference')).toBe('-R0.02');
    expect(valueOf('Cash to keep')).toBe('R90071992547409.93');
    expect(valueOf('Expected deposit')).toBe('R90071992547409.91');
  });

  it('shows unavailable for NULL and malformed values instead of coercing them to money', async () => {
    mocks.loadResult.mockResolvedValue(
      revealed({
        expectedCents: null,
        countedCents: '',
        varianceCents: ' 5 ',
        retainedCents: '0x10',
        expectedDepositCents: '12.5',
      }),
    );
    renderPage();
    await waitFor(() => expect(valueOf('Expected cash')).toBe('Not available'));
    for (const label of ['Cash counted', 'Difference', 'Cash to keep', 'Expected deposit'])
      expect(valueOf(label)).toBe('Not available');
  });

  it('keeps a genuine zero count as R0.00 rather than unavailable', async () => {
    mocks.loadResult.mockResolvedValue(revealed({ expectedCents: '0', countedCents: '0' }));
    renderPage();
    await waitFor(() => expect(valueOf('Cash counted')).toBe('R0.00'));
    expect(valueOf('Expected cash')).toBe('R0.00');
  });

  it('explains an inactive closing regime and keeps Submit count disabled', async () => {
    mocks.loadContext.mockRejectedValue(new Error('session_not_closing'));
    renderPage();
    expect(await screen.findByText(/can't start the blind count for this session/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Submit count' })).toHaveProperty('disabled', true);
  });

  it('reads the PostgREST plain-object error, which is what the real client returns', async () => {
    mocks.loadContext.mockRejectedValue({ code: 'P0001', message: 'session_not_closing' });
    renderPage();
    expect(await screen.findByText(/can't start the blind count for this session/)).toBeTruthy();
    expect(screen.getByRole('alert')).toHaveTextContent(/Nothing has been counted or recorded/);
    expect(screen.getByRole('alert')).toHaveTextContent(/press Resume trading/);
    expect(screen.queryByText(/Check the connection and try again/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Submit count' })).toHaveProperty('disabled', true);
  });

  it('still reports a plain-object failure it does not recognise as a generic load failure', async () => {
    mocks.loadContext.mockRejectedValue({ code: '57014', message: 'canceling statement' });
    renderPage();
    expect(await screen.findByText(/cash-count setup could not be loaded/)).toBeTruthy();
  });

  it('surfaces a context request failure instead of silently disabling the count', async () => {
    mocks.loadContext.mockRejectedValue(new Error('network unavailable'));
    renderPage();
    expect(await screen.findByText(/cash-count setup could not be loaded/)).toBeTruthy();
    expect(screen.getByRole('alert')).toHaveTextContent(/cash-count setup could not be loaded/);
    expect(screen.getByRole('button', { name: 'Submit count' })).toHaveProperty('disabled', true);
  });

  it('explains stale session data separately from being offline', () => {
    mocks.sessionStale = true;
    renderPage();
    expect(screen.getByText(/Shop status is out of date/)).toBeTruthy();
    expect(screen.queryByText(/Connect to the internet/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Submit count' })).toHaveProperty('disabled', true);
  });

  it('shows the number of pending operations and keeps Submit count disabled', async () => {
    mocks.pendingCount.mockResolvedValue({
      queued: 2,
      leased: 1,
      awaitingDependencies: 0,
      needsAttention: 0,
      rejected: 0,
      localRecovery: 0,
    });
    renderPage();
    expect(await screen.findByText(/3 cash operations are still syncing/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Submit count' })).toHaveProperty('disabled', true);
  });

  it('announces a thrown sync-pending submission failure as an alert', async () => {
    mocks.submitCount.mockRejectedValueOnce(
      new Error('Cash work is still syncing. Wait, then refresh.'),
    );
    renderPage();
    await screen.findByRole('button', { name: 'Submit count' });
    fireEvent.change(screen.getByLabelText('Total cash counted (R)'), {
      target: { value: '1250.50' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit count' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Cash work is still syncing');
  });

  it('does not reveal expected cash while a saved count is unresolved', async () => {
    mocks.loadResult.mockResolvedValue(null);
    renderPage();
    await screen.findByRole('button', { name: 'Submit count' });
    expect(screen.queryByText('Expected cash')).toBeNull();
  });

  it('submits a valid amount in cents and confirms the durably recorded blind count', async () => {
    mocks.submitCount.mockResolvedValueOnce({
      state: 'accepted',
      result: revealed({ expectedCents: '90000', countedCents: '125050', varianceCents: '35050' }),
    });
    renderPage();
    await screen.findByRole('button', { name: 'Submit count' });
    fireEvent.change(screen.getByLabelText('Total cash counted (R)'), {
      target: { value: '1250.50' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit count' }));
    await waitFor(() => expect(mocks.submitCount).toHaveBeenCalledTimes(1));
    expect(mocks.submitCount.mock.calls[0]![0].countedCents).toBe('125050');
    expect(await screen.findByText(/Cash count recorded/)).toBeTruthy();
    expect(valueOf('Expected cash')).toBe('R900.00');
  });

  it('lets a genuine R0.00 count be submitted as zero cents', async () => {
    mocks.submitCount.mockResolvedValueOnce({
      state: 'accepted',
      result: revealed({ expectedCents: '5000', countedCents: '0', varianceCents: '-5000' }),
    });
    renderPage();
    await screen.findByRole('button', { name: 'Submit count' });
    fireEvent.change(screen.getByLabelText('Total cash counted (R)'), {
      target: { value: '0.00' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Submit count' }));
    await waitFor(() => expect(mocks.submitCount).toHaveBeenCalledTimes(1));
    expect(mocks.submitCount.mock.calls[0]![0].countedCents).toBe('0');
  });

  it('never treats an empty or malformed amount as zero', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'Submit count' });
    for (const value of ['', '12.345', '1,50', 'abc']) {
      fireEvent.change(screen.getByLabelText('Total cash counted (R)'), { target: { value } });
      fireEvent.click(screen.getByRole('button', { name: 'Submit count' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(/whole amount or up to two/);
    }
    expect(mocks.submitCount).not.toHaveBeenCalled();
  });

  it('submits once even when the button is pressed twice before the server answers', async () => {
    let finish: (value: unknown) => void = () => undefined;
    mocks.submitCount.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    renderPage();
    await screen.findByRole('button', { name: 'Submit count' });
    fireEvent.change(screen.getByLabelText('Total cash counted (R)'), {
      target: { value: '10' },
    });
    const submit = screen.getByRole('button', { name: 'Submit count' });
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(mocks.submitCount).toHaveBeenCalledTimes(1);
    finish({ state: 'rejected', code: 'rejected' });
    await screen.findByRole('alert');
  });

  it('does not submit when Enter is pressed in the amount field', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'Submit count' });
    const field = screen.getByLabelText('Total cash counted (R)');
    fireEvent.change(field, { target: { value: '10' } });
    fireEvent.keyDown(field, { key: 'Enter', code: 'Enter' });
    fireEvent.keyPress(field, { key: 'Enter', code: 'Enter', charCode: 13 });
    fireEvent.keyUp(field, { key: 'Enter', code: 'Enter' });
    expect(mocks.submitCount).not.toHaveBeenCalled();
    expect(document.querySelector('.worker-count form')).toBeNull();
  });

  it('shows no expected, difference or shortage figure while the count is blind', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'Submit count' });
    expect(document.body.textContent).not.toMatch(
      /Expected|Difference|shortage|surplus|Cash to keep/i,
    );
  });

  it('offers the full closing journey including Bank deposit custody', async () => {
    renderPage();
    await screen.findByRole('button', { name: 'Submit count' });
    const steps = screen.getByRole('navigation', { name: 'Closing steps' });
    expect(steps).toHaveTextContent('Count stock');
    expect(steps).toHaveTextContent('Bank deposit custody');
    expect(screen.getByRole('link', { name: /Bank deposit custody/ }).getAttribute('href')).toBe(
      '/worker/cash-deposits',
    );
    expect(screen.getByRole('link', { name: /Count cash/ }).getAttribute('aria-current')).toBe(
      'step',
    );
    expect(screen.getByRole('link', { name: 'Back to closing' }).getAttribute('href')).toBe(
      '/worker/operations#closing',
    );
  });

  it('keeps Bank deposit custody reachable beside Close shop after the count', async () => {
    mocks.loadResult.mockResolvedValue(revealed({ countedCents: '100' }));
    renderPage();
    await screen.findByRole('button', { name: 'Close shop' });
    expect(
      screen
        .getAllByRole('link', { name: 'Bank deposit custody' })
        .map((a) => a.getAttribute('href')),
    ).toContain('/worker/cash-deposits');
  });
});
