import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { bootSignedIn, navigateInApp, stubRpc } from './support/inventory-browser';

const shopId = '10000000-0000-4000-8000-000000000001';
const sessionId = '30000000-0000-4000-8000-000000000001';
const saleId = '20000000-0000-4000-8000-000000000001';
const asOf = '2026-10-23T12:00:00.000Z';
const day = '2026-10-23';

const report = {
  definitionVersion: 1,
  report: 'sales',
  period: {
    kind: 'DAY',
    from: day,
    toExclusive: '2026-10-24',
    status: 'IN_PROGRESS',
    sessionCount: 1,
    sessions: [{ sessionId, businessDate: day, state: 'ACTIVE', openedAt: asOf, closedAt: null }],
  },
  asOf,
  status: 'AVAILABLE',
  quality: 'INCOMPLETE',
  assumptions: ['SESSION_OPENING_BUSINESS_DATE', 'ADJUSTMENTS_BY_EVENT_SESSION'],
  metrics: {
    originalGrossCents: '1250',
    signedCorrectionEffectsCents: '0',
    completedRefundPrincipalCents: '0',
    netCompletedSalesCents: '1250',
    originalSaleTransactions: 1,
    refundedTransactions: 0,
    netBasketNumeratorCents: '1250',
    netBasketDenominator: 1,
    cashTenderEffectCents: '1250',
    cardTenderEffectCents: '0',
    creditTenderEffectCents: '0',
    legacyUnallocatedCents: '0',
    productsByQuantity: [],
    productsByValue: [],
    productsTruncated: false,
    possibleEffects: { count: 0, byCategoryRisk: [], operations: [], truncated: false },
  },
  reconciliation: {
    R1: 'PASS',
    R7: 'PASS',
    lineOriginalGrossCents: '1250',
    lineCorrectionEffectsCents: '0',
    originalTenderCents: '1250',
    signedAmendmentTenderEffectsCents: '0',
    legacyRemainderCents: '0',
    R7CompletedRefundPrincipalCents: '0',
    R7PayoutEvidenceCents: '0',
    R7CreditReductionCents: '0',
  },
};
const cashReport = {
  definitionVersion: 1,
  report: 'cash',
  period: report.period,
  asOf,
  assumptions: ['SESSION_OPENING_BUSINESS_DATE', 'MISSING_OPENING_BASIS_REMAINS_UNKNOWN'],
  status: 'AVAILABLE',
  quality: 'UNKNOWN',
  metrics: {
    sessions: [
      {
        sessionId,
        businessDate: day,
        state: 'ACTIVE',
        openedAt: asOf,
        closedAt: null,
        openingCashCents: null,
        openingBasisSource: 'carried_uncounted',
        openingBasisKnown: false,
        movementNetCents: '0',
        expectedClosingCashCents: null,
        countId: null,
        countedCashCents: null,
        cashVarianceCents: null,
        stockCountId: null,
        stockCountValidity: null,
        stockCountVarianceByUnit: null,
        depositActualCents: '0',
        depositExpectedCents: '0',
        depositVarianceCents: '0',
      },
    ],
    totals: {
      movementTypes: [],
      expenseCategories: [],
      operatingExpenseCents: '0',
      tillCashExpenseCents: '0',
      nonTillExpenseCents: '0',
      depositActualCents: '0',
      depositExpectedCents: '0',
      depositVarianceCents: '0',
    },
  },
  reconciliation: { R2: 'UNKNOWN', expectedClosingEqualsOpeningPlusMovements: false },
};
// The page reads cash report v5: v1 plus quality disclosure, financial activity and custody.
const cashReportV5 = {
  ...cashReport,
  definitionVersion: 5,
  qualityDisclosure: {
    missingCountSessions: 1,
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
    totalOperatingExpenseCents: '0',
    expenseCorrectionActivity: {
      correctionCount: 0,
      originalGrossExpenseCents: '0',
      periodAdjustmentCents: '0',
      adjustedOperatingExpenseCents: '0',
      categoryDeltas: [],
    },
  },
  custody: {
    cashRemovedFromTillCents: '0',
    bankDeliveryReportedCents: '0',
    ownerReviewedCents: '0',
    settlementConfirmedCents: '0',
  },
};
const procurementReport = {
  definitionVersion: 1,
  report: 'procurement',
  period: report.period,
  asOf,
  assumptions: ['PURCHASE_DATE_AND_SESSION_DISTINCT', 'PAYMENT_AND_RECEIPT_SESSIONS_DISTINCT'],
  status: 'AVAILABLE',
  quality: 'GOOD',
  metrics: {
    purchases: [],
    totals: {
      purchaseCount: 0,
      lineCount: 0,
      costedLineSubtotalCents: '0',
      costedLineCount: 0,
      missingCostLineCount: 0,
      purchasePaymentCents: '0',
      inTransitLines: [],
    },
    costedLineBasis: 'RECORDED_PURCHASE_LINE_COST_ONLY',
    purchasePaymentIsSeparateFromReceipt: true,
  },
};
const refundSettlementReport = {
  definitionVersion: 1,
  report: 'refund_settlement',
  period: report.period,
  asOf,
  status: 'AVAILABLE',
  quality: 'INCOMPLETE',
  assumptions: ['REFUNDS_REQUIRE_CANONICAL_COMPLETION', 'PAYOUTS_BY_RECORDED_METHOD'],
  metrics: {
    completedRefundCount: 1,
    completedRefundPrincipalCents: '1000',
    cashPayoutCents: '300',
    cardPayoutCents: '200',
    creditReductionCents: '500',
    totalSettlementEvidenceCents: '1000',
  },
  reconciliation: {
    R7: 'PASS',
    completedRefundPrincipalCents: '1000',
    cashPayoutEvidenceCents: '300',
    cardPayoutEvidenceCents: '200',
    creditReductionEvidenceCents: '500',
    totalSettlementEvidenceCents: '1000',
  },
};

