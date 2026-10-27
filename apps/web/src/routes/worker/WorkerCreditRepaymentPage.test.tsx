import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkerCreditRepaymentPage from './WorkerCreditRepaymentPage';

const shopId = '10000000-0000-4000-8000-000000000001';
const userId = '20000000-0000-4000-8000-000000000001';
const sessionId = '30000000-0000-4000-8000-000000000001';
const customerId = '40000000-0000-4000-8000-000000000001';
const operationId = '50000000-0000-4000-8000-000000000001';
const repaymentId = '60000000-0000-4000-8000-000000000001';

function position(outstandingCents = '10000') {
  return {
    ok: true as const,
    shopId,
    customerId,
    policyConfigured: true,
    effectiveLimitCents: '50000',
    outstandingCents,
    availableHeadroomCents: '40000',
    overdueOutstandingCents: '0',
    hasUnpaidOverdue: false,
    openObligationCount: 1,
    oldestOpenDueOn: null,
    banActive: false,
    banStartedOn: null,
    banUntilExclusive: null,
    asOfDate: '2026-10-12',
    eligible: true,
    eligibilityReason: 'eligible' as const,
  };
}

const mocks = vi.hoisted(() => ({
  startupState: 'ONLINE_READY',
  sessionState: 'active',
  stale: false,
  search: vi.fn(),
  readPosition: vi.fn(),
  readDraft: vi.fn(),
  prepare: vi.fn(),
  record: vi.fn(),
  check: vi.fn(),
  clear: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    startupState: mocks.startupState,
    capabilities: { canCreateOfflineOperation: true },
    account: {
      userId,
      shopId,
      membershipId: '70000000-0000-4000-8000-000000000001',
      role: 'worker',
      deviceId: '80000000-0000-4000-8000-000000000001',
      shopName: 'Test Shop',
      verifiedAt: '2026-10-12T08:00:00.000Z',
      authGeneration: 3,
    },
  }),
}));
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({
    session: { id: sessionId, state: mocks.sessionState, businessDate: '2026-10-12' },
    loading: false,
    stale: mocks.stale,
  }),
}));
vi.mock('../../features/sales/credit-client', () => ({
  searchWorkerCreditCustomers: (...args: unknown[]) => mocks.search(...args),
  readWorkerCreditPosition: (...args: unknown[]) => mocks.readPosition(...args),
}));
vi.mock('../../features/credit/worker-credit-repayment-client', () => ({
  readWorkerCreditRepaymentDraft: (...args: unknown[]) => mocks.readDraft(...args),
  prepareWorkerCreditRepayment: (...args: unknown[]) => mocks.prepare(...args),
  recordWorkerCreditRepayment: (...args: unknown[]) => mocks.record(...args),
  checkWorkerCreditRepayment: (...args: unknown[]) => mocks.check(...args),
  clearWorkerCreditRepaymentDraft: (...args: unknown[]) => mocks.clear(...args),
}));

const repaymentDraft = {
  schemaVersion: 1,
  shopId,
  actorId: userId,
  customer: { id: customerId, name: 'Ada', surname: 'Mokoena' },
  sessionId,
  amountCents: '1525',
  state: 'ready',
  resultCode: null,
  updatedAt: '2026-10-12T08:00:00.000Z',
  envelope: {
    operationId,
    operationType: 'credit.repayment.record',
    payload: { repaymentId, customerId, method: 'cash', amountCents: '1525' },
  },
} as never;

function renderPage() {
  return render(
    <MemoryRouter>
      <WorkerCreditRepaymentPage />
    </MemoryRouter>,
  );
}

async function findAndSelectCustomer(user: ReturnType<typeof userEvent.setup>) {
  const input = await screen.findByLabelText('Customer name or phone');
  fireEvent.input(input, { target: { value: 'Ada' } });
  await user.click(await screen.findByRole('button', { name: 'Search' }));
  expect(mocks.search).toHaveBeenCalledWith(shopId, 'Ada');
  await user.click(await screen.findByRole('button', { name: /Ada Mokoena/ }));
}

