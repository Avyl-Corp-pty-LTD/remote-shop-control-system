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
  readRequests: vi.fn(),
  readWindow: vi.fn(),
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
vi.mock('../../features/refunds/refund-management-readers', () => ({
  refundManagementReaders: {
    workerPolicy: async (_client: unknown, shopId: string) => {
      const result = await mocks.rpc('worker_refund_policy_v1', { p_shop_id: shopId });
      if (result.error) throw result.error;
      return result.data;
    },
    workerRequests: () => mocks.readRequests(),
    workerReturnWindow: (...args: unknown[]) => mocks.readWindow(...args),
  },
  refundReaderMessage: () => 'Refund information could not be loaded.',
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

function renderPage(entry = '/worker/refunds') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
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
    mocks.readRequests.mockResolvedValue([]);
    mocks.readWindow.mockResolvedValue({ available: false, code: 'policy_not_configured' });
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

  it('sends an optional external payout reference with the reported outcome', async () => {
    const user = userEvent.setup();
    renderPage();
    const reference = await screen.findByLabelText('External reference (optional)');
    expect(reference).not.toBeRequired();
    expect(reference).toHaveAttribute('maxLength', '120');
    expect(screen.getByText(/LUNA does not verify it as proof of payment/)).toBeInTheDocument();
    await user.type(reference, 'Receipt 0042');
    await user.click(screen.getByRole('button', { name: 'Refund was not executed' }));
    await waitFor(() =>
      expect(mocks.prepare).toHaveBeenCalledWith(
        expect.objectContaining({
          attemptId: task.attemptId,
          outcome: 'not_executed',
          externalReference: 'Receipt 0042',
        }),
      ),
    );
  });

  it('never carries a payout reference over to a new attempt', async () => {
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByLabelText('External reference (optional)'), 'Old slip');
    mocks.readTasks.mockResolvedValue({
      tasks: [{ ...task, attemptId: '80000000-0000-4000-8000-000000000002' }],
    });
    await user.click(screen.getByRole('button', { name: 'Refresh tasks' }));
    await waitFor(() =>
      expect(screen.getByLabelText('External reference (optional)')).toHaveValue(''),
    );
    await user.click(screen.getByRole('button', { name: 'Refund was executed' }));
    await waitFor(() =>
      expect(mocks.prepare).toHaveBeenCalledWith(
        expect.objectContaining({
          attemptId: '80000000-0000-4000-8000-000000000002',
          externalReference: '',
        }),
      ),
    );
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

  it('restores an approved return and rechecks it through the canonical preview', async () => {
    const user = userEvent.setup();
    const lineId = '81000000-0000-4000-8000-000000000001';
    const saleId = '70000000-0000-4000-8000-000000000001';
    const payload = {
      saleId,
      expectedRevision: 3,
      lines: [
        {
          sourceType: 'sale_line' as const,
          sourceLineId: lineId,
          reverseQuantityThousandths: '1000',
          returnDisposition: 'returned_sellable' as const,
        },
      ],
      tenderInstruction: {
        cashReversalCents: '1000',
        cardReversalCents: '0',
        creditReversalCents: '0',
      },
      reimbursementInstruction: { cashCents: '0', cardCents: '0' },
      stockEffectAck: 'defer_to_count' as const,
      reasonCode: 'customer_return',
    };
    const salePreview = {
      contractVersion: 1,
      asOf: '2026-11-08T07:00:00.000Z',
      saleId,
      saleReference: saleId,
      revision: '3',
      eligible: true,
      denialReasonCode: null,
      maximumRefundCents: '1000',
      potentialAfterReservationReleaseCents: '1000',
      lines: [
        {
          sourceType: 'sale_line',
          sourceLineId: lineId,
          productName: 'Maize meal',
          productKind: 'physical',
          unitCode: 'each',
          unitPriceCents: '1000',
          originalQuantityThousandths: '1000',
          refundedQuantityThousandths: '0',
          reservedQuantityThousandths: '0',
          remainingEligibleQuantityThousandths: '1000',
          maximumRefundCents: '1000',
          returnDispositions: ['not_returned', 'returned_sellable'],
        },
      ],
      tenders: { cashCents: '1000', cardCents: '0', creditCents: '0' },
      creditConstraints: {
        obligationExists: false,
        remainingAfterRefundReservationsCents: '0',
        reservedReductionCents: '0',
        cardReimbursementCapacityCents: '0',
        policyCode: 'debt_first_remainder_reimbursement',
      },
      authorizationHistory: [],
      existingAuthorization: null,
      planPreview: null,
    };
    mocks.readRequests.mockResolvedValue([
      {
        requestId: '61000000-0000-4000-8000-000000000001',
        saleId,
        workerUserId: onlineAccess.account.userId,
        policyVersion: 1,
        businessDate: '2026-11-08',
        payload,
        cashAmountCents: '1000',
        escalationCode: 'owner_approval_required',
        createdAt: '2026-11-08T07:00:00.000Z',
        expiresAt: '2026-11-09T07:00:00.000Z',
        state: 'approved',
        decisionNote: null,
      },
    ]);
    mocks.readWorkerPreview.mockImplementation(async (_client, _shopId, _sale, plan) =>
      plan
        ? {
            ...salePreview,
            planPreview: {
              eligible: true,
              denialReasonCode: null,
              refundAmountCents: '1000',
              expectedRevision: '3',
            },
          }
        : salePreview,
    );
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Review this approved return' }));
    expect(await screen.findByDisplayValue('1')).toBeInTheDocument();
    expect(screen.getByLabelText('Return condition for Maize meal')).toHaveValue(
      'returned_sellable',
    );
    expect(screen.getByLabelText('Refund reason')).toHaveValue('customer_return');
    expect(
      screen.getByText(/Approval does not authorize a refund or cash payout/),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Check this refund with LUNA' }));
    await waitFor(() =>
      expect(mocks.readWorkerPreview).toHaveBeenLastCalledWith(
        expect.anything(),
        onlineAccess.account.shopId,
        saleId,
        payload,
      ),
    );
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

  it('resolves a sale handed over from Past Sales through the server lookup, without submitting anything', async () => {
    const saleId = '70000000-0000-4000-8000-000000000001';
    mocks.readWorkerPreview.mockResolvedValue({
      contractVersion: 1,
      asOf: '2026-11-08T07:00:00.000Z',
      saleId,
      saleReference: saleId,
      revision: '3',
      eligible: true,
      denialReasonCode: null,
      maximumRefundCents: '1000',
      potentialAfterReservationReleaseCents: '1000',
      lines: [],
      tenders: { cashCents: '1000', cardCents: '0', creditCents: '0' },
      creditConstraints: {
        obligationExists: false,
        remainingAfterRefundReservationsCents: '0',
        reservedReductionCents: '0',
        cardReimbursementCapacityCents: '0',
        policyCode: 'debt_first_remainder_reimbursement',
      },
      authorizationHistory: [],
      existingAuthorization: null,
      planPreview: null,
    });
    renderPage(`/worker/refunds?saleId=${saleId}`);
    expect(await screen.findByRole('heading', { name: `Sale ${saleId}` })).toBeInTheDocument();
    expect(screen.getByLabelText('Original sale reference')).toHaveValue(saleId);
    expect(mocks.readWorkerPreview).toHaveBeenCalledWith(
      expect.anything(),
      onlineAccess.account.shopId,
      saleId,
    );
    expect(mocks.authorize).not.toHaveBeenCalled();
    expect(mocks.submitAuthorization).not.toHaveBeenCalled();
    expect(mocks.prepare).not.toHaveBeenCalled();
  });

  it('refuses a malformed handed-over reference before any lookup', async () => {
    renderPage('/worker/refunds?saleId=not-a-sale');
    expect(await screen.findByText(/Enter the sale reference/)).toBeInTheDocument();
    expect(mocks.readWorkerPreview).not.toHaveBeenCalled();
  });

  it('shows a not-found sale as an error and never keeps a previous sale on screen', async () => {
    mocks.readWorkerPreview.mockRejectedValue(new Error('not found'));
    renderPage('/worker/refunds?saleId=70000000-0000-4000-8000-000000000009');
    expect(
      await screen.findByText(/No sale could be found for that reference/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Server check/)).not.toBeInTheDocument();
  });

  it('explains a missing policy and never presents a pending request as payout permission', async () => {
    mocks.readRequests.mockResolvedValue([
      {
        requestId: '61000000-0000-4000-8000-000000000002',
        saleId: '70000000-0000-4000-8000-000000000002',
        policyVersion: 1,
        businessDate: '2026-11-08',
        payload: {},
        cashAmountCents: '1000',
        escalationCode: 'owner_approval_required',
        createdAt: '2026-11-08T07:00:00.000Z',
        expiresAt: '2026-11-09T07:00:00.000Z',
        state: 'pending',
        decisionNote: null,
      },
    ]);
    mocks.readTasks.mockResolvedValue({ tasks: [] });
    renderPage();
    expect(await screen.findByText(/has not configured a refund policy/)).toBeInTheDocument();
    expect(await screen.findByText('Waiting for Owner review')).toBeInTheDocument();
    expect(
      screen.getByText(/Do not hand over cash while the Owner is reviewing/),
    ).toBeInTheDocument();
    expect(screen.getByText('No authorized refund steps need Worker action.')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Start cash refund attempt/ }),
    ).not.toBeInTheDocument();
  });

  describe('return window explanation', () => {
    const saleId = '70000000-0000-4000-8000-000000000001';
    const preview = {
      contractVersion: 1,
      asOf: '2026-11-08T07:00:00.000Z',
      saleId,
      saleReference: saleId,
      revision: '3',
      eligible: true,
      denialReasonCode: null,
      maximumRefundCents: '1000',
      potentialAfterReservationReleaseCents: '1000',
      lines: [],
      tenders: { cashCents: '1000', cardCents: '0', creditCents: '0' },
      creditConstraints: {
        obligationExists: false,
        remainingAfterRefundReservationsCents: '0',
        reservedReductionCents: '0',
        cardReimbursementCapacityCents: '0',
        policyCode: 'debt_first_remainder_reimbursement',
      },
      authorizationHistory: [],
      existingAuthorization: null,
      planPreview: null,
    };
    const windowOf = (withinWindow: boolean) => ({
      available: true,
      code: 'ok',
      windowDays: 7,
      saleDay: '2026-11-01',
      returnDay: withinWindow ? '2026-11-05' : '2026-11-20',
      lastVoluntaryDay: '2026-11-08',
      withinWindow,
      protectedReasons: ['faulty_product', 'consumer_rights'],
    });
    beforeEach(() => mocks.readWorkerPreview.mockResolvedValue(preview));

    it('asks the server for the window of the selected sale and never guesses from the sale age', async () => {
      mocks.readWindow.mockResolvedValue(windowOf(true));
      renderPage(`/worker/refunds?saleId=${saleId}`);
      expect(await screen.findByText(/Inside the shop’s 7-day return window/)).toBeInTheDocument();
      expect(mocks.readWindow).toHaveBeenCalledWith(
        expect.anything(),
        onlineAccess.account.shopId,
        saleId,
      );
    });

    it('explains an ordinary return outside the window without promising a refund', async () => {
      mocks.readWindow.mockResolvedValue(windowOf(false));
      renderPage(`/worker/refunds?saleId=${saleId}`);
      const note = await screen.findByText(/outside the shop’s 7-day return window/);
      expect(note).toHaveTextContent(/needs the Owner’s approval/);
      expect(note).toHaveTextContent(/Nothing is paid until the server authorizes it/);
      expect(mocks.authorize).not.toHaveBeenCalled();
      expect(mocks.submitAuthorization).not.toHaveBeenCalled();
    });

    it('says a legal-remedy reason is not limited by the voluntary window', async () => {
      const user = userEvent.setup();
      mocks.readWindow.mockResolvedValue(windowOf(false));
      mocks.rpc.mockResolvedValue({
        data: {
          available: true,
          version: 1,
          effectiveAt: '2026-11-01T00:00:00.000Z',
          returnWindowDays: 7,
          perRefundCents: '10000',
          dailyCents: '20000',
          delegated: true,
          allowedReasons: ['customer_return', 'faulty_product'],
          allowedConditions: ['not_returned'],
          requireReturn: false,
          allowCardFundedCash: false,
          ownerApprovalReasons: [],
          blockedReasons: [],
          repeatRefundThreshold: 2,
        },
        error: null,
      });
      renderPage(`/worker/refunds?saleId=${saleId}`);
      await screen.findByText(/outside the shop’s 7-day return window/);
      await user.selectOptions(screen.getByLabelText('Refund reason'), 'faulty_product');
      expect(await screen.findByText(/not to this reason/)).toBeInTheDocument();
      expect(screen.queryByText(/outside the shop’s 7-day return window/)).not.toBeInTheDocument();
    });

    it('discards a slow window answer for a sale that is no longer selected', async () => {
      const user = userEvent.setup();
      const other = '70000000-0000-4000-8000-000000000002';
      let releaseFirst: (value: unknown) => void = () => undefined;
      mocks.readWindow
        .mockImplementationOnce(() => new Promise((resolve) => (releaseFirst = resolve)))
        .mockResolvedValueOnce({ ...windowOf(false), windowDays: 3 });
      mocks.readWorkerPreview.mockImplementation(async (_c, _s, id: string) => ({
        ...preview,
        saleId: id,
        saleReference: id,
      }));
      renderPage(`/worker/refunds?saleId=${saleId}`);
      await screen.findByRole('heading', { name: `Sale ${saleId}` });
      const input = screen.getByLabelText('Original sale reference');
      await user.clear(input);
      await user.type(input, other);
      await user.click(screen.getByRole('button', { name: 'Find sale' }));
      expect(await screen.findByText(/outside the shop’s 3-day return window/)).toBeInTheDocument();
      releaseFirst(windowOf(true));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(screen.queryByText(/Inside the shop’s 7-day/)).not.toBeInTheDocument();
      expect(screen.getByText(/outside the shop’s 3-day return window/)).toBeInTheDocument();
    });

    it('does not claim the sale is inside the window when the check fails', async () => {
      mocks.readWindow.mockRejectedValue(new Error('network'));
      renderPage(`/worker/refunds?saleId=${saleId}`);
      expect(await screen.findByText(/could not be checked right now/)).toBeInTheDocument();
      expect(screen.queryByText(/Inside the shop’s/)).not.toBeInTheDocument();
    });

    it('labels a return-window escalation on a request in plain words', async () => {
      mocks.readRequests.mockResolvedValue([
        {
          requestId: '61000000-0000-4000-8000-000000000003',
          saleId,
          policyVersion: 1,
          businessDate: '2026-11-08',
          payload: {},
          cashAmountCents: '1000',
          escalationCode: 'outside_voluntary_return_window',
          createdAt: '2026-11-08T07:00:00.000Z',
          expiresAt: '2026-11-09T07:00:00.000Z',
          state: 'pending',
          decisionNote: null,
        },
      ]);
      renderPage();
      expect(await screen.findByText('Outside the shop’s return window')).toBeInTheDocument();
    });
  });
});
