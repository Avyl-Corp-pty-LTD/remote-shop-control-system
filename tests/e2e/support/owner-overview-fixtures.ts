/**
 * Scenario stubs for the Owner Overview. Every value follows the strict reader contracts in
 * packages/sync-contracts, so the page parses them exactly as it parses real server answers. No
 * Supabase target is contacted; these only drive rendering.
 */

export type OverviewScenario =
  | 'trading'
  | 'new-shop'
  | 'setup-open'
  | 'closing'
  | 'attention-heavy'
  | 'unavailable';

const SHOP = '00000000-0000-4000-8000-000000000000';
const SESSION = '5e000000-0000-4000-8000-000000000003';
const PRIOR_1 = '5e000000-0000-4000-8000-000000000002';
const PRIOR_2 = '5e000000-0000-4000-8000-000000000001';
const AS_OF = '2026-11-22T09:30:00.000Z';

const zeroCounts = {
  physical: 0,
  active: 0,
  inactive: 0,
  negative: 0,
  notInitialized: 0,
  sellable: 0,
  inStockWithThreshold: 0,
  outOfStock: 0,
  lowStock: 0,
  missingThreshold: 0,
};

function attentionTotals(actionable: number, critical = 0, actionRequired = 0, warning = 0) {
  return {
    openParents: critical + actionRequired + warning,
    critical,
    actionRequired,
    warning,
    informational: 0,
    actionable,
    categories: {
      cashIntegrity: 0,
      stockIntegrity: 0,
      unresolvedOperations: 0,
      credit: 0,
      stockLevel: warning,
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
  };
}

function lowStockItem(index: number, name: string) {
  const id = String(index).padStart(3, '0');
  return {
    attentionId: `a-${id}`,
    type: 'W2',
    severity: 'WARNING',
    effectRisk: 'NO_EXTERNAL_EFFECT',
    status: 'OPEN',
    openedAt: `2026-11-22T0${index % 9}:15:00.000Z`,
    canonicalRef: { kind: 'product', id: `00000000-0000-4000-8000-${id.padStart(12, '0')}` },
    titleCode: 'W2',
    params: { productName: name, reasonCode: 'low_stock' },
    childReasons: [],
    actionRoute: 'stock',
    quality: 'GOOD',
    sourceLatestAt: null,
  };
}

function cashVarianceItem() {
  return {
    attentionId: 'cash_variance:6c000000-0000-4000-8000-000000000001',
    type: 'A4',
    severity: 'ACTION_REQUIRED',
    effectRisk: null,
    status: 'OPEN',
    openedAt: '2026-11-22T08:40:00.000Z',
    canonicalRef: {
      kind: 'cash_count',
      id: '6c000000-0000-4000-8000-000000000001',
      sessionId: SESSION,
      attemptSeq: 1,
    },
    titleCode: 'A4',
    params: { amountCents: '-5000', reasonCode: 'cash_variance_unreviewed' },
    childReasons: [],
    actionRoute: 'cash',
    quality: 'NEEDS_ATTENTION',
    sourceLatestAt: '2026-11-22T08:40:00.000Z',
  };
}

type SessionState = 'OPEN' | 'ACTIVE' | 'CLOSING' | 'CLOSED' | null;

function sessionStateFor(scenario: OverviewScenario): SessionState {
  switch (scenario) {
    case 'new-shop':
      return null;
    case 'setup-open':
      return 'OPEN';
    case 'closing':
      return 'CLOSING';
    default:
      return 'ACTIVE';
  }
}

function activity(
  index: number,
  eventType: string,
  sourceClass: string,
  actorRole: 'owner' | 'worker' | 'unknown',
  minutesAgo: number,
  amountCents: string | null,
  kind: string,
  detailRoute: string,
) {
  const at = new Date(Date.parse(AS_OF) - minutesAgo * 60_000).toISOString();
  const id = `ac000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
  return {
    definitionVersion: 2,
    shopId: SHOP,
    eventId: `event-${index}`,
    eventClass: eventType.startsWith('session.') ? 'LIFECYCLE_STEP' : 'BUSINESS_EVENT',
    sourceClass,
    eventType,
    summaryCode: eventType.replaceAll('.', '_'),
    serverTime: at,
    recordedAt: at,
    eventSessionId: SESSION,
    sessionId: SESSION,
    operationId: null,
    clientCreatedAt: null,
    actorRole,
    actorRef: null,
    amountCents,
    effectStatus: 'BUSINESS_EFFECT_RECORDED',
    source: { table: 'x', id },
    sourceId: id,
    canonicalRef: { kind, id },
    detailRoute,
  };
}

export function overviewHandlers(scenario: OverviewScenario) {
  const state = sessionStateFor(scenario);
  const hasSession = state !== null;
  const hasSales =
    scenario === 'trading' || scenario === 'attention-heavy' || scenario === 'closing';
  const basisKnown = scenario === 'trading' || scenario === 'closing';
  const unavailable = scenario === 'unavailable';
  const currentSession = hasSession
    ? {
        sessionId: SESSION,
        state,
        businessDate: '2026-11-20',
        openedAt: '2026-11-20T05:58:00.000Z',
        closedAt: null,
        ordinal: 3,
        orderBasis: 'allocated',
        inProgress: true,
        continuesPastMidnight: state === 'ACTIVE',
      }
    : null;
  const recentSales = hasSales
    ? [
        ['sa000000-0000-4000-8000-000000000003', 8, '4500', '4500', '0', '0'],
        ['sa000000-0000-4000-8000-000000000002', 47, '12000', '0', '12000', '0'],
        ['sa000000-0000-4000-8000-000000000001', 95, '3500', '0', '0', '3500'],
      ].map(([id, minutes, gross, cash, card, credit]) => ({
        saleId: String(id).replace('sa', 'ab'),
        sessionId: SESSION,
        recordedAt: new Date(Date.parse(AS_OF) - Number(minutes) * 60_000).toISOString(),
        grossCents: gross,
        cashCents: cash,
        cardCents: card,
        creditCents: credit,
        unallocatedTenderCents: '0',
        actorRole: 'worker',
      }))
    : [];
  const sessionsForChart = hasSales
    ? [
        {
          sessionId: PRIOR_2,
          state: 'CLOSED',
          businessDate: '2026-11-18',
          grossSalesCents: '31500',
          transactionCount: 9,
          inProgress: false,
        },
        {
          sessionId: PRIOR_1,
          state: 'CLOSED',
          businessDate: '2026-11-19',
          grossSalesCents: '0',
          transactionCount: 0,
          inProgress: false,
        },
        {
          sessionId: SESSION,
          state,
          businessDate: '2026-11-20',
          grossSalesCents: '20000',
          transactionCount: 3,
          inProgress: true,
        },
      ]
    : hasSession
      ? [
          {
            sessionId: SESSION,
            state,
            businessDate: '2026-11-20',
            grossSalesCents: '0',
            transactionCount: 0,
            inProgress: true,
          },
        ]
      : [];

  const salesSummary = (window: string) => {
    if (!hasSession)
      return {
        asOf: AS_OF,
        status: window === 'TODAY' ? 'NO_CURRENT_BUSINESS_SESSION' : 'NO_TRADING_SESSIONS',
        quality: 'GOOD',
        window,
        grossSalesCents: null,
        transactionCount: null,
        cashCents: null,
        cardCents: null,
        creditCents: null,
        unallocatedTenderCents: null,
        averageBasketNumeratorCents: null,
        averageBasketDenominator: null,
        sessions: [],
        topProductsByQuantity: [],
        topProductsByRevenue: [],
        recentSales: [],
      };
    const sessions = window === 'TODAY' ? sessionsForChart.slice(-1) : sessionsForChart;
    const gross = sessions.reduce((sum, s) => sum + BigInt(s.grossSalesCents), 0n).toString();
    const tx = sessions.reduce((sum, s) => sum + s.transactionCount, 0);
    const today = window === 'TODAY';
    return {
      asOf: AS_OF,
      status: 'AVAILABLE',
      quality: 'GOOD',
      window,
      grossSalesCents: gross,
      transactionCount: tx,
      cashCents: hasSales ? (today ? '4500' : '30000') : '0',
      cardCents: hasSales ? (today ? '12000' : '18000') : '0',
      creditCents: hasSales ? (today ? '3500' : '3500') : '0',
      unallocatedTenderCents: '0',
      averageBasketNumeratorCents: gross,
      averageBasketDenominator: tx,
      sessions,
      topProductsByQuantity: [],
      topProductsByRevenue: [],
      recentSales,
    };
  };

  const cashSummary = () =>
    !hasSession
      ? {
          asOf: AS_OF,
          contractVersion: 2,
          status: 'NO_CURRENT_BUSINESS_SESSION',
          quality: 'UNKNOWN',
          custody: { outstandingHandoverCents: '0', items: [] },
        }
      : {
          asOf: AS_OF,
          contractVersion: 2,
          custody: { outstandingHandoverCents: '0', items: [] },
          status: 'AVAILABLE',
          quality: basisKnown ? 'GOOD' : 'UNKNOWN',
          sessionId: SESSION,
          basisState: basisKnown ? 'ESTABLISHED' : 'EXPECTED_UNKNOWN',
          basisSource: basisKnown ? 'opening_float' : 'no_basis',
          expectedCents: basisKnown ? '54500' : null,
          retainedTargetCents: null,
          expectedDepositCents: null,
          movementNetCents: '4500',
          countState: scenario === 'closing' ? 'SUBMITTED' : 'NOT_SUBMITTED',
          possibleUnsynced: scenario === 'attention-heavy',
          latestCount:
            scenario === 'closing'
              ? {
                  countId: '6c000000-0000-4000-8000-000000000001',
                  attemptSeq: 1,
                  countedCents: '49500',
                  expectedCents: '54500',
                  varianceCents: '-5000',
                  recordedAt: '2026-11-22T08:40:00.000Z',
                  review: { status: 'OPEN', disposition: null },
                }
              : null,
          deposits: [],
          movementTotals: {
            cashSalesCents: '4500',
            cashExpensesCents: '0',
            depositsCents: '0',
            repaymentsCents: '0',
            cashCorrectionsNetCents: '0',
            cashRefundsNetCents: '0',
          },
          openRefundLifecycleItems: 0,
          awaitingCashOperations: 0,
        };

  const stockCounts =
    scenario === 'new-shop'
      ? { ...zeroCounts, physical: 2, active: 2, notInitialized: 2 }
      : scenario === 'attention-heavy'
        ? {
            ...zeroCounts,
            physical: 14,
            active: 14,
            sellable: 11,
            inStockWithThreshold: 6,
            outOfStock: 3,
            lowStock: 4,
            missingThreshold: 5,
            notInitialized: 0,
          }
        : {
            ...zeroCounts,
            physical: 5,
            active: 5,
            sellable: 4,
            inStockWithThreshold: 1,
            outOfStock: 1,
            lowStock: 0,
            missingThreshold: 3,
          };

  const attentionItems =
    scenario === 'attention-heavy'
      ? [
          cashVarianceItem(),
          lowStockItem(1, 'White bread 700g'),
          lowStockItem(2, 'Maize meal 2.5kg'),
          lowStockItem(3, 'Sunflower oil 750ml'),
          lowStockItem(4, 'Long-life milk 1L'),
        ]
      : scenario === 'closing'
        ? [cashVarianceItem()]
        : scenario === 'trading'
          ? [lowStockItem(1, 'White bread 700g')]
          : [];
  const totals =
    scenario === 'attention-heavy'
      ? attentionTotals(5, 0, 1, 4)
      : scenario === 'closing'
        ? attentionTotals(1, 0, 1, 0)
        : scenario === 'trading'
          ? attentionTotals(1, 0, 0, 1)
          : attentionTotals(0);

  const readiness =
    scenario === 'new-shop'
      ? {
          activeProducts: 2,
          fixedPriceProductsMissingPrice: 1,
          productsWithOpeningStock: 0,
          openingFloatRecorded: false,
          activeWorkers: 0,
        }
      : scenario === 'setup-open' || scenario === 'attention-heavy'
        ? {
            activeProducts: 14,
            fixedPriceProductsMissingPrice: 0,
            productsWithOpeningStock: 14,
            openingFloatRecorded: false,
            activeWorkers: 2,
          }
        : {
            activeProducts: 5,
            fixedPriceProductsMissingPrice: 0,
            productsWithOpeningStock: 5,
            openingFloatRecorded: true,
            activeWorkers: 2,
          };

  const devices = hasSession
    ? [
        {
          deviceId: 'de000000-0000-4000-8000-000000000001',
          observedAt: '2026-11-22T09:26:00.000Z',
          deviceLabel: 'Counter tablet',
          appVersion: '0.1.0',
          reportedPendingCount: scenario === 'attention-heavy' ? '2' : '0',
          enrolled: true,
          freshness: 'CURRENT',
        },
        {
          deviceId: 'de000000-0000-4000-8000-000000000002',
          observedAt: '2026-11-19T15:10:00.000Z',
          deviceLabel: null,
          appVersion: '0.1.0',
          reportedPendingCount: null,
          enrolled: true,
          freshness: 'STALE',
        },
        {
          deviceId: 'de000000-0000-4000-8000-000000000003',
          observedAt: '2026-11-18T07:02:00.000Z',
          deviceLabel: null,
          appVersion: null,
          reportedPendingCount: null,
          enrolled: false,
          freshness: 'STALE',
        },
      ]
    : [];

  const profitability = (date: string) => ({
    definitionVersion: 1,
    report: 'profitability',
    period: {
      kind: 'DAY',
      from: date,
      toExclusive: date === '2026-11-20' ? '2026-11-21' : date,
      status: 'NO_SESSIONS_IN_PERIOD',
      sessionCount: 0,
      sessions: [],
    },
    asOf: AS_OF,
    status: 'NO_SESSIONS_IN_PERIOD',
    quality: 'PASS',
    revenue: null,
    cost: null,
    grossProfit: null,
    inventoryLosses: null,
    reconciliation: null,
    limitations: [],
  });

  const handlers: Record<string, (body: unknown) => unknown> = {
    owner_session_windows: () => ({
      asOf: AS_OF,
      status: hasSession ? 'AVAILABLE' : 'NO_CURRENT_BUSINESS_SESSION',
      currentSession,
      windows: {
        TODAY: hasSession
          ? { sessionIds: [SESSION], count: 1, inProgress: true, orderUncertain: false }
          : null,
        '7_TRADING_SESSIONS': hasSession
          ? {
              sessionIds: sessionsForChart.map((s) => s.sessionId),
              count: sessionsForChart.length,
              inProgress: true,
              orderUncertain: false,
            }
          : null,
        '30_TRADING_SESSIONS': null,
      },
      sessionCount: sessionsForChart.length,
    }),
    owner_home_summary: () => ({
      asOf: AS_OF,
      quality: 'GOOD',
      currentSession: {
        status: hasSession ? 'AVAILABLE' : 'NO_CURRENT_BUSINESS_SESSION',
        session: hasSession
          ? { sessionId: SESSION, state, businessDate: '2026-11-20', inProgress: true }
          : null,
      },
      sales: hasSession
        ? {
            status: 'AVAILABLE',
            quality: 'GOOD',
            grossSalesCents: hasSales ? '20000' : '0',
            transactionCount: hasSales ? 3 : 0,
          }
        : {
            status: 'NO_CURRENT_BUSINESS_SESSION',
            quality: 'GOOD',
            grossSalesCents: null,
            transactionCount: null,
          },
      cash: hasSession
        ? {
            status: 'AVAILABLE',
            quality: basisKnown ? 'GOOD' : 'UNKNOWN',
            basisState: basisKnown ? 'ESTABLISHED' : 'EXPECTED_UNKNOWN',
            expectedCents: basisKnown ? '54500' : null,
            countState: scenario === 'closing' ? 'SUBMITTED' : 'NOT_SUBMITTED',
            varianceCents: scenario === 'closing' ? '-5000' : null,
            possibleUnsynced: scenario === 'attention-heavy',
          }
        : {
            status: 'NO_CURRENT_BUSINESS_SESSION',
            quality: 'GOOD',
            basisState: null,
            expectedCents: null,
            countState: null,
            varianceCents: null,
            possibleUnsynced: false,
          },
      stock: {
        status: 'AVAILABLE',
        quality: scenario === 'attention-heavy' ? 'INCOMPLETE' : 'GOOD',
        counts: stockCounts,
        countState: scenario === 'closing' ? 'SUBMITTED' : 'NO_CLOSING_IN_PROGRESS',
        possibleUnsynced: false,
      },
      credit: {
        status: 'AVAILABLE',
        quality: 'GOOD',
        outstandingCents: hasSales ? '3500' : '0',
        overdueCents: '0',
        bannedCustomers: 0,
      },
      attention: { status: 'AVAILABLE', actionableCount: totals.actionable, hasMore: false },
      refundLifecycle: {
        unresolvedAttempts: 0,
        executedNotCompleted: 0,
        revokedAuthorizerUntouched: 0,
        nearExpiry: 0,
      },
      freshness: {
        status: 'AVAILABLE',
        quality: 'GOOD',
        devices: devices.map((d) => ({ freshness: d.freshness })),
      },
    }),
    owner_sales_summary: (body) => salesSummary((body as { p_window: string }).p_window),
    owner_freshness_summary: () => ({
      asOf: AS_OF,
      status: 'AVAILABLE',
      quality: devices.some((d) => d.freshness !== 'CURRENT') ? 'INCOMPLETE' : 'GOOD',
      lastOperationAt: hasSales ? recentSales[0]!.recordedAt : null,
      devices,
    }),
    owner_attention_page: () => ({
      asOf: AS_OF,
      status: 'AVAILABLE',
      items: attentionItems,
      count: attentionItems.length,
      totals,
      hasMore: false,
      nextCursor: null,
    }),
    owner_activity_feed_v2: () => ({
      definitionVersion: 2,
      asOf: AS_OF,
      status: 'AVAILABLE',
      quality: 'COMPLETE',
      eventClassFilter: 'ALL',
      sessionFilter: null,
      from: null,
      toExclusive: null,
      items: hasSales
        ? [
            activity(1, 'sale.recorded', 'sale', 'worker', 8, '4500', 'sale', '/owner/sales'),
            activity(
              2,
              'purchase.received',
              'purchase',
              'worker',
              31,
              null,
              'receipt',
              '/owner/stock',
            ),
            activity(3, 'sale.recorded', 'sale', 'worker', 47, '12000', 'sale', '/owner/sales'),
            activity(4, 'expense.recorded', 'cash', 'owner', 70, '2500', 'expense', '/owner/cash'),
            activity(
              5,
              'sale.credit_recorded',
              'sale',
              'worker',
              95,
              '3500',
              'sale',
              '/owner/sales',
            ),
            activity(
              6,
              'session.active',
              'session',
              'unknown',
              3000,
              null,
              'shop_session',
              '/owner',
            ),
          ]
        : [],
      count: hasSales ? 6 : 0,
      hasMore: hasSales,
      nextCursor: null,
    }),
    owner_activity_page: () => ({
      asOf: AS_OF,
      status: 'AVAILABLE',
      items: [],
      limit: 5,
      hasMore: false,
      nextCursor: null,
    }),
    owner_cash_summary_v2: cashSummary,
    owner_last_verified_cash_v1: () => ({
      contractVersion: 1,
      asOf: AS_OF,
      status: 'AVAILABLE',
      availability: 'AVAILABLE',
      sessionId: PRIOR_1,
      businessDate: '2026-11-19',
      sessionClosedAt: '2026-11-19T17:40:00.000Z',
      countedAt: '2026-11-19T17:31:00.000Z',
      countId: '6c000000-0000-4000-8000-000000000009',
      countedCashCents: '50000',
      expectedCashCents: '50000',
      varianceCents: '0',
      basisSource: 'opening_float',
    }),
    owner_stock_summary: () => ({
      asOf: AS_OF,
      sourceAsOf: AS_OF,
      status: 'AVAILABLE',
      quality: scenario === 'attention-heavy' ? 'INCOMPLETE' : 'GOOD',
      countState: scenario === 'closing' ? 'SUBMITTED' : 'NO_CLOSING_IN_PROGRESS',
      countSessionId: scenario === 'closing' ? SESSION : null,
      closingAttemptSeq: scenario === 'closing' ? 1 : null,
      counts: stockCounts,
      unresolvedDiscrepancyCount: scenario === 'attention-heavy' ? 2 : 0,
      reconciliationRequiredCount: scenario === 'attention-heavy' ? 1 : 0,
      receivingExceptionCount: 0,
      inTransitThousandths: '0',
      possibleUnsynced: false,
    }),
    owner_credit_summary: () => ({
      asOf: AS_OF,
      asOfDate: '2026-11-22',
      status: 'AVAILABLE',
      quality: 'GOOD',
      outstandingCents: '3500',
      customerCount: 1,
      overdueCents: '0',
      overdueCustomers: 0,
      bannedCustomers: 0,
      repaymentsCurrentSessionCents: '0',
      customersWithHeadroom: 1,
      recentCreditSales: [],
      customers: [],
    }),
    owner_report_profitability_v1: (body) =>
      profitability((body as { p_anchor_date?: string }).p_anchor_date ?? '2026-11-22'),
    luna_owner_setup_readiness_v1: () => readiness,
    get_session_close_prerequisites: () => ({
      state: scenario === 'closing' ? 'closing' : 'closed',
      missingItems: scenario === 'closing' ? ['stock_count_missing'] : [],
    }),
    owner_closing_context: () => ({ state: 'closing' }),
  };

  if (unavailable) {
    for (const name of [
      'owner_home_summary',
      'owner_sales_summary',
      'owner_cash_summary_v2',
      'owner_stock_summary',
      'owner_freshness_summary',
    ])
      handlers[name] = () => ({ malformed: true });
  }
  return { handlers, sessionState: state, sessionId: SESSION };
}