describe('Worker credit repayment', () => {
  beforeEach(() => {
    mocks.startupState = 'ONLINE_READY';
    mocks.sessionState = 'active';
    mocks.stale = false;
    mocks.search
      .mockReset()
      .mockResolvedValue([{ customerId, name: 'Ada', surname: 'Mokoena', phone: null }]);
    mocks.readPosition.mockReset().mockResolvedValue(position());
    mocks.readDraft.mockResolvedValue(null);
    mocks.prepare.mockReset().mockResolvedValue(repaymentDraft);
    mocks.record.mockReset().mockResolvedValue({ kind: 'recorded', operationId, repaymentId });
    mocks.check.mockReset().mockResolvedValue({ kind: 'uncertain', operationId });
    mocks.clear.mockReset().mockResolvedValue(undefined);
  });
  afterEach(cleanup);

  it('checks the selected customer balance, reviews cash and shows the updated debt after recording', async () => {
    const user = userEvent.setup();
    mocks.readPosition
      .mockResolvedValueOnce(position('10000'))
      .mockResolvedValueOnce(position('8475'));
    renderPage();
    await findAndSelectCustomer(user);
    expect(await screen.findByText('Outstanding debt:')).toHaveTextContent('R100.00');
    fireEvent.change(screen.getByLabelText('Repayment amount (R)'), { target: { value: '15.25' } });
    await user.click(screen.getByRole('button', { name: 'Review repayment' }));
    expect(await screen.findByRole('heading', { name: 'Review repayment' })).toBeInTheDocument();
    expect(screen.getByText('Cash', { selector: 'dd' })).toBeInTheDocument();
    expect(screen.getByText('R15.25')).toBeInTheDocument();
    expect(mocks.record).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Confirm and record repayment' }));

    expect(
      await screen.findByRole('heading', { name: 'Credit repayment recorded' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('Updated outstanding balance: R84.75')).toBeInTheDocument();
    expect(mocks.record).toHaveBeenCalledOnce();
    expect(mocks.readPosition).toHaveBeenCalledTimes(2);
  });

  it('does not allow an amount above the outstanding debt', async () => {
    const user = userEvent.setup();
    renderPage();
    await findAndSelectCustomer(user);
    fireEvent.change(screen.getByLabelText('Repayment amount (R)'), {
      target: { value: '100.01' },
    });
    expect(
      screen.getByText('The amount cannot be more than R100.00 outstanding.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Review repayment' })).toBeDisabled();
    expect(mocks.prepare).not.toHaveBeenCalled();
  });

  it('retains uncertain work and only offers checking or retrying that same operation', async () => {
    const user = userEvent.setup();
    mocks.record.mockResolvedValue({ kind: 'uncertain', operationId });
    renderPage();
    await findAndSelectCustomer(user);
    fireEvent.change(screen.getByLabelText('Repayment amount (R)'), { target: { value: '15.25' } });
    await user.click(screen.getByRole('button', { name: 'Review repayment' }));
    await user.click(await screen.findByRole('button', { name: 'Confirm and record repayment' }));

    expect(
      await screen.findByRole('heading', { name: 'Credit repayment outcome unknown' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Do not enter this repayment again/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Customer name or phone')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Check or retry this same repayment' }));
    expect(mocks.prepare).toHaveBeenCalledOnce();
    expect(mocks.record).toHaveBeenCalledTimes(2);
    expect(mocks.record.mock.calls[0]![0].draft.envelope.operationId).toBe(
      mocks.record.mock.calls[1]![0].draft.envelope.operationId,
    );
  });

  it('lets the Worker start a new draft after a confirmed rejection', async () => {
    const user = userEvent.setup();
    mocks.record.mockResolvedValue({
      kind: 'rejected',
      operationId,
      code: 'repayment_exceeds_outstanding',
    });
    renderPage();
    await findAndSelectCustomer(user);
    fireEvent.change(screen.getByLabelText('Repayment amount (R)'), {
      target: { value: '15.25' },
    });
    await user.click(screen.getByRole('button', { name: 'Review repayment' }));
    await user.click(await screen.findByRole('button', { name: 'Confirm and record repayment' }));

    expect(
      await screen.findByRole('heading', { name: 'Credit repayment rejected' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Start another repayment' }));
    expect(await screen.findByLabelText('Customer name or phone')).toBeInTheDocument();
    expect(mocks.clear).toHaveBeenCalledOnce();
  });

  it('does not offer or queue repayment while offline', async () => {
    mocks.startupState = 'OFFLINE_READY';
    renderPage();
    expect(
      await screen.findByText(
        'Credit repayments need an internet connection. Nothing is saved offline.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Search' })).toBeDisabled();
    expect(mocks.prepare).not.toHaveBeenCalled();
    expect(mocks.record).not.toHaveBeenCalled();
  });
});
