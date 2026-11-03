import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  submit: vi.fn(),
  custody: vi.fn(),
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
    startupState: 'ONLINE_READY',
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
    mocks.submit.mockImplementation(
      () => new Promise((resolve) => (accept = resolve)),
    );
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