const activityEvent = {
  definitionVersion: 2,
  shopId,
  eventId: `sale:${saleId}`,
  eventClass: 'BUSINESS_EVENT',
  sourceClass: 'sale',
  eventType: 'sale.recorded',
  summaryCode: 'sale_recorded',
  serverTime: asOf,
  recordedAt: asOf,
  eventSessionId: sessionId,
  sessionId,
  operationId: '40000000-0000-4000-8000-000000000001',
  clientCreatedAt: '2026-10-23T11:59:00.000Z',
  actorRole: 'worker',
  actorRef: '50000000-0000-4000-8000-000000000001',
  effectStatus: 'BUSINESS_EFFECT_RECORDED',
  source: { table: 'sales', id: saleId },
  sourceId: saleId,
  canonicalRef: { kind: 'sale', id: saleId },
  detailRoute: '/owner/sales',
};
const saleDetailV2 = {
  definitionVersion: 2,
  asOf,
  saleId,
  shopId,
  originalSessionId: sessionId,
  recordedAt: asOf,
  originalGrossCents: '1000',
  actorRole: 'worker',
  lines: [
    {
      lineId: '60000000-0000-4000-8000-000000000001',
      productId: '70000000-0000-4000-8000-000000000001',
      productName: 'Refunded item',
      productKind: 'physical',
      unitCode: 'each',
      quantity: '1.000',
      lineTotalCents: '1000',
    },
  ],
  tenders: [],
  amendments: [
    {
      amendmentId: '80000000-0000-4000-8000-000000000001',
      kind: 'refund',
      eventSessionId: sessionId,
      recordedAt: asOf,
      actorRole: 'worker',
      lines: [
        {
          lineId: '90000000-0000-4000-8000-000000000001',
          role: 'reversed',
          productId: '70000000-0000-4000-8000-000000000001',
          unitCode: 'each',
          quantity: '1.000',
          lineTotalCents: '1000',
          returnDisposition: 'returned_sellable',
          inventoryEffectState: 'restore_posted',
        },
      ],
      stockEffectAck: 'defer_to_count',
      refundCompleted: true,
      refundSettlement: {
        settlementState: 'RECONCILED',
        authorizationId: 'a0000000-0000-4000-8000-000000000001',
        completionOperationId: 'b0000000-0000-4000-8000-000000000001',
        completedAt: asOf,
        principalCents: '1000',
        cashPayoutCents: '300',
        cardPayoutCents: '200',
        creditReductionCents: '500',
        totalSettlementEvidenceCents: '1000',
        payoutRows: [
          {
            payoutId: 'c0000000-0000-4000-8000-000000000001',
            sourceTable: 'sale_refund_payouts',
            method: 'cash',
            amountCents: '300',
            eventSessionId: sessionId,
            recordedAt: asOf,
          },
          {
            payoutId: 'd0000000-0000-4000-8000-000000000001',
            sourceTable: 'sale_refund_payouts',
            method: 'card',
            amountCents: '200',
            eventSessionId: sessionId,
            recordedAt: asOf,
          },
        ],
        creditReductionRows: [
          {
            reductionId: 'e0000000-0000-4000-8000-000000000001',
            sourceTable: 'credit_obligation_reductions',
            amountCents: '500',
            recordedAt: asOf,
          },
        ],
      },
    },
  ],
};

function ownerAttention() {
  return {
    asOf,
    status: 'AVAILABLE',
    items: [],
    count: 0,
    totals: {
      openParents: 0,
      critical: 0,
      actionRequired: 0,
      warning: 0,
      informational: 0,
      actionable: 0,
      categories: {
        cashIntegrity: 0,
        stockIntegrity: 0,
        unresolvedOperations: 0,
        credit: 0,
        stockLevel: 0,
        freshness: 0,
      },
      effectRisk: {
        NO_EXTERNAL_EFFECT: 0,
        POSSIBLE_CASH_CUSTODY: 0,
        POSSIBLE_EXTERNAL_PAYMENT: 0,
        POSSIBLE_PHYSICAL_GOODS: 0,
        POSSIBLE_COMBINED: 0,
        UNKNOWN_EFFECT: 0,
      },
    },
    hasMore: false,
    nextCursor: null,
  };
}

