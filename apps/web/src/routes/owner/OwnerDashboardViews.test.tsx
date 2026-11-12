import { Suspense } from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const mocks = vi.hoisted(() => ({
  readModules: [] as string[],
  valuationData: undefined as unknown,
  homeData: undefined as unknown,
  salesReport: undefined as unknown,
  profitabilityReport: undefined as unknown,
  creditSummary: undefined as unknown,
  creditCustomerPage: undefined as unknown,
  lastVerifiedCash: undefined as unknown,
  sessionHistory: undefined as unknown,
  expenseRegister: undefined as unknown,
  cashReport: undefined as unknown,
  rpc: vi.fn(),
}));
vi.mock('../../auth/useAccess', () => ({
  useAccess: () => ({
    account: {
      shopId: '10000000-0000-4000-8000-000000000001',
      userId: '20000000-0000-4000-8000-000000000001',
      membershipId: '30000000-0000-4000-8000-000000000001',
      deviceId: '40000000-0000-4000-8000-000000000001',
      authGeneration: 3,
      role: 'owner',
      shopName: 'Shop',
    },
    capabilities: { canSync: true, canAccessOwnerOnlineRoutes: true },
  }),
}));
vi.mock('./use-owner-read', () => ({
  useOwnerRead: (module: string, params?: unknown) => {
    mocks.readModules.push(module);
    return {
      data:
        module === 'stock' && params === 'valuation'
          ? mocks.valuationData
          : module === 'home'
            ? mocks.homeData
            : module === 'reports-sales-v1'
              ? mocks.salesReport
              : module === 'reports-profitability-v1'
                ? mocks.profitabilityReport
                : module === 'credit'
                  ? mocks.creditSummary
                  : module === 'credit-customers-page-v1'
                    ? mocks.creditCustomerPage
                    : module === 'last-verified-cash-v1'
                      ? mocks.lastVerifiedCash
                      : module === 'session-history-v1'
                        ? mocks.sessionHistory
                        : module === 'expense-register-v3'
                          ? mocks.expenseRegister
                          : module === 'reports-cash-v5'
                            ? mocks.cashReport
                            : undefined,
      dataUpdatedAt: 0,
      isError: false,
      isLoading: false,
      refresh: vi.fn(),
    };
  },
}));
vi.mock('../../data/remote/client', () => ({
  getSupabaseClient: () => ({ kind: 'ready', client: { rpc: mocks.rpc } }),
}));
vi.mock('./OwnerHomePage', () => ({ default: () => <p>Closing support</p> }));
vi.mock('./OwnerStockPage', () => ({
  default: ({ section }: { readonly section: string }) => (
    <p data-testid="selected-stock-section">Stock controls {section}</p>
  ),
}));
vi.mock('./OwnerShopAnalyticsPage', () => ({ default: () => <p>Analytics dashboard content</p> }));
vi.mock('./OwnerFinancialPerformancePage', () => ({
  default: () => <p>Financial performance dashboard content</p>,
}));
vi.mock('./OwnerOperationsPage', () => ({
  default: () => (
    <section aria-label="Owner Operations dashboard">Operations dashboard content</section>
  ),
}));

import OwnerHome, {
  OwnerCashPage,
  OwnerCreditPage,
  OwnerReportsPage,
  OwnerStockRoutePage,
} from './OwnerPages';

function renderAt(path: string, queryClient = new QueryClient()) {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <Suspense fallback={<p>Loading Owner view</p>}>
          <Routes>
            <Route path="/owner" element={<OwnerHome />} />
            <Route path="/owner/reports" element={<OwnerReportsPage />} />
            <Route path="/owner/cash" element={<OwnerCashPage />} />
            <Route path="/owner/credit" element={<OwnerCreditPage />} />
          </Routes>
        </Suspense>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  mocks.readModules = [];
  mocks.valuationData = undefined;
  mocks.homeData = undefined;
  mocks.salesReport = undefined;
  mocks.profitabilityReport = undefined;
  mocks.creditSummary = undefined;
  mocks.creditCustomerPage = undefined;
  mocks.lastVerifiedCash = undefined;
  mocks.sessionHistory = undefined;
  mocks.expenseRegister = undefined;
  mocks.cashReport = undefined;
  mocks.rpc.mockReset();
});

