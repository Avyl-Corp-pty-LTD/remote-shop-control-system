import { useEffect, useId, useRef, useState } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CircleHelp, Info, ShieldAlert } from 'lucide-react';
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
import ExistingOwnerHome from './OwnerHomePage';
import ExistingStock from './OwnerStockPage';
import { CatalogueWorkspace } from '../../features/catalogue/CatalogueWorkspace';
import type {
  AttentionEnvelope,
  OwnerAttentionPage as AttentionPageData,
  OwnerActivityPage as ActivityPageData,
  OwnerCreditSummary,
} from '@avyl/sync-contracts';
import { getSupabaseClient } from '../../data/remote/client';
import { useAccess } from '../../auth/useAccess';
import { CashVarianceReview } from './CashVarianceReview';

function readClient() {
  const state = getSupabaseClient();
  if (state.kind !== 'ready') throw new Error('Owner information is unavailable.');
  return state.client;
}

/** One canonical Attention page after `cursor`, accepted monotonically; null when the read fails. */
async function fetchAttentionPageAfter(
  queryClient: QueryClient,
  shopId: string,
  generation: number,
  cursor: AttentionPageData['nextCursor'],
): Promise<AttentionPageData | null> {
  const key = ownerQueryKey(shopId, generation, 'attention', { limit: 50, cursor });
  return queryClient
    .fetchQuery({
      queryKey: key,
      queryFn: async () => {
        const value = await ownerDashboardReads.attention(readClient(), shopId, 50, cursor);
        const accepted = acceptOwnerSnapshot(
          key,
          value,
          queryClient.getQueryData<AttentionPageData>(key),
        );
        if (accepted === value) recordOwnerReceipt(key, accepted.asOf);
        return accepted;
      },
    })
    .catch(() => null);
}

