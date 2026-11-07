import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  readTasks: vi.fn(),
  prepare: vi.fn(),
  submit: vi.fn(),
  readAction: vi.fn(),
  rpc: vi.fn(),
  authorize: vi.fn(),
  submitAuthorization: vi.fn(),
  readWorkerPreview: vi.fn(),
  access: vi.fn(),
}));

vi.mock('../../auth/useAccess', () => ({
  useAccess: () => mocks.access(),
}));

const onlineAccess = {
  account: {
    role: 'worker',
    shopId: '10000000-0000-4000-8000-000000000001',
    userId: '20000000-0000-4000-8000-000000000001',
    membershipId: '30000000-0000-4000-8000-000000000001',
    deviceId: '40000000-0000-4000-8000-000000000001',
    authGeneration: 1,
    shopName: 'Test Shop',
  },
  startupState: 'ONLINE_READY',
  capabilities: { canCreateOfflineOperation: true },
};
vi.mock('../../features/sessions/useShopSession', () => ({
  useShopSession: () => ({
    session: { id: '50000000-0000-4000-8000-000000000001', state: 'active' },
    stale: false,
  }),
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: { rpc: mocks.rpc } }),
}));
vi.mock('../../data/remote/owner-dashboard', () => ({
  ownerDashboardReads: {
    refundTasks: mocks.readTasks,
    workerSaleRefundPreviewV1: mocks.readWorkerPreview,
  },
}));
vi.mock('../../features/refunds/worker-refund-client', () => ({
  prepareWorkerRefundAction: mocks.prepare,
  submitWorkerRefundAction: mocks.submit,
  readWorkerRefundAction: mocks.readAction,
  prepareWorkerRefundAuthorization: mocks.authorize,
  submitWorkerRefundAuthorization: mocks.submitAuthorization,
}));
vi.mock('./WorkerAccountAccess', () => ({ WorkerAccountAccess: () => null }));

import WorkerRefundPage from './WorkerRefundPage';

const task = {
  authorizationId: '60000000-0000-4000-8000-000000000001',
  saleId: '70000000-0000-4000-8000-000000000001',
  state: 'executing' as const,
  authorizedAt: '2026-11-03T07:00:00.000Z',
  expiresAt: '2026-11-03T09:00:00.000Z',
  authorizedRole: 'owner' as const,
  amountCents: '2500',
  method: 'cash' as const,
  amountToExecuteCents: '2500',
  action: 'report' as const,
  attemptId: '80000000-0000-4000-8000-000000000001',
  attemptOutcome: 'unresolved' as const,
  executionSessionId: '50000000-0000-4000-8000-000000000001',
  cardLegExecuted: true,
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/worker/refunds']}>
      <Routes>
        <Route path="/worker/refunds" element={<WorkerRefundPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('Worker refund execution', () => {
  afterEach(() => cleanup());

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.access.mockReturnValue(onlineAccess);
    mocks.readTasks.mockResolvedValue({ tasks: [task] });
    mocks.readAction.mockResolvedValue(null);
    mocks.rpc.mockResolvedValue({
      data: { available: false, code: 'policy_not_configured' },
      error: null,
    });
    mocks.readWorkerPreview.mockResolvedValue(null);
    mocks.prepare.mockResolvedValue({ command: 'sale.refund.attempt_report' });
    mocks.submit.mockResolvedValue({
      kind: 'accepted',
      code: 'refund_attempt_reported',
      attemptId: null,
      recovered: false,
    });
  });

  it('shows the canonical sale, amount, method, authorization and unresolved state', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Refunds' })).toBeInTheDocument();
    expect(await screen.findByText(task.saleId)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Cash refund' })).toBeInTheDocument();
    expect(screen.getByText('Attempt in progress')).toBeInTheDocument();
    expect(screen.getByText('Started; outcome has not been reported')).toBeInTheDocument();
    expect(screen.getByText(/Do not hand over money again/)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Start cash refund attempt/ }),
    ).not.toBeInTheDocument();
  });

  it('withholds payout controls for legacy card authorizations and directs the Worker to the Owner', async () => {
    mocks.readTasks.mockResolvedValue({
      tasks: [{ ...task, method: 'card', cardLegExecuted: false }],
    });
    renderPage();

    expect(
      await screen.findByRole('heading', { name: 'Legacy card payout refund' }),
    ).toBeInTheDocument();
    expect(
      screen
        .getAllByRole('alert')
        .some((alert) =>
          /permits till cash only.*Do not initiate or report a card or digital payout/s.test(
            alert.textContent ?? '',
          ),
        ),
    ).toBe(true);
    expect(screen.queryByRole('button', { name: /refund was executed/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /card attempt/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Use the payment terminal/)).not.toBeInTheDocument();
  });

  it('reports the selected canonical outcome against the existing attempt identity', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Refund was executed' }));
    await waitFor(() =>
      expect(mocks.prepare).toHaveBeenCalledWith(
        expect.objectContaining({
          authorizationId: task.authorizationId,
          method: 'cash',
          amountCents: task.amountToExecuteCents,
          attemptId: task.attemptId,
          outcome: 'executed',
        }),
      ),
    );
    expect(mocks.submit).toHaveBeenCalled();
  });

  it('offers no payout instruction after recovering an accepted start', async () => {
    const user = userEvent.setup();
    mocks.readTasks.mockResolvedValueOnce({
      tasks: [{ ...task, action: 'start', attemptId: null, attemptOutcome: null }],
    });
    mocks.prepare.mockResolvedValue({ command: 'sale.refund.attempt_start' });
    mocks.submit.mockResolvedValue({
      kind: 'accepted',
      code: 'refund_attempt_started',
      attemptId: null,
      recovered: true,
    });
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Start cash refund attempt' }));
    await waitFor(() =>
      expect(screen.getByText(/Saved action recovered. Do not pay again/)).toBeInTheDocument(),
    );
    expect(
      screen.queryByRole('heading', { name: 'New refund attempt instructions' }),
    ).not.toBeInTheDocument();
  });

  it('requires online active session and never enables offline execution', async () => {
    mocks.access.mockReturnValue({ ...onlineAccess, startupState: 'OFFLINE_READY' });
    mocks.readTasks.mockResolvedValue({
      tasks: [{ ...task, action: 'start', attemptId: null, attemptOutcome: null }],
    });
    renderPage();
    expect(await screen.findByRole('button', { name: 'Start cash refund attempt' })).toBeDisabled();
  });

  it('lets the Worker finalize an executed cash refund without requesting another payout', async () => {
    const user = userEvent.setup();
    mocks.readTasks.mockResolvedValue({
      tasks: [
        {
          ...task,
          state: 'executed',
          action: 'finalize',
          amountToExecuteCents: '0',
          attemptId: null,
          attemptOutcome: null,
          executionSessionId: null,
          cardLegExecuted: false,
        },
      ],
    });
    mocks.prepare.mockResolvedValue({ command: 'sale.refund.finalize' });
    mocks.submit.mockResolvedValue({
      kind: 'accepted',
      code: 'refund_completed',
      attemptId: null,
      recovered: false,
    });
    renderPage();
    expect(await screen.findByText('No additional payout')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Finalize refund' }));
    await waitFor(() =>
      expect(mocks.prepare).toHaveBeenCalledWith(
        expect.objectContaining({
          authorizationId: task.authorizationId,
          method: 'cash',
          taskAction: 'finalize',
          amountCents: '0',
        }),
      ),
    );
  });
});
