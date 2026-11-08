import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  preview: vi.fn(),
  action: vi.fn(),
  recover: vi.fn(),
  reconcile: vi.fn(),
  remember: vi.fn(),
  readLast: vi.fn(),
  prepare: vi.fn(),
  submit: vi.fn(),
  access: vi.fn(),
  rpc: vi.fn(),
  activityFeed: vi.fn(),
}));
vi.mock('../../auth/useAccess', () => ({ useAccess: () => mocks.access() }));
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
    saleRefundPreviewV1: mocks.preview,
    activityFeedV2: () => mocks.activityFeed(),
    refundTasks: async () => ({ tasks: [] }),
  },
}));
vi.mock('../../features/refunds/refund-management-readers', () => ({
  refundManagementReaders: {
    ownerPolicy: async (_client: unknown, shopId: string) => {
      const result = await mocks.rpc('owner_refund_policy_v1', { p_shop_id: shopId });
      if (result.error) throw result.error;
      return result.data;
    },
    ownerApprovals: async (_client: unknown, shopId: string) => {
      const result = await mocks.rpc('owner_refund_approval_queue_v1', { p_shop_id: shopId });
      if (result.error) throw result.error;
      return result.data;
    },
  },
  refundReaderMessage: () => 'Refund information could not be loaded.',
}));
vi.mock('../../features/refunds/owner-refund-client', () => ({
  readOwnerRefundAction: mocks.recover,
  reconcileOwnerRefundAuthorizationDraft: mocks.reconcile,
  rememberOwnerRefundSale: mocks.remember,
  readLastOwnerRefundSale: mocks.readLast,
  prepareOwnerRefundAction: mocks.prepare,
  submitOwnerRefundAction: mocks.submit,
}));

import OwnerRefundPage from './OwnerRefundPage';

const saleId = '70000000-0000-4000-8000-000000000001';
const authId = '60000000-0000-4000-8000-000000000001';
const preview = (
  state: 'authorized' | 'executing' | 'executed',
  cancelPermitted: boolean,
  finalizePermitted: boolean,
) => ({
  contractVersion: 1,
  asOf: '2026-11-03T07:00:00.000Z',
  saleId,
  saleReference: saleId,
  revision: '1',
  eligible: false,
  denialReasonCode: 'refund_authorization_open',
  maximumRefundCents: '0',
  potentialAfterReservationReleaseCents: '2500',
  lines: [],
  tenders: { cashCents: '2500', cardCents: '0', creditCents: '0' },
  creditConstraints: {
    obligationExists: false,
    remainingAfterRefundReservationsCents: '0',
    reservedReductionCents: '0',
    cardReimbursementCapacityCents: '0',
    policyCode: 'debt_first_remainder_reimbursement',
  },
  authorizationHistory: [
    {
      authorizationId: authId,
      operationId: '90000000-0000-4000-8000-000000000001',
      state,
      authorizedAt: '2026-11-03T05:00:00.000Z',
      expiresAt: '2026-11-04T07:00:00.000Z',
      refundAmountCents: '2500',
    },
  ],
  existingAuthorization: {
    authorizationId: authId,
    state,
    expiresAt: '2026-11-04T07:00:00.000Z',
    refundAmountCents: '2500',
    cashAmountCents: '2500',
    cardAmountCents: '0',
    creditAmountCents: '0',
    cancelPermitted,
    finalizePermitted,
    legs: [{ method: 'cash', amountCents: '2500', tenderCents: '2500', reimbursementCents: '0' }],
    attempts:
      state === 'executing'
        ? [
            {
              attemptId: '80000000-0000-4000-8000-000000000001',
              method: 'cash',
              outcome: 'unresolved',
              executionSessionId: '50000000-0000-4000-8000-000000000001',
              startedAt: '2026-11-03T06:00:00.000Z',
            },
          ]
        : [],
    reservedLines: [],
  },
  planPreview: null,
});