function acceptedOffSessionExpense(replayed = false) {
  return {
    kind: 'result',
    operationId: '70000000-0000-4000-8000-000000000001',
    state: 'accepted',
    code: 'expense_recorded',
    metadata: { entity_refs: [{ type: 'expense', id: '71000000-0000-4000-8000-000000000001' }] },
    payloadHash: 'a'.repeat(64),
    receivedAt: '2026-11-02T08:00:00.000Z',
    processedAt: '2026-11-02T08:00:00.000Z',
    replayed,
    businessDate: '2026-11-02',
    recordedAt: '2026-11-02T08:00:00.000Z',
    sessionId: null,
    provenance: 'OFF_SESSION_OWNER',
  };
}

describe('LUNA dashboard views', () => {
  it('shows paged credit customers beyond the old 50-row summary cap', () => {
    mocks.creditSummary = {
      status: 'AVAILABLE',
      quality: 'GOOD',
      asOf: '2026-11-01T10:00:00Z',
      outstandingCents: '5100',
      customerCount: 51,
      overdueCents: '0',
      overdueCustomers: 0,
      bannedCustomers: 0,
      repaymentsCurrentSessionCents: null,
      customersWithHeadroom: 0,
      customers: [],
      recentCreditSales: [],
    };
    mocks.creditCustomerPage = {
      contractVersion: 1,
      status: 'AVAILABLE',
      asOf: '2026-11-01T10:00:00Z',
      hasMore: false,
      nextCursor: null,
      items: Array.from({ length: 51 }, (_, index) => ({
        customerRef: `customer-${index + 1}`,
        name: `Customer ${index + 1}`,
        surname: 'Test',
        outstandingCents: '100',
        overdueCents: '0',
        oldestOpenDueOn: null,
        banActive: false,
        banUntilExclusive: null,
        availableHeadroomCents: '0',
        eligibilityReason: 'limit_reached',
      })),
    };
    renderAt('/owner/credit');
    expect(screen.getByText(/Customer 51 Test/u)).toBeInTheDocument();
    expect(screen.queryByText(/limited to the 50/u)).not.toBeInTheDocument();
  });

  it('shows missing session cash as unavailable and a real zero count as zero', () => {
    mocks.lastVerifiedCash = {
      contractVersion: 1,
      status: 'AVAILABLE',
      asOf: '2026-11-01T10:00:00Z',
      availability: 'NO_VERIFIED_CASH',
      sessionId: null,
      businessDate: null,
      sessionClosedAt: null,
      countedAt: null,
      countId: null,
      countedCashCents: null,
      expectedCashCents: null,
      varianceCents: null,
      basisSource: null,
    };
    mocks.sessionHistory = {
      contractVersion: 1,
      status: 'AVAILABLE',
      asOf: '2026-11-01T10:00:00Z',
      hasMore: false,
      nextCursor: null,
      items: [
        {
          sessionId: '00000000-0000-4000-8000-000000000001',
          businessDate: '2026-10-30',
          state: 'CLOSED',
          openedAt: '2026-10-30T08:00:00Z',
          closedAt: '2026-10-30T17:00:00Z',
          closeMode: 'exception',
          cashCloseStatus: 'missing_excepted',
          stockCloseStatus: 'satisfied',
          basisSource: 'none',
          expectedCashCents: null,
          countedCashCents: null,
          varianceCents: null,
          countedAt: null,
          reviewState: 'NOT_COUNTED',
          missingCount: true,
        },
        {
          sessionId: '00000000-0000-4000-8000-000000000002',
          businessDate: '2026-10-29',
          state: 'CLOSED',
          openedAt: '2026-10-29T08:00:00Z',
          closedAt: '2026-10-29T17:00:00Z',
          closeMode: 'normal',
          cashCloseStatus: 'satisfied',
          stockCloseStatus: 'satisfied',
          basisSource: 'opening_float',
          expectedCashCents: '0',
          countedCashCents: '0',
          varianceCents: '0',
          countedAt: '2026-10-29T17:00:00Z',
          reviewState: 'NOT_APPLICABLE',
          missingCount: false,
        },
      ],
    };
    renderAt('/owner/cash');
    expect(screen.getByText(/count missing/u)).toBeInTheDocument();
    expect(screen.getByText('Not counted')).toBeInTheDocument();
    expect(screen.getAllByLabelText('R0.00, South African rand')).toHaveLength(2);
    expect(screen.getByText(/exception closes are excluded/u)).toBeInTheDocument();
  });

  it('shows the Owner non-till expense workflow when no session is open', () => {
    renderAt('/owner/cash');
    expect(
      screen.getByRole('heading', { name: 'Record expense without a trading session' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Payment source: non-till')).toBeInTheDocument();
    expect(screen.getByText(/accounting date is assigned by the server/u)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record off-session expense' })).toBeDisabled();
  });

  it('records from the no-session Owner screen and refreshes the V3 register and V5 cash report', async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    mocks.rpc.mockResolvedValue({ data: acceptedOffSessionExpense(), error: null });
    renderAt('/owner/cash', queryClient);

    expect(
      screen.getByRole('heading', { name: 'Record expense without a trading session' }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Record operating expense' }),
    ).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Amount'), '12.50');
    await user.type(screen.getByLabelText('Description'), 'Electricity bill');
    await user.click(screen.getByRole('button', { name: 'Record off-session expense' }));

    expect(await screen.findByText('Expense recorded.')).toBeInTheDocument();
    expect(screen.getByText(/Off-session · accounting date 2026-11-02/u)).toBeInTheDocument();
    expect(screen.getAllByText(/recorded/u).length).toBeGreaterThan(0);
    expect(screen.queryByLabelText(/accounting date/u)).not.toBeInTheDocument();
    const envelope = mocks.rpc.mock.calls[0]?.[1]?.p_envelope;
    expect(mocks.rpc).toHaveBeenCalledWith('owner_record_off_session_expense_v1', {
      p_envelope: expect.objectContaining({ shopSessionId: null, dependencyIds: [] }),
    });
    expect(envelope.payload.paymentSource).toBe('non_till');
    expect(envelope.payload.amountCents).toBe('1250');
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: expect.arrayContaining(['expense-register-v3']),
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: expect.arrayContaining(['reports-cash-v5']),
    });
  });

  it('renders the correction preview, requires a reason, preserves the operation for exact replay, and refreshes both readers', async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    mocks.expenseRegister = {
      contractVersion: 3,
      asOf: '2026-11-02T08:00:00.000Z',
      status: 'AVAILABLE',
      filters: { fromDate: null, toDateExclusive: null, category: null, paymentSource: null },
      definition:
        'Original immutable expenses with separately disclosed Owner bookkeeping corrections.',
      items: [
        {
          expenseId: '71000000-0000-4000-8000-000000000021',
          sessionId: null,
          provenance: 'OFF_SESSION_OWNER',
          businessDate: '2026-11-01',
          recordedAt: '2026-11-01T10:00:00.000Z',
          category: 'utilities',
          categoryLabel: 'Utilities',
          isOperatingExpense: true,
          paymentSource: 'non_till',
          amountCents: '1000',
          description: 'Electricity bill',
          actorRole: 'owner',
          ownerOperatingExpense: true,
          effectiveAmountCents: '1000',
          effectiveCategory: 'utilities',
          correction: null,
        },
      ],
      hasMore: false,
      nextCursor: null,
    };
    mocks.rpc
      .mockResolvedValueOnce({ data: null, error: { code: '57014', message: 'temporary failure' } })
      .mockResolvedValueOnce({
        data: {
          kind: 'result',
          operationId: '72000000-0000-4000-8000-000000000021',
          state: 'accepted',
          code: 'expense_corrected',
          metadata: {
            entity_refs: [
              { type: 'expense_correction', id: '73000000-0000-4000-8000-000000000021' },
            ],
          },
          payloadHash: 'b'.repeat(64),
          receivedAt: '2026-11-02T08:00:00.000Z',
          processedAt: '2026-11-02T08:00:00.000Z',
          replayed: true,
        },
        error: null,
      });
    renderAt('/owner/reports', queryClient);
    await user.click(screen.getByRole('button', { name: 'Correct expense' }));
    expect(screen.getAllByLabelText('R10.00, South African rand')).toHaveLength(3);
    await user.selectOptions(screen.getByLabelText('Correction type'), 'amount_correction');
    await user.type(screen.getByLabelText(/Correct amount/u), '4.00');
    expect(screen.getByLabelText('R4.00, South African rand').closest('p')).toHaveTextContent(
      'Proposed effective result:',
    );
    const confirm = screen.getByRole('button', { name: 'Confirm bookkeeping correction' });
    expect(confirm).toBeDisabled();
    await user.type(screen.getByLabelText('Reason'), 'Invoice was overstated');
    expect(confirm).toBeEnabled();
    expect(screen.getByText(/Money received: no/u)).toBeInTheDocument();
    expect(screen.queryByText(/Money received: yes/u)).not.toBeInTheDocument();
    await user.click(confirm);
    expect(await screen.findByText('temporary failure')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry same correction' }));

    expect(await screen.findByText(/Correction accepted/u)).toBeInTheDocument();
    expect(screen.getByText(/Exact replay returned the original result/u)).toBeInTheDocument();
    const calls = mocks.rpc.mock.calls.filter(([name]) => name === 'owner_correct_expense_v1');
    expect(calls).toHaveLength(2);
    const firstEnvelope = calls[0]?.[1]?.p_envelope;
    const replayEnvelope = calls[1]?.[1]?.p_envelope;
    if (!firstEnvelope || !replayEnvelope)
      throw new Error('Correction RPC did not receive both envelopes.');
    expect(firstEnvelope).toEqual(replayEnvelope);
    expect(firstEnvelope.payload.correctedAmountCents).toBe('400');
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: expect.arrayContaining(['expense-register-v3']),
    });
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: expect.arrayContaining(['reports-cash-v5']),
    });
  });

  it('renders correction conflict and authorization denial outcomes', async () => {
    const user = userEvent.setup();
    mocks.expenseRegister = {
      contractVersion: 3,
      asOf: '2026-11-02T08:00:00.000Z',
      status: 'AVAILABLE',
      filters: { fromDate: null, toDateExclusive: null, category: null, paymentSource: null },
      definition:
        'Original immutable expenses with separately disclosed Owner bookkeeping corrections.',
      items: [
        {
          expenseId: '71000000-0000-4000-8000-000000000022',
          sessionId: null,
          provenance: 'OFF_SESSION_OWNER',
          businessDate: '2026-11-01',
          recordedAt: '2026-11-01T10:00:00.000Z',
          category: 'utilities',
          categoryLabel: 'Utilities',
          isOperatingExpense: true,
          paymentSource: 'non_till',
          amountCents: '1000',
          description: 'Water',
          actorRole: 'owner',
          ownerOperatingExpense: true,
          effectiveAmountCents: '1000',
          effectiveCategory: 'utilities',
          correction: null,
        },
      ],
      hasMore: false,
      nextCursor: null,
    };
    mocks.rpc
      .mockResolvedValueOnce({
        data: {
          kind: 'conflict',
          operationId: '72000000-0000-4000-8000-000000000022',
          code: 'operation_id_conflict',
        },
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'not_authorized' } });
    renderAt('/owner/reports');
    await user.click(screen.getByRole('button', { name: 'Correct expense' }));
    await user.type(screen.getByLabelText('Reason'), 'Conflicting correction');
    await user.click(screen.getByRole('button', { name: 'Confirm bookkeeping correction' }));
    expect(
      await screen.findByText(/Conflict: this operation ID was already used/u),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Close correction' }));
    await user.click(screen.getByRole('button', { name: 'Correct expense' }));
    await user.type(screen.getByLabelText('Reason'), 'Denied correction');
    await user.click(screen.getByRole('button', { name: 'Confirm bookkeeping correction' }));
    expect(
      await screen.findByText(/Correction denied\. Active Owner access is required/u),
    ).toBeInTheDocument();
  });

  it('labels original gross expense, signed adjustment, and net effect without claiming money was received', () => {
    mocks.cashReport = {
      definitionVersion: 5,
      report: 'cash',
      period: {
        kind: 'DAY',
        from: '2026-11-02',
        toExclusive: '2026-11-03',
        status: 'NO_SESSIONS_IN_PERIOD',
        sessionCount: 0,
        sessions: [],
      },
      asOf: '2026-11-02T10:00:00.000Z',
      assumptions: ['Session opening dates define periods.'],
      status: 'NO_SESSIONS_IN_PERIOD',
      quality: 'UNKNOWN',
      metrics: null,
      reconciliation: null,
      qualityDisclosure: {
        missingCountSessions: 0,
        exceptionCloses: 0,
        unreviewedVariances: 0,
        pendingCashAffectingOperations: 0,
        needsAttentionOperations: 0,
        possibleUnsyncedActivity: false,
      },
      financialActivity: {
        status: 'AVAILABLE',
        offSessionOperatingExpenseCents: '0',
        offSessionExpenseCount: 0,
        totalOperatingExpenseCents: '-600',
        expenseCorrectionActivity: {
          correctionCount: 1,
          originalGrossExpenseCents: '0',
          periodAdjustmentCents: '-600',
          adjustedOperatingExpenseCents: '-600',
          categoryDeltas: [{ category: 'utilities', deltaCents: '-600' }],
        },
      },
      custody: {
        cashRemovedFromTillCents: '0',
        bankDeliveryReportedCents: '0',
        ownerReviewedCents: '0',
        settlementConfirmedCents: '0',
      },
    };
    renderAt('/owner/reports');

    expect(screen.getAllByText(/Original operating expenses:/u)).toHaveLength(2);
    expect(screen.getByText(/Signed bookkeeping adjustments:/u).closest('p')).toHaveTextContent(
      '-R6.00',
    );
    expect(screen.getByText(/Net adjusted expense effect:/u).closest('p')).toHaveTextContent(
      '-R6.00',
    );
    expect(screen.queryByText(/Total recorded operating expenses/u)).not.toBeInTheDocument();
    expect(
      screen.getByText(/These adjustments do not represent money received/u),
    ).toBeInTheDocument();
  });

  it('reuses the same operation envelope after a transient error and displays exact replay', async () => {
    const user = userEvent.setup();
    mocks.rpc
      .mockResolvedValueOnce({ data: null, error: { code: '57014', message: 'temporary failure' } })
      .mockResolvedValueOnce({ data: acceptedOffSessionExpense(true), error: null });
    renderAt('/owner/cash');

    await user.type(screen.getByLabelText('Amount'), '5.00');
    await user.type(screen.getByLabelText('Description'), 'Water');
    const submit = screen.getByRole('button', { name: 'Record off-session expense' });
    await user.click(submit);
    expect(await screen.findByText('temporary failure')).toBeInTheDocument();
    expect(screen.getByLabelText('Amount')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Description')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Operating category')).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Record off-session expense' }));

    expect(
      await screen.findByText(/Exact replay returned the original result/u),
    ).toBeInTheDocument();
    const acceptedStatus = screen.getByRole('status');
    expect(acceptedStatus).toHaveTextContent(/Utilities/u);
    expect(acceptedStatus).toHaveTextContent(/R5\.00/u);
    expect(acceptedStatus).toHaveTextContent(/Water/u);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc.mock.calls[1]?.[1]?.p_envelope).toEqual(
      mocks.rpc.mock.calls[0]?.[1]?.p_envelope,
    );
  });

  it('shows a changed-payload operation conflict without refreshing reports', async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    mocks.rpc.mockResolvedValue({
      data: {
        kind: 'conflict',
        operationId: '70000000-0000-4000-8000-000000000001',
        code: 'operation_id_conflict',
      },
      error: null,
    });
    renderAt('/owner/cash', queryClient);

    await user.type(screen.getByLabelText('Amount'), '3.20');
    await user.type(screen.getByLabelText('Description'), 'Replacement filter');
    await user.click(screen.getByRole('button', { name: 'Record off-session expense' }));

    expect(
      await screen.findByText('Operation ID conflict. This expense was not changed.'),
    ).toBeInTheDocument();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('displays the Owner authorization denial and leaves readers unchanged', async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: '42501', message: 'not_authorized' },
    });
    renderAt('/owner/cash', queryClient);

    await user.type(screen.getByLabelText('Amount'), '3.20');
    await user.type(screen.getByLabelText('Description'), 'Denied utility');
    await user.click(screen.getByRole('button', { name: 'Record off-session expense' }));

    expect(await screen.findByText('authorization_denied')).toHaveAttribute('role', 'alert');
    expect(invalidate).not.toHaveBeenCalled();
  });

  it.each([
    ['analytics', 'Analytics dashboard content'],
    ['performance', 'Financial performance dashboard content'],
  ])('%s renders its accepted dashboard within Home', async (view, screenLabel) => {
    renderAt(`/owner?view=${view}`);
    expect(await screen.findByText(screenLabel)).toBeInTheDocument();
    expect(mocks.readModules).toEqual([]);
    expect(screen.queryByText('This view is being developed.')).not.toBeInTheDocument();
  });

  it('renders the integrated Operations view within Home', async () => {
    renderAt('/owner?view=operations');
    expect(await screen.findByText('Operations dashboard content')).toBeInTheDocument();
    expect(mocks.readModules).toEqual([]);
    expect(screen.queryByText('This view is being developed.')).not.toBeInTheDocument();
  });

  it('renders the approved Overview dashboard for /owner and unknown views', () => {
    mocks.homeData = {
      asOf: '2026-10-31T12:00:00Z',
      quality: 'COMPLETE',
      cash: { status: 'NO_CURRENT_BUSINESS_SESSION', countState: null },
      stock: { status: 'UNAVAILABLE', counts: null, countState: null },
      credit: { status: 'UNAVAILABLE' },
      sales: { status: 'AVAILABLE', grossSalesCents: '1500', transactionCount: 1, quality: 'GOOD' },
      refundLifecycle: {
        unresolvedAttempts: 0,
        executedNotCompleted: 0,
        revokedAuthorizerUntouched: 0,
        nearExpiry: 0,
      },
    };
    mocks.salesReport = { status: 'AVAILABLE', metrics: { netCompletedSalesCents: '1200' } };
    mocks.profitabilityReport = {
      status: 'AVAILABLE',
      quality: 'PASS',
      period: { status: 'CLOSED' },
      revenue: { physicalNetSalesCents: '1000', digitalNetSalesCents: '200' },
      cost: {
        availability: 'PARTIAL_COST_COVERAGE',
        physicalCogsCents: null,
        coveredEventCount: 1,
        requiredEventCount: 2,
        missingEventCount: 1,
      },
      grossProfit: {
        availability: 'PARTIAL_COST_COVERAGE',
        physicalProductGrossProfitCents: null,
        physicalGrossMarginPercent: null,
      },
    };
    for (const path of ['/owner', '/owner?view=unknown']) {
      const view = renderAt(path);
      expect(screen.getByRole('heading', { level: 1, name: 'Shop Overview' })).toHaveClass(
        'luna-page-title',
      );
      expect(screen.queryByText('This view is being developed.')).not.toBeInTheDocument();
      expect(
        screen.getByText(
          (_, element) =>
            element?.tagName === 'P' && element.textContent?.includes('Gross sales:') === true,
        ),
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          (_, element) =>
            element?.tagName === 'P' && element.textContent?.includes('Net sales:') === true,
        ),
      ).toBeInTheDocument();
      expect(screen.getByLabelText('R15.00, South African rand')).toBeInTheDocument();
      expect(screen.getByLabelText('R12.00, South African rand')).toBeInTheDocument();
      expect(screen.getAllByText(/Cost coverage: PARTIAL_COST_COVERAGE/u)).toHaveLength(2);
      expect(screen.getAllByText(/1\/2 required events covered/u)).toHaveLength(2);
      expect(screen.getAllByText(/Physical gross margin: Unavailable/u)).toHaveLength(2);
      expect(
        screen.getByText('Physical product gross profit · Excludes digital services'),
      ).toBeInTheDocument();
      expect(screen.getByText(/Current period/u)).toBeInTheDocument();
      expect(screen.getByText(/Comparison period/u)).toBeInTheDocument();
      view.unmount();
    }
    expect(mocks.readModules).toContain('home');
    expect(mocks.readModules).toContain('reports-profitability-v1');
    expect(mocks.readModules).toContain('reports-sales-v1');
  });
  it('distinguishes an undefined margin from a margin withheld for cost coverage', () => {
    mocks.profitabilityReport = {
      status: 'AVAILABLE',
      period: { status: 'CLOSED' },
      revenue: { physicalNetSalesCents: '0', digitalNetSalesCents: '0' },
      cost: { availability: 'AVAILABLE', physicalCogsCents: '0' },
      grossProfit: {
        availability: 'MARGIN_UNDEFINED_ZERO_SALES',
        physicalProductGrossProfitCents: '0',
        physicalGrossMarginPercent: null,
      },
    };
    renderAt('/owner');
    expect(
      screen.getAllByText(/Physical gross margin: Undefined: physical net sales are zero/u),
    ).toHaveLength(2);
  });
  it('adds Profitability to Shop Reports using the existing date and period controls', () => {
    renderAt('/owner/reports?period=WEEK&date=2026-10-31');
    expect(screen.getByRole('heading', { level: 1, name: 'Shop Reports' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Profitability' })).toBeInTheDocument();
    expect(screen.getByLabelText('Period')).toHaveValue('WEEK');
    expect(screen.getByLabelText('Date in period')).toHaveValue('2026-10-31');
    expect(screen.getByRole('link', { name: 'Profitability' })).toHaveAttribute(
      'href',
      '#profitability-report',
    );
  });
  it('shows Owner Stock valuation with exact money, partial coverage and exclusions', () => {
    mocks.valuationData = {
      asOf: '2026-10-30T12:00:00+02:00',
      definitionVersion: 1,
      report: 'inventory_valuation',
      costingActivated: true,
      calculationContractVersion: 'luna.wac.bounded.v1',
      costValuationState: 'PARTIAL',
      knownCostValueCents: '9007199254740993',
      costCoverage: {
        completeProducts: 0,
        partialProducts: 1,
        unknownProducts: 0,
        stockedProductsWithPartialOrUnknownCost: 1,
      },
      costProducts: [
        {
          productId: '10000000-0000-4000-8000-000000000001',
          name: 'Tea',
          unitCode: 'litre',
          unitMaxDecimals: 3,
          stockQuantity: '2.5',
          costCoverage: 'PARTIAL',
          costedQuantity: '1.5',
          knownCostShareNumeratorMilli: '1500',
          knownCostShareDenominatorMilli: '2500',
          unknownQuantity: '1',
          knownCostSubminor: '1250000',
          knownCostCents: '1',
          averageKnownCostCents: '1',
          averageKnownCostSubminorNumerator: '1250000000',
          averageKnownCostSubminorDenominator: '1500',
          sellingPriceCents: '200',
          retailValueMilliCents: '500000',
          retailValueCents: '500',
          retailExclusionReason: null,
          integrityState: 'PASS',
        },
      ],
      retailValuationState: 'PARTIAL',
      retailValueCents: '500',
      retailExclusions: {
        totalExcludedProducts: 2,
        negativeStockProducts: 0,
        inactiveProducts: 1,
        notForSaleProducts: 1,
        unsupportedPricingProducts: 0,
        missingPriceProducts: 0,
      },
      retailProducts: [],
      integrity: {
        cost: 'PASS',
        retail: 'PASS',
        unpostedMovements: 0,
        supportedCostContract: true,
      },
      rounding: {
        method: 'HALF_EVEN',
        costExactMinusRoundedSubminor: '0',
        retailExactMinusRoundedMilliCents: '0',
      },
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/owner/stock?view=costing']}>
          <Routes>
            <Route path="/owner/stock" element={<OwnerStockRoutePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Stock Valuation' })).toBeInTheDocument();
    expect(
      screen.getByText(/Known cost value covers only the costed portion/u),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Unknown acquisition cost remains unknown until that stock is depleted/u),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/New known-cost receipts do not retroactively resolve it/u),
    ).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Known cost value' })).toBeInTheDocument();
    expect(screen.getByText('R90,071,992,547,409.93')).toBeInTheDocument();
    expect(screen.getByText('2.5 litre')).toBeInTheDocument();
    expect(screen.getByText(/Excluded products/u)).toHaveTextContent(
      'Excluded products (2): 0 negative stock, 1 inactive, 1 not for sale, 0 without fixed pricing, and 0 without a current price.',
    );
    expect(screen.getByRole('table')).toBeInTheDocument();
  });

  it('keeps Stock sections in one route shell and follows the URL selection', async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/owner/stock?view=overview']}>
          <Routes>
            <Route path="/owner/stock" element={<OwnerStockRoutePage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const nav = screen.getByRole('navigation', { name: 'Stock sections' });
    const products = within(nav).getByRole('link', { name: 'Products' });
    expect(within(nav).getAllByRole('link')).toHaveLength(5);
    expect(within(nav).getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await user.click(products);
    expect(products).toHaveAttribute('aria-current', 'page');
    expect(products).toHaveAttribute('href', '/owner/stock?view=products');
    expect(screen.getByRole('heading', { level: 1, name: 'Shop Stock' })).toBeInTheDocument();
    expect(screen.getByTestId('selected-stock-section')).toHaveTextContent('products');

    const procurement = within(nav).getByRole('link', { name: 'Procurement' });
    await user.click(procurement);
    expect(procurement).toHaveAttribute('aria-current', 'page');
    expect(screen.getAllByTestId('selected-stock-section')).toHaveLength(1);
    expect(screen.getByTestId('selected-stock-section')).toHaveTextContent('procurement');
    expect(screen.queryByRole('heading', { name: 'Products & Inventory' })).toBeNull();
  });
});
