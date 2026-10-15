import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const SESSION_ID = '30000000-0000-4000-8000-000000000001';
const COUNT_ID = '60000000-0000-4000-8000-000000000001';

const mocks = vi.hoisted(() => ({ loadResult: vi.fn() }));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    startupState: 'ONLINE_READY',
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
    stale: false,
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
  loadCashContext: async () => ({
    sessionId: SESSION_ID,
    closingAttemptSeq: 2,
    visibilityGeneration: 1,
    contextId: '70000000-0000-4000-8000-000000000001',
  }),
  countLocalPendingCashOperations: async () => ({
    queued: 0,
    leased: 0,
    awaitingDependencies: 0,
    needsAttention: 0,
    rejected: 0,
    localRecovery: 0,
  }),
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

describe('Worker cash count reveal money', () => {
  beforeEach(() => mocks.loadResult.mockReset());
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
});