const severityCopy = {
  CRITICAL: 'Critical',
  ACTION_REQUIRED: 'Action required',
  WARNING: 'Warning',
  INFORMATIONAL: 'Information',
} as const;
const titleCopy: Record<AttentionEnvelope['type'], string> = {
  C1: 'Operation needs attention',
  A1: 'Operation needs attention',
  A2: 'Closing is waiting for an operation',
  W7: 'Operation is waiting for related work',
  A3: 'Closing is blocked',
  A4: 'Cash count difference needs review',
  W1: 'Deposit difference recorded',
  A6: 'Stock count difference needs a decision',
  A7: 'Expected stock is negative',
  A8: 'Delivery report needs review',
  A9: 'Credit payment is overdue',
  W4: 'Credit ban is active',
  W2: 'Stock is low',
  W3: 'Product is out of stock',
  I1: 'Stock threshold is missing',
  W5: 'Worker tablet needs attention',
  W6: 'Opening basis is unverified',
};
const reasonCopy = {
  operation_needs_attention: 'Operation needs attention',
  awaiting_dependencies: 'Waiting for related work',
  closing_blocked_by_operation: 'Closing is waiting for an operation',
  cash_count_missing: 'Cash count missing',
  stock_count_missing: 'Stock count missing',
  cash_variance_unreviewed: 'Cash variance not yet reviewed',
  cash_variance_reopened: 'Cash variance review reopened',
  deposit_variance: 'Deposit difference recorded',
  stock_discrepancy_unresolved: 'Count difference not yet decided',
  stock_discrepancy_blocked: "Can't be decided until unresolved operations finish",
  negative_expected_stock: 'Expected stock is negative',
  excess_delivery: 'Delivery quantity needs confirmation',
  overdue_obligation: 'Credit payment is overdue',
  credit_ban_active: 'Credit ban is active',
  low_stock: 'Stock is low',
  out_of_stock: 'No stock expected',
  unthresholded_product: 'No low-stock threshold',
  worker_checkin_stale: "Tablet hasn't checked in recently",
  worker_pending_work: 'Tablet reported items waiting',
  device_not_enrolled: 'Device no longer enrolled',
  worker_checkin_unknown: 'No check-in recorded',
  basis_unverified: 'Opening basis is unverified',
} as const;
const riskCopy = {
  NO_EXTERNAL_EFFECT: 'No external effect identified',
  POSSIBLE_CASH_CUSTODY: 'May involve cash held by the shop',
  POSSIBLE_EXTERNAL_PAYMENT: 'May involve an external payment',
  POSSIBLE_PHYSICAL_GOODS: 'May involve physical goods',
  POSSIBLE_COMBINED: 'May involve cash and goods',
  UNKNOWN_EFFECT: 'Effect is unknown',
} as const;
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
const actionDestinationCopy = {
  attention: 'Attention',
  cash: 'Cash',
  stock: 'Stock',
  credit: 'Credit',
  sales: 'Sales',
  system: 'System status',
} as const;
function actionCountCopy(count: number) {
  return `${count} ${count === 1 ? 'item needs' : 'items need'} action`;
}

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
  linkLabel = 'View details',
  id,
  children,
}: {
  title: string;
  to?: string;
  linkLabel?: string;
  id?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="owner-card">
      <div className="owner-card-heading">
        <h2>{title}</h2>
        {to && <Link to={to}>{linkLabel}</Link>}
      </div>
      {children}
    </section>
  );
}
function Money({ cents }: { cents: string | null | undefined }) {
  const value = formatOwnerMoney(cents);
  return (
    <span aria-label={value ? `${value}, South African rand` : 'Amount unknown'}>
      {value ?? 'Amount unknown'}
    </span>
  );
}
function cashVarianceCopy(varianceCents: string | null) {
  if (varianceCents === null) return 'Expected amount unknown';
  const variance = BigInt(varianceCents);
  if (variance === 0n) return 'Matches expected R0.00';
  const magnitude = variance < 0n ? -variance : variance;
  return `${variance < 0n ? 'SHORT' : 'OVER'} ${formatOwnerMoney(magnitude.toString()) ?? 'amount unknown'}`;
}
function attentionTitle(item: AttentionEnvelope): string {
  if (item.type === 'A4' && item.params.amountCents !== undefined) {
    const amount = BigInt(item.params.amountCents);
    const magnitude = amount < 0n ? -amount : amount;
    const direction = amount < 0n ? 'short' : amount > 0n ? 'over' : 'has no difference';
    const reopened = item.params.reasonCode === 'cash_variance_reopened';
    return `Cash count ${direction} ${formatOwnerMoney(magnitude.toString()) ?? 'amount unknown'} — ${reopened ? 'review reopened' : 'not yet reviewed'}`;
  }
  return titleCopy[item.titleCode];
}
function Quality({ value }: { value: keyof typeof qualityCopy }) {
  return <span className="owner-chip">Data quality: {qualityCopy[value]}</span>;
}
function actorLabel(role: 'owner' | 'worker' | 'system' | 'unknown') {
  return { owner: 'Owner', worker: 'Worker', system: 'AVYL', unknown: 'Actor unknown' }[role];
}
function AttentionRows({
  items,
  onAttentionLifecycleChange,
  onReviewStarted,
  updating = false,
  showCashReview = false,
}: {
  items: readonly AttentionEnvelope[];
  onAttentionLifecycleChange?: ((outcome: 'accepted' | 'rejected') => void) | undefined;
  onReviewStarted?: (() => void) | undefined;
  updating?: boolean;
  showCashReview?: boolean;
}) {
  return (
    <ol className="owner-attention-list">
      {items.map((item) => (
        <li
          key={item.attentionId}
          className={`owner-attention owner-severity-${item.severity.toLowerCase()}`}
        >
          <span className="owner-severity-label">
            {item.severity === 'CRITICAL' ? (
              <ShieldAlert aria-hidden="true" />
            ) : item.severity === 'WARNING' ? (
              <AlertTriangle aria-hidden="true" />
            ) : item.severity === 'INFORMATIONAL' ? (
              <Info aria-hidden="true" />
            ) : (
              <CircleHelp aria-hidden="true" />
            )}{' '}
            {severityCopy[item.severity]}
          </span>
          <div>
            <h3 tabIndex={-1} data-attention-heading data-attention-id={item.attentionId}>
              {attentionTitle(item)}
            </h3>
            {updating && <p>Updating…</p>}
            {item.params.amountCents !== undefined && item.type !== 'A4' && (
              <p>
                <Money cents={item.params.amountCents} />
              </p>
            )}
            {item.params.reasonCode && <p>{reasonCopy[item.params.reasonCode]}</p>}
            {item.params.productName && <p>{item.params.productName}</p>}
            {item.params.customerName && <p>{item.params.customerName}</p>}
            {item.params.quantityThousandths && (
              <p>{formatOwnerQuantity(item.params.quantityThousandths, 'units')}</p>
            )}
            {item.effectRisk && <p>{riskCopy[item.effectRisk]}</p>}
            <time dateTime={item.openedAt}>{formatOwnerTime(item.openedAt)}</time>
            {item.childReasons.length > 0 && (
              <details>
                <summary>Supporting details</summary>
                <ul>
                  {item.childReasons.map((reason, i) => (
                    <li key={`${reason.reasonCode}:${i}`}>{reasonCopy[reason.reasonCode]}</li>
                  ))}
                </ul>
              </details>
            )}
            {showCashReview &&
              item.type === 'A4' &&
              item.canonicalRef.sessionId &&
              item.canonicalRef.attemptSeq && (
                <CashVarianceReview
                  countId={item.canonicalRef.id}
                  sessionId={item.canonicalRef.sessionId}
                  attemptSeq={item.canonicalRef.attemptSeq}
                  referenceVarianceCents={item.params.amountCents}
                  attention={item}
                  showEvidence
                  onAttentionLifecycleChange={onAttentionLifecycleChange}
                  onReviewStarted={onReviewStarted}
                />
              )}
          </div>
          <Link to={item.actionRoute === 'system' ? '/owner#system' : `/owner/${item.actionRoute}`}>
            {item.actionRoute === 'system'
              ? actionDestinationCopy.system
              : `Open ${actionDestinationCopy[item.actionRoute]}`}
          </Link>
        </li>
      ))}
    </ol>
  );
}