const ownerAccess = {
  account: {
    role: 'owner',
    shopId: '10000000-0000-4000-8000-000000000001',
    userId: '20000000-0000-4000-8000-000000000001',
    membershipId: '30000000-0000-4000-8000-000000000001',
    deviceId: '40000000-0000-4000-8000-000000000001',
    authGeneration: 1,
    shopName: 'Test Shop',
  },
  startupState: 'ONLINE_READY',
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={[`/owner/refunds?saleId=${saleId}`]}>
      <Routes>
        <Route path="/owner/refunds" element={<OwnerRefundPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

function renderSearchPage() {
  return render(
    <MemoryRouter initialEntries={['/owner/refunds?view=search']}>
      <Routes>
        <Route path="/owner/refunds" element={<OwnerRefundPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

function renderOverviewPage() {
  return render(
    <MemoryRouter initialEntries={['/owner/refunds']}>
      <Routes>
        <Route path="/owner/refunds" element={<OwnerRefundPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

const eligiblePreview = (planEligible = false) => ({
  contractVersion: 1,
  asOf: '2026-11-03T07:00:00.000Z',
  saleId,
  saleReference: saleId,
  revision: '4',
  eligible: true,
  denialReasonCode: null,
  maximumRefundCents: '2500',
  potentialAfterReservationReleaseCents: '2500',
  lines: [
    {
      sourceType: 'sale_line',
      sourceLineId: '80000000-0000-4000-8000-000000000001',
      productName: 'Maize meal',
      productKind: 'physical',
      unitCode: 'each',
      unitPriceCents: '2500',
      originalQuantityThousandths: '1000',
      refundedQuantityThousandths: '0',
      reservedQuantityThousandths: '0',
      remainingEligibleQuantityThousandths: '1000',
      maximumRefundCents: '2500',
      returnDispositions: ['not_returned'],
    },
  ],
  tenders: { cashCents: '2500', cardCents: '0', creditCents: '0' },
  creditConstraints: {
    obligationExists: false,
    remainingAfterRefundReservationsCents: '0',
    reservedReductionCents: '0',
    cardReimbursementCapacityCents: '0',
    policyCode: 'debt_first_remainder_reimbursement',
  },
  authorizationHistory: [],
  existingAuthorization: null,
  planPreview: planEligible
    ? { eligible: true, denialReasonCode: null, refundAmountCents: '833', expectedRevision: '4' }
    : null,
});

const missingSalePreview = {
  contractVersion: 1,
  asOf: '2026-11-03T07:00:00.000Z',
  saleId: null,
  saleReference: null,
  revision: '0',
  eligible: false,
  denialReasonCode: 'sale_not_found',
  maximumRefundCents: '0',
  potentialAfterReservationReleaseCents: '0',
  lines: [],
  tenders: { cashCents: '0', cardCents: '0', creditCents: '0' },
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

describe('Owner refund authorization review', () => {
  afterEach(cleanup);

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.access.mockReturnValue(ownerAccess);
    mocks.rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === 'owner_refund_approval_queue_v1'
          ? { data: [], error: null }
          : { data: { available: false, code: 'policy_not_configured' }, error: null },
      ),
    );
    mocks.activityFeed.mockResolvedValue({
      definitionVersion: 2,
      asOf: '2026-11-08T07:00:00.000Z',
      status: 'AVAILABLE',
      quality: 'COMPLETE',
      eventClassFilter: 'ALL',
      sessionFilter: null,
      from: null,
      toExclusive: null,
      items: [],
      count: 0,
      hasMore: false,
      nextCursor: null,
    });
    mocks.preview.mockResolvedValue(preview('executing', false, false));
    mocks.recover.mockResolvedValue(null);
    mocks.reconcile.mockResolvedValue(null);
    mocks.remember.mockResolvedValue(undefined);
  });

  it('shows an existing authorization as unpaid and blocks cancellation during an unresolved attempt', async () => {
    renderPage();
    expect(
      await screen.findByText(/R25\.00 authorized\. This is not a completed payout\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/cash attempt .* unresolved/)).toBeInTheDocument();
    expect(
      screen.getByText(
        'Cancellation is blocked because a payout attempt is unresolved or executed.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel authorization' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Finalize reported refund' }),
    ).not.toBeInTheDocument();
  });

  it('does not label unrelated shop activity as recent refunds', async () => {
    mocks.activityFeed.mockResolvedValue({
      definitionVersion: 2,
      asOf: '2026-11-08T07:00:00.000Z',
      status: 'AVAILABLE',
      quality: 'COMPLETE',
      eventClassFilter: 'ALL',
      sessionFilter: null,
      from: null,
      toExclusive: null,
      items: [
        {
          eventId: 'sale-recorded-event',
          eventType: 'sale.recorded',
          summaryCode: 'sale_recorded',
          source: { table: 'sales' },
        },
      ],
      count: 1,
      hasMore: false,
      nextCursor: null,
    });
    renderOverviewPage();
    expect(
      await screen.findByText('No refund activity has been recorded for this shop.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('sale recorded')).not.toBeInTheDocument();
  });

  it('shows expired exception authority as released and offers no decision action', async () => {
    mocks.rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === 'owner_refund_approval_queue_v1'
          ? {
              data: [
                {
                  requestId: '61000000-0000-4000-8000-000000000001',
                  saleId,
                  workerUserId: '62000000-0000-4000-8000-000000000001',
                  policyVersion: 2,
                  businessDate: '2026-11-03',
                  payload: { lines: [], reasonCode: 'outside_policy' },
                  cashAmountCents: '1200',
                  escalationCode: 'outside_voluntary_return_window',
                  createdAt: '2026-11-02T07:00:00.000Z',
                  expiresAt: '2026-11-03T07:00:00.000Z',
                  state: 'expired',
                  decisionNote: null,
                },
              ],
              error: null,
            }
          : { data: { available: false, code: 'policy_not_configured' }, error: null },
      ),
    );
    render(
      <MemoryRouter initialEntries={['/owner/refunds?view=exceptions']}>
        <Routes>
          <Route path="/owner/refunds" element={<OwnerRefundPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: 'Approval expired' })).toBeInTheDocument();
    expect(screen.getByText(/allowance has been released/i)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Approve eligible exception' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Decline request' })).not.toBeInTheDocument();
  });

  it('shows declined requests as history without offering another decision', async () => {
    mocks.rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === 'owner_refund_approval_queue_v1'
          ? {
              data: [
                {
                  requestId: '61000000-0000-4000-8000-000000000002',
                  saleId,
                  workerUserId: '62000000-0000-4000-8000-000000000002',
                  workerDisplayName: 'Amina Mokoena',
                  policyVersion: 2,
                  businessDate: '2026-11-03',
                  payload: { lines: [], reasonCode: 'outside_policy' },
                  cashAmountCents: '1200',
                  escalationCode: 'outside_voluntary_return_window',
                  createdAt: '2026-11-02T07:00:00.000Z',
                  expiresAt: '2026-11-03T07:00:00.000Z',
                  decidedAt: '2026-11-02T08:00:00.000Z',
                  state: 'declined',
                  decisionNote: 'Please discuss this consumer-rights concern with me first.',
                },
              ],
              error: null,
            }
          : { data: { available: false, code: 'policy_not_configured' }, error: null },
      ),
    );
    render(
      <MemoryRouter initialEntries={['/owner/refunds?view=exceptions']}>
        <Routes>
          <Route path="/owner/refunds" element={<OwnerRefundPage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: 'Request declined' })).toBeInTheDocument();
    expect(screen.getByText('Amina Mokoena')).toBeInTheDocument();
    expect(
      screen.getByText('Owner’s note: Please discuss this consumer-rights concern with me first.'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Approve eligible exception' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Decline request' })).not.toBeInTheDocument();
  });

  it('offers finalization only when the server preview confirms eligibility', async () => {
    mocks.preview.mockResolvedValue(preview('executed', false, true));
    renderPage();
    await vi.waitFor(() => expect(mocks.preview).toHaveBeenCalled());
    expect(await screen.findByRole('button', { name: 'Finalize reported refund' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Cancel authorization' })).not.toBeInTheDocument();
  });

  it('shows the complete not-found denial without exposing sale details', async () => {
    mocks.preview.mockResolvedValue(missingSalePreview);
    renderPage();
    expect(await screen.findByText('Sale not found in this shop')).toBeInTheDocument();
    expect(screen.getByText('Sale not found in this shop.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Open original sale/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Maize meal/)).not.toBeInTheDocument();
  });

  it('lets the Owner look up a sale and preview the exact eligible plan', async () => {
    mocks.preview
      .mockResolvedValueOnce(eligiblePreview())
      .mockResolvedValueOnce(eligiblePreview(true));
    renderSearchPage();
    fireEvent.change(screen.getByLabelText('Original sale reference'), {
      target: { value: saleId },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Find sale' }));
    expect(await screen.findByRole('heading', { name: `Sale ${saleId}` })).toBeInTheDocument();
    expect(screen.getByText('Eligible for a new plan')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Quantity to refund: Maize meal'), {
      target: { value: '0.333' },
    });
    fireEvent.change(screen.getByLabelText('Cash tender reversal (R)'), {
      target: { value: '8.33' },
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Preview exact refund plan' })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Preview exact refund plan' }));
    expect(await screen.findByLabelText('Refund plan preview')).toHaveTextContent(
      'Calculated refund: R8.33',
    );
    expect(mocks.preview).toHaveBeenLastCalledWith(
      expect.anything(),
      ownerAccess.account.shopId,
      saleId,
      expect.objectContaining({
        expectedRevision: 4,
        tenderInstruction: expect.objectContaining({ cashReversalCents: '833' }),
      }),
    );
    expect(screen.getByRole('button', { name: 'Confirm refund authorization' })).toBeEnabled();
  });

  it('allows a new plan after server-confirmed cancellation', async () => {
    const authorized = {
      ...preview('authorized', true, false),
      authorizationHistory: [
        {
          authorizationId: authId,
          operationId: '90000000-0000-4000-8000-000000000001',
          state: 'authorized',
          authorizedAt: '2026-11-03T05:00:00.000Z',
          expiresAt: '2026-11-04T07:00:00.000Z',
          refundAmountCents: '2500',
        },
      ],
    };
    let cancelled = false;
    mocks.preview.mockImplementation(async (_client, _shop, _sale, plan) =>
      plan ? eligiblePreview(true) : cancelled ? eligiblePreview() : authorized,
    );
    mocks.prepare.mockImplementation(async ({ action, targetId }) => ({
      action,
      state: 'ready',
      targetId,
    }));
    mocks.submit.mockImplementation(async ({ draft }) => {
      if (draft.action === 'sale.refund.cancel') cancelled = true;
      return {
        kind: 'accepted',
        operationId: '90000000-0000-4000-8000-000000000002',
        code: draft.action === 'sale.refund.cancel' ? 'refund_cancelled' : 'refund_authorized',
        entityId: authId,
        recovered: false,
      };
    });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel authorization' }));
    expect(await screen.findByText(/Authorization cancelled by the server/)).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Refundable items' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Quantity to refund: Maize meal'), {
      target: { value: '0.333' },
    });
    fireEvent.change(screen.getByLabelText('Cash tender reversal (R)'), {
      target: { value: '8.33' },
    });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Preview exact refund plan' })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Preview exact refund plan' }));
    await screen.findByLabelText('Refund plan preview');
    fireEvent.click(screen.getByRole('button', { name: 'Confirm refund authorization' }));
    await waitFor(() =>
      expect(mocks.prepare).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'sale.refund.authorize',
          targetId: saleId,
          payload: expect.objectContaining({ expectedRevision: 4 }),
        }),
      ),
    );
  });
});
