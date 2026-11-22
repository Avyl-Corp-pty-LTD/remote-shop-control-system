import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
  tasks: vi.fn(),
  saleDetail: vi.fn(),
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
    activityFeedV2: (...args: unknown[]) => mocks.activityFeed(...args),
    refundTasks: () => mocks.tasks(),
    saleDetailV2: (...args: unknown[]) => mocks.saleDetail(...args),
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
    mocks.tasks.mockResolvedValue({ tasks: [] });
    mocks.saleDetail.mockResolvedValue({ saleId, lines: [], amendments: [] });
    mocks.recover.mockResolvedValue(null);
    mocks.reconcile.mockResolvedValue(null);
    mocks.remember.mockResolvedValue(undefined);
  });

  it('shows an existing authorization as unpaid and blocks cancellation during an unresolved attempt', async () => {
    renderPage();
    expect(
      await screen.findByText(/R25\.00 authorized\. This is not a completed payout\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/^Cash attempt started /)).toBeInTheDocument();
    expect(screen.getByText('Outcome uncertain (unresolved)')).toBeInTheDocument();
    expect(screen.getByText('in the current trading session')).toBeInTheDocument();
    const progress = screen.getByRole('list', { name: 'Progress of this refund' });
    expect(progress.querySelector('[aria-current="step"]')).toHaveTextContent('Payout started');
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

  describe('workspace redesign and capability exposure', () => {
    const workerId = '62000000-0000-4000-8000-0000000000aa';
    const policyAvailable = (enabled: boolean) => ({
      available: true,
      version: 3,
      effectiveAt: '2026-11-10T08:00:00.000Z',
      returnWindowDays: 7,
      workerPerRefundCents: '5000',
      workerDailyCents: '20000',
      shopDailyCents: '50000',
      allowedReasons: ['customer_return'],
      allowedConditions: ['returned_sellable', 'not_returned'],
      requireReturn: false,
      allowCardFundedCash: false,
      ownerApprovalReasons: [],
      blockedReasons: ['fraud'],
      repeatRefundThreshold: 2,
      workers: [
        {
          workerUserId: workerId,
          workerDisplayName: 'Thandi Worker',
          perRefundCents: '3000',
          dailyCents: '9000',
          enabled,
        },
      ],
      history: [],
    });
    const pendingRequest = {
      requestId: '61000000-0000-4000-8000-0000000000aa',
      saleId,
      workerUserId: workerId,
      workerDisplayName: 'Thandi Worker',
      policyVersion: 3,
      businessDate: '2026-11-16',
      payload: { lines: [], reasonCode: 'faulty_product' },
      cashAmountCents: '7500',
      escalationCode: 'worker_refund_limit_exceeded',
      createdAt: '2026-11-16T07:00:00.000Z',
      expiresAt: '2026-11-17T07:00:00.000Z',
      state: 'pending',
      decisionNote: null,
    };
    const refundEvent = (eventId: string, eventType = 'sale.refund.completed') => ({
      definitionVersion: 2,
      shopId: ownerAccess.account.shopId,
      eventId,
      eventClass: 'BUSINESS_EVENT',
      sourceClass: 'refund',
      eventType,
      summaryCode: eventType === 'sale.refund.completed' ? 'refund_completed' : 'refund_authorized',
      serverTime: '2026-11-16T08:00:00.000Z',
      recordedAt: '2026-11-16T08:00:00.000Z',
      eventSessionId: null,
      sessionId: null,
      operationId: null,
      clientCreatedAt: null,
      actorRole: 'worker',
      actorRef: null,
      effectStatus: 'FINANCIAL_EFFECT_FINALISED',
      source: { table: 'sale_refunds', id: eventId },
      sourceId: eventId,
      canonicalRef: { kind: 'sale', id: saleId },
      detailRoute: `/owner/reports/sale/${saleId}`,
    });
    const feed = (items: unknown[], hasMore = false) => ({
      definitionVersion: 2,
      asOf: '2026-11-16T09:00:00.000Z',
      status: 'AVAILABLE',
      quality: 'COMPLETE',
      eventClassFilter: 'ALL',
      sessionFilter: null,
      from: null,
      toExclusive: null,
      items,
      count: items.length,
      hasMore,
      nextCursor: hasMore
        ? { serverTime: '2026-11-16T08:00:00.000Z', eventId: 'x', scopeKey: 'k'.repeat(64) }
        : null,
    });
    const renderAt = (url: string) =>
      render(
        <MemoryRouter initialEntries={[url]}>
          <Routes>
            <Route path="/owner/refunds" element={<OwnerRefundPage />} />
          </Routes>
        </MemoryRouter>,
      );

    it('keeps five section pills with the active one marked and saleId kept only for Search', async () => {
      renderAt(`/owner/refunds?view=search&saleId=${saleId}`);
      const nav = screen.getByRole('navigation', { name: 'Refund management sections' });
      const links = within(nav).getAllByRole('link');
      expect(links.map((link) => link.textContent)).toEqual([
        'Overview',
        'Exceptions',
        'Activity',
        'Policy',
        'Search a sale',
      ]);
      expect(within(nav).getByRole('link', { name: 'Search a sale' })).toHaveAttribute(
        'aria-current',
        'page',
      );
      expect(within(nav).getByRole('link', { name: 'Policy' })).toHaveAttribute(
        'href',
        '/owner/refunds?view=policy',
      );
      expect(
        within(nav).getByRole('link', { name: 'Search a sale' }).getAttribute('href'),
      ).toContain(`saleId=${saleId}`);
      expect(
        screen.getByText(
          'Manage refund requests, payout activity, shop policy and refund history.',
        ),
      ).toBeInTheDocument();
      fireEvent.click(within(nav).getByRole('link', { name: 'Policy' }));
      expect(within(nav).getByRole('link', { name: 'Policy' })).toHaveAttribute(
        'aria-current',
        'page',
      );
    });

    it('labels the completed count as bounded recent activity and never shows a failed read as zero', async () => {
      mocks.activityFeed.mockResolvedValue(
        feed([refundEvent('e1'), refundEvent('e2'), refundEvent('e3', 'sale.refund.authorized')]),
      );
      mocks.tasks.mockRejectedValue(new Error('reader down'));
      renderOverviewPage();
      const completed = await screen.findByRole('article', {
        name: 'Completed in recent activity',
      });
      await waitFor(() => expect(within(completed).getByText('2')).toBeInTheDocument());
      expect(
        within(completed).getByText(
          'Found in the 3 most recent shop events loaded. Not a lifetime or period total.',
        ),
      ).toBeInTheDocument();
      const unfinished = screen.getByRole('article', { name: 'Unfinished cash refunds' });
      expect(within(unfinished).getByText('Unavailable')).toBeInTheDocument();
      expect(within(unfinished).queryByText('0')).not.toBeInTheDocument();
      expect(screen.getByText(/The unavailable numbers above are not zero/)).toBeInTheDocument();
    });

    it('sends the Owner decision note through the existing decision writer and shows it afterwards', async () => {
      let decided = false;
      mocks.rpc.mockImplementation((name: string) => {
        if (name === 'owner_decide_refund_approval_v1') {
          decided = true;
          return Promise.resolve({
            data: { ok: true, code: 'refund_approval_granted' },
            error: null,
          });
        }
        if (name === 'owner_refund_approval_queue_v1')
          return Promise.resolve({
            data: [
              decided
                ? {
                    ...pendingRequest,
                    state: 'approved',
                    decidedAt: '2026-11-16T07:30:00.000Z',
                    decisionNote: 'Receipt and damage checked',
                  }
                : pendingRequest,
            ],
            error: null,
          });
        return Promise.resolve({ data: policyAvailable(true), error: null });
      });
      renderAt('/owner/refunds?view=exceptions');
      const note = await screen.findByLabelText('Decision note');
      expect(note).toHaveAttribute('maxLength', '500');
      expect(
        screen.getByText(/Record why you approved or declined this request/),
      ).toBeInTheDocument();
      expect(
        screen.getByText('Above the Worker refund limit in your policy', { selector: 'dd' }),
      ).toBeInTheDocument();
      fireEvent.change(note, { target: { value: '  Receipt and damage checked  ' } });
      fireEvent.click(screen.getByRole('button', { name: 'Approve eligible exception' }));
      await waitFor(() =>
        expect(mocks.rpc).toHaveBeenCalledWith('owner_decide_refund_approval_v1', {
          p_shop_id: ownerAccess.account.shopId,
          p_request_id: pendingRequest.requestId,
          p_decision: 'approved',
          p_note: 'Receipt and damage checked',
        }),
      );
      expect(
        await screen.findByText('Owner’s note: Receipt and damage checked'),
      ).toBeInTheDocument();
      expect(
        screen.getByRole('heading', { name: 'Approved — awaiting Worker resubmission' }),
      ).toBeInTheDocument();
      expect(screen.queryByLabelText('Decision note')).not.toBeInTheDocument();
    });

    it('explains a rejected decision with the writer code instead of a generic failure', async () => {
      mocks.rpc.mockImplementation((name: string) =>
        Promise.resolve(
          name === 'owner_decide_refund_approval_v1'
            ? { data: { ok: false, code: 'request_already_resolved' }, error: null }
            : name === 'owner_refund_approval_queue_v1'
              ? { data: [pendingRequest], error: null }
              : { data: policyAvailable(true), error: null },
        ),
      );
      renderAt('/owner/refunds?view=exceptions');
      fireEvent.click(await screen.findByRole('button', { name: 'Decline request' }));
      expect(
        await screen.findByText(
          'This request was already decided. Refresh to see its current state.',
        ),
      ).toBeInTheDocument();
    });

    it('disables a Worker delegation only after confirmation, keeping the saved limits', async () => {
      let enabled = true;
      mocks.rpc.mockImplementation((name: string, args: Record<string, unknown>) => {
        if (name === 'owner_set_refund_worker_authority_v1') {
          enabled = args.p_enabled as boolean;
          return Promise.resolve({
            data: { ok: true, code: 'worker_refund_authority_saved' },
            error: null,
          });
        }
        if (name === 'owner_refund_approval_queue_v1')
          return Promise.resolve({ data: [], error: null });
        return Promise.resolve({ data: policyAvailable(enabled), error: null });
      });
      renderAt('/owner/refunds?view=policy');
      fireEvent.change(await screen.findByLabelText('Choose a Worker'), {
        target: { value: workerId },
      });
      expect(screen.getByText('Delegated refund authority active')).toBeInTheDocument();
      expect(screen.getByLabelText('Per-refund limit (R)')).toHaveValue('30.00');
      fireEvent.change(screen.getByLabelText('Per-refund limit (R)'), {
        target: { value: '99.00' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Disable delegated authority…' }));
      const title = screen.getByRole('heading', {
        name: 'Disable this Worker’s delegated refund authority?',
      });
      await waitFor(() => expect(title).toHaveFocus());
      expect(screen.getByText(/Refunds already authorized are not cancelled/)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Keep delegation' }));
      expect(mocks.rpc).not.toHaveBeenCalledWith(
        'owner_set_refund_worker_authority_v1',
        expect.anything(),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Disable delegated authority…' }));
      fireEvent.click(screen.getByRole('button', { name: 'Disable delegation' }));
      await waitFor(() =>
        expect(mocks.rpc).toHaveBeenCalledWith('owner_set_refund_worker_authority_v1', {
          p_shop_id: ownerAccess.account.shopId,
          p_worker_user_id: workerId,
          p_per_refund_cents: '3000',
          p_daily_cents: '9000',
          p_enabled: false,
        }),
      );
      expect(
        await screen.findByText(/Thandi Worker’s delegated refund authority is disabled/),
      ).toBeInTheDocument();
      expect(screen.getByText('No delegated refund authority')).toBeInTheDocument();
      expect(
        screen.queryByRole('button', { name: 'Disable delegated authority…' }),
      ).not.toBeInTheDocument();
    });

    it('enables delegation with the entered limits and confirms from a fresh read', async () => {
      let enabled = false;
      mocks.rpc.mockImplementation((name: string, args: Record<string, unknown>) => {
        if (name === 'owner_set_refund_worker_authority_v1') {
          enabled = args.p_enabled as boolean;
          return Promise.resolve({ data: { ok: true }, error: null });
        }
        if (name === 'owner_refund_approval_queue_v1')
          return Promise.resolve({ data: [], error: null });
        return Promise.resolve({ data: policyAvailable(enabled), error: null });
      });
      renderAt('/owner/refunds?view=policy');
      fireEvent.change(await screen.findByLabelText('Choose a Worker'), {
        target: { value: workerId },
      });
      fireEvent.change(screen.getByLabelText('Per-refund limit (R)'), {
        target: { value: '30.00' },
      });
      fireEvent.change(screen.getByLabelText('Daily limit (R)'), { target: { value: '90.00' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save Worker authority' }));
      await waitFor(() =>
        expect(mocks.rpc).toHaveBeenCalledWith(
          'owner_set_refund_worker_authority_v1',
          expect.objectContaining({
            p_per_refund_cents: '3000',
            p_daily_cents: '9000',
            p_enabled: true,
          }),
        ),
      );
      expect(
        await screen.findByText(/Thandi Worker now has delegated refund authority/),
      ).toBeInTheDocument();
    });

    it('keeps the card-funded cash confirmation before saving policy', async () => {
      mocks.rpc.mockImplementation((name: string) =>
        Promise.resolve(
          name === 'owner_set_refund_policy_v2'
            ? { data: { ok: true, version: 4 }, error: null }
            : name === 'owner_refund_approval_queue_v1'
              ? { data: [], error: null }
              : { data: policyAvailable(true), error: null },
        ),
      );
      renderAt('/owner/refunds?view=policy');
      expect(await screen.findByRole('group', { name: 'Refund reasons' })).toBeInTheDocument();
      for (const legend of [
        'General refund limits',
        'Returned-item conditions',
        'Additional controls',
        'Reasons Workers may handle without Owner review',
        'Reasons that should go to you for review',
        'Reasons that must be declined',
      ])
        expect(screen.getByRole('group', { name: legend })).toBeInTheDocument();
      fireEvent.click(
        screen.getByLabelText(
          'Permit cash reimbursement for card-funded sales when external rules allow',
        ),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Save new policy version' }));
      expect(
        await screen.findByText(/Confirm applicable card-acquirer and consumer rules/),
      ).toBeInTheDocument();
      expect(mocks.rpc).not.toHaveBeenCalledWith('owner_set_refund_policy_v2', expect.anything());
      fireEvent.click(screen.getByLabelText(/I have checked the applicable consumer/));
      fireEvent.click(screen.getByRole('button', { name: 'Save new policy version' }));
      await waitFor(() =>
        expect(mocks.rpc).toHaveBeenCalledWith(
          'owner_set_refund_policy_v2',
          expect.objectContaining({ p_allow_card_funded_cash: true, p_card_rules_confirmed: true }),
        ),
      );
      expect(
        screen.getByText(/Legal consumer remedies are assessed separately/),
      ).toBeInTheDocument();
    });

    describe('Return window setting', () => {
      const saveSpy = (policy: Record<string, unknown>) =>
        mocks.rpc.mockImplementation((name: string) =>
          Promise.resolve(
            name === 'owner_set_refund_policy_v2'
              ? { data: { ok: true, version: 4 }, error: null }
              : name === 'owner_refund_approval_queue_v1'
                ? { data: [], error: null }
                : { data: policy, error: null },
          ),
        );

      it('offers exactly 3, 7 and 10 days inside Additional controls', async () => {
        saveSpy(policyAvailable(true));
        renderAt('/owner/refunds?view=policy');
        const controls = await screen.findByRole('group', { name: 'Additional controls' });
        const select = within(controls).getByLabelText('Return window');
        expect(
          within(select as HTMLElement)
            .getAllByRole('option')
            .map((option) => (option as HTMLOptionElement).value),
        ).toEqual(['3', '7', '10']);
        expect(select).toHaveValue('7');
        // The repeat-refund, returned-item and card settings stay in the same group.
        expect(
          within(controls).getByLabelText('Repeat-refund review threshold'),
        ).toBeInTheDocument();
        expect(within(controls).getByLabelText(/Require a returned item/)).toBeInTheDocument();
        expect(within(controls).getByLabelText(/Permit cash reimbursement/)).toBeInTheDocument();
        // The old free-form number input is gone from General refund limits.
        expect(screen.queryByLabelText(/Voluntary return review window/)).not.toBeInTheDocument();
      });

      it.each(['3', '7', '10'])('saves %s days through the policy writer', async (days) => {
        saveSpy(policyAvailable(true));
        renderAt('/owner/refunds?view=policy');
        const select = await screen.findByLabelText('Return window');
        fireEvent.change(select, { target: { value: days } });
        fireEvent.click(screen.getByRole('button', { name: 'Save new policy version' }));
        await waitFor(() =>
          expect(mocks.rpc).toHaveBeenCalledWith(
            'owner_set_refund_policy_v2',
            expect.objectContaining({ p_return_window_days: Number(days) }),
          ),
        );
      });

      it('does not invent a window for a legacy value: nothing is chosen and saving is blocked', async () => {
        saveSpy({ ...policyAvailable(true), returnWindowDays: 30 });
        renderAt('/owner/refunds?view=policy');
        const select = await screen.findByLabelText('Return window');
        expect(select).toHaveValue('');
        expect(screen.getByText(/current window is 30 days/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Save new policy version' }));
        expect(
          await screen.findByText(/Choose a return window of 3, 7 or 10 days/),
        ).toBeInTheDocument();
        expect(mocks.rpc).not.toHaveBeenCalledWith('owner_set_refund_policy_v2', expect.anything());
        fireEvent.change(select, { target: { value: '10' } });
        fireEvent.click(screen.getByRole('button', { name: 'Save new policy version' }));
        await waitFor(() =>
          expect(mocks.rpc).toHaveBeenCalledWith(
            'owner_set_refund_policy_v2',
            expect.objectContaining({ p_return_window_days: 10 }),
          ),
        );
      });

      it('explains that legal consumer remedies are not blocked by the window', async () => {
        saveSpy(policyAvailable(true));
        renderAt('/owner/refunds?view=policy');
        expect(await screen.findByText(/not blocked by it/)).toBeInTheDocument();
      });
    });

    it('shows the bounded per-sale authorization history', async () => {
      const history = Array.from({ length: 100 }, (_, index) => ({
        authorizationId: `6${String(index).padStart(7, '0')}-0000-4000-8000-000000000001`,
        operationId: `9${String(index).padStart(7, '0')}-0000-4000-8000-000000000001`,
        state: index === 0 ? 'completed' : 'cancelled',
        authorizedAt: new Date(Date.UTC(2026, 10, 1, 8, index)).toISOString(),
        expiresAt: new Date(Date.UTC(2026, 10, 2, 8, index)).toISOString(),
        refundAmountCents: '1000',
      }));
      mocks.preview.mockResolvedValue({ ...eligiblePreview(), authorizationHistory: history });
      renderPage();
      const disclosure = await screen.findByTestId('authorization-history');
      expect(within(disclosure).getByText('(100 authorizations)')).toBeInTheDocument();
      expect(within(disclosure).getAllByText('Cancelled')).toHaveLength(99);
      expect(within(disclosure).getByText('Completed')).toBeInTheDocument();
      expect(
        within(disclosure).getByText(/Showing the 100 authorizations this reader returns/),
      ).toBeInTheDocument();
    });

    it('shows completed settlement without confusing principal, cash payout and credit reduction', async () => {
      const productId = '71000000-0000-4000-8000-000000000001';
      mocks.preview.mockResolvedValue(eligiblePreview());
      mocks.saleDetail.mockResolvedValue({
        saleId,
        lines: [{ lineId: 'l1', productId, productName: 'Maize meal' }],
        amendments: [
          {
            amendmentId: 'a1',
            kind: 'refund',
            eventSessionId: '50000000-0000-4000-8000-000000000001',
            recordedAt: '2026-11-16T08:00:00.000Z',
            actorRole: 'worker',
            stockEffectAck: 'none',
            refundCompleted: true,
            lines: [
              {
                lineId: 'r1',
                role: 'reversed',
                productId,
                unitCode: 'each',
                quantity: '1.000',
                lineTotalCents: '2500',
                returnDisposition: 'returned_damaged',
                inventoryEffectState: 'not_restored',
              },
            ],
            refundSettlement: {
              settlementState: 'RECONCILED',
              authorizationId: authId,
              completionOperationId: null,
              completedAt: '2026-11-16T08:05:00.000Z',
              principalCents: '2500',
              cashPayoutCents: '1500',
              cardPayoutCents: '0',
              creditReductionCents: '1000',
              totalSettlementEvidenceCents: '2500',
              payoutRows: [],
              creditReductionRows: [],
            },
          },
        ],
      });
      renderPage();
      const panel = (
        await screen.findByRole('heading', { name: 'Completed refund settlement' })
      ).closest('section')!;
      await waitFor(() => expect(within(panel).getByText('Refund principal')).toBeInTheDocument());
      const row = (label: string) => within(panel).getByText(label).closest('.luna-fp-row')!;
      expect(row('Refund principal')).toHaveTextContent('R25.00');
      expect(row('Cash paid out from the till')).toHaveTextContent('R15.00');
      expect(row('Customer credit balance reduced')).toHaveTextContent('R10.00');
      expect(row('Customer credit balance reduced')).toHaveTextContent(
        'No cash moves for this part.',
      );
      expect(within(panel).queryByText(/Card payout/)).not.toBeInTheDocument();
      expect(within(panel).getByText('Completed · records agree')).toBeInTheDocument();
      expect(
        within(panel).getByText('Returned and damaged · Not returned to stock'),
      ).toBeInTheDocument();
      expect(mocks.saleDetail).toHaveBeenCalledWith(
        expect.anything(),
        ownerAccess.account.shopId,
        saleId,
      );
    });

    it.each([
      [
        'MISMATCH',
        {
          principalCents: '2500',
          cashPayoutCents: '1000',
          cardPayoutCents: '0',
          creditReductionCents: '1000',
          totalSettlementEvidenceCents: '2000',
          completedAt: '2026-11-16T08:05:00.000Z',
        },
        'Completed · records conflict',
        true,
      ],
      ['NOT_COMPLETED', {}, 'Not completed', false],
      ['UNKNOWN', {}, 'Settlement unavailable', false],
    ])('shows a %s settlement honestly', async (settlementState, amounts, badge, showsAmounts) => {
      mocks.preview.mockResolvedValue(eligiblePreview());
      mocks.saleDetail.mockResolvedValue({
        saleId,
        lines: [],
        amendments: [
          {
            amendmentId: 'a1',
            kind: 'refund',
            eventSessionId: '50000000-0000-4000-8000-000000000001',
            recordedAt: '2026-11-16T08:00:00.000Z',
            actorRole: 'owner',
            stockEffectAck: 'none',
            refundCompleted: settlementState !== 'NOT_COMPLETED',
            lines: [],
            refundSettlement: {
              settlementState,
              authorizationId: null,
              completionOperationId: null,
              completedAt: null,
              principalCents: null,
              cashPayoutCents: null,
              cardPayoutCents: null,
              creditReductionCents: null,
              totalSettlementEvidenceCents: null,
              payoutRows: [],
              creditReductionRows: [],
              ...amounts,
            },
          },
        ],
      });
      renderPage();
      const panel = (
        await screen.findByRole('heading', { name: 'Completed refund settlement' })
      ).closest('section')!;
      await waitFor(() => expect(within(panel).getByText(badge)).toBeInTheDocument());
      expect(within(panel).queryAllByText('Refund principal').length > 0).toBe(showsAmounts);
      if (settlementState === 'MISMATCH')
        expect(within(panel).getByRole('alert')).toHaveTextContent(
          /don’t add up to the refund principal/,
        );
      else expect(within(panel).queryByText(/R\d/)).not.toBeInTheDocument();
    });

    it('shows a reported non-execution as a recorded report, not a fresh authorization', async () => {
      mocks.tasks.mockResolvedValue({
        tasks: [
          {
            authorizationId: authId,
            saleId,
            state: 'authorized',
            authorizedAt: '2026-11-16T07:00:00.000Z',
            expiresAt: '2099-11-17T07:00:00.000Z',
            authorizedRole: 'owner',
            amountCents: '2500',
            method: 'cash',
            amountToExecuteCents: '2500',
            action: 'report',
            attemptId: '80000000-0000-4000-8000-000000000001',
            attemptOutcome: 'not_executed',
            executionSessionId: '50000000-0000-4000-8000-000000000001',
            cardLegExecuted: false,
          },
        ],
      });
      renderAt('/owner/refunds?view=exceptions');
      expect(await screen.findByText('Attempt reported not executed')).toBeInTheDocument();
      const progress = screen.getByRole('list', { name: 'Progress of this refund' });
      expect(progress.querySelector('[aria-current="step"]')).toHaveTextContent('Payout reported');
    });

    it('reports a failed settlement read as unavailable, never as no refunds', async () => {
      mocks.preview.mockResolvedValue(eligiblePreview());
      mocks.saleDetail.mockRejectedValue(new Error('denied'));
      renderPage();
      expect(
        await screen.findByText(/Completed refund settlement couldn’t be loaded/),
      ).toBeInTheDocument();
      expect(
        screen.queryByText('No refund has been recorded against this sale yet.'),
      ).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Refundable items' })).toBeInTheDocument();
    });

    it('checks the sale reference before reading and names an invalid one', async () => {
      renderSearchPage();
      fireEvent.click(screen.getByRole('button', { name: 'Find sale' }));
      expect(await screen.findByText('Enter the original sale reference.')).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('Original sale reference'), {
        target: { value: 'receipt-42' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Find sale' }));
      expect(await screen.findByText(/That isn’t a valid sale reference/)).toBeInTheDocument();
      expect(screen.getByLabelText('Original sale reference')).toHaveAttribute(
        'aria-invalid',
        'true',
      );
      expect(mocks.preview).not.toHaveBeenCalled();
    });

    it('merges older refund activity without repeating events', async () => {
      mocks.activityFeed
        .mockResolvedValueOnce(feed([refundEvent('e1')], true))
        .mockResolvedValueOnce(
          feed([refundEvent('e1'), refundEvent('e2', 'sale.refund.authorized')]),
        );
      renderAt('/owner/refunds?view=activity');
      const list = await screen.findByRole('list', {
        name: 'Refund events recorded for this shop',
      });
      expect(within(list).getAllByRole('listitem')).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'Load older activity' }));
      await waitFor(() =>
        expect(
          within(
            screen.getByRole('list', { name: 'Refund events recorded for this shop' }),
          ).getAllByRole('listitem'),
        ).toHaveLength(2),
      );
      expect(mocks.activityFeed).toHaveBeenLastCalledWith(
        expect.anything(),
        ownerAccess.account.shopId,
        50,
        expect.objectContaining({ eventId: 'x' }),
        null,
      );
      expect(screen.getByText(/This is the start of the recorded activity/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Load older activity' })).not.toBeInTheDocument();
      expect(screen.getAllByText('Details').length).toBe(2);
    });

    it('shows an uncertain payout task with its stage and no new payout control', async () => {
      mocks.tasks.mockResolvedValue({
        tasks: [
          {
            authorizationId: authId,
            saleId,
            state: 'executing',
            authorizedAt: '2026-11-16T07:00:00.000Z',
            expiresAt: '2026-11-17T07:00:00.000Z',
            authorizedRole: 'owner',
            amountCents: '2500',
            method: 'cash',
            amountToExecuteCents: '2500',
            action: 'report',
            attemptId: '80000000-0000-4000-8000-000000000001',
            attemptOutcome: 'unresolved',
            executionSessionId: '50000000-0000-4000-8000-000000000001',
            cardLegExecuted: false,
          },
        ],
      });
      renderAt('/owner/refunds?view=exceptions');
      expect(await screen.findByText('Outcome uncertain or unresolved')).toBeInTheDocument();
      const progress = screen.getByRole('list', { name: 'Progress of this refund' });
      expect(progress.querySelector('[aria-current="step"]')).toHaveTextContent('Payout started');
      expect(
        screen.getByText(/The Worker reports what actually happened for the same attempt/),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /start/i })).not.toBeInTheDocument();
    });
  });
});