function AttentionMasterDetail({
  items,
  selectedId,
  onSelect,
  onAttentionLifecycleChange,
  onReviewStarted,
  updating = false,
}: {
  items: readonly AttentionEnvelope[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onAttentionLifecycleChange?: ((outcome: 'accepted' | 'rejected') => void) | undefined;
  onReviewStarted?: (() => void) | undefined;
  updating?: boolean;
}) {
  const headingId = useId();
  const selected = items.find((item) => item.attentionId === selectedId) ?? items[0];

  if (items.length === 0)
    return (
      <p tabIndex={-1} data-attention-empty>
        No open attention items.
      </p>
    );

  return (
    <div className="owner-attention-workspace">
      <ol className="owner-attention-master" aria-label="Open attention items">
        {items.map((item) => (
          <li key={item.attentionId}>
            <button
              type="button"
              className="owner-attention-master-row"
              aria-pressed={selected?.attentionId === item.attentionId}
              aria-controls={`${headingId}-detail`}
              onClick={() => onSelect(item.attentionId)}
            >
              <span
                className={`owner-severity-label owner-severity-${item.severity.toLowerCase()}`}
              >
                {item.severity === 'CRITICAL' ? (
                  <ShieldAlert aria-hidden="true" />
                ) : item.severity === 'WARNING' ? (
                  <AlertTriangle aria-hidden="true" />
                ) : item.severity === 'INFORMATIONAL' ? (
                  <Info aria-hidden="true" />
                ) : (
                  <CircleHelp aria-hidden="true" />
                )}
                {severityCopy[item.severity]}
              </span>
              <span>{attentionTitle(item)}</span>
              {item.params.productName && <span>{item.params.productName}</span>}
              {item.params.customerName && <span>{item.params.customerName}</span>}
              <time dateTime={item.openedAt}>{formatOwnerTime(item.openedAt)}</time>
            </button>
          </li>
        ))}
      </ol>
      {selected && (
        <section
          id={`${headingId}-detail`}
          className="owner-attention-detail"
          aria-labelledby={headingId}
          aria-live="polite"
        >
          <h2
            id={headingId}
            tabIndex={-1}
            data-attention-heading
            data-attention-id={selected.attentionId}
          >
            {attentionTitle(selected)}
          </h2>
          {updating && <p>Updating…</p>}
          <p className={`owner-severity-label owner-severity-${selected.severity.toLowerCase()}`}>
            {selected.severity === 'CRITICAL' ? (
              <ShieldAlert aria-hidden="true" />
            ) : selected.severity === 'WARNING' ? (
              <AlertTriangle aria-hidden="true" />
            ) : selected.severity === 'INFORMATIONAL' ? (
              <Info aria-hidden="true" />
            ) : (
              <CircleHelp aria-hidden="true" />
            )}
            {severityCopy[selected.severity]}
          </p>
          {selected.params.amountCents !== undefined && selected.type !== 'A4' && (
            <p>
              <Money cents={selected.params.amountCents} />
            </p>
          )}
          {selected.params.productName && <p>{selected.params.productName}</p>}
          {selected.params.customerName && <p>{selected.params.customerName}</p>}
          {selected.params.quantityThousandths && (
            <p>{formatOwnerQuantity(selected.params.quantityThousandths, 'units')}</p>
          )}
          {selected.params.reasonCode && <p>{reasonCopy[selected.params.reasonCode]}</p>}
          {selected.effectRisk && <p>{riskCopy[selected.effectRisk]}</p>}
          <p>
            Opened <time dateTime={selected.openedAt}>{formatOwnerTime(selected.openedAt)}</time>
          </p>
          {selected.childReasons.length > 0 && (
            <section aria-label="Supporting details">
              <h3>Supporting details</h3>
              <ul>
                {selected.childReasons.map((reason, i) => (
                  <li key={`${reason.reasonCode}:${i}`}>{reasonCopy[reason.reasonCode]}</li>
                ))}
              </ul>
            </section>
          )}
          {selected.type === 'A4' &&
            selected.canonicalRef.sessionId &&
            selected.canonicalRef.attemptSeq && (
              <CashVarianceReview
                countId={selected.canonicalRef.id}
                sessionId={selected.canonicalRef.sessionId}
                attemptSeq={selected.canonicalRef.attemptSeq}
                referenceVarianceCents={selected.params.amountCents}
                attention={selected}
                showEvidence
                onAttentionLifecycleChange={onAttentionLifecycleChange}
                onReviewStarted={onReviewStarted}
              />
            )}
          <Link
            to={
              selected.actionRoute === 'system' ? '/owner#system' : `/owner/${selected.actionRoute}`
            }
          >
            {selected.actionRoute === 'system'
              ? actionDestinationCopy.system
              : `Open ${actionDestinationCopy[selected.actionRoute]}`}
          </Link>
        </section>
      )}
    </div>
  );
}

export default function OwnerHomePage() {
  const { account } = useAccess();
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
  return (
    <div className="owner-page">
      <h1>Shop overview</h1>
      <section className="owner-pulse" aria-label="Shop pulse">
        <h2>Shop pulse</h2>
        <div>
          <p>
            <strong>Session</strong>
            <br />
            {currentSession
              ? `${sessionStateCopy[currentSession.state]} · ${currentSession.businessDate}`
              : sessions.data?.status === 'NO_CURRENT_BUSINESS_SESSION'
                ? 'No current business session'
                : 'Session status unknown'}
          </p>
          <p>
            <strong>Worker/tablet freshness</strong>
            <br />
            {system.data?.devices.map((d) => freshnessStatusCopy[d.freshness]).join(', ') ||
              'Unknown'}
          </p>
          <p>
            <strong>Dashboard response age</strong>
            <br />
            {responseAgeCopy[responseAge]}
          </p>
          <p>
            <strong>Data quality</strong>
            <br />
            {homeData ? qualityCopy[homeData.quality] : 'Unknown'}
          </p>
        </div>
      </section>
      <Section title="Attention" to="/owner/attention">
        <ReadState loading={attention.isLoading} failed={attention.isError} />
        {attention.data && (
          <>
            <p className="owner-attention-headline">
              {actionCountCopy(attention.data.totals.actionable)}
            </p>
            <AttentionRows items={attention.data.items.slice(0, 5)} />
            {attention.data.items.length === 0 && <p>No open attention items.</p>}
          </>
        )}
      </Section>
      <div className="owner-module-grid">
        <Section title="Current business day">
          <ReadState loading={sessions.isLoading} failed={sessions.isError} />
          {sessions.isError ? null : currentSession ? (
            <>
              <p>
                {sessionStateCopy[currentSession.state]} · {currentSession.businessDate}
              </p>
              <p>Opened {formatOwnerTime(currentSession.openedAt)}</p>
              {currentSession.continuesPastMidnight && <p>This session continues past midnight.</p>}
              {currentSession.orderBasis === 'unknown' && <p>Session order is uncertain.</p>}
            </>
          ) : sessions.data ? (
            <p>No current business session.</p>
          ) : null}
        </Section>
        <Section title="Cash" to="/owner/cash">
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
                  <p>Count difference: {cashVarianceCopy(cash.data.latestCount.varianceCents)}</p>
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
          ) : (
            <p>
              {homeData?.cash.status === 'NO_CURRENT_BUSINESS_SESSION'
                ? 'No current business session'
                : 'Cash information unavailable'}
            </p>
          )}
        </Section>
        <Section
          title="Sales — Today"
          to="/owner/sales?window=TODAY"
          linkLabel="View today's Sales"
        >
          <ReadState loading={home.isLoading} failed={home.isError} />
          {homeData?.sales.status === 'AVAILABLE' ? (
            <>
              <p>
                Gross sales: <Money cents={homeData.sales.grossSalesCents} />
              </p>
              <p>Transactions: {homeData.sales.transactionCount ?? 'Unknown'}</p>
              {sales.data?.status === 'AVAILABLE' && (
                <div className="owner-sales-context">
                  <h3>Recent trading context — Last 7 trading sessions</h3>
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
                </div>
              )}
              <Quality value={homeData.sales.quality} />
            </>
          ) : (
            <p>
              {homeData?.sales.status === 'NO_CURRENT_BUSINESS_SESSION'
                ? 'No current business session'
                : homeData?.sales.status === 'NO_TRADING_SESSIONS'
                  ? 'No trading sessions in this window'
                  : 'Sales information unavailable'}
            </p>
          )}
        </Section>
        <Section title="Stock" to="/owner/stock">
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
          ) : (
            <p>Stock information unavailable</p>
          )}
        </Section>
        <Section title="Credit" to="/owner/credit">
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
          ) : (
            <p>Credit information unavailable</p>
          )}
        </Section>
      </div>
      <section className="owner-card">
        <h2>Decisions and closing support</h2>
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
      <Section id="system" title="System" to="/owner#system">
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
      <Section title="Performance" to="/owner/sales">
        <ReadState loading={sales.isLoading} failed={sales.isError} />
        {sales.data && (
          <>
            <p>Last 7 trading sessions</p>
            <ul>
              {sales.data.sessions.map((s) => (
                <li key={s.sessionId}>
                  {s.businessDate}
                  {s.inProgress ? ' · in progress' : ''} — <Money cents={s.grossSalesCents} />,{' '}
                  {s.transactionCount} transactions
                </li>
              ))}
            </ul>
            <p>
              Average per sale (rounded):{' '}
              {sales.data.averageBasketDenominator === 0
                ? 'No sales'
                : (formatOwnerAverage(
                    sales.data.averageBasketNumeratorCents,
                    sales.data.averageBasketDenominator,
                  ) ?? 'Unknown')}
            </p>
          </>
        )}
      </Section>
      <Section title="Recent activity" to="/owner/activity">
        <ReadState loading={activity.isLoading} failed={activity.isError} />
        {activity.data && <ActivityRows items={activity.data.items.slice(0, 5)} />}
      </Section>
    </div>
  );
}

