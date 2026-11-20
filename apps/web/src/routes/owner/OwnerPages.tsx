import { lazy, useEffect, useId, useState, type FormEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
import { CircleCheck, CircleSlash } from 'lucide-react';
import { logReaderFailure, readerDiagnostic } from './ownerCostingCopy';
import {
  acceptOwnerSnapshot,
  ownerDashboardReads,
  ownerModulePrefix,
  ownerQueryKey,
  ownerResponseAge,
  recordOwnerReceipt,
} from '../../data/remote/owner-dashboard';
import {
  formatOwnerAverage,
  formatOwnerMoney,
  formatOwnerQuantity,
  formatOwnerTime,
} from './owner-formatters';
import { useOwnerRead } from './use-owner-read';
import { ownerDashboardViewFor } from './owner-navigation';
import { OwnerPageTitle } from './OwnerPageTitle';
import ExistingOwnerHome from './OwnerHomePage';
import ExistingStock from './OwnerStockPage';
import { Money } from './OwnerMoney';
import {
  InfoRow,
  MetricCard,
  MetricSkeleton,
  StatePanel,
  WorkspacePanel,
} from './owner-workspace-ui';
import { CatalogueWorkspace } from '../../features/catalogue/CatalogueWorkspace';
import type {
  OwnerProfitabilityReportV1,
  OwnerActivityItem,
  OwnerActivityItemsPage as ActivityPageData,
  OwnerExpenseRegisterV3,
  OwnerSessionHistoryV1,
} from '@avyl/sync-contracts';
import { getSupabaseClient } from '../../data/remote/client';
import { useAccess } from '../../auth/useAccess';
import { actionCountCopy, attentionEntries } from './attention-presentation';
import { AttentionPreviewRows } from './AttentionPresentation';
import { formatRefundActivity, parseRefundActivity } from './RefundPresentation.helpers';
import { RefundLifecycleTile } from './RefundPresentation';
import { OwnerReportsWorkspace } from './OwnerReportsWorkspace';
import { formatProfitabilityMargin } from './report-presentation';
import { SESSION_STATE_COPY, cashBasisSourceLabel, cashDifference } from './cash-presentation';
import { businessDateToday, formatBusinessDate, lastIncludedDate } from './report-period';
import {
  readOwnerCustomers,
  registerOwnerCustomer,
  setOwnerCustomerCreditAccess,
  type ManagedCustomer,
} from '../../features/owner/customer-management-client';
import {
  readOwnerDigitalSalePolicy,
  saveOwnerDigitalSalePolicy,
  type OwnerDigitalSalePolicy,
} from '../../features/owner/digital-sale-policy-client';
import {
  createOwnerOffSessionOperatingExpenseEnvelope,
  createOwnerOperatingExpenseEnvelope,
  createOwnerExpenseCorrectionEnvelope,
  submitOwnerOffSessionOperatingExpense,
  submitOwnerOperatingExpense,
  submitOwnerExpenseCorrection,
} from '../../features/expenses/owner-operating-expense-client';
import {
  OWNER_EXPENSE_CORRECTION_TYPES,
  OWNER_OPERATING_EXPENSE_CATEGORIES,
} from '@avyl/sync-contracts';

const OwnerFinancialPerformancePage = lazy(() => import('./OwnerFinancialPerformancePage'));
const OwnerShopAnalyticsPage = lazy(() => import('./OwnerShopAnalyticsPage'));
const OwnerOperationsPage = lazy(() => import('./OwnerOperationsPage'));

function readClient() {
  const state = getSupabaseClient();
  if (state.kind !== 'ready') throw new Error('Owner information is unavailable.');
  return state.client;
}

const qualityCopy = {
  GOOD: 'Good',
  INCOMPLETE: 'Incomplete',
  NEEDS_ATTENTION: 'Needs attention',
  UNKNOWN: 'Unknown',
} as const;
const freshnessCopy = {
  CURRENT: 'Checked in recently',
  RECENT: 'Check-in is aging',
  STALE: 'Check-in is stale',
  UNKNOWN: 'No check-in recorded',
} as const;
const stockCountCopy = {
  NO_CLOSING_IN_PROGRESS: 'No closing in progress',
  NOT_SUBMITTED: 'Not submitted',
  SUBMITTED: 'Submitted',
  DISCREPANCY: 'Discrepancy',
  BLOCKED: 'Blocked',
  RECONCILIATION_REQUIRED: 'Reconciliation required',
  RECONCILED: 'Reconciled',
} as const;
const cashCountCopy = {
  NOT_SUBMITTED: 'Not submitted',
  SUBMITTED: 'Submitted',
  NOT_APPLICABLE: 'Not applicable',
  DISCREPANCY: 'Discrepancy',
  NO_CLOSING_IN_PROGRESS: 'No closing in progress',
  BLOCKED: 'Blocked',
  RECONCILIATION_REQUIRED: 'Reconciliation required',
  RECONCILED: 'Reconciled',
} as const;
const sessionStateCopy = {
  OPEN: 'Open',
  ACTIVE: 'Trading',
  CLOSING: 'Closing',
  CLOSED: 'Closed',
} as const;
const freshnessStatusCopy = {
  CURRENT: 'Checked in recently',
  RECENT: 'Check-in is aging',
  STALE: 'Check-in is stale',
  UNKNOWN: 'No check-in recorded',
} as const;
function ReadState({ loading, failed }: { loading: boolean; failed: boolean }) {
  if (loading)
    return (
      <p className="owner-skeleton" aria-live="polite">
        Loading canonical shop information…
      </p>
    );
  if (failed)
    return (
      <p className="owner-unavailable" role="alert">
        This information is unavailable. Refresh to try again.
      </p>
    );
  return null;
}
function Section({
  title,
  to,
  titleTo,
  linkLabel = 'View details',
  id,
  className,
  children,
}: {
  title: string;
  to?: string;
  /** Renders the title itself as the link (LUNA Cash and Stock cards). */
  titleTo?: string;
  linkLabel?: string;
  id?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      id={id}
      className={className ? `owner-card ${className}` : 'owner-card'}
      tabIndex={id ? -1 : undefined}
    >
      <div className="owner-card-heading">
        <h2>{titleTo ? <Link to={titleTo}>{title}</Link> : title}</h2>
        {to && <Link to={to}>{linkLabel}</Link>}
      </div>
      {children}
    </section>
  );
}
/** Relative gross sales per trading session; exact amounts are listed under Performance. */
function SalesTrend({
  sessions,
}: {
  sessions: readonly {
    sessionId: string;
    businessDate: string;
    grossSalesCents: string;
    inProgress: boolean;
  }[];
}) {
  const bars = [...sessions]
    .sort((a, b) => a.businessDate.localeCompare(b.businessDate))
    .map((session) => {
      try {
        const cents = BigInt(session.grossSalesCents);
        return { session, cents: cents < 0n ? 0n : cents };
      } catch {
        return { session, cents: null };
      }
    });
  if (bars.length === 0) return null;
  const max = bars.reduce(
    (top, bar) => (bar.cents !== null && bar.cents > top ? bar.cents : top),
    0n,
  );
  return (
    <figure className="luna-trend">
      <div className="luna-trend-bars" aria-hidden="true">
        {bars.map(({ session, cents }) => (
          <span
            key={session.sessionId}
            className={`luna-trend-bar${session.inProgress ? ' luna-trend-live' : ''}${cents === null ? ' luna-trend-unknown' : ''}`}
            style={{
              height:
                cents === null || max === 0n
                  ? undefined
                  : `${Math.max(4, Number((cents * 100n) / max))}%`,
            }}
            title={`${session.businessDate}: ${cents === null ? 'amount unknown' : (formatOwnerMoney(cents.toString()) ?? 'amount unknown')}`}
          />
        ))}
      </div>
      <figcaption>
        Gross sales by trading session, oldest to newest
        {bars.some(({ session }) => session.inProgress) ? '; the outlined bar is in progress' : ''}.
        Exact amounts are under Performance.
      </figcaption>
    </figure>
  );
}
function cashVarianceCopy(varianceCents: string | null) {
  if (varianceCents === null) return 'Expected amount unknown';
  const variance = BigInt(varianceCents);
  if (variance === 0n) return 'Matches expected R0.00';
  const magnitude = variance < 0n ? -variance : variance;
  return `${variance < 0n ? 'SHORT' : 'OVER'} ${formatOwnerMoney(magnitude.toString()) ?? 'amount unknown'}`;
}
function Quality({ value }: { value: keyof typeof qualityCopy }) {
  return <span className="owner-chip">Data quality: {qualityCopy[value]}</span>;
}
function actorLabel(role: 'owner' | 'worker' | 'system' | 'unknown') {
  return { owner: 'Owner', worker: 'Worker', system: 'AVYL', unknown: 'Actor unknown' }[role];
}
/** `/owner?view=` keeps the four dashboard tabs inside the same Home shell. */
export default function OwnerHomePage() {
  const [search] = useSearchParams();
  const view = ownerDashboardViewFor(search);
  switch (view.id) {
    case 'overview':
      return <OwnerOverviewDashboard />;
    case 'analytics':
      return <OwnerShopAnalyticsPage />;
    case 'performance':
      return <OwnerFinancialPerformancePage />;
    case 'operations':
      return <OwnerOperationsPage />;
  }
}

function OwnerOverviewDashboard() {
  const { account } = useAccess();
  const location = useLocation();
  useEffect(() => {
    // Search and System status links address Home sections by fragment.
    const target = location.hash ? document.getElementById(location.hash.slice(1)) : null;
    if (!target) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView?.({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    if (target.tabIndex === -1) target.focus({ preventScroll: true });
  }, [location.hash, location.key]);
  const home = useOwnerRead('home', null, (shop) => ownerDashboardReads.home(readClient(), shop));
  const attention = useOwnerRead('attention', { limit: 5 }, (shop) =>
    ownerDashboardReads.attention(readClient(), shop, 5),
  );
  const system = useOwnerRead('freshness', null, (shop) =>
    ownerDashboardReads.freshness(readClient(), shop),
  );
  const sales = useOwnerRead('sales', '7_TRADING_SESSIONS', (shop) =>
    ownerDashboardReads.sales(readClient(), shop, '7_TRADING_SESSIONS'),
  );
  const today = businessDateToday();
  const comparisonDate = new Date(`${today}T00:00:00Z`);
  comparisonDate.setUTCDate(comparisonDate.getUTCDate() - 1);
  const priorDay = comparisonDate.toISOString().slice(0, 10);
  const netSales = useOwnerRead('reports-sales-v1', { period: 'DAY', anchorDate: today }, (shop) =>
    ownerDashboardReads.salesReportV1(readClient(), shop, 'DAY', today),
  );
  const currentProfitability = useOwnerRead(
    'reports-profitability-v1',
    { period: 'DAY', anchorDate: today },
    (shop) => ownerDashboardReads.profitabilityReportV1(readClient(), shop, 'DAY', today),
  );
  const comparisonProfitability = useOwnerRead(
    'reports-profitability-v1',
    { period: 'DAY', anchorDate: priorDay },
    (shop) => ownerDashboardReads.profitabilityReportV1(readClient(), shop, 'DAY', priorDay),
  );
  const activity = useOwnerRead('activity', { limit: 5 }, (shop) =>
    ownerDashboardReads.activity(readClient(), shop, 5),
  );
  const sessions = useOwnerRead('session', null, (shop) =>
    ownerDashboardReads.session(readClient(), shop),
  );
  const cash = useOwnerRead('cash', null, (shop) => ownerDashboardReads.cash(readClient(), shop));
  const stock = useOwnerRead('stock', null, (shop) =>
    ownerDashboardReads.stock(readClient(), shop),
  );
  const [responseAge, setResponseAge] = useState<'CURRENT' | 'RECENT' | 'STALE' | 'UNKNOWN'>(
    'UNKNOWN',
  );
  useEffect(() => {
    const key = ownerQueryKey(account?.shopId ?? '', account?.authGeneration ?? -1, 'home');
    const update = () => setResponseAge(ownerResponseAge(key));
    update();
    const timer = window.setInterval(update, 10_000);
    return () => window.clearInterval(timer);
  }, [account?.shopId, account?.authGeneration, home.data?.asOf]);
  const homeData = home.data;
  const responseAgeCopy = {
    CURRENT: 'Current',
    RECENT: 'Recent',
    STALE: 'Stale',
    UNKNOWN: 'Unknown',
  } as const;
  const currentSession = sessions.data?.currentSession ?? null;
  const homeCashCount =
    homeData?.cash.countState === 'NOT_SUBMITTED' &&
    (currentSession?.state === 'ACTIVE' || currentSession?.state === 'OPEN')
      ? 'No count yet — no closing in progress'
      : homeData?.cash.countState
        ? cashCountCopy[homeData.cash.countState]
        : 'Unknown';
  const sessionState = sessions.isError
    ? 'unavailable'
    : currentSession
      ? currentSession.state.toLowerCase()
      : sessions.data?.status === 'NO_CURRENT_BUSINESS_SESSION'
        ? 'none'
        : 'unknown';
  return (
    <div className="owner-page luna-home">
      <OwnerPageTitle>Shop Overview</OwnerPageTitle>
      <div className="owner-module-grid luna-home-grid">
        <div className="luna-home-column">
          <section
            id="owner-overview"
            className="owner-card luna-panel luna-overview"
            aria-labelledby="owner-overview-title"
            tabIndex={-1}
          >
            <div className="luna-panel-head">
              <h2 id="owner-overview-title">Shop pulse</h2>
              <p className="luna-shop-name">{account?.shopName ?? 'Shop'}</p>
            </div>
            <div className="luna-overview-body">
              <div className="luna-session" data-state={sessionState}>
                <p className="luna-session-label">Session</p>
                <p className="luna-session-state">
                  <span className="luna-status-dot" aria-hidden="true" />
                  {currentSession ? (
                    <span>
                      {sessionStateCopy[currentSession.state]} ·{' '}
                      <span className="luna-nowrap">{currentSession.businessDate}</span>
                    </span>
                  ) : sessions.data?.status === 'NO_CURRENT_BUSINESS_SESSION' ? (
                    'No current business session'
                  ) : (
                    'Session status unknown'
                  )}
                </p>
                <ReadState loading={sessions.isLoading} failed={sessions.isError} />
                {!sessions.isError && currentSession && (
                  <>
                    <p>Opened {formatOwnerTime(currentSession.openedAt)}</p>
                    {currentSession.continuesPastMidnight && (
                      <p>This session continues past midnight.</p>
                    )}
                    {currentSession.orderBasis === 'unknown' && <p>Session order is uncertain.</p>}
                  </>
                )}
              </div>
              <dl className="luna-facts">
                <div>
                  <dt>Worker/tablet freshness</dt>
                  <dd>
                    {system.isError
                      ? 'Unavailable'
                      : system.data?.devices
                          .map((d) => freshnessStatusCopy[d.freshness])
                          .join(', ') || 'Unknown'}
                  </dd>
                </div>
                <div>
                  <dt>Dashboard response age</dt>
                  <dd>{responseAgeCopy[responseAge]}</dd>
                </div>
                <div>
                  <dt>Data quality</dt>
                  <dd>{homeData ? qualityCopy[homeData.quality] : 'Unknown'}</dd>
                </div>
                <div>
                  <dt>Needs action</dt>
                  <dd>
                    {attention.isError
                      ? 'Unavailable'
                      : attention.data
                        ? `${attention.data.totals.actionable} attention ${attention.data.totals.actionable === 1 ? 'item' : 'items'}`
                        : 'Loading…'}
                  </dd>
                </div>
              </dl>
            </div>
          </section>
          <div className="luna-home-pair">
            <Section id="owner-cash" title="Cash" titleTo="/owner/cash" className="luna-panel">
              <ReadState loading={home.isLoading} failed={home.isError} />
              {homeData?.cash.status === 'AVAILABLE' ? (
                <>
                  <p>
                    Expected amount: <Money cents={homeData.cash.expectedCents} />
                  </p>
                  <p>Count state: {homeCashCount}</p>
                  {homeData.cash.possibleUnsynced && (
                    <p>The tablet may have work it hasn't sent. We can't confirm this from here.</p>
                  )}
                  {cash.data?.status === 'AVAILABLE' &&
                    currentSession &&
                    cash.data.sessionId === currentSession.sessionId &&
                    cash.data.latestCount?.varianceCents != null && (
                      <p>
                        Count difference: {cashVarianceCopy(cash.data.latestCount.varianceCents)}
                      </p>
                    )}
                  {cash.data?.status === 'AVAILABLE' &&
                    currentSession &&
                    cash.data.sessionId === currentSession.sessionId &&
                    cash.data.latestCount?.review && (
                      <p>
                        Review state:{' '}
                        {cash.data.latestCount.review.status === 'NOT_APPLICABLE'
                          ? 'Not applicable'
                          : cash.data.latestCount.review.disposition === 'REOPENED'
                            ? 'Review reopened'
                            : cash.data.latestCount.review.disposition === 'REVIEWED'
                              ? 'Reviewed'
                              : 'Not yet reviewed'}
                      </p>
                    )}
                  <Quality value={homeData.cash.quality} />
                </>
              ) : home.isLoading ? null : (
                <p>
                  {homeData?.cash.status === 'NO_CURRENT_BUSINESS_SESSION'
                    ? 'No current business session'
                    : 'Cash information unavailable'}
                </p>
              )}
            </Section>
            <Section id="owner-stock" title="Stock" titleTo="/owner/stock" className="luna-panel">
              <ReadState loading={home.isLoading} failed={home.isError} />
              {homeData?.stock.status === 'AVAILABLE' && homeData.stock.counts ? (
                <>
                  <p>Out of stock: {homeData.stock.counts.outOfStock}</p>
                  <p>Low stock: {homeData.stock.counts.lowStock}</p>
                  <p>Not initialised: {homeData.stock.counts.notInitialized}</p>
                  <p>
                    Integrity:{' '}
                    {homeData.stock.countState && homeData.stock.countState in stockCountCopy
                      ? stockCountCopy[homeData.stock.countState as keyof typeof stockCountCopy]
                      : 'Unknown'}
                  </p>
                  {stock.data?.status === 'AVAILABLE' && stock.data.counts && (
                    <>
                      <p>In stock without threshold: {stock.data.counts.missingThreshold}</p>
                      <p>Reconciliation required: {stock.data.reconciliationRequiredCount}</p>
                      <p>Pending decisions: {stock.data.unresolvedDiscrepancyCount}</p>
                    </>
                  )}
                  <Quality value={homeData.stock.quality} />
                </>
              ) : home.isLoading ? null : (
                <p>Stock information unavailable</p>
              )}
            </Section>
          </div>
          <Section
            id="owner-credit"
            title="Credit"
            to="/owner/credit-customers/overview"
            className="luna-panel luna-credit"
          >
            <ReadState loading={home.isLoading} failed={home.isError} />
            {homeData?.credit.status === 'AVAILABLE' ? (
              <>
                <p>
                  Outstanding: <Money cents={homeData.credit.outstandingCents} />
                </p>
                <p>
                  Overdue: <Money cents={homeData.credit.overdueCents} />
                </p>
                <p>Banned customers: {homeData.credit.bannedCustomers ?? 'Unknown'}</p>
                <Quality value={homeData.credit.quality} />
              </>
            ) : home.isLoading ? null : (
              <p>Credit information unavailable</p>
            )}
          </Section>
        </div>
        <div className="luna-home-column">
          <Section
            id="owner-sales"
            title="Sales Data"
            to="/owner/sales?window=TODAY"
            linkLabel="View today's Sales"
            className="luna-panel luna-sales"
          >
            <h3>Today</h3>
            <ReadState loading={home.isLoading} failed={home.isError} />
            {homeData?.sales.status === 'AVAILABLE' ? (
              <div className="luna-stat-row">
                <p className="luna-metric">
                  Gross sales: <Money cents={homeData.sales.grossSalesCents} />
                </p>
                <p>
                  Net sales:{' '}
                  <Money cents={netSales.data?.metrics?.netCompletedSalesCents ?? null} />
                </p>
                <p>Transactions: {homeData.sales.transactionCount ?? 'Unknown'}</p>
                <Quality value={homeData.sales.quality} />
              </div>
            ) : home.isLoading ? null : (
              <p>
                {homeData?.sales.status === 'NO_CURRENT_BUSINESS_SESSION'
                  ? 'No current business session'
                  : homeData?.sales.status === 'NO_TRADING_SESSIONS'
                    ? 'No trading sessions in this window'
                    : 'Sales information unavailable'}
              </p>
            )}
            <div className="owner-sales-context">
              <h3>Recent trading context — Last 7 trading sessions</h3>
              <ReadState loading={sales.isLoading} failed={sales.isError} />
              {sales.data?.status === 'AVAILABLE' && (
                <>
                  <SalesTrend sessions={sales.data.sessions} />
                  <p>
                    Average per sale (rounded):{' '}
                    {sales.data.averageBasketDenominator === 0
                      ? 'No sales'
                      : (formatOwnerAverage(
                          sales.data.averageBasketNumeratorCents,
                          sales.data.averageBasketDenominator,
                        ) ?? 'Unknown')}
                  </p>
                  <p>
                    Payment mix — Cash <Money cents={sales.data.cashCents} /> · Card{' '}
                    <Money cents={sales.data.cardCents} /> · Credit{' '}
                    <Money cents={sales.data.creditCents} /> · Unallocated{' '}
                    <Money cents={sales.data.unallocatedTenderCents} />
                  </p>
                  <Link to="/owner/sales?window=7">View last 7 trading sessions</Link>
                </>
              )}
            </div>
          </Section>
          <Section
            id="owner-attention-preview"
            title="Attention"
            to="/owner/attention"
            linkLabel="Open Attention"
            className="luna-panel luna-operations"
          >
            <ReadState loading={attention.isLoading} failed={attention.isError} />
            {attention.data && (
              <>
                <p className="owner-attention-headline">
                  {actionCountCopy(attention.data.totals.actionable)}
                </p>
                <AttentionPreviewRows entries={attentionEntries([attention.data]).slice(0, 5)} />
                {attention.data.items.length === 0 && attention.data.totals.openParents === 0 && (
                  <p>No open attention items.</p>
                )}
              </>
            )}
            {homeData && <RefundLifecycleTile value={homeData.refundLifecycle} />}
          </Section>
        </div>
      </div>
      <div className="luna-home-more">
        <section
          id="owner-decisions"
          className="owner-card luna-panel luna-decisions"
          aria-labelledby="owner-decisions-title"
          tabIndex={-1}
        >
          <h2 id="owner-decisions-title">Decisions and closing support</h2>
          {sessions.data ? (
            <ExistingOwnerHome
              showTitle={false}
              canonicalSession={currentSession}
              canonicalSessionStatus={sessions.data.status}
              onSessionMutationSuccess={() =>
                Promise.all([sessions.refresh(), home.refresh(), cash.refresh()])
              }
            />
          ) : (
            <ReadState loading={sessions.isLoading} failed={sessions.isError} />
          )}
        </section>
        <Section
          id="system"
          title="System"
          to="/owner#system"
          linkLabel="System status"
          className="luna-panel"
        >
          <ReadState loading={system.isLoading} failed={system.isError} />
          {system.data && (
            <>
              <Quality value={system.data.quality} />
              {system.data.devices.map((d) => (
                <p key={d.deviceId}>
                  {d.deviceLabel ?? 'Worker tablet'} · {d.enrolled ? 'Enrolled' : 'Not enrolled'} ·{' '}
                  {freshnessCopy[d.freshness]} · {formatOwnerTime(d.observedAt)}
                  {d.appVersion ? ` · app ${d.appVersion}` : ''}
                  {d.reportedPendingCount ? ` · ${d.reportedPendingCount} reported waiting` : ''}
                </p>
              ))}
              <p>Last canonical shop operation: {formatOwnerTime(system.data.lastOperationAt)}</p>
            </>
          )}
        </Section>
        <Section
          id="owner-performance"
          title="Performance"
          to="/owner/reports?period=DAY"
          className="luna-panel"
        >
          <p>Physical product gross profit · Excludes digital services</p>
          <PerformancePeriod
            label="Current period"
            date={today}
            data={currentProfitability.data}
            loading={currentProfitability.isLoading}
            failed={currentProfitability.isError}
          />
          <PerformancePeriod
            label="Comparison period"
            date={priorDay}
            data={comparisonProfitability.data}
            loading={comparisonProfitability.isLoading}
            failed={comparisonProfitability.isError}
          />
          <Link to="/owner/reports?period=DAY">Open Profitability report</Link>
          <Link to="/owner/reports?period=DAY#sales-report">Open underlying sales report</Link>
        </Section>
        <Section
          id="owner-activity"
          title="Recent activity"
          to="/owner/activity"
          className="luna-panel"
        >
          <ReadState loading={activity.isLoading} failed={activity.isError} />
          {activity.data && <ActivityRows items={activity.data.items.slice(0, 5)} />}
        </Section>
      </div>
    </div>
  );
}

const activityEventCopy: Record<string, string> = {
  sale_recorded: 'Sale recorded',
  session_opened: 'Shop session opened',
  session_activated: 'Shop session started',
  session_closed: 'Shop session closed',
  cash_count_recorded: 'Cash count recorded',
  stock_count_recorded: 'Stock count recorded',
  expense_recorded: 'Expense recorded',
  'cash.custody_handed_over': 'Cash handed to custodian',
  credit_repayment_recorded: 'Credit repayment recorded',
  'operation_resolution.verify': 'Canonical check recorded',
  'operation_resolution.acknowledge': 'Owner acknowledgement recorded (not verification)',
  'operation_resolution.withdraw': 'Owner acknowledgement withdrawn',
  'local_recovery.claim_registered': 'Device recovery claim received',
};
/** Activity copy (design §7.7). Refund events use the strict refund contract; anything else is generic. */
function activityLabel(item: OwnerActivityItem): string {
  if (item.kind !== 'event') return 'Shop activity recorded';
  if (item.value.eventType.startsWith('sale.refund.')) {
    const refund = parseRefundActivity(item.value);
    return refund.success ? formatRefundActivity(refund.data) : 'Shop activity recorded';
  }
  return activityEventCopy[item.value.eventType] ?? 'Shop activity recorded';
}
function ActivityRows({ items }: { items: readonly OwnerActivityItem[] }) {
  return (
    <ol className="owner-activity-list">
      {items.map((item, i) => {
        const actor = item.kind === 'event' ? item.value.actorRole : item.actorRole;
        const time = item.kind === 'event' ? item.value.serverTime : item.serverTime;
        return (
          <li
            key={`${item.kind === 'event' ? item.value.eventType : 'unrecognised'}-${time ?? ''}-${i}`}
          >
            <span>{activityLabel(item)}</span>
            {actor && <span>{actorLabel(actor)}</span>}
            {item.kind === 'event' && item.value.actorUserId && (
              <span>Actor {item.value.actorUserId}</span>
            )}
            {item.kind === 'event' && item.value.amountCents && (
              <span>Amount {formatOwnerMoney(item.value.amountCents)}</span>
            )}
            {time && <time dateTime={time}>{formatOwnerTime(time)}</time>}
          </li>
        );
      })}
    </ol>
  );
}

// Shop Attention lives in its own workspace module; re-exported for the route and its tests.
export { OwnerAttentionPage } from './OwnerAttentionWorkspace';

function centsToRandsText(value: string) {
  const cents = BigInt(value);
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
}

export function OwnerDigitalSalePolicyControls() {
  const { account } = useAccess();
  const shopId = account?.role === 'owner' ? account.shopId : null;
  const [policy, setPolicy] = useState<OwnerDigitalSalePolicy | null>(null);
  const [ceiling, setCeiling] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  async function refresh() {
    if (!shopId) return;
    setLoading(true);
    try {
      const value = await readOwnerDigitalSalePolicy(readClient(), shopId);
      setPolicy(value);
      if (value.ceilingCents !== null) setCeiling(centsToRandsText(value.ceilingCents));
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Digital sale policy could not be loaded.');
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    if (!shopId) return;
    let live = true;
    void readOwnerDigitalSalePolicy(readClient(), shopId)
      .then((value) => {
        if (!live) return;
        setPolicy(value);
        if (value.ceilingCents !== null) setCeiling(centsToRandsText(value.ceilingCents));
        setError('');
      })
      .catch((cause: unknown) => {
        if (live)
          setError(
            cause instanceof Error ? cause.message : 'Digital sale policy could not be loaded.',
          );
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [shopId]);
  async function save(enabled: boolean) {
    if (!shopId || !policy) return;
    const prior =
      policy.ceilingCents === null
        ? 'Not configured'
        : (formatOwnerMoney(policy.ceilingCents) ?? 'Unavailable');
    const proposed = ceiling.trim();
    const consequence = enabled
      ? policy.enabled
        ? `New digital-only cash sales will immediately use a maximum of R${proposed} per sale. Existing sales are unchanged.`
        : `Digital-only cash sale recording will be enabled with a maximum of R${proposed} per sale. LUNA will not fulfil airtime or electricity through an external provider.`
      : 'New digital sale submissions will be rejected after this change. Recorded sales and cash entries remain unchanged.';
    if (
      !window.confirm(
        `Current policy: ${policy.enabled ? `Enabled up to ${prior}` : `Disabled (${prior})`}\n\n${consequence}\n\nContinue?`,
      )
    )
      return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await saveOwnerDigitalSalePolicy(readClient(), {
        shopId,
        enabled,
        ceilingRands:
          proposed || (policy.ceilingCents === null ? '' : centsToRandsText(policy.ceilingCents)),
        expectedVersion: policy.version,
      });
      setMessage(
        enabled ? 'Digital sale policy saved and active.' : 'Digital sale recording disabled.',
      );
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Digital sale policy could not be saved.');
    } finally {
      setBusy(false);
    }
  }
  const maximum =
    policy === null
      ? null
      : policy.ceilingCents === null
        ? 'Not configured'
        : (formatOwnerMoney(policy.ceilingCents) ?? 'Unavailable');
  return (
    <WorkspacePanel
      id="digital-sale-policy"
      title="Digital sale policy"
      className="luna-sales-policy"
      description="Controls digital-only cash sales such as airtime and electricity."
    >
      {loading && (
        <p className="luna-fp-inline-status" role="status">
          Loading policy…
        </p>
      )}
      {error && (
        <p className="luna-fp-inline-status" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="luna-ws-notice" role="status">
          {message}
        </p>
      )}
      {policy && (
        <div className="luna-sales-policy-body">
          <dl className="luna-fp-list">
            <InfoRow label="Status">
              <span className="luna-ws-status" data-tone={policy.enabled ? 'good' : 'neutral'}>
                {policy.enabled ? (
                  <CircleCheck aria-hidden="true" />
                ) : (
                  <CircleSlash aria-hidden="true" />
                )}
                <span>{policy.enabled ? 'Active' : 'Disabled'}</span>
              </span>
            </InfoRow>
            <InfoRow label="Current maximum">
              <span className="luna-fp-value">{maximum}</span>
            </InfoRow>
          </dl>
          <div className="luna-sales-policy-change">
            <p className="luna-fp-definition">
              Maximum applies to each digital-only sale total. Disabling blocks new digital sale
              submissions. LUNA records the sale and payment only; it does not issue airtime or
              electricity value.
            </p>
            <div className="luna-fp-field">
              <label htmlFor="digital-sale-ceiling">Maximum value per sale (R)</label>
              <input
                id="digital-sale-ceiling"
                inputMode="decimal"
                autoComplete="off"
                value={ceiling}
                onChange={(event) => setCeiling(event.currentTarget.value)}
                placeholder="Enter a maximum"
              />
            </div>
            <div className="luna-fp-actions">
              <button
                type="button"
                className="luna-ws-button luna-ws-button-primary"
                disabled={busy || loading}
                onClick={() => void save(true)}
              >
                {busy ? 'Saving…' : policy.enabled ? 'Save ceiling' : 'Set ceiling and enable'}
              </button>
              {policy.enabled && (
                <button
                  type="button"
                  className="luna-ws-button luna-ws-button-danger"
                  disabled={busy || loading}
                  onClick={() => void save(false)}
                >
                  Disable digital sales
                </button>
              )}
              <button
                type="button"
                className="luna-ws-button"
                disabled={busy || loading}
                onClick={() => void refresh()}
              >
                Refresh policy
              </button>
            </div>
          </div>
        </div>
      )}
    </WorkspacePanel>
  );
}

const salesWindows = [
  {
    param: 'TODAY',
    label: 'Current day',
    description: 'Sales in the shop session that is open now.',
  },
  {
    param: '7',
    label: 'Last 7 trading sessions',
    description: 'The 7 most recent trading sessions.',
  },
  {
    param: '30',
    label: 'Last 30 trading sessions',
    description: 'The 30 most recent trading sessions.',
  },
] as const;

function productKindLabel(kind: string | undefined) {
  return kind === 'digital_service'
    ? 'Digital'
    : kind === 'physical'
      ? 'Physical'
      : 'Type unavailable';
}

export function OwnerSalesPage() {
  const { account } = useAccess();
  const [params, setParams] = useSearchParams();
  const windowParam = params.get('window') ?? 'TODAY';
  const windowName =
    windowParam === '30'
      ? '30_TRADING_SESSIONS'
      : windowParam === '7'
        ? '7_TRADING_SESSIONS'
        : 'TODAY';
  const data = useOwnerRead('sales', windowName, (shop) =>
    ownerDashboardReads.salesWithDetails(readClient(), shop, windowName),
  );
  const selected = salesWindows.find((item) => item.param === windowParam) ?? salesWindows[0];
  // As on Financial Performance, the Owner's choice shows at once and the URL (and so the read)
  // follows as a router transition. A choice made from an older URL is ignored.
  const [choice, setChoice] = useState<{ from: string; to: string } | null>(null);
  const chosen = choice?.from === windowParam ? choice.to : selected.param;
  const chooseWindow = (param: string) => {
    setChoice({ from: windowParam, to: param });
    setParams({ window: param });
  };
  const sales = data.data;
  const offline = data.isPending && data.fetchStatus === 'paused';
  const retry = (
    <button type="button" className="luna-fp-button" onClick={() => void data.refresh()}>
      Try again
    </button>
  );
  return (
    <div className="owner-page luna-fp luna-sales">
      <OwnerPageTitle>Shop Sales</OwnerPageTitle>
      <section className="owner-card luna-panel luna-fp-head" aria-labelledby="sales-window-title">
        <h2 id="sales-window-title">Trading window</h2>
        <div className="luna-fp-controls">
          <fieldset className="luna-fp-presets">
            <legend>Show sales for</legend>
            {salesWindows.map((item) => (
              <label key={item.param} className="luna-fp-preset">
                <input
                  type="radio"
                  name="sales-window"
                  value={item.param}
                  checked={chosen === item.param}
                  onChange={() => chooseWindow(item.param)}
                />
                <span>{item.label}</span>
              </label>
            ))}
          </fieldset>
          <p className="luna-fp-hint">{selected.description}</p>
        </div>
        <div className="luna-fp-context">
          <p className="luna-fp-period">
            <span className="luna-fp-period-label">Showing</span> <strong>{selected.label}</strong>
          </p>
          {sales && (
            <p className="luna-fp-muted">
              <span className="luna-fp-chip">
                Data quality: {qualityCopy[sales.quality as keyof typeof qualityCopy] ?? 'Unknown'}
              </span>{' '}
              {account?.shopName ? `${account.shopName} · ` : ''}As of {formatOwnerTime(sales.asOf)}
              {data.isFetching ? ' · Updating…' : ''}
            </p>
          )}
          <p className="luna-fp-muted">
            <a href="#digital-sale-policy" className="luna-ws-jump">
              Digital sale policy
            </a>
          </p>
        </div>
      </section>

      {offline && (
        <StatePanel kind="offline" title="You are offline">
          <p>Sales will load when this device is back online.</p>
        </StatePanel>
      )}
      {data.isLoading && !offline && <MetricSkeleton count={3} label="Loading sales" />}
      {data.isError && !sales && (
        <StatePanel kind="failure" title="Sales could not be loaded" action={retry}>
          <p>LUNA couldn’t confirm sales for this window. Nothing is shown rather than a guess.</p>
        </StatePanel>
      )}
      {data.isError && sales && (
        <p className="luna-fp-inline-status" role="alert">
          The latest update did not load; sales shown are as of {formatOwnerTime(sales.asOf)}.{' '}
          <button type="button" className="luna-fp-link-button" onClick={() => void data.refresh()}>
            Try again
          </button>
        </p>
      )}
      {sales?.status === 'NO_CURRENT_BUSINESS_SESSION' && (
        <StatePanel
          kind="empty"
          title="No shop session is open"
          action={
            <button type="button" className="luna-fp-button" onClick={() => chooseWindow('7')}>
              Show the last 7 trading sessions
            </button>
          }
        >
          <p>
            No current business session. Current-day sales appear here once a shop session is
            opened.
          </p>
        </StatePanel>
      )}
      {sales?.status === 'NO_TRADING_SESSIONS' && (
        <StatePanel kind="empty" title="No trading sessions in this window">
          <p>No shop session was opened in this window, so there are no sales to show.</p>
        </StatePanel>
      )}
      {sales?.status === 'UNAVAILABLE' && (
        <StatePanel kind="failure" title="Sales information unavailable" action={retry}>
          <p>LUNA couldn’t confirm sales for this window. Nothing is shown rather than a guess.</p>
        </StatePanel>
      )}

      {sales?.status === 'AVAILABLE' && (
        <>
          <section aria-labelledby="sales-summary-title" className="luna-fp-summary">
            <h2 id="sales-summary-title" className="sr-only">
              Sales summary
            </h2>
            <div className="luna-fp-metrics">
              <MetricCard
                id="sales-gross-title"
                label="Gross sales"
                value={<Money cents={sales.grossSalesCents} />}
                definition="Sale totals as recorded, before corrections and refunds."
              />
              <MetricCard
                id="sales-count-title"
                label="Transactions"
                value={sales.transactionCount ?? 'Unknown'}
                definition="Sales recorded in this window."
              />
              <MetricCard
                id="sales-average-title"
                label="Average per sale"
                value={
                  sales.averageBasketDenominator === 0
                    ? 'No sales'
                    : (formatOwnerAverage(
                        sales.averageBasketNumeratorCents,
                        sales.averageBasketDenominator,
                      ) ?? 'Unknown')
                }
                definition="Gross sales per transaction, rounded."
              />
            </div>
            <p className="luna-fp-explanation owner-sales-disclosure">
              This trading-session summary uses the existing gross basis. Open{' '}
              <Link to="/owner/reports">Reports</Link> for canonical corrections and
              completed-refund adjustments.
            </p>
          </section>

          <div className="luna-ws-pair">
            <WorkspacePanel
              id="sales-payment-mix"
              title="Payment mix"
              description="How the gross sales in this window were paid."
            >
              <dl className="luna-fp-list">
                <InfoRow label="Cash">
                  <span className="luna-fp-value">
                    <Money cents={sales.cashCents} />
                  </span>
                </InfoRow>
                <InfoRow label="Card">
                  <span className="luna-fp-value">
                    <Money cents={sales.cardCents} />
                  </span>
                </InfoRow>
                <InfoRow label="Credit">
                  <span className="luna-fp-value">
                    <Money cents={sales.creditCents} />
                  </span>
                </InfoRow>
                <InfoRow label="Unallocated / tender not recorded">
                  <span className="luna-fp-value">
                    <Money cents={sales.unallocatedTenderCents} />
                  </span>
                </InfoRow>
              </dl>
            </WorkspacePanel>
            <WorkspacePanel
              id="sales-sessions"
              title="Trading sessions"
              description="Gross sales for each shop session in this window."
            >
              {sales.sessions.length === 0 ? (
                <p className="luna-fp-muted">No trading sessions in this window.</p>
              ) : (
                <dl className="luna-fp-list">
                  {sales.sessions.map((session) => (
                    <InfoRow
                      key={session.sessionId}
                      label={
                        <>
                          {session.businessDate}
                          {session.inProgress && (
                            <span className="luna-ws-status luna-ws-inline" data-tone="active">
                              In progress
                            </span>
                          )}
                        </>
                      }
                      note={`${session.transactionCount} ${session.transactionCount === 1 ? 'transaction' : 'transactions'}`}
                    >
                      <span className="luna-fp-value">
                        <Money cents={session.grossSalesCents} />
                      </span>
                    </InfoRow>
                  ))}
                </dl>
              )}
            </WorkspacePanel>
          </div>
          <div className="luna-ws-pair">
            <WorkspacePanel id="sales-top-quantity" title="Top products by quantity">
              <SalesProductTable
                label="Top products by quantity"
                measure="Quantity"
                rows={sales.topProductsByQuantity.map((product) => ({
                  id: product.productId,
                  name: product.productName,
                  kind: productKindLabel(sales.topProductKinds[product.productId]),
                  value: formatOwnerQuantity(product.quantityThousandths, product.unitCode),
                }))}
              />
            </WorkspacePanel>
            <WorkspacePanel id="sales-top-revenue" title="Top products by revenue">
              <SalesProductTable
                label="Top products by revenue"
                measure="Revenue"
                rows={sales.topProductsByRevenue.map((product) => ({
                  id: product.productId,
                  name: product.productName,
                  kind: productKindLabel(sales.topProductKinds[product.productId]),
                  value: <Money cents={product.grossSalesCents} />,
                }))}
              />
            </WorkspacePanel>
          </div>

          <WorkspacePanel
            id="sales-latest"
            title="Latest Sales"
            description="The most recent sales in this window. Open a sale for its lines, payments and corrections."
          >
            {sales.recentSales.length === 0 ? (
              <p className="luna-fp-muted">No sales recorded in this window yet.</p>
            ) : (
              <div className="owner-sales-latest">
                {sales.recentSales.map((s) => {
                  const details = sales.recentSaleDetails.find((item) => item.saleId === s.saleId);
                  const names = details?.lines.map((line) => line.name) ?? [];
                  const kinds = new Set(
                    details?.lines.map((line) => line.kind).filter(Boolean) ?? [],
                  );
                  const typeLabel =
                    kinds.size > 1
                      ? 'Mixed'
                      : kinds.has('digital_service')
                        ? 'Digital'
                        : kinds.has('physical')
                          ? 'Physical'
                          : 'Type unavailable';
                  const productSummary =
                    names.length > 1
                      ? `${names[0]} + ${names.length - 1} more`
                      : (names[0] ?? 'Product details unavailable');
                  return (
                    <article className="owner-sales-latest-row" key={s.saleId}>
                      <div className="owner-sales-latest-main">
                        <strong>{productSummary}</strong>
                        <span>
                          {typeLabel} · {actorLabel(s.actorRole)} · {formatOwnerTime(s.recordedAt)}
                        </span>
                      </div>
                      <div className="owner-sales-latest-value">
                        <strong>
                          <Money cents={s.grossCents} />
                        </strong>
                        <span>
                          {details?.paymentMethods.length
                            ? details.paymentMethods.join(' + ')
                            : 'Payment unavailable'}
                        </span>
                      </div>
                      <Link to={`/owner/reports/sale/${s.saleId}`}>Sale details</Link>
                    </article>
                  );
                })}
              </div>
            )}
          </WorkspacePanel>
        </>
      )}

      <OwnerDigitalSalePolicyControls />
    </div>
  );
}

function SalesProductTable({
  label,
  measure,
  rows,
}: {
  label: string;
  measure: string;
  rows: { id: string; name: string; kind: string; value: ReactNode }[];
}) {
  if (rows.length === 0) return <p className="luna-fp-muted">No products sold in this window.</p>;
  return (
    <div className="luna-fp-table-wrap">
      <table className="luna-fp-table luna-ws-table" aria-label={label}>
        <thead>
          <tr>
            <th scope="col">Product</th>
            <th scope="col">Type</th>
            <th scope="col" className="luna-ws-num">
              {measure}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">{row.name}</th>
              <td data-label="Type">{row.kind}</td>
              <td data-label={measure} className="luna-ws-num">
                {row.value}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function OwnerSaleDetailPage() {
  const { saleId = '' } = useParams();
  const validSaleId =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(saleId);
  const detail = useOwnerRead('sale-detail-v2', saleId, (shop) => {
    if (!validSaleId) throw new Error('Sale reference is invalid.');
    return ownerDashboardReads.saleDetailV2(readClient(), shop, saleId);
  });
  return (
    <div className="owner-page">
      <Link to="/owner/reports">Back to reports</Link>
      <OwnerPageTitle>Sale details</OwnerPageTitle>
      <ReadState loading={detail.isLoading} failed={detail.isError} />
      {detail.data && (
        <>
          <p>
            Sale {detail.data.saleId} · session {detail.data.originalSessionId}
          </p>
          <p>
            Recorded {formatOwnerTime(detail.data.recordedAt)} · {detail.data.actorRole}
          </p>
          <dl>
            <dt>Original sale gross</dt>
            <dd>
              <Money cents={detail.data.originalGrossCents} />
            </dd>
            <dt>Refund completed</dt>
            <dd>
              {detail.data.amendments.some((amendment) => amendment.refundCompleted) ? 'Yes' : 'No'}
            </dd>
          </dl>
          <Link to={`/owner/refunds?saleId=${detail.data.saleId}`}>Review refund eligibility</Link>
          <h2>Original lines</h2>
          <div className="owner-table-scroll">
            <table>
              <caption>Canonical sale lines</caption>
              <thead>
                <tr>
                  <th scope="col">Product</th>
                  <th scope="col">Quantity</th>
                  <th scope="col">Original line total</th>
                </tr>
              </thead>
              <tbody>
                {detail.data.lines.map((line) => (
                  <tr key={line.lineId}>
                    <th scope="row">
                      {line.productName} · {line.unitCode}
                    </th>
                    <td>{line.quantity}</td>
                    <td>
                      <Money cents={line.lineTotalCents} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h2>Original tenders</h2>
          <ul>
            {detail.data.tenders.map((tender) => (
              <li key={tender.paymentId}>
                {tender.method} · <Money cents={tender.amountCents} />
              </li>
            ))}
          </ul>
          <h2>Corrections and refunds</h2>
          {detail.data.amendments.length === 0 ? (
            <p>No sale amendments were recorded.</p>
          ) : (
            <ol>
              {detail.data.amendments.map((amendment) => (
                <li key={amendment.amendmentId}>
                  {amendment.kind} · event session {amendment.eventSessionId} ·{' '}
                  {formatOwnerTime(amendment.recordedAt)}
                  {amendment.kind === 'refund' && (
                    <section aria-label="Refund settlement">
                      <h3>Refund settlement</h3>
                      {amendment.refundSettlement?.settlementState === 'NOT_COMPLETED' && (
                        <p role="status">
                          Refund is not completed; settlement amounts are unavailable.
                        </p>
                      )}
                      {amendment.refundSettlement?.settlementState === 'UNKNOWN' && (
                        <p role="alert">Refund settlement is unavailable from canonical records.</p>
                      )}
                      {amendment.refundSettlement?.settlementState === 'MISMATCH' && (
                        <p role="alert">Refund settlement has conflicting canonical facts.</p>
                      )}
                      {amendment.refundSettlement?.settlementState === 'RECONCILED' && (
                        <dl>
                          <dt>Refund principal</dt>
                          <dd>
                            <Money cents={amendment.refundSettlement.principalCents!} />
                          </dd>
                          <dt>Cash payout</dt>
                          <dd>
                            <Money cents={amendment.refundSettlement.cashPayoutCents!} />
                          </dd>
                          <dt>Card payout</dt>
                          <dd>
                            <Money cents={amendment.refundSettlement.cardPayoutCents!} />
                          </dd>
                          <dt>Credit obligation reduction</dt>
                          <dd>
                            <Money cents={amendment.refundSettlement.creditReductionCents!} />
                          </dd>
                          <dt>Total settlement evidence</dt>
                          <dd>
                            <Money
                              cents={amendment.refundSettlement.totalSettlementEvidenceCents!}
                            />
                          </dd>
                          <dt>Refund completion</dt>
                          <dd>
                            Completed {formatOwnerTime(amendment.refundSettlement.completedAt!)}
                          </dd>
                        </dl>
                      )}
                      {amendment.refundSettlement &&
                        amendment.refundSettlement.settlementState !== 'NOT_COMPLETED' &&
                        amendment.refundSettlement.settlementState !== 'UNKNOWN' && (
                          <>
                            <h4>Recorded payout sources</h4>
                            {amendment.refundSettlement.payoutRows.length === 0 ? (
                              <p>No cash or card payout rows were recorded.</p>
                            ) : (
                              <ul>
                                {amendment.refundSettlement.payoutRows.map((payout) => (
                                  <li key={payout.payoutId}>
                                    {payout.method} · <Money cents={payout.amountCents} /> ·
                                    recorded {formatOwnerTime(payout.recordedAt)}
                                  </li>
                                ))}
                              </ul>
                            )}
                            <h4>Recorded credit reductions</h4>
                            {amendment.refundSettlement.creditReductionRows.length === 0 ? (
                              <p>No credit obligation reduction rows were recorded.</p>
                            ) : (
                              <ul>
                                {amendment.refundSettlement.creditReductionRows.map((reduction) => (
                                  <li key={reduction.reductionId}>
                                    <Money cents={reduction.amountCents} /> · recorded{' '}
                                    {formatOwnerTime(reduction.recordedAt)}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </>
                        )}
                      {amendment.refundSettlement === null && (
                        <p role="status">Refund settlement is unavailable.</p>
                      )}
                    </section>
                  )}
                  <ul>
                    {amendment.lines.map((line) => (
                      <li key={line.lineId}>
                        {line.role} · {line.quantity} {line.unitCode} ·{' '}
                        <Money cents={line.lineTotalCents} /> · inventory disposition{' '}
                        {line.returnDisposition ?? 'not recorded'} · inventory effect state{' '}
                        {line.inventoryEffectState}
                      </li>
                    ))}
                  </ul>
                  <p>Stock effect acknowledgement: {amendment.stockEffectAck}</p>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </div>
  );
}

function PerformancePeriod({
  label,
  date,
  data,
  loading,
  failed,
}: {
  readonly label: string;
  readonly date: string;
  readonly data: OwnerProfitabilityReportV1 | undefined;
  readonly loading: boolean;
  readonly failed: boolean;
}) {
  return (
    <section aria-label={`${label} physical trading profitability`}>
      <h3>
        {label} · {date}
      </h3>
      <ReadState loading={loading} failed={failed} />
      {data?.status === 'NO_SESSIONS_IN_PERIOD' && <p>No trading sessions in this period.</p>}
      {data?.status === 'AVAILABLE' && (
        <>
          <p>
            Physical net sales: <Money cents={data.revenue?.physicalNetSalesCents ?? null} />
          </p>
          <p>
            Digital net sales: <Money cents={data.revenue?.digitalNetSalesCents ?? null} />
          </p>
          <p>
            Physical COGS: <Money cents={data.cost?.physicalCogsCents ?? null} />
          </p>
          <p>
            Physical product gross profit:{' '}
            <Money cents={data.grossProfit?.physicalProductGrossProfitCents ?? null} /> · Excludes
            digital services
          </p>
          <p>Physical gross margin: {formatProfitabilityMargin(data)}</p>
          <p>
            Cost coverage: {data.cost?.availability ?? 'Unknown'} ·{' '}
            {data.cost?.coveredEventCount ?? 0}/{data.cost?.requiredEventCount ?? 0} required events
            covered
          </p>
          {data.cost?.missingEventCount ? (
            <p role="status">{data.cost.missingEventCount} events have missing or unknown costs.</p>
          ) : null}
          {data.quality === 'MISMATCH' && (
            <p role="alert">Financial reconciliation found conflicting facts.</p>
          )}
          {data.period.status === 'IN_PROGRESS' && <p>Period in progress; figures may change.</p>}
        </>
      )}
    </section>
  );
}

export function OwnerReportsPage() {
  return (
    <OwnerReportsWorkspace
      renderExpenseRegister={(fromDate, toDateExclusive) => (
        <OwnerExpenseRegister
          key={`${fromDate}:${toDateExclusive}`}
          fromDate={fromDate}
          toDateExclusive={toDateExclusive}
        />
      )}
      expenseCategoryLabel={(category) =>
        OWNER_EXPENSE_LABELS[category as keyof typeof OWNER_EXPENSE_LABELS] ?? category
      }
    />
  );
}

export function OwnerOffSessionOperatingExpenseForm({
  account,
}: {
  account: NonNullable<ReturnType<typeof useAccess>['account']>;
}) {
  const queryClient = useQueryClient();
  const [category, setCategory] =
    useState<(typeof OWNER_OPERATING_EXPENSE_CATEGORIES)[number]>('utilities');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [envelope, setEnvelope] = useState<ReturnType<
    typeof createOwnerOffSessionOperatingExpenseEnvelope
  > | null>(null);
  const [result, setResult] = useState<Awaited<
    ReturnType<typeof submitOwnerOffSessionOperatingExpense>
  > | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const amountCents = centsFromRands(amount);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const currentEnvelope =
        envelope ??
        createOwnerOffSessionOperatingExpenseEnvelope({
          account,
          expense: {
            categoryCode: category,
            amountCents: amountCents ?? '',
            description,
            paymentSource: 'non_till',
          },
        });
      setEnvelope(currentEnvelope);
      const next = await submitOwnerOffSessionOperatingExpense(readClient(), currentEnvelope);
      setResult(next);
      if (next.kind === 'result' && next.state === 'accepted') {
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: ownerModulePrefix(
              account.shopId,
              account.authGeneration,
              'expense-register-v3',
            ),
          }),
          queryClient.invalidateQueries({
            queryKey: ownerModulePrefix(account.shopId, account.authGeneration, 'reports-cash-v5'),
          }),
        ]);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'expense_submission_failed');
    } finally {
      setSubmitting(false);
    }
  }

  function resetForNextExpense() {
    setEnvelope(null);
    setResult(null);
    setError(null);
    setAmount('');
    setDescription('');
  }

  const accepted = result?.kind === 'result' && result.state === 'accepted';
  return (
    <WorkspacePanel
      id="cash-off-session-expense"
      title="Record expense without a trading session"
      className="luna-cash-form-panel"
      description="Owner non-till operating expenses only, such as a bill paid by bank transfer. The accounting date is assigned by the server when accepted. The recording timestamp is shown separately."
    >
      {result ? (
        <div
          className="luna-cash-result"
          data-outcome={accepted ? 'accepted' : 'rejected'}
          role={accepted ? 'status' : 'alert'}
        >
          {result.kind === 'result' ? (
            <>
              <p className="luna-cash-result-title">
                {result.state === 'accepted'
                  ? 'Expense recorded.'
                  : `Expense result: ${result.code}.`}
                {result.replayed ? ' Exact replay returned the original result.' : ''}
              </p>
              {result.state === 'accepted' && (
                <p>
                  Off-session · accounting date {result.businessDate} · recorded{' '}
                  {formatOwnerTime(result.recordedAt)} · non-till
                </p>
              )}
              {result.state === 'accepted' && (
                <p>
                  {OWNER_EXPENSE_LABELS[envelope?.payload.categoryCode ?? category]} ·{' '}
                  <Money cents={envelope?.payload.amountCents ?? amountCents ?? '0'} /> ·{' '}
                  {envelope?.payload.description ?? description}
                </p>
              )}
            </>
          ) : (
            <p className="luna-cash-result-title">
              Operation ID conflict. This expense was not changed.
            </p>
          )}
          <div className="luna-fp-actions">
            <button type="button" className="luna-ws-button" onClick={resetForNextExpense}>
              Record another expense
            </button>
          </div>
        </div>
      ) : (
        <form className="luna-cash-form" onSubmit={submit}>
          <div className="luna-cash-fields">
            <label className="luna-cash-field">
              <span>Operating category</span>
              <select
                value={category}
                disabled={envelope !== null}
                onChange={(event) =>
                  setCategory(
                    event.target.value as (typeof OWNER_OPERATING_EXPENSE_CATEGORIES)[number],
                  )
                }
              >
                {OWNER_OPERATING_EXPENSE_CATEGORIES.map((item) => (
                  <option key={item} value={item}>
                    {OWNER_EXPENSE_LABELS[item]}
                  </option>
                ))}
              </select>
            </label>
            <label className="luna-cash-field">
              <span>Amount</span>
              <input
                inputMode="decimal"
                value={amount}
                readOnly={envelope !== null}
                onChange={(event) => setAmount(event.target.value)}
                required
                aria-describedby="off-session-expense-amount-help"
              />
            </label>
            <label className="luna-cash-field luna-cash-field-wide">
              <span>Description</span>
              <input
                value={description}
                readOnly={envelope !== null}
                onChange={(event) => setDescription(event.target.value)}
                required
                maxLength={200}
              />
            </label>
          </div>
          <p id="off-session-expense-amount-help" className="luna-fp-muted luna-cash-hint">
            Enter a positive amount in rand; the expense is stored in exact cents.
          </p>
          <p className="luna-cash-fixed">Payment source: non-till</p>
          <p className="luna-fp-muted">No trading session or till cash movement is created.</p>
          {error && (
            <p className="luna-cash-error" role="alert">
              {error}
            </p>
          )}
          <div className="luna-fp-actions">
            <button
              type="submit"
              className="luna-ws-button luna-ws-button-primary"
              disabled={
                submitting ||
                (envelope === null && (amountCents === null || description.trim().length === 0))
              }
            >
              {submitting ? 'Recording…' : 'Record off-session expense'}
            </button>
          </div>
        </form>
      )}
    </WorkspacePanel>
  );
}

const OWNER_EXPENSE_LABELS: Record<(typeof OWNER_OPERATING_EXPENSE_CATEGORIES)[number], string> = {
  purchase_transport: 'Purchase transport',
  utilities: 'Utilities',
  repairs_maintenance: 'Repairs and maintenance',
  supplies: 'Supplies',
  bank_charges: 'Bank charges',
  other: 'Other',
  rent: 'Rent',
  wages: 'Wages',
  security: 'Security',
  communications: 'Communications',
};

export function OwnerOperatingExpenseForm({
  account,
  sessionId,
  sessionState,
  businessDate,
}: {
  account: NonNullable<ReturnType<typeof useAccess>['account']>;
  sessionId: string;
  sessionState: 'OPEN' | 'ACTIVE' | 'CLOSING' | 'CLOSED';
  /** The session's shop business date, shown instead of its identifier. */
  businessDate?: string;
}) {
  const queryClient = useQueryClient();
  const [category, setCategory] =
    useState<(typeof OWNER_OPERATING_EXPENSE_CATEGORIES)[number]>('utilities');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [paymentSource, setPaymentSource] = useState<'till_cash' | 'non_till'>('non_till');
  const [envelope, setEnvelope] = useState<ReturnType<
    typeof createOwnerOperatingExpenseEnvelope
  > | null>(null);
  const [result, setResult] = useState<Awaited<
    ReturnType<typeof submitOwnerOperatingExpense>
  > | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const amountCents = centsFromRands(amount);
  const canStart = sessionState === 'ACTIVE' || sessionState === 'CLOSING';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const currentEnvelope =
        envelope ??
        createOwnerOperatingExpenseEnvelope({
          account,
          sessionId,
          expense: {
            categoryCode: category,
            amountCents: amountCents ?? '',
            description,
            paymentSource,
          },
        });
      setEnvelope(currentEnvelope);
      const next = await submitOwnerOperatingExpense(readClient(), currentEnvelope);
      setResult(next);
      if (next.kind === 'result' && next.state === 'accepted') {
        // A till-cash expense changes expected cash, so the cash readers refresh with the register.
        await Promise.all(
          (['expense-register-v3', 'cash', 'reports-cash-v5'] as const).map((module) =>
            queryClient.invalidateQueries({
              queryKey: ownerModulePrefix(account.shopId, account.authGeneration, module),
            }),
          ),
        );
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'expense_submission_failed');
    } finally {
      setSubmitting(false);
    }
  }

  function resetForNextExpense() {
    setEnvelope(null);
    setResult(null);
    setError(null);
    setAmount('');
    setDescription('');
  }

  const accepted = result?.kind === 'result' && result.state === 'accepted';
  const stateLabel = { OPEN: 'open', ACTIVE: 'trading', CLOSING: 'closing', CLOSED: 'closed' }[
    sessionState
  ];
  return (
    <WorkspacePanel
      id="cash-session-expense"
      title="Record operating expense"
      className="luna-cash-form-panel"
      description="Paid from the till: the expense reduces expected cash for this session. Paid another way (non-till): it is recorded as an expense only, with no cash movement. Recorded expenses are immutable records; corrections are made in the expense register."
    >
      <p className="luna-cash-fixed">
        Session: {businessDate ? `${formatBusinessDate(businessDate)} · ${stateLabel}` : stateLabel}
      </p>
      {!canStart && (
        <p className="luna-fp-muted" role="status">
          A current ACTIVE or CLOSING session is required.
        </p>
      )}
      {result ? (
        <div
          className="luna-cash-result"
          data-outcome={accepted ? 'accepted' : 'rejected'}
          role={accepted ? 'status' : 'alert'}
        >
          {result.kind === 'result' ? (
            <p className="luna-cash-result-title">
              {result.state === 'accepted'
                ? 'Expense recorded.'
                : `Expense result: ${result.code}.`}
              {result.replayed ? ' Exact replay returned the original result.' : ''}
            </p>
          ) : (
            <p className="luna-cash-result-title">
              Operation ID conflict. This expense was not changed.
            </p>
          )}
          <div className="luna-fp-actions">
            <button type="button" className="luna-ws-button" onClick={resetForNextExpense}>
              Record another expense
            </button>
          </div>
        </div>
      ) : (
        <form className="luna-cash-form" onSubmit={submit}>
          <div className="luna-cash-fields">
            <label className="luna-cash-field">
              <span>Category</span>
              <select
                value={category}
                disabled={Boolean(envelope) || submitting}
                onChange={(event) => setCategory(event.target.value as typeof category)}
              >
                {OWNER_OPERATING_EXPENSE_CATEGORIES.map((code) => (
                  <option key={code} value={code}>
                    {OWNER_EXPENSE_LABELS[code]}
                  </option>
                ))}
              </select>
            </label>
            <label className="luna-cash-field">
              <span>Amount</span>
              <input
                inputMode="decimal"
                value={amount}
                disabled={Boolean(envelope) || submitting}
                onChange={(event) => setAmount(event.target.value)}
                required
              />
            </label>
            <label className="luna-cash-field">
              <span>Payment source</span>
              <select
                value={paymentSource}
                disabled={Boolean(envelope) || submitting}
                onChange={(event) => setPaymentSource(event.target.value as typeof paymentSource)}
              >
                <option value="non_till">Non-till payment</option>
                <option value="till_cash">Till cash</option>
              </select>
            </label>
            <label className="luna-cash-field luna-cash-field-wide">
              <span>Description</span>
              <input
                maxLength={200}
                value={description}
                disabled={Boolean(envelope) || submitting}
                onChange={(event) => setDescription(event.target.value)}
                required
              />
            </label>
          </div>
          {error && (
            <p className="luna-cash-error" role="alert">
              Submission status is uncertain. Retry this same operation to receive its exact result.
              ({error})
            </p>
          )}
          <div className="luna-fp-actions">
            <button
              type="submit"
              className="luna-ws-button luna-ws-button-primary"
              disabled={!canStart || !amountCents || !description.trim() || submitting}
            >
              {submitting ? 'Submitting…' : envelope ? 'Retry same submission' : 'Record expense'}
            </button>
          </div>
        </form>
      )}
    </WorkspacePanel>
  );
}

export function OwnerStockRoutePage() {
  const [searchParams] = useSearchParams();
  // Procurement is retired from the navigation. Its page stays reachable (by link from Receive stock) so earlier
  // purchase orders can be finished and reviewed.
  const stockViews = ['overview', 'products', 'receive', 'reconciliation', 'costing'] as const;
  const requested = searchParams.get('view');
  const view =
    requested === 'procurement'
      ? ('procurement' as const)
      : (stockViews.find((item) => item === requested) ?? 'overview');
  return (
    <div className="owner-page owner-stock-route luna-fp luna-stock">
      <OwnerPageTitle>Shop Stock</OwnerPageTitle>
      <nav className="owner-stock-navigation" aria-label="Stock sections">
        {stockViews.map((item) => (
          <Link
            key={item}
            to={`/owner/stock?view=${item}`}
            preventScrollReset
            aria-current={view === item ? 'page' : undefined}
            className={view === item ? 'owner-stock-navigation-active' : ''}
          >
            {item === 'receive' ? 'Receive stock' : item[0]!.toUpperCase() + item.slice(1)}
          </Link>
        ))}
      </nav>
      <p className="owner-stock-context luna-ws-intro">
        {view === 'overview' && 'Current stock position, selling risk and integrity.'}
        {view === 'products' && 'Manage stock visibility, thresholds and opening quantities.'}
        {view === 'receive' &&
          'Add stock that has arrived and say what it cost. No supplier or order needed.'}
        {view === 'procurement' &&
          'Earlier purchase orders: finish receiving them and review their history.'}
        {view === 'reconciliation' && 'Review submitted differences and inventory exceptions.'}
        {view === 'costing' && 'Review stock valuation and guided acquisition-cost setup.'}
      </p>
      {view === 'overview' ? <OwnerStockSummary /> : null}
      {view === 'costing' ? (
        <OwnerCostingRoute />
      ) : (
        <ExistingStock showTitle={false} section={view} />
      )}
    </div>
  );
}
function OwnerCostingRoute() {
  const valuation = useOwnerRead('stock', 'valuation', (shop) =>
    ownerDashboardReads.inventoryValuationV1(readClient(), shop),
  );
  const valuationError = valuation.isError ? valuation.error : null;
  useEffect(() => {
    if (valuationError)
      logReaderFailure('owner_inventory_valuation_v1', readerDiagnostic(valuationError));
  }, [valuationError]);
  return (
    <ExistingStock
      showTitle={false}
      section="costing"
      costingValuation={{
        data: valuation.data,
        loading: valuation.isLoading,
        failed: valuation.isError,
        diagnostic: valuation.isError ? readerDiagnostic(valuation.error) : null,
        retry: () => valuation.refresh(),
      }}
    />
  );
}

function OwnerStockSummary() {
  const data = useOwnerRead('stock', null, (shop) => ownerDashboardReads.stock(readClient(), shop));
  const d = data.data;
  const offline = data.isPending && data.fetchStatus === 'paused';
  const retry = (
    <button type="button" className="luna-fp-button" onClick={() => void data.refresh()}>
      Try again
    </button>
  );
  const count = (value: number | null) => (value === null ? 'Unavailable' : value);
  if (offline)
    return (
      <StatePanel kind="offline" title="You are offline">
        <p>The stock summary will load when this device is back online.</p>
      </StatePanel>
    );
  if (data.isLoading) return <MetricSkeleton count={4} label="Loading stock summary" />;
  if ((data.isError && !d) || d?.status === 'UNAVAILABLE')
    return (
      <StatePanel kind="failure" title="Stock summary unavailable" action={retry}>
        <p>LUNA couldn’t confirm the stock position. No counts are shown rather than zero.</p>
      </StatePanel>
    );
  if (!d || d.status !== 'AVAILABLE') return null;
  const counts = d.counts;
  return (
    <section className="luna-stock-overview" aria-labelledby="stock-overview-title">
      <h2 id="stock-overview-title" className="sr-only">
        Stock at a glance
      </h2>
      {data.isError && (
        <p className="luna-fp-inline-status" role="alert">
          The latest update did not load; the summary shown is as of {formatOwnerTime(d.asOf)}.{' '}
          <button type="button" className="luna-fp-link-button" onClick={() => void data.refresh()}>
            Try again
          </button>
        </p>
      )}
      <p className="luna-fp-muted luna-stock-context-line">
        <span className="luna-fp-chip">Data quality: {qualityCopy[d.quality]}</span> Stock record
        updated {formatOwnerTime(d.sourceAsOf)}
      </p>
      {counts && counts.physical === 0 ? (
        <StatePanel
          kind="empty"
          title="No stocked products yet"
          action={
            <>
              <Link className="luna-fp-button" to="/owner/catalogue">
                Open Catalogue
              </Link>
              <Link className="luna-ws-button" to="/owner/stock?view=products">
                Products
              </Link>
            </>
          }
        >
          <p>
            Add physical products in the Catalogue and record their opening stock. Selling risks and
            stock exceptions will appear here once products are tracked.
          </p>
        </StatePanel>
      ) : counts ? (
        <div className="luna-fp-metrics">
          <MetricCard
            id="stock-physical-title"
            label="Physical products"
            value={counts.physical}
            definition={`${counts.active} active · ${counts.inactive} inactive`}
          />
          <MetricCard
            id="stock-out-title"
            label="Out of stock"
            value={counts.outOfStock}
            definition="Active, sellable products with opening stock recorded and none expected now."
          />
          <MetricCard
            id="stock-low-title"
            label="Low stock"
            value={counts.lowStock}
            definition={`At or below their low-stock level · ${counts.missingThreshold} without a level set.`}
          />
          <MetricCard
            id="stock-opening-title"
            label="Opening stock needed"
            value={counts.notInitialized}
            definition="Active products without a recorded opening quantity."
          />
        </div>
      ) : null}
      <div className="luna-ws-pair">
        <WorkspacePanel
          id="stock-exceptions"
          title="Stock exceptions"
          description="Differences and deliveries that need a decision or follow-up."
        >
          <dl className="luna-fp-list">
            <InfoRow label="Count decisions waiting">
              <span className="luna-fp-value">{count(d.reconciliationRequiredCount)}</span>
            </InfoRow>
            <InfoRow label="Unresolved differences">
              <span className="luna-fp-value">{count(d.unresolvedDiscrepancyCount)}</span>
            </InfoRow>
            <InfoRow label="Receiving exceptions">
              <span className="luna-fp-value">{count(d.receivingExceptionCount)}</span>
            </InfoRow>
            <InfoRow label="Stock still due from orders">
              <span className="luna-fp-value">
                {d.inTransitThousandths === null
                  ? 'Unavailable'
                  : d.inTransitThousandths === '0'
                    ? 'None'
                    : 'Expected'}
              </span>
            </InfoRow>
          </dl>
          <div className="luna-fp-actions">
            <Link className="luna-ws-button" to="/owner/stock?view=reconciliation">
              Review stock exceptions
            </Link>
            <Link
              className="luna-ws-button"
              to="/owner/stock?view=procurement&procurement=deliveries"
            >
              Deliveries
            </Link>
          </div>
        </WorkspacePanel>
        <WorkspacePanel
          id="stock-health"
          title="Operational health"
          description="How complete and current the stock record is."
        >
          <dl className="luna-fp-list">
            <InfoRow label="Integrity">
              <span className="luna-fp-value">{qualityCopy[d.quality]}</span>
            </InfoRow>
            <InfoRow label="Count state">
              <span className="luna-fp-value">
                {d.countState ? stockCountCopy[d.countState] : 'Not confirmed'}
              </span>
            </InfoRow>
            <InfoRow label="Last updated">
              <span className="luna-fp-value">{formatOwnerTime(d.sourceAsOf)}</span>
            </InfoRow>
            <InfoRow
              label="Unsynced device activity"
              note={
                d.possibleUnsynced
                  ? 'A device may still hold stock work that has not reached LUNA.'
                  : undefined
              }
            >
              <span className="luna-fp-value">
                {d.possibleUnsynced === null
                  ? 'Not reported'
                  : d.possibleUnsynced
                    ? 'Possible'
                    : 'None reported'}
              </span>
            </InfoRow>
          </dl>
          <div className="luna-fp-actions">
            <Link className="luna-ws-button" to="/owner/stock?view=products">
              Review products
            </Link>
          </div>
        </WorkspacePanel>
      </div>
    </section>
  );
}

/** A reader's loading, failure and stale states inside a Cash panel; never an empty result. */
function CashPanelReadState({
  read,
  name,
}: {
  read: {
    data?: { asOf: string } | undefined;
    isLoading: boolean;
    isError: boolean;
    refresh: () => unknown;
  };
  name: string;
}) {
  const retry = (
    <button type="button" className="luna-fp-link-button" onClick={() => void read.refresh()}>
      Try again
    </button>
  );
  if (read.isLoading)
    return (
      <p className="luna-fp-inline-status" role="status">
        Loading {name}…
      </p>
    );
  if (read.isError && !read.data)
    return (
      <p className="luna-cash-error" role="alert">
        {name[0]!.toUpperCase() + name.slice(1)} couldn’t be loaded. This does not mean there is
        none. {retry}
      </p>
    );
  if (read.isError && read.data)
    return (
      <p className="luna-fp-inline-status" role="alert">
        The latest update did not load; this is as of {formatOwnerTime(read.data.asOf)}. {retry}
      </p>
    );
  return null;
}

export function OwnerLastVerifiedCash() {
  const data = useOwnerRead('last-verified-cash-v1', null, (shop) =>
    ownerDashboardReads.lastVerifiedCashV1(readClient(), shop),
  );
  const verified = data.data?.availability === 'AVAILABLE' ? data.data : null;
  return (
    <WorkspacePanel
      id="cash-last-verified"
      title="Last verified cash"
      description="Definition: latest effective count from a normally closed session; exception closes are excluded."
      actions={
        data.data ? (
          <span className="luna-fp-muted luna-cash-asof">
            As of {formatOwnerTime(data.data.asOf)}
          </span>
        ) : undefined
      }
    >
      <CashPanelReadState read={data} name="last verified cash" />
      {data.data?.availability === 'NO_VERIFIED_CASH' ? (
        <p className="luna-cash-empty" role="status">
          No normal closed session has a verified cash count.
        </p>
      ) : verified ? (
        <div className="luna-cash-verified">
          <p className="luna-cash-verified-amount">
            <span className="luna-fp-period-label">Counted cash</span>
            <span className="luna-fp-value luna-fp-value-large">
              <Money cents={verified.countedCashCents} />
            </span>
          </p>
          <dl className="luna-fp-list">
            <InfoRow label="Business date">
              <span className="luna-fp-value">{formatBusinessDate(verified.businessDate)}</span>
            </InfoRow>
            <InfoRow label="Session closed">
              <span className="luna-fp-value">{formatOwnerTime(verified.sessionClosedAt)}</span>
            </InfoRow>
            <InfoRow label="Count recorded">
              <span className="luna-fp-value">{formatOwnerTime(verified.countedAt)}</span>
            </InfoRow>
            <InfoRow label="Expected cash at count">
              <span className="luna-fp-value">
                {verified.expectedCashCents === null ? (
                  'Unknown: no verified cash basis'
                ) : (
                  <Money cents={verified.expectedCashCents} />
                )}
              </span>
            </InfoRow>
            <InfoRow label="Difference">
              <span className="luna-fp-value">
                {verified.varianceCents === null
                  ? 'Unknown: no verified cash basis'
                  : cashDifference(verified.varianceCents).text}
              </span>
            </InfoRow>
            <InfoRow label="Cash basis">
              <span className="luna-fp-value">{cashBasisSourceLabel(verified.basisSource)}</span>
            </InfoRow>
          </dl>
        </div>
      ) : null}
    </WorkspacePanel>
  );
}

const CLOSE_MODE_COPY = { normal: 'Normal close', exception: 'Exception close' } as const;
const CASH_CLOSE_COPY = {
  satisfied: 'Cash count recorded',
  missing_excepted: 'Closed without a cash count',
} as const;
const STOCK_CLOSE_COPY = {
  satisfied: 'Stock count recorded',
  grandfathered_exempt: 'Stock count not required',
  missing_excepted: 'Closed without a stock count',
} as const;
const HISTORY_REVIEW_COPY = {
  NOT_COUNTED: 'No count to review',
  NOT_APPLICABLE: 'Not needed',
  OPEN: 'Not reviewed',
  CLOSED: 'Reviewed',
} as const;

export function OwnerSessionHistory() {
  const [cursors, setCursors] = useState<OwnerSessionHistoryV1['nextCursor'][]>([null]);
  const cursor = cursors[cursors.length - 1] ?? null;
  const data = useOwnerRead('session-history-v1', { limit: 25, cursor }, (shop) =>
    ownerDashboardReads.sessionHistoryV1(readClient(), shop, 25, cursor),
  );
  const page = data.data;
  return (
    <WorkspacePanel
      id="cash-session-history"
      title="Session history"
      description="Cash figures for each session, newest first. Each row belongs to its own session; missing counts are unavailable, not zero."
      actions={
        page ? (
          <span className="luna-fp-muted luna-cash-asof">As of {formatOwnerTime(page.asOf)}</span>
        ) : undefined
      }
    >
      <CashPanelReadState read={data} name="session history" />
      {page && page.items.length === 0 ? (
        <p className="luna-cash-empty" role="status">
          No sessions recorded.
        </p>
      ) : null}
      {page && page.items.length > 0 && (
        <div className="luna-fp-table-wrap">
          <table className="luna-fp-table luna-cash-history-table">
            <caption className="sr-only">
              Business date, close and cash count facts for each session. Missing counts are
              unavailable, not zero.
            </caption>
            <thead>
              <tr>
                <th scope="col">Business date</th>
                <th scope="col">Close</th>
                <th scope="col">Cash basis</th>
                <th scope="col" className="luna-ws-num">
                  Expected
                </th>
                <th scope="col" className="luna-ws-num">
                  Counted
                </th>
                <th scope="col">Difference</th>
                <th scope="col">Review</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((row) => (
                <tr key={row.sessionId} data-open={row.state !== 'CLOSED' || undefined}>
                  <th scope="row">
                    {formatBusinessDate(row.businessDate)}
                    <span className="luna-fp-row-note">
                      {SESSION_STATE_COPY[row.state]}
                      {row.closedAt ? ` · ${formatOwnerTime(row.closedAt)}` : ''}
                    </span>
                    {row.state !== 'CLOSED' && (
                      <span className="luna-fp-row-note luna-cash-warn">
                        Still open · not final
                      </span>
                    )}
                  </th>
                  <td data-label="Close">
                    <span className="luna-cash-cell-main">
                      {row.closeMode ? CLOSE_MODE_COPY[row.closeMode] : 'Not closed'}
                    </span>
                    {row.cashCloseStatus && (
                      <span className="luna-fp-row-note">
                        {CASH_CLOSE_COPY[row.cashCloseStatus]}
                      </span>
                    )}
                    {row.missingCount && (
                      <span className="luna-fp-row-note luna-cash-warn">Cash count missing</span>
                    )}
                    {row.stockCloseStatus && (
                      <span className="luna-fp-row-note">
                        {STOCK_CLOSE_COPY[row.stockCloseStatus]}
                      </span>
                    )}
                  </td>
                  <td data-label="Cash basis">{cashBasisSourceLabel(row.basisSource)}</td>
                  <td data-label="Expected" className="luna-ws-num">
                    {row.expectedCashCents === null ? (
                      'Unavailable'
                    ) : (
                      <Money cents={row.expectedCashCents} />
                    )}
                  </td>
                  <td data-label="Counted" className="luna-ws-num">
                    {row.countedCashCents === null ? (
                      'Not counted'
                    ) : (
                      <Money cents={row.countedCashCents} />
                    )}
                  </td>
                  <td data-label="Difference">
                    {row.varianceCents === null
                      ? 'Not recorded'
                      : cashDifference(row.varianceCents).text}
                  </td>
                  <td data-label="Review">{HISTORY_REVIEW_COPY[row.reviewState]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="luna-fp-actions luna-cash-pager">
        {cursors.length > 1 && (
          <button
            type="button"
            className="luna-ws-button"
            onClick={() => setCursors((items) => items.slice(0, -1))}
          >
            Previous page
          </button>
        )}
        <button
          type="button"
          className="luna-ws-button"
          disabled={!page?.hasMore || data.isLoading}
          onClick={() => {
            if (page?.nextCursor) setCursors((items) => [...items, page.nextCursor]);
          }}
        >
          Show older sessions
        </button>
        {cursors.length > 1 && <span className="luna-fp-muted">Page {cursors.length}</span>}
      </div>
    </WorkspacePanel>
  );
}

function OwnerExpenseCorrectionForm({
  account,
  expense,
  onAccepted,
}: {
  account: NonNullable<ReturnType<typeof useAccess>['account']>;
  expense: OwnerExpenseRegisterV3['items'][number];
  onAccepted: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [correctionType, setCorrectionType] =
    useState<(typeof OWNER_EXPENSE_CORRECTION_TYPES)[number]>('erroneous_reversal');
  const [correctedAmount, setCorrectedAmount] = useState('');
  const [correctedCategory, setCorrectedCategory] =
    useState<(typeof OWNER_OPERATING_EXPENSE_CATEGORIES)[number]>('utilities');
  const [reason, setReason] = useState('');
  const [envelope, setEnvelope] = useState<ReturnType<
    typeof createOwnerExpenseCorrectionEnvelope
  > | null>(null);
  const [result, setResult] = useState<Awaited<
    ReturnType<typeof submitOwnerExpenseCorrection>
  > | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const correctedAmountCents = centsFromRands(correctedAmount);

  function reset() {
    setOpen(false);
    setEnvelope(null);
    setResult(null);
    setError(null);
    setReason('');
    setCorrectedAmount('');
    setCorrectionType('erroneous_reversal');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const payload =
        correctionType === 'amount_correction'
          ? {
              originalExpenseId: expense.expenseId,
              correctionType,
              reason,
              correctedAmountCents: correctedAmountCents ?? '',
            }
          : correctionType === 'category_correction'
            ? {
                originalExpenseId: expense.expenseId,
                correctionType,
                reason,
                correctedCategoryCode: correctedCategory,
              }
            : { originalExpenseId: expense.expenseId, correctionType, reason };
      const currentEnvelope =
        envelope ?? createOwnerExpenseCorrectionEnvelope({ account, correction: payload });
      setEnvelope(currentEnvelope);
      const next = await submitOwnerExpenseCorrection(readClient(), currentEnvelope);
      setResult(next);
      if (next.kind === 'result' && next.state === 'accepted') await onAccepted();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'expense_correction_failed');
    } finally {
      setSubmitting(false);
    }
  }

  if (!open)
    return (
      <button type="button" onClick={() => setOpen(true)}>
        Correct expense
      </button>
    );
  return (
    <div>
      <strong>BOOKKEEPING CORRECTION</strong>
      <p>This changes the expense record for accounting. It does not mean money was received.</p>
      <p>Money received: no. Actual refund controls are not available here.</p>
      <p>
        Immutable original: {expense.businessDate} · {expense.categoryLabel} ·{' '}
        <Money cents={expense.amountCents} /> · {expense.description}
      </p>
      {result ? (
        <div role={result.kind === 'result' && result.state === 'accepted' ? 'status' : 'alert'}>
          {result.kind === 'conflict' ? (
            <p>Conflict: this operation ID was already used with different correction details.</p>
          ) : (
            <>
              <p>
                {result.state === 'accepted'
                  ? 'Correction accepted.'
                  : `Correction ${result.state}: ${result.code}.`}
                {result.replayed ? ' Exact replay returned the original result.' : ''}
              </p>
              {result.state === 'accepted' && (
                <p>Bookkeeping correction recorded. No money was received.</p>
              )}
            </>
          )}
          <button type="button" onClick={reset}>
            Close correction
          </button>
        </div>
      ) : (
        <form onSubmit={submit}>
          <label>
            Correction type{' '}
            <select
              value={correctionType}
              disabled={envelope !== null}
              onChange={(event) =>
                setCorrectionType(
                  event.target.value as (typeof OWNER_EXPENSE_CORRECTION_TYPES)[number],
                )
              }
            >
              <option value="erroneous_reversal">Erroneous expense reversal</option>
              <option value="duplicate_reversal">Duplicate expense reversal</option>
              <option value="category_correction">Incorrect category</option>
              <option value="amount_correction">Incorrect amount</option>
            </select>
          </label>
          {correctionType === 'category_correction' && (
            <label>
              Correct category{' '}
              <select
                value={correctedCategory}
                disabled={envelope !== null}
                onChange={(event) =>
                  setCorrectedCategory(
                    event.target.value as (typeof OWNER_OPERATING_EXPENSE_CATEGORIES)[number],
                  )
                }
              >
                {OWNER_OPERATING_EXPENSE_CATEGORIES.map((code) => (
                  <option key={code} value={code}>
                    {OWNER_EXPENSE_LABELS[code]}
                  </option>
                ))}
              </select>
            </label>
          )}
          {correctionType === 'amount_correction' && (
            <label>
              Correct amount (R){' '}
              <input
                inputMode="decimal"
                value={correctedAmount}
                readOnly={envelope !== null}
                onChange={(event) => setCorrectedAmount(event.target.value)}
                required
              />
            </label>
          )}
          <label>
            Reason{' '}
            <textarea
              value={reason}
              readOnly={envelope !== null}
              onChange={(event) => setReason(event.target.value)}
              minLength={1}
              maxLength={200}
              required
            />
          </label>
          <p>
            Proposed effective result:{' '}
            {correctionType === 'erroneous_reversal' || correctionType === 'duplicate_reversal' ? (
              <>R0.00 · expense reversed</>
            ) : correctionType === 'category_correction' ? (
              <>
                <Money cents={expense.amountCents} /> · {OWNER_EXPENSE_LABELS[correctedCategory]}
              </>
            ) : correctedAmountCents ? (
              <>
                <Money cents={correctedAmountCents} /> · {expense.categoryLabel}
              </>
            ) : (
              'Enter a positive corrected amount.'
            )}
          </p>
          {error && (
            <p role="alert">
              {error === 'authorization_denied'
                ? 'Correction denied. Active Owner access is required.'
                : error}
            </p>
          )}
          <button
            type="submit"
            disabled={
              submitting ||
              (envelope === null &&
                (reason.trim().length === 0 ||
                  (correctionType === 'amount_correction' && correctedAmountCents === null)))
            }
          >
            {submitting
              ? 'Saving…'
              : envelope
                ? 'Retry same correction'
                : 'Confirm bookkeeping correction'}
          </button>{' '}
          <button type="button" disabled={submitting} onClick={reset}>
            Cancel
          </button>
        </form>
      )}
    </div>
  );
}

function OwnerExpenseRegister({
  fromDate,
  toDateExclusive,
}: {
  fromDate: string;
  toDateExclusive: string;
}) {
  const access = useAccess();
  const queryClient = useQueryClient();
  const account = access.account;
  const [category, setCategory] = useState('');
  const [paymentSource, setPaymentSource] = useState('');
  const [cursors, setCursors] = useState<OwnerExpenseRegisterV3['nextCursor'][]>([null]);
  const cursor = cursors[cursors.length - 1] ?? null;
  const filters = {
    fromDate,
    toDateExclusive,
    category: category || null,
    paymentSource:
      paymentSource === 'till_cash' || paymentSource === 'non_till' ? paymentSource : null,
    limit: 50,
    cursor,
  } as const;
  const data = useOwnerRead('expense-register-v3', filters, (shop) =>
    ownerDashboardReads.expenseRegisterV3(readClient(), shop, filters),
  );
  const page = data.data;
  return (
    <section
      className="owner-card luna-panel luna-fp-panel luna-reports-register"
      aria-labelledby="expense-register-heading"
    >
      <h2 id="expense-register-heading">Expense register</h2>
      <p className="luna-fp-panel-description">
        Original expense facts remain visible. Accepted bookkeeping corrections appear beside their
        original and affect the correction accounting period. Business dates {fromDate} to{' '}
        {lastIncludedDate(toDateExclusive)}.
      </p>
      <div className="luna-reports-register-filters">
        <label>
          Category{' '}
          <select
            value={category}
            onChange={(event) => {
              setCategory(event.target.value);
              setCursors([null]);
            }}
          >
            <option value="">All categories</option>
            <option value="purchase_payment">Purchase payment</option>
            <option value="purchase_transport">Purchase transport</option>
            <option value="utilities">Utilities</option>
            <option value="repairs_maintenance">Repairs and maintenance</option>
            <option value="supplies">Supplies</option>
            <option value="bank_charges">Bank charges</option>
            <option value="rent">Rent</option>
            <option value="wages">Wages</option>
            <option value="security">Security</option>
            <option value="communications">Communications</option>
            <option value="other">Other</option>
          </select>
        </label>{' '}
        <label>
          Payment source{' '}
          <select
            value={paymentSource}
            onChange={(event) => {
              setPaymentSource(event.target.value);
              setCursors([null]);
            }}
          >
            <option value="">All sources</option>
            <option value="till_cash">Till cash</option>
            <option value="non_till">Non-till</option>
          </select>
        </label>
      </div>
      {data.isLoading && (
        <p className="luna-fp-inline-status" role="status">
          Loading expenses…
        </p>
      )}
      {data.isError && (
        <div className="luna-ws-inline-state" data-kind="failure" role="alert">
          <h3>{page ? 'The latest update did not load' : 'Expenses couldn’t be loaded'}</h3>
          <p>
            {page
              ? 'The expenses below may be out of date.'
              : 'This does not mean there were no expenses.'}
          </p>
          <button type="button" className="luna-fp-button" onClick={() => void data.refresh()}>
            Try again
          </button>
        </div>
      )}
      {!data.isError && page?.items.length === 0 && (
        <p className="luna-fp-muted">No expenses match this period and filter.</p>
      )}
      {page && page.items.length > 0 && (
        <div className="luna-fp-table-wrap">
          <table className="luna-fp-table">
            <caption className="sr-only">{page.definition}</caption>
            <thead>
              <tr>
                <th>Recorded</th>
                <th>Category</th>
                <th>Payment source</th>
                <th>Amount</th>
                <th>Effective result</th>
                <th>Actor role</th>
                <th>Session / status</th>
                <th>Description</th>
                <th>Correction history / action</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((item) => (
                <tr key={item.expenseId}>
                  <th scope="row">{formatOwnerTime(item.recordedAt)}</th>
                  <td>{item.categoryLabel}</td>
                  <td>{item.paymentSource === 'till_cash' ? 'Till cash' : 'Non-till'}</td>
                  <td>
                    <Money cents={item.amountCents} />
                  </td>
                  <td>
                    <Money cents={item.effectiveAmountCents} /> ·{' '}
                    {OWNER_EXPENSE_LABELS[
                      item.effectiveCategory as keyof typeof OWNER_EXPENSE_LABELS
                    ] ?? item.effectiveCategory}
                  </td>
                  <td>{item.actorRole}</td>
                  <td>
                    {item.businessDate} · {item.sessionId ?? 'Off-session Owner expense'}
                  </td>
                  <td>{item.description}</td>
                  <td>
                    {item.correction ? (
                      <div>
                        <strong>Bookkeeping correction</strong>
                        <p>{item.correction.correctionType.replaceAll('_', ' ')}</p>
                        <p>{item.correction.reason}</p>
                        <p>Correction operation {item.correction.correctionOperationId}</p>
                        <p>
                          Correction period {item.correction.accountingDate} ·{' '}
                          {formatOwnerTime(item.correction.recordedAt)} · actor{' '}
                          {item.correction.actorUserId}
                        </p>
                        <p>
                          Original <Money cents={item.correction.originalAmountCents} /> in{' '}
                          {item.correction.originalCategory}; effective{' '}
                          <Money cents={item.correction.effectiveAmountCents} /> in{' '}
                          {item.correction.effectiveCategory}.
                        </p>
                      </div>
                    ) : item.ownerOperatingExpense && account ? (
                      <OwnerExpenseCorrectionForm
                        account={account}
                        expense={item}
                        onAccepted={async () => {
                          await Promise.all([
                            queryClient.invalidateQueries({
                              queryKey: ownerModulePrefix(
                                account.shopId,
                                account.authGeneration,
                                'expense-register-v3',
                              ),
                            }),
                            queryClient.invalidateQueries({
                              queryKey: ownerModulePrefix(
                                account.shopId,
                                account.authGeneration,
                                'reports-cash-v5',
                              ),
                            }),
                          ]);
                        }}
                      />
                    ) : (
                      'Not eligible'
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="luna-reports-register-pages">
        <button
          type="button"
          disabled={!page?.hasMore || data.isLoading}
          onClick={() => {
            if (page?.nextCursor) setCursors((items) => [...items, page.nextCursor]);
          }}
        >
          Show older expenses
        </button>
        {cursors.length > 1 && (
          <button type="button" onClick={() => setCursors((items) => items.slice(0, -1))}>
            Previous page
          </button>
        )}
      </div>
    </section>
  );
}

function centsFromRands(value: string): string | null {
  const trimmed = value.trim();
  if (!/^(0|[1-9][0-9]*)(?:\.[0-9]{1,2})?$/u.test(trimmed)) return null;
  const [whole, fraction = ''] = trimmed.split('.');
  try {
    return (BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'))).toString();
  } catch {
    return null;
  }
}

function customerCreditStatus(customer: ManagedCustomer) {
  const base =
    customer.creditEnabled === true
      ? 'Credit enabled'
      : customer.creditEnabled === false
        ? 'Credit not enabled'
        : customer.legacyDefault
          ? 'Existing shop default applies'
          : 'Credit status unavailable';
  if (customer.creditEnabled === false) return base;
  if (customer.eligible === true) return `${base} · currently eligible`;
  if (customer.banActive)
    return `${base} · temporarily blocked by a credit ban${customer.banUntilExclusive ? ` until ${customer.banUntilExclusive}` : ''}`;
  if (customer.eligibilityReason) {
    const reason: Record<string, string> = {
      no_credit_limit: 'no credit limit is available',
      limit_reached: 'the limit is fully used',
      overdue_balance: 'an overdue balance blocks new credit',
      customer_inactive: 'the customer is inactive',
    };
    return `${base} · not currently eligible: ${reason[customer.eligibilityReason] ?? 'check the credit account'}`;
  }
  return base;
}

/** Credit Customers → Customers: registration, the customer list and credit decisions. */
export function OwnerCustomersSection() {
  const { account } = useAccess();
  const data = useOwnerRead('customer-management', null, (shop) =>
    readOwnerCustomers(readClient(), shop),
  );
  const [search, setSearch] = useState('');
  const [name, setName] = useState('');
  const [surname, setSurname] = useState('');
  const [phone, setPhone] = useState('');
  const [idNumber, setIdNumber] = useState('');
  const [identityInspected, setIdentityInspected] = useState(false);
  const [duplicateReviewed, setDuplicateReviewed] = useState(false);
  const [creditLimits, setCreditLimits] = useState<Record<string, string>>({});
  const [editingCredit, setEditingCredit] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const customers = data.data?.customers ?? [];
  const normalizedPhone = phone.replace(/\D/gu, '').replace(/^27/u, '0');
  const phoneMatches = customers.filter(
    (customer) =>
      customer.phone.replace(/\D/gu, '').replace(/^27/u, '0') === normalizedPhone &&
      Boolean(normalizedPhone),
  );
  const shown = customers.filter((customer) =>
    `${customer.name} ${customer.surname} ${customer.phone}`
      .toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase()),
  );
  async function submitRegistration(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setMessage('');
    if (!account?.shopId) return;
    if (phoneMatches.length > 0 && !duplicateReviewed) {
      setError(
        'A customer has this phone number. Review the match below and confirm this is a different person before continuing.',
      );
      return;
    }
    setBusy(true);
    try {
      await registerOwnerCustomer(readClient(), {
        shopId: account.shopId,
        name,
        surname,
        phone,
        idNumber,
        identityInspected,
      });
      setName('');
      setSurname('');
      setPhone('');
      setIdNumber('');
      setIdentityInspected(false);
      setDuplicateReviewed(false);
      setMessage('Customer registered. Credit purchasing is not enabled.');
      await data.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Customer could not be registered.');
    } finally {
      setBusy(false);
    }
  }
  async function saveCredit(customer: ManagedCustomer, enabled: boolean) {
    if (!account?.shopId) return;
    const currentLimit = customer.creditEnabled === true ? customer.creditLimitCents : null;
    const proposed = enabled ? centsFromRands(creditLimits[customer.customerId] ?? '') : null;
    if (enabled && proposed === null) {
      setError('Enter a non-negative limit in rands, with up to two decimal places.');
      return;
    }
    const proposedDisplay = enabled ? (formatOwnerMoney(proposed) ?? 'R0.00') : 'No future credit';
    const currentDisplay =
      customer.creditEnabled === true
        ? (formatOwnerMoney(currentLimit) ?? 'Amount unavailable')
        : customer.legacyDefault
          ? `${formatOwnerMoney(customer.creditLimitCents) ?? 'Shop default'} (existing default)`
          : 'Credit not enabled';
    const consequence = enabled
      ? 'The customer can make future credit purchases up to the available amount. Existing debt stays unchanged.'
      : 'Future credit purchases will be blocked. Any outstanding balance remains due.';
    if (
      !window.confirm(
        `Current: ${currentDisplay}\nProposed: ${proposedDisplay}\n\n${consequence}\n\nContinue?`,
      )
    )
      return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await setOwnerCustomerCreditAccess(readClient(), {
        shopId: account.shopId,
        customerId: customer.customerId,
        enabled,
        limitCents: proposed,
        expectedVersion: customer.creditDecisionVersion,
      });
      setEditingCredit(null);
      setMessage(
        enabled
          ? 'Credit approved and limit saved.'
          : 'Credit suspended. Outstanding debt remains unchanged.',
      );
      await data.refresh();
    } catch (cause) {
      const problem =
        cause instanceof Error ? cause.message : 'Credit access could not be changed.';
      setError(problem);
      if (problem.startsWith('Another credit decision was recorded')) await data.refresh();
    } finally {
      setBusy(false);
    }
  }
  const searchText = search.trim();
  const fieldId = useId();
  const creditApproved = customers.filter((customer) => customer.creditEnabled === true).length;
  const creditNotEnabled = customers.filter((customer) => customer.creditEnabled === false).length;
  return (
    <section className="luna-customers luna-cc-section" aria-labelledby="cc-customers-title">
      <h2 id="cc-customers-title" className="sr-only">
        Customers
      </h2>
      <p className="luna-ws-intro">
        Registration and credit approval are separate. A new customer cannot buy on credit until you
        approve a limit.
      </p>
      {message && (
        <p className="luna-ws-notice" role="status">
          {message}
        </p>
      )}
      {error && (
        <p className="luna-ws-error" role="alert">
          {error}
        </p>
      )}

      {data.data && (
        <section aria-labelledby="customers-summary-title" className="luna-fp-summary">
          <h2 id="customers-summary-title" className="sr-only">
            Customer summary
          </h2>
          <div className="luna-fp-metrics">
            <MetricCard
              id="customers-registered-title"
              label="Registered customers"
              value={customers.length}
              definition="Customers registered at this shop."
            />
            <MetricCard
              id="customers-credit-title"
              label="Credit approved"
              value={creditApproved}
              definition="Customers with an Owner-approved credit limit."
            />
            <MetricCard
              id="customers-no-credit-title"
              label="Credit not enabled"
              value={creditNotEnabled}
              definition="Customers who cannot buy on credit."
            />
          </div>
        </section>
      )}

      <WorkspacePanel
        id="customer-register"
        title="Register customer"
        description="Registering a customer records who they are. It does not allow them to buy on credit."
      >
        <form className="luna-customers-form" onSubmit={(event) => void submitRegistration(event)}>
          <div className="luna-customers-fields">
            <div className="luna-fp-field">
              <label htmlFor={`${fieldId}-name`}>First name</label>
              <input
                id={`${fieldId}-name`}
                required
                maxLength={100}
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="luna-fp-field">
              <label htmlFor={`${fieldId}-surname`}>Surname</label>
              <input
                id={`${fieldId}-surname`}
                required
                maxLength={100}
                autoComplete="off"
                value={surname}
                onChange={(event) => setSurname(event.target.value)}
              />
            </div>
            <div className="luna-fp-field">
              <label htmlFor={`${fieldId}-phone`}>Phone number</label>
              <input
                id={`${fieldId}-phone`}
                required
                type="tel"
                inputMode="tel"
                autoComplete="off"
                value={phone}
                onChange={(event) => {
                  setPhone(event.target.value);
                  setDuplicateReviewed(false);
                }}
              />
            </div>
            <div className="luna-fp-field">
              <label htmlFor={`${fieldId}-id`}>South African ID number</label>
              <input
                id={`${fieldId}-id`}
                required
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                aria-describedby={`${fieldId}-id-note`}
                value={idNumber}
                onChange={(event) => setIdNumber(event.target.value)}
              />
            </div>
          </div>
          <p id={`${fieldId}-id-note`} className="luna-fp-definition">
            Enter the ID only to check for duplicates and verify registration. It is sent directly
            to the secure registration service and is not kept in activity history.
          </p>
          <label className="luna-customers-check">
            <input
              required
              type="checkbox"
              checked={identityInspected}
              onChange={(event) => setIdentityInspected(event.target.checked)}
            />
            <span>I physically inspected this ID</span>
          </label>
          {phoneMatches.length > 0 && (
            <div role="status" className="luna-customers-duplicate">
              <p>
                Possible existing customer with this number:{' '}
                {phoneMatches.map((match) => `${match.name} ${match.surname}`).join(', ')}.
              </p>
              <label className="luna-customers-check">
                <input
                  type="checkbox"
                  checked={duplicateReviewed}
                  onChange={(event) => setDuplicateReviewed(event.target.checked)}
                />
                <span>I checked the match and this is a different person</span>
              </label>
            </div>
          )}
          <div className="luna-customers-submit">
            <button type="submit" className="luna-ws-button luna-ws-button-primary" disabled={busy}>
              {busy ? 'Saving…' : 'Register customer'}
            </button>
          </div>
        </form>
      </WorkspacePanel>

      <WorkspacePanel
        id="customer-list"
        title="Customer list"
        description="Find a customer to review their balance or change their credit access."
      >
        <div className="luna-customers-toolbar">
          <div className="luna-fp-field luna-customers-search">
            <label htmlFor={`${fieldId}-search`}>Find a customer</label>
            <input
              id={`${fieldId}-search`}
              type="search"
              autoComplete="off"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Name or phone number"
            />
          </div>
          <button
            type="button"
            className="luna-ws-button"
            disabled={data.isFetching}
            onClick={() => void data.refresh()}
          >
            {data.isFetching ? 'Refreshing customers…' : 'Refresh customer list'}
          </button>
        </div>
        {data.data && customers.length > 0 && (
          <p className="luna-fp-muted luna-customers-count">
            {searchText
              ? `Showing ${shown.length} of ${customers.length} customers`
              : `${customers.length} ${customers.length === 1 ? 'customer' : 'customers'} · As of ${formatOwnerTime(data.data.asOf)}`}
          </p>
        )}
        {data.isLoading && (
          <div className="luna-customers-loading" aria-busy="true">
            <p className="luna-fp-inline-status" role="status">
              Loading customers…
            </p>
            <span className="luna-fp-skeleton-line" aria-hidden="true" />
            <span className="luna-fp-skeleton-line luna-fp-skeleton-short" aria-hidden="true" />
          </div>
        )}
        {data.isError && !data.data && (
          <div className="luna-ws-inline-state" data-kind="failure" role="alert">
            <h3>Customers could not be loaded</h3>
            <p>LUNA couldn’t load the customer list. This is not an empty list.</p>
            <button type="button" className="luna-fp-button" onClick={() => void data.refresh()}>
              Retry loading customers
            </button>
          </div>
        )}
        {data.isError && data.data && (
          <p className="luna-fp-inline-status" role="alert">
            The latest update did not load; customers shown are as of{' '}
            {formatOwnerTime(data.data.asOf)}.{' '}
            <button
              type="button"
              className="luna-fp-link-button"
              onClick={() => void data.refresh()}
            >
              Try again
            </button>
          </p>
        )}
        {data.data && customers.length === 0 && (
          <div className="luna-ws-inline-state" data-kind="empty">
            <h3>No customers registered yet</h3>
            <p>Registered customers will appear here.</p>
          </div>
        )}
        {customers.length > 0 && shown.length === 0 && (
          <div className="luna-ws-inline-state" data-kind="empty" role="status">
            <h3>No matching customers</h3>
            <p>No customer name or phone number matches “{searchText}”.</p>
            <button type="button" className="luna-ws-button" onClick={() => setSearch('')}>
              Clear search
            </button>
          </div>
        )}
        {shown.length > 0 && (
          <ul className="luna-customers-list">
            {shown.map((customer) => {
              const badge = customerCreditBadge(customer);
              return (
                <li key={customer.customerId} className="luna-customer">
                  <div className="luna-customer-head">
                    <div>
                      <h3 className="luna-customer-name">
                        {customer.name} {customer.surname}
                      </h3>
                      <p className="luna-fp-muted">
                        {customer.phone} · Registered {formatOwnerTime(customer.registeredAt)}
                      </p>
                    </div>
                    <span className="luna-ws-status" data-tone={badge.tone}>
                      {badge.label}
                    </span>
                  </div>
                  {customerCreditStatus(customer) !== badge.label && (
                    <p className="luna-customer-credit">{customerCreditStatus(customer)}</p>
                  )}
                  <dl className="luna-fp-list luna-customer-facts">
                    {customer.creditLimitCents !== null && (
                      <InfoRow label="Credit limit">
                        <span className="luna-fp-value">
                          {formatOwnerMoney(customer.creditLimitCents)}
                        </span>
                      </InfoRow>
                    )}
                    <InfoRow label="Outstanding balance">
                      <span className="luna-fp-value">
                        <Money cents={customer.outstandingCents} />
                      </span>
                    </InfoRow>
                    <InfoRow label="Available credit">
                      <span className="luna-fp-value">
                        <Money cents={customer.availableCreditCents} />
                      </span>
                    </InfoRow>
                  </dl>
                  {editingCredit === customer.customerId ? (
                    <div className="luna-customer-credit-edit">
                      <div className="luna-fp-field">
                        <label htmlFor={`${fieldId}-limit-${customer.customerId}`}>
                          Proposed credit limit (rands)
                        </label>
                        <input
                          id={`${fieldId}-limit-${customer.customerId}`}
                          inputMode="decimal"
                          autoComplete="off"
                          value={creditLimits[customer.customerId] ?? ''}
                          onChange={(event) =>
                            setCreditLimits((current) => ({
                              ...current,
                              [customer.customerId]: event.target.value,
                            }))
                          }
                        />
                      </div>
                      <div className="luna-fp-actions">
                        <button
                          type="button"
                          className="luna-ws-button luna-ws-button-primary"
                          disabled={busy}
                          onClick={() => void saveCredit(customer, true)}
                        >
                          {customer.creditEnabled === true ? 'Save credit limit' : 'Approve credit'}
                        </button>
                        <button
                          type="button"
                          className="luna-ws-button"
                          disabled={busy}
                          onClick={() => setEditingCredit(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="luna-fp-actions">
                      <button
                        type="button"
                        className="luna-ws-button"
                        disabled={busy}
                        onClick={() => {
                          setError('');
                          setCreditLimits((current) => ({
                            ...current,
                            [customer.customerId]:
                              customer.creditEnabled === true && customer.creditLimitCents
                                ? (Number(customer.creditLimitCents) / 100).toFixed(2)
                                : '',
                          }));
                          setEditingCredit(customer.customerId);
                        }}
                      >
                        {customer.creditEnabled === true
                          ? 'Review or change credit limit'
                          : customer.creditEnabled === null
                            ? 'Set explicit credit permission'
                            : 'Approve credit'}
                      </button>
                      {customer.creditEnabled === true && (
                        <button
                          type="button"
                          className="luna-ws-button luna-ws-button-danger"
                          disabled={busy}
                          onClick={() => void saveCredit(customer, false)}
                        >
                          Suspend credit
                        </button>
                      )}
                    </div>
                  )}
                  <details className="luna-fp-details">
                    <summary>Credit decision history ({customer.creditHistory.length})</summary>
                    {customer.creditHistory.length === 0 ? (
                      <p className="luna-fp-muted">No explicit Owner credit decisions recorded.</p>
                    ) : (
                      <ol className="luna-customer-history">
                        {customer.creditHistory.map((decision, index) => (
                          <li key={`${decision.recordedAt}:${index}`}>
                            {decision.enabled
                              ? 'Credit approved'
                              : decision.version === 1
                                ? 'Credit not enabled at registration'
                                : 'Credit suspended'}{' '}
                            ·{' '}
                            {decision.limitCents
                              ? formatOwnerMoney(decision.limitCents)
                              : 'No limit'}{' '}
                            · {formatOwnerTime(decision.recordedAt)} · Owner
                          </li>
                        ))}
                      </ol>
                    )}
                  </details>
                </li>
              );
            })}
          </ul>
        )}
      </WorkspacePanel>
    </section>
  );
}

/** The short credit label for a customer row; the full sentence comes from customerCreditStatus. */
function customerCreditBadge(customer: ManagedCustomer): {
  label: string;
  tone: 'good' | 'warn' | 'bad' | 'neutral';
} {
  if (customer.banActive) return { label: 'Credit blocked', tone: 'bad' };
  if (customer.creditEnabled === true)
    return customer.eligible === true
      ? { label: 'Credit enabled', tone: 'good' }
      : { label: 'Credit enabled · not eligible now', tone: 'warn' };
  if (customer.creditEnabled === false) return { label: 'Credit not enabled', tone: 'neutral' };
  return customer.legacyDefault
    ? { label: 'Shop default applies', tone: 'neutral' }
    : { label: 'Credit status unavailable', tone: 'warn' };
}
export function OwnerActivityPage() {
  const { account } = useAccess();
  const queryClient = useQueryClient();
  const [pages, setPages] = useState<ActivityPageData[]>([]);
  const [firstSnapshot, setFirstSnapshot] = useState<ActivityPageData | undefined>();
  const data = useOwnerRead('activity', { limit: 50 }, (shop) =>
    ownerDashboardReads.activity(readClient(), shop, 50),
  );
  const displayedFirst = firstSnapshot ?? data.data;
  const updatesAvailable = Boolean(
    pages.length > 0 && data.data && firstSnapshot && data.data.asOf !== firstSnapshot.asOf,
  );
  const loaded = [displayedFirst, ...pages].filter((p): p is ActivityPageData => Boolean(p));
  async function older() {
    const last = loaded.at(-1);
    if (!last?.nextCursor || !account?.shopId) return;
    if (!firstSnapshot && displayedFirst) setFirstSnapshot(displayedFirst);
    const key = ownerQueryKey(account.shopId, account.authGeneration, 'activity', {
      limit: 50,
      cursor: last.nextCursor,
    });
    const next = await queryClient
      .fetchQuery({
        queryKey: key,
        queryFn: async () => {
          const value = await ownerDashboardReads.activity(
            readClient(),
            account.shopId,
            50,
            last.nextCursor,
          );
          const accepted = acceptOwnerSnapshot(
            key,
            value,
            queryClient.getQueryData<ActivityPageData>(key),
          );
          if (accepted === value) recordOwnerReceipt(key, accepted.asOf);
          return accepted;
        },
      })
      .catch(() => null);
    if (next) setPages((p) => [...p, next]);
  }
  async function refreshActivity() {
    setPages([]);
    setFirstSnapshot(undefined);
    await data.refresh();
  }
  return (
    <div className="owner-page">
      <OwnerPageTitle>Shop Activity</OwnerPageTitle>
      <ReadState loading={data.isLoading} failed={data.isError} />
      {updatesAvailable && (
        <p role="status">
          New activity —{' '}
          <button type="button" onClick={() => void refreshActivity()}>
            refresh
          </button>
        </p>
      )}
      {loaded.map((p, pi) => (
        <ActivityRows key={`${p.asOf}:${pi}`} items={p.items} />
      ))}
      {loaded.at(-1)?.hasMore && (
        <button type="button" onClick={() => void older()}>
          Show older
        </button>
      )}
    </div>
  );
}

export function OwnerCataloguePage() {
  return (
    <div className="owner-page luna-fp luna-stock luna-catalogue">
      <OwnerPageTitle>Shop Catalogue</OwnerPageTitle>
      <CatalogueWorkspace owner showTitle={false} />
    </div>
  );
}