test('Owner reports and Activity v2 render canonical summaries, filters, and accessible navigation', async ({
  page,
}) => {
  const calls: { name: string; body: unknown }[] = [];
  await bootSignedIn(page, 'owner', () =>
    stubRpc(
      page,
      {
        owner_attention_page: () => ownerAttention(),
        owner_report_sales_v1: () => report,
        owner_report_refund_settlement_v1: () => refundSettlementReport,
        owner_sale_detail_v2: () => saleDetailV2,
        owner_report_cash_v1: () => cashReport,
        owner_report_cash_v5: () => cashReportV5,
        owner_report_procurement_v1: () => procurementReport,
        owner_activity_feed_v2: () => ({
          definitionVersion: 2,
          asOf,
          status: 'AVAILABLE',
          quality: 'COMPLETE',
          eventClassFilter: 'ALL',
          sessionFilter: null,
          from: null,
          toExclusive: null,
          items: [activityEvent],
          count: 1,
          hasMore: false,
          nextCursor: null,
        }),
      },
      calls,
    ),
  );

  // Shop Reports: one section at a time; each section reads only its own report.
  const reportSection = (name: string) =>
    page
      .getByRole('navigation', { name: 'Report sections' })
      .getByRole('link', { name, exact: true });
  await navigateInApp(page, `/owner/reports?period=DAY&date=${day}`);
  await expect(page.getByRole('heading', { name: 'Shop Reports', exact: true })).toBeVisible();
  await expect(reportSection('Sales')).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('R12.50').first()).toBeVisible();
  await expect(page.getByText(/Period in progress/).first()).toBeVisible();
  await reportSection('Cash & Expenses').click();
  await expect(page.getByRole('heading', { name: 'Cash overview' })).toBeVisible();
  await expect(page.getByText(/opening cash basis is unavailable/i)).toBeVisible();
  await reportSection('Purchases').click();
  await expect(page.getByText('No purchases recorded', { exact: true })).toBeVisible();
  await expect(page.getByText('No purchases were recorded in this period.')).toBeVisible();
  await reportSection('Refunds').click();
  const settlement = page.getByRole('region', { name: 'Settlement breakdown' });
  await expect(settlement.getByText('Cash payout')).toBeVisible();
  await expect(settlement.getByText('Card payout')).toBeVisible();
  await expect(settlement.getByText('Credit obligation reduction')).toBeVisible();
  await expect(settlement.getByText(/not deducted again/)).toBeVisible();
  const reportRequest = calls.find((call) => call.name === 'owner_report_sales_v1');
  expect(reportRequest?.body).toMatchObject({
    p_shop_id: expect.any(String),
    p_period: 'DAY',
    p_anchor_date: day,
  });
  const cashRequest = calls.find((call) => call.name === 'owner_report_cash_v5');
  expect(cashRequest?.body).toMatchObject({ p_period: 'DAY', p_anchor_date: day });
  const settlementRequest = calls.find((call) => call.name === 'owner_report_refund_settlement_v1');
  expect(settlementRequest?.body).toMatchObject({ p_period: 'DAY', p_anchor_date: day });
  const reportA11y = await new AxeBuilder({ page }).analyze();
  expect(reportA11y.violations).toEqual([]);

  await navigateInApp(page, '/owner/activity');
  await expect(page.getByRole('heading', { name: 'Shop Activity', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sale recorded' })).toBeVisible();
  await expect(page.getByText('Completed').first()).toBeVisible();
  await expect(page.getByLabel('Shop session')).toBeVisible();
  const activityRequest = calls.find((call) => call.name === 'owner_activity_feed_v2');
  expect(activityRequest?.body).toMatchObject({
    p_event_class: null,
    p_session_id: null,
    p_from: null,
    p_to: null,
  });
  await page.getByRole('radio', { name: 'Shop activity' }).check();
  await expect
    .poll(() => calls.filter((call) => call.name === 'owner_activity_feed_v2').length)
    .toBeGreaterThan(1);
  await expect(page.getByRole('radio', { name: 'Shop activity' })).toBeChecked();
  const activityA11y = await new AxeBuilder({ page }).analyze();
  expect(activityA11y.violations).toEqual([]);

  await navigateInApp(page, `/owner/reports/sale/${saleId}`);
  await expect(page.getByRole('heading', { name: 'Sale details', exact: true })).toBeVisible();
  await expect(page.getByText('Refund principal', { exact: true })).toBeVisible();
  await expect(page.getByText('Cash payout', { exact: true })).toBeVisible();
  await expect(page.getByText('Card payout', { exact: true })).toBeVisible();
  await expect(page.getByText('Credit obligation reduction', { exact: true })).toBeVisible();
  await expect(page.getByText(/inventory disposition returned_sellable/)).toBeVisible();
  await expect(page.getByText(/inventory effect state restore_posted/)).toBeVisible();
  await expect(page.getByText('Stock effect acknowledgement: defer_to_count')).toBeVisible();
  const detailA11y = await new AxeBuilder({ page }).analyze();
  expect(detailA11y.violations).toEqual([]);
});