function ActivityRows({ items }: { items: ActivityPageData['items'] }) {
  const copy: Record<string, string> = {
    sale_recorded: 'Sale recorded',
    session_opened: 'Shop session opened',
    session_activated: 'Shop session started',
    session_closed: 'Shop session closed',
    cash_count_recorded: 'Cash count recorded',
    stock_count_recorded: 'Stock count recorded',
    expense_recorded: 'Expense recorded',
    credit_repayment_recorded: 'Credit repayment recorded',
  };
  return (
    <ol className="owner-activity-list">
      {items.map((item, i) => (
        <li key={`${item.eventType}-${item.serverTime}-${i}`}>
          <span>{copy[item.eventType] ?? 'Shop activity recorded'}</span>
          <span>{actorLabel(item.actorRole)}</span>
          <time dateTime={item.serverTime}>{formatOwnerTime(item.serverTime)}</time>
        </li>
      ))}
    </ol>
  );
}

export function OwnerAttentionPage() {
  const { account } = useAccess();
  const queryClient = useQueryClient();
  const [pages, setPages] = useState<AttentionPageData[]>([]);
  const [notice, setNotice] = useState(false);
  const [firstSnapshot, setFirstSnapshot] = useState<AttentionPageData | undefined>();
  const [settlingSnapshot, setSettlingSnapshot] = useState<AttentionPageData | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [settling, setSettling] = useState(false);
  const [settleFailed, setSettleFailed] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [desktop, setDesktop] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches,
  );
  const settlement = useRef<{
    dataUpdatedAt: number;
    index: number;
    selectedId: string | null;
    outcome: 'accepted' | 'rejected';
    appendedCount: number;
    shopId: string;
    generation: number;
  } | null>(null);
  const focusTarget = useRef<string | null>(null);
  const first = useOwnerRead('attention', { limit: 50 }, (shop) =>
    ownerDashboardReads.attention(readClient(), shop, 50),
  );
  const displayedFirst = settlingSnapshot ?? firstSnapshot ?? first.data;
  const updatesAvailable = Boolean(
    first.data && firstSnapshot && first.data.asOf !== firstSnapshot.asOf,
  );
  const loaded = [displayedFirst, ...pages].filter((p): p is AttentionPageData => Boolean(p));
  const ids = new Set<string>();
  const items = loaded.flatMap((page) =>
    page.items.filter((item) => {
      if (ids.has(item.attentionId)) return false;
      ids.add(item.attentionId);
      return true;
    }),
  );
  const selectedItem = items.find((item) => item.attentionId === selectedId) ?? items[0];
  const last = loaded.at(-1);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 1024px)');
    const update = () => setDesktop(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    const pending = settlement.current;
    if (!pending || !first.data || first.dataUpdatedAt <= pending.dataUpdatedAt) return;
    settlement.current = null;
    if (pending.outcome === 'rejected' && pending.appendedCount > 0) {
      // A rejected review is not removal truth. Appended rows stay on screen until the
      // canonical pages that continue the new first page confirm or drop them.
      const canonicalFirst = first.data;
      setSettlingSnapshot(null);
      setSettleFailed(false);
      setFirstSnapshot(undefined);
      setNotice(false);
      void (async () => {
        const rebuilt: AttentionPageData[] = [];
        let cursor = canonicalFirst.nextCursor;
        while (rebuilt.length < pending.appendedCount && cursor) {
          const page = await fetchAttentionPageAfter(
            queryClient,
            pending.shopId,
            pending.generation,
            cursor,
          );
          if (!page) {
            setSettling(false);
            setSettleFailed(true);
            return;
          }
          rebuilt.push(page);
          cursor = page.nextCursor;
          if (!page.items.length) break;
        }
        const all = [canonicalFirst, ...rebuilt].flatMap((page) => page.items);
        setPages(rebuilt);
        setSettling(false);
        if (
          pending.selectedId !== null &&
          !all.some((item) => item.attentionId === pending.selectedId)
        ) {
          const nextItem = all.length ? all[Math.min(pending.index, all.length - 1)] : undefined;
          setSelectedId(nextItem?.attentionId ?? null);
          focusTarget.current = nextItem?.attentionId ?? '__empty__';
        }
      })();
      setAnnouncement('');
      return;
    }
    const next = first.data.items;
    const selectedRemoved =
      pending.selectedId !== null && !next.some((item) => item.attentionId === pending.selectedId);
    const nextItem = next.length ? next[Math.min(pending.index, next.length - 1)] : undefined;
    setSelectedId(nextItem?.attentionId ?? null);
    setSettling(false);
    setSettlingSnapshot(null);
    setSettleFailed(false);
    setPages([]);
    setFirstSnapshot(undefined);
    setNotice(false);
    if (pending.outcome === 'accepted') {
      const count = first.data.totals.actionable;
      setAnnouncement(
        `Cash difference marked reviewed. ${count} ${count === 1 ? 'item needs' : 'items need'} action.`,
      );
    } else setAnnouncement('');
    if (selectedRemoved) focusTarget.current = nextItem?.attentionId ?? '__empty__';
  }, [first.data, first.dataUpdatedAt, queryClient]);
  useEffect(() => {
    if (first.isError && settlement.current) {
      setSettling(false);
      setSettleFailed(true);
    }
  }, [first.isError]);
  useEffect(() => {
    const target = focusTarget.current;
    if (!target) return;
    focusTarget.current = null;
    requestAnimationFrame(() => {
      if (target === '__empty__')
        Array.from(document.querySelectorAll<HTMLElement>('[data-attention-empty]'))
          .find((node) => node.getClientRects().length > 0)
          ?.focus();
      else
        Array.from(document.querySelectorAll<HTMLElement>('[data-attention-heading]'))
          .find((node) => node.dataset.attentionId === target && node.getClientRects().length > 0)
          ?.focus();
    });
  }, [selectedId, items.length]);
  async function resetAfterReview(outcome: 'accepted' | 'rejected') {
    const shopId = account?.shopId ?? '';
    const index = Math.max(
      0,
      items.findIndex((item) => item.attentionId === (selectedItem?.attentionId ?? null)),
    );
    settlement.current = {
      dataUpdatedAt: first.dataUpdatedAt,
      index,
      selectedId: selectedItem?.attentionId ?? null,
      outcome,
      appendedCount: pages.length,
      shopId,
      generation: account?.authGeneration ?? -1,
    };
    setSettlingSnapshot(displayedFirst ?? null);
    setSettling(true);
    setSettleFailed(false);
    if (outcome === 'accepted') {
      setPages([]);
      setFirstSnapshot(undefined);
      setNotice(false);
    }
    await queryClient.invalidateQueries({
      queryKey: ownerModulePrefix(shopId, account?.authGeneration ?? -1, 'attention'),
    });
  }
  async function more() {
    if (!last?.nextCursor || !displayedFirst) return;
    if (!firstSnapshot) setFirstSnapshot(displayedFirst);
    const shopId = account?.shopId ?? '';
    const key = ownerQueryKey(shopId, account?.authGeneration ?? -1, 'attention', {
      limit: 50,
      cursor: last.nextCursor,
    });
    const next = await queryClient
      .fetchQuery({
        queryKey: key,
        queryFn: async () => {
          const value = await ownerDashboardReads.attention(
            readClient(),
            shopId,
            50,
            last.nextCursor,
          );
          const accepted = acceptOwnerSnapshot(
            key,
            value,
            queryClient.getQueryData<AttentionPageData>(key),
          );
          if (accepted === value) recordOwnerReceipt(key, accepted.asOf);
          return accepted;
        },
      })
      .catch(() => null);
    if (next) {
      if (JSON.stringify(next.totals) !== JSON.stringify(displayedFirst.totals)) {
        setNotice(true);
        return;
      }
      setPages((prev) => [...prev, next]);
    }
  }
  async function refreshList() {
    setPages([]);
    setNotice(false);
    setFirstSnapshot(undefined);
    await first.refresh();
    setSettlingSnapshot(null);
  }
  return (
    <div className="owner-page">
      <h1>Attention</h1>
      <ReadState loading={first.isLoading} failed={first.isError} />
      {updatesAvailable && (
        <p role="status">
          Updates available —{' '}
          <button type="button" onClick={() => void refreshList()}>
            Refresh
          </button>
        </p>
      )}
      {notice && (
        <p role="status">
          The list changed while loading —{' '}
          <button type="button" onClick={() => void refreshList()}>
            Refresh
          </button>
        </p>
      )}
      {settleFailed && (
        <p role="status">
          Couldn't refresh.{' '}
          <button
            type="button"
            onClick={() => {
              setSettleFailed(false);
              void refreshList();
            }}
          >
            Refresh
          </button>
        </p>
      )}
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
      {displayedFirst && (
        <>
          <p>
            {actionCountCopy(displayedFirst.totals.actionable)} · {displayedFirst.totals.warning}{' '}
            {displayedFirst.totals.warning === 1 ? 'warning' : 'warnings'}
          </p>
          <section
            className="owner-attention-inline"
            aria-labelledby="owner-attention-items-title"
            inert={desktop}
          >
            <h2 id="owner-attention-items-title">Open attention items</h2>
            {items.length ? (
              <AttentionRows
                items={items}
                onAttentionLifecycleChange={(outcome) => void resetAfterReview(outcome)}
                onReviewStarted={() => {
                  if (displayedFirst) setFirstSnapshot(displayedFirst);
                }}
                updating={settling}
                showCashReview
              />
            ) : (
              <p tabIndex={-1} data-attention-empty>
                No open attention items.
              </p>
            )}
          </section>
          <div inert={!desktop} className="owner-attention-desktop-host">
            <AttentionMasterDetail
              items={items}
              selectedId={selectedItem?.attentionId ?? null}
              onSelect={setSelectedId}
              onAttentionLifecycleChange={(outcome) => void resetAfterReview(outcome)}
              onReviewStarted={() => {
                if (displayedFirst) setFirstSnapshot(displayedFirst);
              }}
              updating={settling}
            />
          </div>
          {last?.hasMore && (
            <button type="button" onClick={() => void more()}>
              Show more
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function OwnerSalesPage() {
  const [params, setParams] = useSearchParams();
  const windowParam = params.get('window') ?? 'TODAY';
  const windowName =
    windowParam === '30'
      ? '30_TRADING_SESSIONS'
      : windowParam === '7'
        ? '7_TRADING_SESSIONS'
        : 'TODAY';
  const data = useOwnerRead('sales', windowName, (shop) =>
    ownerDashboardReads.sales(readClient(), shop, windowName),
  );
  return (
    <div className="owner-page">
      <h1>Sales</h1>
      <label>
        Trading window{' '}
        <select value={windowParam} onChange={(e) => setParams({ window: e.target.value })}>
          <option value="TODAY">Current day</option>
          <option value="7">Last 7 trading sessions</option>
          <option value="30">Last 30 trading sessions</option>
        </select>
      </label>
      <ReadState loading={data.isLoading} failed={data.isError} />
      {data.data && data.data.status !== 'AVAILABLE' && (
        <p role={data.data.status === 'UNAVAILABLE' ? 'alert' : 'status'}>
          {data.data.status === 'NO_CURRENT_BUSINESS_SESSION'
            ? 'No current business session.'
            : data.data.status === 'NO_TRADING_SESSIONS'
              ? 'No trading sessions in this window.'
              : 'Sales information unavailable.'}
        </p>
      )}
      {data.data?.status === 'AVAILABLE' && (
        <>
          <p className="owner-sales-disclosure">Refunds and corrections are not supported.</p>
          <p>
            Gross sales{' '}
            <strong>
              <Money cents={data.data.grossSalesCents} />
            </strong>
          </p>
          <p>
            Transactions <strong>{data.data.transactionCount ?? 'Unknown'}</strong>
          </p>
          <p>
            Average per sale (rounded):{' '}
            {data.data.averageBasketDenominator === 0
              ? 'No sales'
              : (formatOwnerAverage(
                  data.data.averageBasketNumeratorCents,
                  data.data.averageBasketDenominator,
                ) ?? 'Unknown')}
          </p>
          <Section title="Payment mix">
            <dl>
              <dt>Cash</dt>
              <dd>
                <Money cents={data.data.cashCents} />
              </dd>
              <dt>Card</dt>
              <dd>
                <Money cents={data.data.cardCents} />
              </dd>
              <dt>Credit</dt>
              <dd>
                <Money cents={data.data.creditCents} />
              </dd>
              <dt>Unallocated / tender not recorded</dt>
              <dd>
                <Money cents={data.data.unallocatedTenderCents} />
              </dd>
            </dl>
          </Section>
          <Section title="Trading sessions">
            <ol>
              {data.data.sessions.map((s) => (
                <li key={s.sessionId}>
                  {s.businessDate}
                  {s.inProgress ? ' · in progress' : ''} · <Money cents={s.grossSalesCents} /> ·{' '}
                  {s.transactionCount} transactions
                </li>
              ))}
            </ol>
          </Section>
          <Section title="Top products by quantity">
            <ol>
              {data.data.topProductsByQuantity.map((p) => (
                <li key={p.productId}>
                  {p.productName} · {formatOwnerQuantity(p.quantityThousandths, p.unitCode)}
                </li>
              ))}
            </ol>
          </Section>
          <Section title="Top products by revenue">
            <ol>
              {data.data.topProductsByRevenue.map((p) => (
                <li key={p.productId}>
                  {p.productName} · <Money cents={p.grossSalesCents} />
                </li>
              ))}
            </ol>
          </Section>
          <Section title="Latest Sales">
            <ol>
              {data.data.recentSales.map((s) => (
                <li key={s.saleId}>
                  <Money cents={s.grossCents} /> · {actorLabel(s.actorRole)} ·{' '}
                  {formatOwnerTime(s.recordedAt)}
                </li>
              ))}
            </ol>
          </Section>
        </>
      )}
    </div>
  );
}

export function OwnerCashPage() {
  const data = useOwnerRead('cash', null, (shop) => ownerDashboardReads.cash(readClient(), shop));
  const session = useOwnerRead('session', null, (shop) =>
    ownerDashboardReads.session(readClient(), shop),
  );
  const c = data.data;
  const activeSession =
    session.data?.currentSession?.state === 'ACTIVE' ||
    session.data?.currentSession?.state === 'OPEN';
  const notSubmittedCopy = activeSession
    ? 'No count yet — no closing in progress'
    : session.data?.currentSession?.state === 'CLOSING'
      ? 'Cash count not submitted'
      : 'Count not submitted';
  return (
    <div className="owner-page">
      <h1>Cash</h1>
      <ReadState loading={data.isLoading} failed={data.isError} />
      {c && c.status === 'NO_CURRENT_BUSINESS_SESSION' ? (
        <p>No current business session.</p>
      ) : c?.status === 'UNAVAILABLE' ? (
        <p role="alert">Cash information unavailable.</p>
      ) : (
        c && (
          <>
            <Quality value={c.quality} />
            <p>
              Basis:{' '}
              {c.basisState === 'NOT_ESTABLISHED'
                ? 'No opening basis'
                : c.basisState === 'EXPECTED_UNKNOWN'
                  ? 'Expected amount unknown'
                  : c.basisState === 'ESTABLISHED'
                    ? 'Opening basis established'
                    : 'Unknown'}
            </p>
            <p>
              Expected cash: <Money cents={c.expectedCents} />
            </p>
            <p>
              {c.countState === 'NOT_SUBMITTED'
                ? notSubmittedCopy
                : c.countState === 'NOT_APPLICABLE'
                  ? 'Cash count not applicable'
                  : c.latestCount
                    ? `Counted ${formatOwnerMoney(c.latestCount.countedCents)} · ${cashVarianceCopy(c.latestCount.varianceCents)}`
                    : 'Count state unknown'}
            </p>
            {c.latestCount && c.sessionId && c.latestCount.attemptSeq != null && (
              <CashVarianceReview
                countId={c.latestCount.countId}
                sessionId={c.sessionId}
                attemptSeq={c.latestCount.attemptSeq}
                referenceVarianceCents={c.latestCount.varianceCents}
              />
            )}
            {c.movementTotals && (
              <Section title="Cash movements">
                <p>
                  Cash Sales: <Money cents={c.movementTotals.cashSalesCents} />
                </p>
                <p>
                  Cash expenses: <Money cents={c.movementTotals.cashExpensesCents} />
                </p>
                <p>
                  Deposits: <Money cents={c.movementTotals.depositsCents} />
                </p>
                <p>
                  Repayments: <Money cents={c.movementTotals.repaymentsCents} />
                </p>
              </Section>
            )}
            {c.expectedDepositCents != null && (
              <p>
                Expected to bank (estimate): <Money cents={c.expectedDepositCents} />. Does not
                reduce cash.
              </p>
            )}
            {c.possibleUnsynced && (
              <p>The tablet may have work it hasn't sent. We can't confirm this from here.</p>
            )}
            <Section title="Deposits">
              <ol>
                {(c.deposits ?? []).map((d) => (
                  <li key={d.depositId}>
                    {d.bankedOn} · expected <Money cents={d.expectedCents} /> · actual{' '}
                    <Money cents={d.actualCents} /> · difference <Money cents={d.varianceCents} />
                  </li>
                ))}
              </ol>
            </Section>
          </>
        )
      )}
    </div>
  );
}

export function OwnerStockRoutePage() {
  return (
    <div className="owner-page">
      <h1>Stock</h1>
      <OwnerStockSummary />
      <ExistingStock showTitle={false} />
    </div>
  );
}
function OwnerStockSummary() {
  const data = useOwnerRead('stock', null, (shop) => ownerDashboardReads.stock(readClient(), shop));
  const d = data.data;
  return (
    <Section title="Selling risk and inventory integrity">
      <ReadState loading={data.isLoading} failed={data.isError} />
      {d?.status === 'UNAVAILABLE' && <p role="alert">Stock summary unavailable.</p>}
      {d?.status === 'AVAILABLE' && d.counts && (
        <>
          <h3>Selling risk</h3>
          <p>Out of stock: {d.counts.outOfStock}</p>
          <p>Low stock: {d.counts.lowStock}</p>
          <p>In stock with threshold: {d.counts.inStockWithThreshold}</p>
          <p>In stock without threshold: {d.counts.missingThreshold}</p>
          <p>Not initialised: {d.counts.notInitialized}</p>
          <h3>Inventory integrity</h3>
          <p>Count state: {d.countState ? stockCountCopy[d.countState] : 'Unknown'}</p>
          <p>Negative expected: {d.counts.negative}</p>
          <p>Reconciliation required: {d.reconciliationRequiredCount}</p>
          <p>Unresolved discrepancies: {d.unresolvedDiscrepancyCount}</p>
          <p>Receiving exceptions: {d.receivingExceptionCount}</p>
          {d.inTransitThousandths !== '0' && <p>Stock in transit</p>}
          <Quality value={d.quality} />
        </>
      )}
    </Section>
  );
}

export function OwnerCreditPage() {
  const data = useOwnerRead('credit', null, (shop) =>
    ownerDashboardReads.credit(readClient(), shop),
  );
  const d = data.data;
  return (
    <div className="owner-page">
      <h1>Credit</h1>
      <ReadState loading={data.isLoading} failed={data.isError} />
      {d?.status === 'UNAVAILABLE' && <p role="alert">Credit information unavailable.</p>}
      {d?.status === 'AVAILABLE' && (
        <>
          <Quality value={d.quality} />
          <p>
            Outstanding: <Money cents={d.outstandingCents} />
          </p>
          <p>Customers with balance: {d.customerCount}</p>
          <p>
            Overdue: <Money cents={d.overdueCents} /> · {d.overdueCustomers} customers
          </p>
          <p>Banned customers: {d.bannedCustomers}</p>
          <p>
            Repayments this session: <Money cents={d.repaymentsCurrentSessionCents} />
          </p>
          <p>Customers with available Credit: {d.customersWithHeadroom}</p>
          <p>Customer rows are limited to the 50 returned by the server.</p>
          <OwnerCreditCustomerRows customers={d.customers ?? []} />
          <Section title="Recent Credit Sales">
            <ol>
              {d.recentCreditSales?.map((s) => (
                <li key={s.saleId}>
                  <Money cents={s.creditCents} /> · {formatOwnerTime(s.recordedAt)}
                </li>
              ))}
            </ol>
          </Section>
        </>
      )}
    </div>
  );
}

export function OwnerCreditCustomerRows({
  customers,
}: {
  customers: NonNullable<OwnerCreditSummary['customers']>;
}) {
  return (
    <ul>
      {customers.map((c) => (
        <li key={c.customerRef}>
          {c.name ?? 'Name unavailable'} {c.surname ?? ''} · outstanding{' '}
          <Money cents={c.outstandingCents} /> · overdue <Money cents={c.overdueCents} /> · oldest
          due {c.oldestOpenDueOn ?? 'None'} · ban {c.banActive ? 'Active' : 'Not active'} · until{' '}
          {c.banUntilExclusive ?? 'No date'} · available Credit/headroom{' '}
          <Money cents={c.availableHeadroomCents} /> ·{' '}
          {eligibilityCopy[c.eligibilityReason] ?? 'Credit eligibility unknown'}
        </li>
      ))}
    </ul>
  );
}
const eligibilityCopy: Record<string, string> = {
  eligible: 'Eligible',
  banned: 'Credit is banned',
  limit_reached: 'No available headroom',
  no_credit_limit: 'No Credit limit',
  overdue_balance: 'Overdue balance',
  customer_inactive: 'Customer is inactive',
};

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
      <h1>Activity</h1>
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
    <div className="owner-page">
      <h1>Catalogue</h1>
      <CatalogueWorkspace owner showTitle={false} />
    </div>
  );
}
