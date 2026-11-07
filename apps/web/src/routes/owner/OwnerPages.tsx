import { lazy, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Link, useLocation, useParams, useSearchParams } from 'react-router-dom';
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
  formatOwnerInventoryQuantity,
  formatOwnerMoney,
  formatOwnerQuantity,
  formatOwnerTime,
} from './owner-formatters';
import { useOwnerRead } from './use-owner-read';
import { ownerDashboardViewFor, type OwnerDashboardView } from './owner-navigation';
import { OwnerPageTitle } from './OwnerPageTitle';
import ExistingOwnerHome from './OwnerHomePage';
import ExistingStock from './OwnerStockPage';
import { Money } from './OwnerMoney';
import { CatalogueWorkspace } from '../../features/catalogue/CatalogueWorkspace';
import { CashDepositCustodyPanel } from '../../features/cash/CashDepositCustodyPanel';
import type {
  OwnerInventoryValuationV1,
  OwnerProfitabilityReportV1,
  AttentionEnvelope,
  OwnerActivityItem,
  OwnerAttentionItem,
  OwnerAttentionItemsPage as AttentionPageData,
  OwnerActivityItemsPage as ActivityPageData,
  OwnerActivityFeedV2,
  OwnerCreditSummary,
  OwnerExpenseRegisterV3,
  OwnerSessionHistoryV1,
} from '@avyl/sync-contracts';
import { getSupabaseClient } from '../../data/remote/client';
import { useAccess } from '../../auth/useAccess';
import { CashVarianceReview } from './CashVarianceReview';
import { useAttentionSearch } from '../../features/resolution/use-attention-search';
import { RefundStatusPanel, UnrecognisedAttentionItem } from './AttentionItemViews';
import { ResolutionPanel } from './ResolutionPanel';
import { resolutionSubjectOf } from '../../features/resolution/resolution-subject';
import { formatRefundActivity, parseRefundActivity } from './RefundPresentation.helpers';
import { RefundLifecycleTile } from './RefundPresentation';
import { presentActivity } from './activity-presentation';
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
  W8: 'Cash handover is still in custody',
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
  custody_outstanding: 'Cash handover is still in custody',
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
  owner_acknowledged: 'Owner acknowledged — not verified. Effects remain open.',
  partially_verified: 'Some effects verified by shop records; others remain open.',
  device_claim_registered: 'A tablet reported this entry. The report is not a shop record.',
  refund_attempt_unresolved: 'Refund started; outcome not reported',
  refund_financial_finalization_pending: 'Refund steps done; not yet finalised',
  refund_authorizer_revoked: 'Approving Owner no longer has access',
  refund_attempt_executed: 'A refund step was reported done',
  refund_attempt_not_executed: 'A refund step was reported not done',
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
const valuationCostCoverageCopy = {
  NO_STOCK: 'No stock',
  COMPLETE: 'Known cost for all recorded stock',
  PARTIAL: 'Some recorded stock has unknown cost',
  UNKNOWN: 'Acquisition cost unknown',
  INTEGRITY_ERROR: 'Needs review',
} as const;
const valuationRetailStateCopy = {
  NO_STOCK: 'No stock',
  COMPLETE: 'Complete',
  PARTIAL: 'Partial',
  INTEGRITY_ERROR: 'Needs review',
  UNAVAILABLE: 'Unavailable',
} as const;
const valuationExclusionCopy = {
  NEGATIVE_STOCK: 'Negative stock is excluded',
  INACTIVE: 'Product is inactive',
  NOT_FOR_SALE: 'Product is not for sale',
  NOT_FIXED_PRICE: 'Product has no fixed selling price',
  MISSING_PRICE: 'No current selling price',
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
function attentionTitle(item: AttentionEnvelope): string {
  if (item.type === 'A4' && item.params.amountCents !== undefined) {
    const amount = BigInt(item.params.amountCents);
    const magnitude = amount < 0n ? -amount : amount;
    const direction = amount < 0n ? 'short' : amount > 0n ? 'over' : 'has no difference';
    const reopened = item.params.reasonCode === 'cash_variance_reopened';
    return `Cash count ${direction} ${formatOwnerMoney(magnitude.toString()) ?? 'amount unknown'} — ${reopened ? 'review reopened' : 'not yet reviewed'}`;
  }
  if (isRefundAttention(item)) return 'Refund needs attention';
  if (item.canonicalRef.kind === 'local_recovery_claim') return 'Device recovery claim';
  return titleCopy[item.titleCode];
}
function isRefundAttention(item: AttentionEnvelope): boolean {
  return item.canonicalRef.kind === 'refund_authorization';
}
function AttentionAmount({ item }: { item: AttentionEnvelope }) {
  if (item.params.amountCents === undefined || item.type === 'A4') return null;
  // An approved refund amount is not a payout; only a reported and finalised refund moves money.
  return (
    <p>
      {isRefundAttention(item) && 'Authorised amount: '}
      <Money cents={item.params.amountCents} />
    </p>
  );
}
/** No `/owner/refund` route exists; refund items are already on Attention (F-17). */
function AttentionDestinationLink({ item }: { item: AttentionEnvelope }) {
  if (item.actionRoute === 'refund') {
    return item.canonicalRef.saleId ? (
      <Link to={`/owner/reports/sale/${item.canonicalRef.saleId}`}>
        Open original sale and refund history
      </Link>
    ) : null;
  }
  return (
    <Link to={item.actionRoute === 'system' ? '/owner#system' : `/owner/${item.actionRoute}`}>
      {item.actionRoute === 'system'
        ? actionDestinationCopy.system
        : `Open ${actionDestinationCopy[item.actionRoute]}`}
    </Link>
  );
}
function Quality({ value }: { value: keyof typeof qualityCopy }) {
  return <span className="owner-chip">Data quality: {qualityCopy[value]}</span>;
}
function actorLabel(role: 'owner' | 'worker' | 'system' | 'unknown') {
  return { owner: 'Owner', worker: 'Worker', system: 'AVYL', unknown: 'Actor unknown' }[role];
}
interface AttentionEntry {
  readonly item: OwnerAttentionItem;
  /** attentionId, or `unparsed:<page>:<index>` for a placeholder that has no valid id. */
  readonly key: string;
}
function attentionEntries(
  pages: readonly { readonly items: readonly OwnerAttentionItem[] }[],
): AttentionEntry[] {
  const seen = new Set<string>();
  return pages.flatMap((page, pageIndex) =>
    page.items.flatMap((item, itemIndex): AttentionEntry[] => {
      if (item.attentionId === null) return [{ item, key: `unparsed:${pageIndex}:${itemIndex}` }];
      if (seen.has(item.attentionId)) return [];
      seen.add(item.attentionId);
      return [{ item, key: item.attentionId }];
    }),
  );
}
function SeverityIcon({ severity }: { severity: OwnerAttentionItem['severity'] }) {
  return severity === 'CRITICAL' ? (
    <ShieldAlert aria-hidden="true" />
  ) : severity === 'WARNING' ? (
    <AlertTriangle aria-hidden="true" />
  ) : severity === 'INFORMATIONAL' ? (
    <Info aria-hidden="true" />
  ) : (
    <CircleHelp aria-hidden="true" />
  );
}
function severityText(severity: OwnerAttentionItem['severity']) {
  return severity === 'UNKNOWN' ? 'Unknown' : severityCopy[severity];
}
function severityClassName(severity: OwnerAttentionItem['severity']) {
  return severity === 'UNKNOWN' ? '' : ` owner-severity-${severity.toLowerCase()}`;
}
function hasReviewPanel(item: AttentionEnvelope) {
  return (
    isRefundAttention(item) ||
    item.canonicalRef.kind === 'local_recovery_claim' ||
    (item.canonicalRef.kind === 'operation' && (item.type === 'C1' || item.type === 'A1'))
  );
}
function AttentionEnvelopeSummary({ item }: { item: AttentionEnvelope }) {
  return (
    <>
      <AttentionAmount item={item} />
      {item.params.reasonCode && <p>{reasonCopy[item.params.reasonCode]}</p>}
      {item.params.productName && <p>{item.params.productName}</p>}
      {item.params.customerName && <p>{item.params.customerName}</p>}
      {item.params.quantityThousandths && (
        <p>{formatOwnerQuantity(item.params.quantityThousandths, 'units')}</p>
      )}
      {item.effectRisk && <p>{riskCopy[item.effectRisk]}</p>}
    </>
  );
}
function AttentionRows({
  entries,
  onAttentionLifecycleChange,
  onReviewStarted,
  updating = false,
  showCashReview = false,
  expandedKey = null,
  onExpand,
  renderPanel,
}: {
  entries: readonly AttentionEntry[];
  onAttentionLifecycleChange?: ((outcome: 'accepted' | 'rejected') => void) | undefined;
  onReviewStarted?: (() => void) | undefined;
  updating?: boolean;
  showCashReview?: boolean;
  expandedKey?: string | null;
  onExpand?: ((key: string | null) => void) | undefined;
  renderPanel?: ((item: AttentionEnvelope) => ReactNode) | undefined;
}) {
  return (
    <ol className="owner-attention-list">
      {entries.map(({ item: entry, key }) => {
        if (entry.kind !== 'envelope')
          return (
            <li
              key={key}
              className={`owner-attention owner-attention-unrecognised-row${severityClassName(entry.severity)}`}
            >
              <span className="owner-severity-label">
                <SeverityIcon severity={entry.severity} /> {severityText(entry.severity)}
              </span>
              <div>
                <h3
                  tabIndex={-1}
                  {...(entry.attentionId
                    ? { 'data-attention-heading': true, 'data-attention-id': entry.attentionId }
                    : {})}
                >
                  Unrecognised attention item
                </h3>
                <UnrecognisedAttentionItem item={entry} />
              </div>
            </li>
          );
        const item = entry.value;
        const expandable = Boolean(renderPanel && onExpand && hasReviewPanel(item));
        const expanded = expandable && expandedKey === key;
        return (
          <li key={key} className={`owner-attention${severityClassName(item.severity)}`}>
            <span className="owner-severity-label">
              <SeverityIcon severity={item.severity} /> {severityCopy[item.severity]}
            </span>
            <div>
              <h3 tabIndex={-1} data-attention-heading data-attention-id={item.attentionId}>
                {attentionTitle(item)}
              </h3>
              {updating && <p>Updating…</p>}
              <AttentionEnvelopeSummary item={item} />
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
              {expandable && (
                <button
                  type="button"
                  className="owner-attention-expand"
                  aria-expanded={expanded}
                  onClick={() => onExpand?.(expanded ? null : key)}
                >
                  {expanded ? 'Hide details' : 'Show details'}
                </button>
              )}
              {expanded && renderPanel?.(item)}
            </div>
            <AttentionDestinationLink item={item} />
          </li>
        );
      })}
    </ol>
  );
}

function AttentionMasterDetail({
  entries,
  selectedKey,
  onSelect,
  onAttentionLifecycleChange,
  onReviewStarted,
  updating = false,
  renderPanel,
}: {
  entries: readonly AttentionEntry[];
  selectedKey: string | null;
  onSelect: (key: string) => void;
  onAttentionLifecycleChange?: ((outcome: 'accepted' | 'rejected') => void) | undefined;
  onReviewStarted?: (() => void) | undefined;
  updating?: boolean;
  renderPanel?: ((item: AttentionEnvelope) => ReactNode) | undefined;
}) {
  const headingId = useId();
  const selectable = entries.filter((entry) => entry.item.attentionId !== null);
  const selected = selectable.find((entry) => entry.key === selectedKey) ?? selectable[0];

  if (entries.length === 0)
    return (
      <p tabIndex={-1} data-attention-empty>
        No open attention items.
      </p>
    );

  return (
    <div className="owner-attention-workspace">
      <ol className="owner-attention-master" aria-label="Open attention items">
        {entries.map(({ item, key }) => (
          <li key={key}>
            {item.attentionId === null ? (
              // A placeholder without a valid id is static: not selectable, never in ?item=.
              <span className="owner-attention-master-row owner-attention-master-static">
                <span className="owner-severity-label">
                  <SeverityIcon severity={item.severity} />
                  {severityText(item.severity)}
                </span>
                <span>Unrecognised attention item</span>
              </span>
            ) : (
              <button
                type="button"
                className="owner-attention-master-row"
                aria-pressed={selected?.key === key}
                aria-controls={`${headingId}-detail`}
                onClick={() => onSelect(key)}
              >
                <span className={`owner-severity-label${severityClassName(item.severity)}`}>
                  <SeverityIcon severity={item.severity} />
                  {severityText(item.severity)}
                </span>
                {item.kind === 'envelope' ? (
                  <>
                    <span>{attentionTitle(item.value)}</span>
                    {item.value.params.productName && <span>{item.value.params.productName}</span>}
                    {item.value.params.customerName && (
                      <span>{item.value.params.customerName}</span>
                    )}
                    <time dateTime={item.value.openedAt}>
                      {formatOwnerTime(item.value.openedAt)}
                    </time>
                  </>
                ) : (
                  <span>Unrecognised attention item</span>
                )}
              </button>
            )}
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
            data-attention-id={selected.item.attentionId ?? undefined}
          >
            {selected.item.kind === 'envelope'
              ? attentionTitle(selected.item.value)
              : 'Unrecognised attention item'}
          </h2>
          {updating && <p>Updating…</p>}
          <p className={`owner-severity-label${severityClassName(selected.item.severity)}`}>
            <SeverityIcon severity={selected.item.severity} />
            {severityText(selected.item.severity)}
          </p>
          {selected.item.kind === 'envelope' ? (
            <AttentionEnvelopeDetail
              item={selected.item.value}
              onAttentionLifecycleChange={onAttentionLifecycleChange}
              onReviewStarted={onReviewStarted}
              renderPanel={renderPanel}
            />
          ) : (
            <UnrecognisedAttentionItem item={selected.item} />
          )}
        </section>
      )}
    </div>
  );
}

function AttentionEnvelopeDetail({
  item: selected,
  onAttentionLifecycleChange,
  onReviewStarted,
  renderPanel,
}: {
  item: AttentionEnvelope;
  onAttentionLifecycleChange?: ((outcome: 'accepted' | 'rejected') => void) | undefined;
  onReviewStarted?: (() => void) | undefined;
  renderPanel?: ((item: AttentionEnvelope) => ReactNode) | undefined;
}) {
  return (
    <>
      <AttentionEnvelopeSummary item={selected} />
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
      {hasReviewPanel(selected) && renderPanel?.(selected)}
      <AttentionDestinationLink item={selected} />
    </>
  );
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
      return <OwnerViewInDevelopment view={view} />;
  }
}

/** A future dashboard view: says so plainly, makes no reads and shows no shop data. */
function OwnerViewInDevelopment({ view }: { readonly view: OwnerDashboardView }) {
  const titleId = useId();
  return (
    <div className="owner-page luna-home">
      <OwnerPageTitle>Shop {view.label}</OwnerPageTitle>
      <section className="owner-card luna-panel luna-view-pending" aria-labelledby={titleId}>
        <h2 id={titleId}>This view is being developed.</h2>
        <p>
          {view.label}: {view.purpose} It does not show shop data yet.
        </p>
        <p>
          <Link to="/owner">Return to Overview</Link>
        </p>
      </section>
    </div>
  );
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
            to="/owner/credit"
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
                <AttentionRows entries={attentionEntries([attention.data]).slice(0, 5)} />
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

const searchStatusCopy = {
  searching: 'Looking for the linked item…',
  exhausted: 'Not found in the loaded items.',
  bound_reached: 'Not found in the loaded items. More items are available.',
  failed: "Couldn't load more items to look for the linked item.",
} as const;

export function OwnerAttentionPage() {
  const { account } = useAccess();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [pages, setPages] = useState<AttentionPageData[]>([]);
  const [notice, setNotice] = useState(false);
  const [firstSnapshot, setFirstSnapshot] = useState<AttentionPageData | undefined>();
  const [settlingSnapshot, setSettlingSnapshot] = useState<AttentionPageData | null>(null);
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
    /** Which review settled: cash review copy or a closing resolution command (design §7.1). */
    kind: 'cash' | 'resolution';
    appendedCount: number;
    shopId: string;
    generation: number;
  } | null>(null);
  const focusTarget = useRef<string | null>(null);
  const first = useOwnerRead('attention', { limit: 50 }, (shop) =>
    ownerDashboardReads.attention(readClient(), shop, 50),
  );
  const qualityTotals = useOwnerRead('attention-quality-totals', null, (shop) =>
    ownerDashboardReads.attentionQualityTotalsV1(readClient(), shop),
  );
  const attentionSnapshotAge = ownerResponseAge(
    ownerQueryKey(account?.shopId ?? '', account?.authGeneration ?? -1, 'attention', { limit: 50 }),
  );
  const displayedFirst = settlingSnapshot ?? firstSnapshot ?? first.data;
  const updatesAvailable = Boolean(
    first.data && firstSnapshot && first.data.asOf !== firstSnapshot.asOf,
  );
  const loaded = [displayedFirst, ...pages].filter((p): p is AttentionPageData => Boolean(p));
  const entries = attentionEntries(loaded);
  const selectable = entries.filter((entry) => entry.item.attentionId !== null);
  // `?item=` holds an attention id only; it never carries a tablet reference or other data.
  const requestedId = params.get('item');
  const requestedEntry = requestedId
    ? selectable.find((entry) => entry.key === requestedId)
    : undefined;
  const selectedEntry = requestedEntry ?? selectable[0];
  const selectedId = selectedEntry?.key ?? null;
  const last = loaded.at(-1);
  function selectItem(id: string | null) {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (id) next.set('item', id);
        else next.delete('item');
        return next;
      },
      { replace: true },
    );
  }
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
        const all = attentionEntries([canonicalFirst, ...rebuilt]).filter(
          (entry) => entry.item.attentionId !== null,
        );
        setPages(rebuilt);
        setSettling(false);
        if (pending.selectedId !== null && !all.some((entry) => entry.key === pending.selectedId)) {
          const nextItem = all.length ? all[Math.min(pending.index, all.length - 1)] : undefined;
          selectItem(nextItem?.key ?? null);
          focusTarget.current = nextItem?.key ?? '__empty__';
        }
      })();
      setAnnouncement('');
      return;
    }
    const next = attentionEntries([first.data]).filter((entry) => entry.item.attentionId !== null);
    const selectedRemoved =
      pending.selectedId !== null && !next.some((entry) => entry.key === pending.selectedId);
    const nextItem = next.length ? next[Math.min(pending.index, next.length - 1)] : undefined;
    if (selectedRemoved) selectItem(nextItem?.key ?? null);
    setSettling(false);
    setSettlingSnapshot(null);
    setSettleFailed(false);
    setPages([]);
    setFirstSnapshot(undefined);
    setNotice(false);
    if (pending.outcome === 'accepted') {
      const count = first.data.totals.actionable;
      const needs = `${count} ${count === 1 ? 'item needs' : 'items need'} action.`;
      // A resolution closure is announced only after the subject read said closesSubject.
      setAnnouncement(
        pending.kind === 'resolution'
          ? `Closed — verified by shop records. ${needs}`
          : `Cash difference marked reviewed. ${needs}`,
      );
    } else setAnnouncement('');
    if (selectedRemoved) focusTarget.current = nextItem?.key ?? '__empty__';
    // selectItem only writes the URL; it is intentionally not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  }, [selectedId, entries.length]);
  async function resetAfterReview(
    outcome: 'accepted' | 'rejected',
    kind: 'cash' | 'resolution' = 'cash',
  ) {
    const shopId = account?.shopId ?? '';
    const index = Math.max(
      0,
      selectable.findIndex((entry) => entry.key === selectedId),
    );
    settlement.current = {
      dataUpdatedAt: first.dataUpdatedAt,
      index,
      selectedId,
      outcome,
      kind,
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
  /** Appends the next page through the canonical append path, stopping on a totals change. */
  async function appendNextPage(): Promise<'appended' | 'totals_changed' | 'failed'> {
    if (!last?.nextCursor || !displayedFirst) return 'failed';
    if (!firstSnapshot) setFirstSnapshot(displayedFirst);
    const next = await fetchAttentionPageAfter(
      queryClient,
      account?.shopId ?? '',
      account?.authGeneration ?? -1,
      last.nextCursor,
    );
    if (!next) return 'failed';
    if (JSON.stringify(next.totals) !== JSON.stringify(displayedFirst.totals)) {
      setNotice(true);
      return 'totals_changed';
    }
    setPages((prev) => [...prev, next]);
    return 'appended';
  }
  async function more() {
    await appendNextPage();
  }
  const search = useAttentionSearch({
    target: requestedId,
    found: Boolean(requestedEntry),
    hasMore: Boolean(last?.hasMore && last.nextCursor),
    ready: Boolean(displayedFirst) && !settling,
    fetchNext: appendNextPage,
  });
  useEffect(() => {
    if (search.status === 'found' && requestedId) focusTarget.current = requestedId;
  }, [search.status, requestedId]);
  async function refreshList() {
    setPages([]);
    setNotice(false);
    setFirstSnapshot(undefined);
    await first.refresh();
    setSettlingSnapshot(null);
  }
  const renderPanel = (item: AttentionEnvelope) =>
    isRefundAttention(item) ? (
      <RefundStatusPanel item={item} />
    ) : resolutionSubjectOf(item) ? (
      <ResolutionPanel
        item={item}
        onCommandSettled={({ closesSubject }) => {
          // A still-open item keeps its selection; if it left the first page the bounded
          // search finds it again (DL-T6). Only a closing subject read settles the list.
          if (closesSubject) void resetAfterReview('accepted', 'resolution');
        }}
      />
    ) : null;
  return (
    <div className="owner-page">
      <OwnerPageTitle>Shop Attention</OwnerPageTitle>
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
      {requestedId &&
        (search.status === 'searching' ||
          search.status === 'exhausted' ||
          search.status === 'bound_reached' ||
          search.status === 'failed') && (
          <p role="status" className="owner-attention-search-status">
            {searchStatusCopy[search.status]}{' '}
            {search.status === 'bound_reached' && (
              <button type="button" onClick={search.keepLooking}>
                Keep looking
              </button>
            )}
            {search.status === 'failed' && (
              <button type="button" onClick={search.retry}>
                Try again
              </button>
            )}
            {(search.status === 'exhausted' || search.status === 'bound_reached') && (
              <button type="button" onClick={() => void refreshList()}>
                Refresh
              </button>
            )}
          </p>
        )}
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
      {displayedFirst && (
        <>
          <p role="status" className="owner-attention-quality">
            {attentionSnapshotAge === 'STALE' || !navigator.onLine
              ? `Showing the last loaded attention snapshot (${formatOwnerTime(displayedFirst.asOf)}); refresh to verify current status.`
              : attentionSnapshotAge === 'UNKNOWN'
                ? `Attention snapshot checked at ${formatOwnerTime(displayedFirst.asOf)}; freshness is unknown.`
                : `Checked ${formatOwnerTime(displayedFirst.asOf)} · ${attentionSnapshotAge.toLowerCase()}`}
          </p>
          <p className="owner-attention-counts">
            {actionCountCopy(displayedFirst.totals.actionable)} · {displayedFirst.totals.critical}{' '}
            critical · {displayedFirst.totals.actionRequired} action required ·{' '}
            {displayedFirst.totals.warning}{' '}
            {displayedFirst.totals.warning === 1 ? 'warning' : 'warnings'} ·{' '}
            {displayedFirst.totals.informational} informational
          </p>
          {qualityTotals.data ? (
            <p
              role={
                qualityTotals.data.status !== 'AVAILABLE' ||
                qualityTotals.data.freshness !== 'CURRENT' ||
                qualityTotals.data.qualityCounts.UNKNOWN > 0
                  ? 'alert'
                  : 'status'
              }
              className="owner-attention-quality-totals"
            >
              {qualityTotals.data.couldNotBeFullyAssessed > 0
                ? `${qualityTotals.data.couldNotBeFullyAssessed} items could not be fully assessed. `
                : ''}
              Quality: {qualityTotals.data.qualityCounts.GOOD} good ·{' '}
              {qualityTotals.data.qualityCounts.INCOMPLETE} incomplete ·{' '}
              {qualityTotals.data.qualityCounts.NEEDS_ATTENTION} needs attention ·{' '}
              {qualityTotals.data.qualityCounts.UNKNOWN} unknown.
              {qualityTotals.data.status !== 'AVAILABLE' ||
              qualityTotals.data.freshness !== 'CURRENT' ||
              qualityTotals.data.qualityCounts.UNKNOWN > 0
                ? ' All-clear status is unavailable.'
                : ''}
            </p>
          ) : qualityTotals.isError ? (
            <p role="alert">
              Attention quality totals are unavailable; all-clear cannot be verified.
            </p>
          ) : null}
          <nav className="owner-attention-chips" aria-label="Attention categories">
            {(
              [
                ['Cash integrity', displayedFirst.totals.categories.cashIntegrity, '/owner/cash'],
                [
                  'Stock integrity',
                  displayedFirst.totals.categories.stockIntegrity,
                  '/owner/stock',
                ],
                [
                  'Unresolved operations',
                  displayedFirst.totals.categories.unresolvedOperations,
                  '/owner/activity',
                ],
                ['Credit', displayedFirst.totals.categories.credit, '/owner/credit'],
                ['Stock levels', displayedFirst.totals.categories.stockLevel, '/owner/stock'],
                ['Device freshness', displayedFirst.totals.categories.freshness, '/owner'],
              ] as const
            )
              .filter(([, count]) => count > 0)
              .map(([label, count, to]) => (
                <Link key={label} to={to} aria-label={`${label}: ${count}`}>
                  {label} <span aria-hidden="true">{count}</span>
                </Link>
              ))}
            {displayedFirst.totals.effectRisk.UNKNOWN_EFFECT > 0 && (
              <span role="status">
                Unknown effects: {displayedFirst.totals.effectRisk.UNKNOWN_EFFECT}
              </span>
            )}
          </nav>
          <section
            className="owner-attention-inline"
            aria-labelledby="owner-attention-items-title"
            inert={desktop}
          >
            <h2 id="owner-attention-items-title">Open attention items</h2>
            {entries.length ? (
              <AttentionRows
                entries={entries}
                onAttentionLifecycleChange={(outcome) => void resetAfterReview(outcome)}
                onReviewStarted={() => {
                  if (displayedFirst) setFirstSnapshot(displayedFirst);
                }}
                updating={settling}
                showCashReview
                expandedKey={requestedEntry ? requestedId : null}
                onExpand={selectItem}
                renderPanel={renderPanel}
              />
            ) : displayedFirst.totals.openParents === 0 &&
              qualityTotals.data?.allClear === true &&
              attentionSnapshotAge === 'CURRENT' &&
              navigator.onLine ? (
              <p tabIndex={-1} data-attention-empty>
                No open attention items as of {formatOwnerTime(displayedFirst.asOf)}.
              </p>
            ) : displayedFirst.totals.openParents === 0 ? (
              <p role="status" tabIndex={-1} data-attention-empty>
                The last loaded page has no open items, but a current all-clear could not be
                verified.
              </p>
            ) : (
              <p role="status">Attention items have not loaded yet.</p>
            )}
          </section>
          <div inert={!desktop} className="owner-attention-desktop-host">
            <AttentionMasterDetail
              entries={entries}
              selectedKey={selectedId}
              onSelect={selectItem}
              onAttentionLifecycleChange={(outcome) => void resetAfterReview(outcome)}
              onReviewStarted={() => {
                if (displayedFirst) setFirstSnapshot(displayedFirst);
              }}
              updating={settling}
              renderPanel={renderPanel}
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
  return (
    <Section title="Digital sale policy">
      {loading ? <p role="status">Loading policy…</p> : null}
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {policy && (
        <>
          <p>
            Status: <strong>{policy.enabled ? 'Active' : 'Disabled'}</strong>
          </p>
          <p>
            Current maximum:{' '}
            <strong>
              {policy.ceilingCents === null
                ? 'Not configured'
                : (formatOwnerMoney(policy.ceilingCents) ?? 'Unavailable')}
            </strong>
          </p>
          <p>
            Maximum applies to each digital-only sale total. Disabling blocks new digital sale
            submissions. LUNA records the sale and payment only; it does not issue airtime or
            electricity value.
          </p>
          <label>
            Maximum value per sale (R)
            <input
              inputMode="decimal"
              value={ceiling}
              onChange={(event) => setCeiling(event.currentTarget.value)}
              placeholder="Enter a maximum"
            />
          </label>
          <div className="owner-actions">
            <button type="button" disabled={busy || loading} onClick={() => void save(true)}>
              {busy ? 'Saving…' : policy.enabled ? 'Save ceiling' : 'Set ceiling and enable'}
            </button>
            {policy.enabled && (
              <button type="button" disabled={busy || loading} onClick={() => void save(false)}>
                Disable digital sales
              </button>
            )}
            <button type="button" disabled={busy || loading} onClick={() => void refresh()}>
              Refresh policy
            </button>
          </div>
        </>
      )}
    </Section>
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
    ownerDashboardReads.salesWithDetails(readClient(), shop, windowName),
  );
  return (
    <div className="owner-page">
      <OwnerPageTitle>Shop Sales</OwnerPageTitle>
      <OwnerDigitalSalePolicyControls />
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
          <p className="owner-sales-disclosure">
            This trading-session summary uses the existing gross basis. Open Reports for canonical
            corrections and completed-refund adjustments.
          </p>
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
            <div className="owner-sales-table">
              <table aria-label="Top products by quantity">
                <thead>
                  <tr>
                    <th scope="col">Product</th>
                    <th scope="col">Type</th>
                    <th scope="col">Quantity</th>
                  </tr>
                </thead>
                <tbody>
                  {data.data.topProductsByQuantity.map((p) => (
                    <tr key={p.productId}>
                      <td>{p.productName}</td>
                      <td>
                        {data.data?.topProductKinds[p.productId] === 'digital_service'
                          ? 'Digital'
                          : data.data?.topProductKinds[p.productId] === 'physical'
                            ? 'Physical'
                            : 'Type unavailable'}
                      </td>
                      <td>{formatOwnerQuantity(p.quantityThousandths, p.unitCode)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
          <Section title="Top products by revenue">
            <div className="owner-sales-table">
              <table aria-label="Top products by revenue">
                <thead>
                  <tr>
                    <th scope="col">Product</th>
                    <th scope="col">Type</th>
                    <th scope="col">Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {data.data.topProductsByRevenue.map((p) => (
                    <tr key={p.productId}>
                      <td>{p.productName}</td>
                      <td>
                        {data.data?.topProductKinds[p.productId] === 'digital_service'
                          ? 'Digital'
                          : data.data?.topProductKinds[p.productId] === 'physical'
                            ? 'Physical'
                            : 'Type unavailable'}
                      </td>
                      <td>
                        <Money cents={p.grossSalesCents} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
          <Section title="Latest Sales">
            <div className="owner-sales-latest">
              {data.data.recentSales.map((s) => {
                const details = data.data?.recentSaleDetails.find(
                  (item) => item.saleId === s.saleId,
                );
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
          </Section>
        </>
      )}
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

function formatProfitabilityMargin(report: OwnerProfitabilityReportV1) {
  if (report.grossProfit?.availability === 'MARGIN_UNDEFINED_ZERO_SALES')
    return 'Undefined: physical net sales are zero';
  if (report.grossProfit?.availability === 'MARGIN_UNDEFINED_NEGATIVE_SALES')
    return 'Undefined: physical net sales are negative';
  return report.grossProfit?.physicalGrossMarginPercent == null
    ? 'Unavailable'
    : `${report.grossProfit.physicalGrossMarginPercent}%`;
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

function businessDateToday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Johannesburg',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const part = (type: 'year' | 'month' | 'day') =>
    parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function OwnerReportsPage() {
  const [params, setParams] = useSearchParams();
  const requestedPeriod = params.get('period');
  const period: 'DAY' | 'WEEK' | 'MONTH' =
    requestedPeriod === 'WEEK' || requestedPeriod === 'MONTH' ? requestedPeriod : 'DAY';
  const anchorDate = /^\d{4}-\d{2}-\d{2}$/.test(params.get('date') ?? '')
    ? params.get('date')!
    : businessDateToday();
  const data = useOwnerRead('reports-sales-v1', { period, anchorDate }, (shop) =>
    ownerDashboardReads.salesReportV1(readClient(), shop, period, anchorDate),
  );
  const cashData = useOwnerRead('reports-cash-v5', { period, anchorDate }, (shop) =>
    ownerDashboardReads.cashReportV5(readClient(), shop, period, anchorDate),
  );
  const procurementData = useOwnerRead('reports-procurement-v1', { period, anchorDate }, (shop) =>
    ownerDashboardReads.procurementReportV1(readClient(), shop, period, anchorDate),
  );
  const creditReport = useOwnerRead('reports-credit-v1', { period, anchorDate }, (shop) =>
    ownerDashboardReads.creditReportV1(readClient(), shop, period, anchorDate),
  );
  const stockReport = useOwnerRead('reports-stock-v1', { period, anchorDate }, (shop) =>
    ownerDashboardReads.stockReportV1(readClient(), shop, period, anchorDate),
  );
  const refundSettlement = useOwnerRead(
    'reports-refund-settlement-v1',
    { period, anchorDate },
    (shop) => ownerDashboardReads.refundSettlementReportV1(readClient(), shop, period, anchorDate),
  );
  const profitability = useOwnerRead('reports-profitability-v1', { period, anchorDate }, (shop) =>
    ownerDashboardReads.profitabilityReportV1(readClient(), shop, period, anchorDate),
  );
  const report = data.data;
  const metrics = report?.metrics;
  return (
    <div className="owner-page">
      <OwnerPageTitle>Shop Reports</OwnerPageTitle>
      <p>Sales reporting follows each session’s opening business date in the shop timezone.</p>
      <div className="owner-report-controls">
        <label>
          Period
          <select
            value={period}
            onChange={(event) => setParams({ period: event.target.value, date: anchorDate })}
          >
            <option value="DAY">Day</option>
            <option value="WEEK">Week (Monday start)</option>
            <option value="MONTH">Month</option>
          </select>
        </label>
        <label>
          Date in period
          <input
            type="date"
            value={anchorDate}
            onChange={(event) => setParams({ period, date: event.target.value })}
          />
        </label>
      </div>
      <nav aria-label="Report sections" className="owner-report-sections">
        <a href="#sales-report">Sales</a>
        <a href="#profitability-report">Profitability</a>
        <a href="#refund-settlement-report">Refund settlement</a>
        <a href="#cash-report">Cash and expenses</a>
        <a href="#procurement-report">Purchases and receiving</a>
        <a href="#credit-report">Credit history</a>
        <a href="#stock-report">Stock quantities</a>
        <Link to="/owner/stock">Purchases and stock</Link>
        <Link to="/owner/credit">Credit</Link>
        <Link to="/owner/activity">Activity</Link>
        <Link to="/owner/attention">Attention</Link>
      </nav>
      <ReadState loading={data.isLoading} failed={data.isError} />
      {report?.status === 'NO_SESSIONS_IN_PERIOD' && (
        <p role="status">No trading sessions opened in this reporting period.</p>
      )}
      <section id="profitability-report" aria-labelledby="profitability-report-heading">
        <h2 id="profitability-report-heading">Profitability</h2>
        <p>
          Physical product gross profit · Excludes digital services. Digital costs and commissions
          are not included.
        </p>
        <ReadState loading={profitability.isLoading} failed={profitability.isError} />
        {profitability.data?.status === 'NO_SESSIONS_IN_PERIOD' && (
          <p>No trading sessions opened in this period.</p>
        )}
        {profitability.data?.status === 'AVAILABLE' && (
          <>
            <dl>
              <dt>Physical net sales</dt>
              <dd>
                <Money cents={profitability.data.revenue?.physicalNetSalesCents} />
              </dd>
              <dt>Digital net sales</dt>
              <dd>
                <Money cents={profitability.data.revenue?.digitalNetSalesCents} />
              </dd>
              <dt>Net completed sales</dt>
              <dd>
                <Money cents={profitability.data.revenue?.netCompletedSalesCents} />
              </dd>
              <dt>Physical COGS</dt>
              <dd>
                <Money cents={profitability.data.cost?.physicalCogsCents} />
              </dd>
              <dt>Physical product gross profit</dt>
              <dd>
                <strong>
                  <Money cents={profitability.data.grossProfit?.physicalProductGrossProfitCents} />
                </strong>
              </dd>
              <dt>Physical gross margin</dt>
              <dd>{formatProfitabilityMargin(profitability.data)}</dd>
            </dl>
            <p role={profitability.data.quality === 'MISMATCH' ? 'alert' : 'status'}>
              Cost coverage: {profitability.data.cost?.availability ?? 'Unknown'} ·{' '}
              {profitability.data.cost?.coveredEventCount ?? 0} of{' '}
              {profitability.data.cost?.requiredEventCount ?? 0} required movement events covered.
            </p>
            {profitability.data.cost?.missingEventCount ? (
              <p role="alert">
                {profitability.data.cost.missingEventCount} events have missing or unknown cost
                facts; unsupported gross profit and margin are withheld.
              </p>
            ) : null}
            {profitability.data.cost?.noCogsReversalPostedCount ? (
              <p>
                No COGS reversal posted for {profitability.data.cost.noCogsReversalPostedCount}{' '}
                refund restorations. The original acquisition cost may remain unknown.
              </p>
            ) : null}
            {profitability.data.limitations.map((limitation) => (
              <p key={limitation}>{limitation}</p>
            ))}
            <h3>Inventory losses (separate from COGS)</h3>
            <dl>
              <dt>Write-offs</dt>
              <dd>
                <Money cents={profitability.data.inventoryLosses?.writeOffCents} />
              </dd>
              <dt>Negative stock adjustments</dt>
              <dd>
                <Money cents={profitability.data.inventoryLosses?.negativeAdjustmentCents} />
              </dd>
              <dt>Conversion losses</dt>
              <dd>
                <Money cents={profitability.data.inventoryLosses?.conversionLossCents} />
              </dd>
              <dt>Unknown loss events</dt>
              <dd>{profitability.data.inventoryLosses?.unknownLossCount ?? 'Unknown'}</dd>
            </dl>
            <Section title="Reconciliation and quality">
              {Object.entries(profitability.data.reconciliation ?? {}).map(([check, result]) => (
                <p key={check}>
                  {check}: {result}
                </p>
              ))}
            </Section>
          </>
        )}
      </section>
      {report?.status === 'AVAILABLE' && metrics && (
        <>
          <p role={report.quality === 'NEEDS_ATTENTION' ? 'alert' : 'status'}>
            {report.period.status === 'IN_PROGRESS' ? 'Period in progress · ' : ''}
            {report.quality === 'NEEDS_ATTENTION'
              ? 'Financial reconciliation found conflicting canonical facts.'
              : report.quality === 'INCOMPLETE'
                ? 'Partial period data; totals so far may change.'
                : report.quality === 'UNKNOWN'
                  ? 'Report quality is unknown; required source data is unavailable.'
                  : `As of ${formatOwnerTime(report.asOf)}`}
          </p>
          <p>
            Business dates {report.period.from} to {report.period.toExclusive} (exclusive);{' '}
            {report.period.sessionCount} sessions.
          </p>
          <section id="sales-report" aria-labelledby="sales-report-heading">
            <h2 id="sales-report-heading">Sales</h2>
            <dl>
              <dt>Original sale gross</dt>
              <dd>
                <Money cents={metrics.originalGrossCents} />
              </dd>
              <dt>Signed correction effects</dt>
              <dd>
                <Money cents={metrics.signedCorrectionEffectsCents} />
              </dd>
              <dt>Completed refund principal</dt>
              <dd>
                <Money cents={metrics.completedRefundPrincipalCents} />
              </dd>
              <dt>Net completed sales</dt>
              <dd>
                <strong>
                  <Money cents={metrics.netCompletedSalesCents} />
                </strong>
              </dd>
              <dt>Original transactions</dt>
              <dd>{metrics.originalSaleTransactions}</dd>
              <dt>Refunded transactions</dt>
              <dd>{metrics.refundedTransactions}</dd>
              <dt>Net basket</dt>
              <dd>
                {metrics.netBasketDenominator === 0
                  ? 'No original sales'
                  : (formatOwnerAverage(
                      metrics.netBasketNumeratorCents,
                      metrics.netBasketDenominator,
                    ) ?? 'Unknown')}
              </dd>
            </dl>
          </section>
          <section aria-labelledby="sales-products-heading">
            <h2 id="sales-products-heading">Net product performance</h2>
            <p>Quantities stay grouped by product and native unit.</p>
            {metrics.productsTruncated && <p role="status">Showing the first 20 products.</p>}
            {metrics.productsByQuantity.length === 0 ? (
              <p>No net product quantities were recorded in this period.</p>
            ) : (
              <div className="owner-table-scroll">
                <table>
                  <caption>Top products by net quantity</caption>
                  <thead>
                    <tr>
                      <th scope="col">Product</th>
                      <th scope="col">Net quantity</th>
                      <th scope="col">Net value</th>
                    </tr>
                  </thead>
                  <tbody>
                    {metrics.productsByQuantity.map((product) => (
                      <tr key={`${product.productId}:${product.unitCode}`}>
                        <th scope="row">{product.productId}</th>
                        <td>{formatOwnerQuantity(product.netQuantity, product.unitCode)}</td>
                        <td>
                          <Money cents={product.netValueCents} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <Section title="Tender effects">
            <dl>
              <dt>Cash</dt>
              <dd>
                <Money cents={metrics.cashTenderEffectCents} />
              </dd>
              <dt>Card</dt>
              <dd>
                <Money cents={metrics.cardTenderEffectCents} />
              </dd>
              <dt>Credit</dt>
              <dd>
                <Money cents={metrics.creditTenderEffectCents} />
              </dd>
              <dt>Legacy unallocated</dt>
              <dd>
                <Money cents={metrics.legacyUnallocatedCents} />
              </dd>
            </dl>
          </Section>
          <Section title="Reconciliation">
            <p>R1 payment allocation: {report.reconciliation?.R1 ?? 'Unavailable'}</p>
            <p>
              R7 refund consequences: {report.reconciliation?.R7 ?? 'Unavailable'}; payout and
              credit-reduction evidence remain separate.
            </p>
          </Section>
          <section aria-labelledby="sales-possible-effects-heading">
            <h2 id="sales-possible-effects-heading">Possible effects not included in totals</h2>
            <p role={metrics.possibleEffects.count > 0 ? 'alert' : 'status'}>
              {metrics.possibleEffects.count} non-accepted operations remain in this period’s
              canonical sessions.
            </p>
            {metrics.possibleEffects.byCategoryRisk.length > 0 && (
              <ul>
                {metrics.possibleEffects.byCategoryRisk.map((effect) => (
                  <li key={`${effect.operationCategory}:${effect.effectRisk}`}>
                    {effect.operationCategory} · {effect.effectRisk} · {effect.operationCount}{' '}
                    operations · {effect.knownAmountCount} operations have a recorded request amount
                  </li>
                ))}
              </ul>
            )}
            {metrics.possibleEffects.truncated && (
              <p role="status">More than 100 possible effects; showing the first 100.</p>
            )}
            {metrics.possibleEffects.count > 0 && (
              <ul>
                {metrics.possibleEffects.operations.map((effect) => (
                  <li key={effect.operationId}>
                    {effect.operationCategory} · {effect.state} · {effect.effectRisk} ·{' '}
                    {effect.knownAmountCents === null ? (
                      'Amount unknown'
                    ) : (
                      <Money cents={effect.knownAmountCents} />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <Section title="Other reports">
            <ul>
              <li>
                <Link to="/owner/cash">Cash and expenses</Link>
              </li>
              <li>
                <Link to="/owner/stock">Stock quantities</Link>
              </li>
              <li>
                <Link to="/owner/credit">Credit and receivables</Link>
              </li>
              <li>
                <Link to="/owner/activity">Activity</Link>
              </li>
            </ul>
          </Section>
        </>
      )}
      <section id="cash-report" aria-labelledby="cash-report-heading">
        <h2 id="cash-report-heading">Cash and expenses</h2>
        <ReadState loading={cashData.isLoading} failed={cashData.isError} />
        {cashData.data?.status === 'NO_SESSIONS_IN_PERIOD' && (
          <p role="status">No trading sessions opened in this reporting period.</p>
        )}
        {cashData.data && (
          <dl aria-label="Bank deposit custody totals">
            <dt>Cash removed from till at handover</dt>
            <dd>
              <Money cents={cashData.data.custody.cashRemovedFromTillCents} />
            </dd>
            <dt>Delivery reported by custodian</dt>
            <dd>
              <Money cents={cashData.data.custody.bankDeliveryReportedCents} />
            </dd>
            <dt>Evidence reviewed by Owner</dt>
            <dd>
              <Money cents={cashData.data.custody.ownerReviewedCents} />
            </dd>
            <dt>Bank settlement confirmed</dt>
            <dd>No · Sprint 3E does not confirm settlement</dd>
          </dl>
        )}
        {cashData.data && (
          <p role="status">
            {cashData.data.financialActivity.status === 'NO_FINANCIAL_ACTIVITY'
              ? 'No financial activity recorded in this period.'
              : cashData.data.financialActivity.status === 'NO_SESSIONS'
                ? `${cashData.data.financialActivity.offSessionExpenseCount} off-session operating expense(s) totaling ${formatOwnerMoney(cashData.data.financialActivity.offSessionOperatingExpenseCents)} recorded; there are no trading sessions.`
                : `Off-session operating expenses: ${formatOwnerMoney(cashData.data.financialActivity.offSessionOperatingExpenseCents)}. Original operating expenses: ${formatOwnerMoney(cashData.data.financialActivity.expenseCorrectionActivity.originalGrossExpenseCents)}.`}
          </p>
        )}
        {cashData.data && (
          <p>
            Original operating expenses:{' '}
            {formatOwnerMoney(
              cashData.data.financialActivity.expenseCorrectionActivity.originalGrossExpenseCents,
            )}
            . Signed bookkeeping adjustments:{' '}
            {cashData.data.financialActivity.expenseCorrectionActivity.correctionCount}{' '}
            correction(s),{' '}
            {formatOwnerMoney(
              cashData.data.financialActivity.expenseCorrectionActivity.periodAdjustmentCents,
            )}
            . Net adjusted expense effect:{' '}
            {formatOwnerMoney(
              cashData.data.financialActivity.expenseCorrectionActivity
                .adjustedOperatingExpenseCents,
            )}
            . These adjustments do not represent money received.
          </p>
        )}
        {cashData.data &&
          cashData.data.financialActivity.expenseCorrectionActivity.categoryDeltas.length > 0 && (
            <ul aria-label="Expense category correction adjustments">
              {cashData.data.financialActivity.expenseCorrectionActivity.categoryDeltas.map(
                (item) => (
                  <li key={item.category}>
                    {OWNER_EXPENSE_LABELS[item.category as keyof typeof OWNER_EXPENSE_LABELS] ??
                      item.category}
                    : <Money cents={item.deltaCents} /> adjustment
                  </li>
                ),
              )}
            </ul>
          )}
        {cashData.data && (
          <dl aria-label="Cash report quality coverage">
            <dt>Sessions missing a cash count</dt>
            <dd>{cashData.data.qualityDisclosure.missingCountSessions}</dd>
            <dt>Exception closes</dt>
            <dd>{cashData.data.qualityDisclosure.exceptionCloses}</dd>
            <dt>Unreviewed cash variances</dt>
            <dd>{cashData.data.qualityDisclosure.unreviewedVariances}</dd>
            <dt>Pending cash affecting operations</dt>
            <dd>{cashData.data.qualityDisclosure.pendingCashAffectingOperations}</dd>
            <dt>Needs attention operations</dt>
            <dd>{cashData.data.qualityDisclosure.needsAttentionOperations}</dd>
            <dt>Possible unsynced activity</dt>
            <dd>
              {cashData.data.qualityDisclosure.possibleUnsyncedActivity
                ? 'Possible'
                : 'None reported'}
            </dd>
          </dl>
        )}
        {cashData.data?.status === 'AVAILABLE' && cashData.data.metrics && (
          <>
            <p role={cashData.data.quality === 'NEEDS_ATTENTION' ? 'alert' : 'status'}>
              {cashData.data.period.status === 'IN_PROGRESS' ? 'Period in progress. ' : ''}
              {cashData.data.quality === 'UNKNOWN'
                ? 'Opening cash basis is unavailable for one or more sessions.'
                : cashData.data.quality === 'NEEDS_ATTENTION'
                  ? 'Cash reconciliation found conflicting canonical facts.'
                  : cashData.data.quality === 'INCOMPLETE'
                    ? 'Period in progress; these totals may change.'
                    : 'Cash figures use canonical session movements, counts and deposits.'}
            </p>
            <dl>
              <dt>Operating expenses</dt>
              <dd>
                <Money cents={cashData.data.metrics.totals.operatingExpenseCents} />
              </dd>
              <dt>Till cash expenses</dt>
              <dd>
                <Money cents={cashData.data.metrics.totals.tillCashExpenseCents} />
              </dd>
              <dt>Non-till expenses</dt>
              <dd>
                <Money cents={cashData.data.metrics.totals.nonTillExpenseCents} />
              </dd>
              <dt>Actual deposits</dt>
              <dd>
                <Money cents={cashData.data.metrics.totals.depositActualCents} />
              </dd>
              <dt>Expected deposits</dt>
              <dd>
                <Money cents={cashData.data.metrics.totals.depositExpectedCents} />
              </dd>
              <dt>Deposit variance</dt>
              <dd>
                <Money cents={cashData.data.metrics.totals.depositVarianceCents} />
              </dd>
            </dl>
            <h3>Cash by session</h3>
            <div className="owner-table-scroll">
              <table>
                <caption>
                  Cash and native-unit stock variance by shop session; missing counts remain
                  unavailable
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Business date</th>
                    <th scope="col">Opening basis</th>
                    <th scope="col">Expected close</th>
                    <th scope="col">Count</th>
                    <th scope="col">Variance</th>
                    <th scope="col">Stock variance by unit</th>
                  </tr>
                </thead>
                <tbody>
                  {cashData.data.metrics.sessions.map((session) => (
                    <tr key={session.sessionId}>
                      <th scope="row">{session.businessDate}</th>
                      <td>
                        {session.openingBasisKnown ? (
                          <Money cents={session.openingCashCents ?? '0'} />
                        ) : (
                          `Unknown (${session.openingBasisSource ?? 'not recorded'})`
                        )}
                      </td>
                      <td>
                        {session.expectedClosingCashCents === null ? (
                          'Unavailable'
                        ) : (
                          <Money cents={session.expectedClosingCashCents} />
                        )}
                      </td>
                      <td>
                        {session.countedCashCents === null ? (
                          'Not recorded'
                        ) : (
                          <Money cents={session.countedCashCents} />
                        )}
                      </td>
                      <td>
                        {session.cashVarianceCents === null ? (
                          'Not recorded'
                        ) : (
                          <Money cents={session.cashVarianceCents} />
                        )}
                      </td>
                      <td>
                        {session.stockCountValidity === 'invalidated'
                          ? 'Count invalidated'
                          : session.stockCountVarianceByUnit === null
                            ? 'Not recorded'
                            : session.stockCountVarianceByUnit.length === 0
                              ? 'No variance lines'
                              : session.stockCountVarianceByUnit
                                  .map((variance) =>
                                    formatOwnerQuantity(
                                      variance.absoluteVarianceQuantity,
                                      variance.unitCode,
                                    ),
                                  )
                                  .join(' · ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>
              R2 cash movement reconciliation: {cashData.data.reconciliation?.R2 ?? 'Unavailable'}
            </p>
          </>
        )}
        <OwnerExpenseRegister
          key={`${period}:${anchorDate}`}
          fromDate={cashData.data?.period.from ?? anchorDate}
          toDateExclusive={cashData.data?.period.toExclusive ?? nextBusinessDate(anchorDate)}
        />
      </section>
      <section id="refund-settlement-report" aria-labelledby="refund-settlement-heading">
        <h2 id="refund-settlement-heading">Refund settlement</h2>
        <ReadState loading={refundSettlement.isLoading} failed={refundSettlement.isError} />
        {refundSettlement.data?.status === 'NO_SESSIONS_IN_PERIOD' && (
          <p role="status">
            No trading sessions opened in this reporting period; refund settlement is unavailable.
          </p>
        )}
        {refundSettlement.data?.status === 'AVAILABLE' && refundSettlement.data.metrics && (
          <>
            <p role={refundSettlement.data.quality === 'NEEDS_ATTENTION' ? 'alert' : 'status'}>
              {refundSettlement.data.quality === 'NEEDS_ATTENTION'
                ? 'Refund settlement reconciliation found conflicting canonical facts.'
                : refundSettlement.data.quality === 'INCOMPLETE'
                  ? 'Period in progress; settlement totals may change.'
                  : refundSettlement.data.quality === 'UNKNOWN'
                    ? 'Refund settlement quality is unknown.'
                    : 'Completed refund settlements from canonical records.'}
            </p>
            <dl>
              <dt>Refund principal</dt>
              <dd>
                <Money cents={refundSettlement.data.metrics.completedRefundPrincipalCents} />
              </dd>
              <dt>Cash payout</dt>
              <dd>
                <Money cents={refundSettlement.data.metrics.cashPayoutCents} />
              </dd>
              <dt>Card payout</dt>
              <dd>
                <Money cents={refundSettlement.data.metrics.cardPayoutCents} />
              </dd>
              <dt>Credit obligation reduction</dt>
              <dd>
                <Money cents={refundSettlement.data.metrics.creditReductionCents} />
              </dd>
              <dt>Total settlement evidence</dt>
              <dd>
                <Money cents={refundSettlement.data.metrics.totalSettlementEvidenceCents} />
              </dd>
            </dl>
            <p>
              R7 independent settlement reconciliation:{' '}
              {refundSettlement.data.reconciliation?.R7 ?? 'Unavailable'}.
            </p>
            <p>Settlement evidence is shown separately and is not deducted again from net sales.</p>
          </>
        )}
      </section>
      <section id="procurement-report" aria-labelledby="procurement-report-heading">
        <h2 id="procurement-report-heading">Purchases and receiving</h2>
        <ReadState loading={procurementData.isLoading} failed={procurementData.isError} />
        {procurementData.data?.status === 'NO_SESSIONS_IN_PERIOD' && (
          <p role="status">No trading sessions opened in this reporting period.</p>
        )}
        {procurementData.data?.status === 'AVAILABLE' && procurementData.data.metrics && (
          <>
            <p role={procurementData.data.quality === 'NEEDS_ATTENTION' ? 'alert' : 'status'}>
              {procurementData.data.quality === 'INCOMPLETE'
                ? 'Recorded purchase line costs are incomplete or the period is still in progress.'
                : procurementData.data.period.status === 'IN_PROGRESS'
                  ? 'Period in progress; purchase and receipt totals may change.'
                  : 'Purchase, payment, and receipt events are shown with their own dates and sessions.'}
            </p>
            <dl>
              <dt>Purchases</dt>
              <dd>{procurementData.data.metrics.totals.purchaseCount}</dd>
              <dt>Recorded purchase line cost subtotal</dt>
              <dd>
                <Money cents={procurementData.data.metrics.totals.costedLineSubtotalCents} />
              </dd>
              <dt>Purchase payment records</dt>
              <dd>
                <Money cents={procurementData.data.metrics.totals.purchasePaymentCents} />
              </dd>
              <dt>Lines missing recorded cost</dt>
              <dd>{procurementData.data.metrics.totals.missingCostLineCount}</dd>
            </dl>
            {procurementData.data.metrics.purchases.length === 0 ? (
              <p>No purchases were recorded in this period.</p>
            ) : (
              <div className="owner-table-scroll">
                <table>
                  <caption>
                    Purchase dates and sessions, payment sessions, receipt sessions, and quantities
                    remain separate
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col">Purchase / date</th>
                      <th scope="col">Purchase session</th>
                      <th scope="col">Product / unit</th>
                      <th scope="col">Purchased</th>
                      <th scope="col">Received</th>
                      <th scope="col">In transit</th>
                      <th scope="col">Recorded line cost</th>
                      <th scope="col">Payment / session</th>
                      <th scope="col">Receipt / session</th>
                    </tr>
                  </thead>
                  <tbody>
                    {procurementData.data.metrics.purchases.flatMap((purchase) =>
                      purchase.lines.map((line, lineIndex) => (
                        <tr key={line.lineId}>
                          <th scope="row">
                            {purchase.purchaseId} · {purchase.purchaseDate}
                          </th>
                          <td>{purchase.purchaseSessionId}</td>
                          <td>
                            {line.productName} · {line.unitCode}
                          </td>
                          <td>
                            {line.purchasedQuantity} {line.unitCode}
                          </td>
                          <td>
                            {line.receivedQuantity} {line.unitCode}
                          </td>
                          <td>
                            {purchase.origin === 'owner_procurement'
                              ? `${line.inTransitQuantity} ${line.unitCode}`
                              : 'Not tracked for this origin'}
                          </td>
                          <td>
                            {line.lineCostCents === null ? (
                              'Not recorded'
                            ) : (
                              <Money cents={line.lineCostCents} />
                            )}
                          </td>
                          {lineIndex === 0 && (
                            <td rowSpan={purchase.lines.length}>
                              {purchase.payments.length ? (
                                <ul>
                                  {purchase.payments.map((payment) => (
                                    <li key={payment.expenseId}>
                                      <Money cents={payment.amountCents} /> ·{' '}
                                      {payment.paymentSessionId}
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                'No payment record'
                              )}
                            </td>
                          )}
                          {lineIndex === 0 && (
                            <td rowSpan={purchase.lines.length}>
                              {purchase.receipts.length ? (
                                <ul>
                                  {purchase.receipts.map((receipt) => (
                                    <li key={receipt.receiptId}>
                                      {receipt.receiptId} · {receipt.receiptSessionId}
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                'No receipt record'
                              )}
                            </td>
                          )}
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>
      <section id="credit-report" aria-labelledby="credit-report-heading">
        <h2 id="credit-report-heading">Historical credit</h2>
        <ReadState loading={creditReport.isLoading} failed={creditReport.isError} />
        {creditReport.data?.status === 'NO_SESSIONS_IN_PERIOD' && (
          <p role="status">No trading sessions opened in this reporting period.</p>
        )}
        {creditReport.data?.metrics && (
          <>
            <p role={creditReport.data.quality === 'NEEDS_ATTENTION' ? 'alert' : 'status'}>
              {creditReport.data.status === 'PARTIAL'
                ? 'Historical opening credit cannot be reconstructed completely from recorded canonical history.'
                : creditReport.data.period.status === 'IN_PROGRESS'
                  ? 'Period in progress; credit balances are as of the report snapshot.'
                  : `Historical credit as of ${formatOwnerTime(creditReport.data.asOf)}.`}
            </p>
            <dl>
              <dt>Credit issued</dt>
              <dd>
                <Money cents={creditReport.data.metrics.creditIssuedCents} />
              </dd>
              <dt>Repayments collected</dt>
              <dd>
                <Money cents={creditReport.data.metrics.repaymentsCollectedCents} />
              </dd>
              <dt>Allocated to obligations</dt>
              <dd>
                <Money cents={creditReport.data.metrics.repaymentAllocationsCents} />
              </dd>
              <dt>Collected but not allocated</dt>
              <dd>
                <Money cents={creditReport.data.metrics.unallocatedCollectionsCents} />
              </dd>
              <dt>Beginning outstanding</dt>
              <dd>
                {creditReport.data.metrics.openingOutstandingCents === null ? (
                  'Unavailable'
                ) : (
                  <Money cents={creditReport.data.metrics.openingOutstandingCents} />
                )}
              </dd>
              <dt>Ending outstanding</dt>
              <dd>
                {creditReport.data.metrics.endingOutstandingCents === null ? (
                  'Unavailable'
                ) : (
                  <Money cents={creditReport.data.metrics.endingOutstandingCents} />
                )}
              </dd>
              <dt>Refund credit reductions</dt>
              <dd>
                <Money cents={creditReport.data.metrics.refundCreditReductionsCents} />
              </dd>
              <dt>Historical ban state</dt>
              <dd>Not recorded</dd>
            </dl>
            {creditReport.data.metrics.aging && (
              <>
                <h3>Receivables ageing at period end</h3>
                <dl>
                  <dt>Not yet due</dt>
                  <dd>
                    <Money cents={creditReport.data.metrics.aging.notYetDueCents} />
                  </dd>
                  <dt>1–30 days overdue</dt>
                  <dd>
                    <Money cents={creditReport.data.metrics.aging.overdue1To30Cents} />
                  </dd>
                  <dt>31–60 days overdue</dt>
                  <dd>
                    <Money cents={creditReport.data.metrics.aging.overdue31To60Cents} />
                  </dd>
                  <dt>61–90 days overdue</dt>
                  <dd>
                    <Money cents={creditReport.data.metrics.aging.overdue61To90Cents} />
                  </dd>
                  <dt>Over 90 days overdue</dt>
                  <dd>
                    <Money cents={creditReport.data.metrics.aging.overdueOver90Cents} />
                  </dd>
                  <dt>Overdue customers</dt>
                  <dd>{creditReport.data.metrics.aging.overdueCustomerCount}</dd>
                </dl>
              </>
            )}
            <p>R4 credit conservation: {creditReport.data.reconciliation?.R4 ?? 'Unknown'}</p>
          </>
        )}
      </section>
      <section id="stock-report" aria-labelledby="stock-report-heading">
        <h2 id="stock-report-heading">Historical stock quantities</h2>
        <ReadState loading={stockReport.isLoading} failed={stockReport.isError} />
        {stockReport.data?.status === 'NO_SESSIONS_IN_PERIOD' && (
          <p role="status">No trading sessions opened in this reporting period.</p>
        )}
        {stockReport.data?.metrics && (
          <>
            <p role={stockReport.data.quality === 'NEEDS_ATTENTION' ? 'alert' : 'status'}>
              {stockReport.data.quality === 'NEEDS_ATTENTION'
                ? 'Stock ledger integrity is inconsistent.'
                : stockReport.data.quality === 'INCOMPLETE'
                  ? 'Some historical movement evidence is incomplete.'
                  : stockReport.data.quality === 'UNKNOWN'
                    ? 'Stock history could not be fully assessed.'
                    : 'Stock quantities use canonical inventory movements.'}
            </p>
            {stockReport.data.metrics.historicalBasis === 'LEGACY_UNSEQUENCED' && (
              <p role="alert">
                Historical position is incomplete because earlier movements have no recorded ledger
                sequence.
              </p>
            )}
            <p>
              R3 inventory conservation: {stockReport.data.reconciliation?.R3 ?? 'Unknown'} · ledger
              watermark {stockReport.data.metrics.movementLedgerWatermark}
            </p>
            <div className="owner-table-scroll">
              <table>
                <caption>
                  Beginning quantity plus signed movements equals ending quantity. Units remain
                  separate.
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Product</th>
                    <th scope="col">Unit</th>
                    <th scope="col">Beginning</th>
                    <th scope="col">Movement</th>
                    <th scope="col">Ending</th>
                    <th scope="col">Count variance</th>
                    <th scope="col">Movements</th>
                  </tr>
                </thead>
                <tbody>
                  {stockReport.data.metrics.products.map((item) => (
                    <tr key={item.productId}>
                      <th scope="row">{item.productName}</th>
                      <td>{item.unitCode}</td>
                      <td>
                        {item.beginningQuantity} {item.unitCode}
                      </td>
                      <td>
                        {item.inPeriodMovement} {item.unitCode}
                      </td>
                      <td>
                        {item.endingQuantity} {item.unitCode}
                      </td>
                      <td>
                        {item.countVariance} {item.unitCode}
                      </td>
                      <td>{item.movementCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>Stock valuation and cost basis are not reported.</p>
          </>
        )}
      </section>
    </div>
  );
}

export function OwnerCashPage() {
  const { account } = useAccess();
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
      <OwnerPageTitle>Shop Cash</OwnerPageTitle>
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
              Expected cash is the recognized session basis plus recorded signed cash movements; a
              missing basis or count is shown as unavailable, never as zero.
            </p>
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
                  Cash removed from till: <Money cents={c.movementTotals.depositsCents} />
                </p>
                <p>
                  Repayments: <Money cents={c.movementTotals.repaymentsCents} />
                </p>
                <p>
                  Cash corrections net: <Money cents={c.movementTotals.cashCorrectionsNetCents} />
                </p>
                {c.movementTotals.cashRefundsNetCents != null && (
                  <p>
                    Cash refunds: <Money cents={c.movementTotals.cashRefundsNetCents} />
                  </p>
                )}
              </Section>
            )}
            {c.openRefundLifecycleItems != null && (
              <p>Open refunds: {c.openRefundLifecycleItems}</p>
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
      {account?.role === 'owner' && session.data?.currentSession && (
        <OwnerOperatingExpenseForm
          account={account}
          sessionId={session.data.currentSession.sessionId}
          sessionState={session.data.currentSession.state}
        />
      )}
      {account?.role === 'owner' && (
        <CashDepositCustodyPanel sessionId={session.data?.currentSession?.sessionId ?? null} />
      )}
      {account?.role === 'owner' && <OwnerOffSessionOperatingExpenseForm account={account} />}
      <OwnerLastVerifiedCash />
      <OwnerSessionHistory />
    </div>
  );
}

function OwnerOffSessionOperatingExpenseForm({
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

  return (
    <Section title="Record expense without a trading session">
      <p>
        Owner non-till operating expenses only. The accounting date is assigned by the server when
        accepted. The recording timestamp is shown separately.
      </p>
      {result ? (
        <div role={result.kind === 'result' && result.state === 'accepted' ? 'status' : 'alert'}>
          {result.kind === 'result' ? (
            <>
              <p>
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
            <p>Operation ID conflict. This expense was not changed.</p>
          )}
          <button type="button" onClick={resetForNextExpense}>
            Record another expense
          </button>
        </div>
      ) : (
        <form onSubmit={submit}>
          <label>
            Operating category{' '}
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
          <label>
            Amount{' '}
            <input
              inputMode="decimal"
              value={amount}
              readOnly={envelope !== null}
              onChange={(event) => setAmount(event.target.value)}
              required
              aria-describedby="off-session-expense-amount-help"
            />
          </label>
          <p id="off-session-expense-amount-help">
            Enter a positive amount in rand; the expense is stored in exact cents.
          </p>
          <label>
            Description{' '}
            <input
              value={description}
              readOnly={envelope !== null}
              onChange={(event) => setDescription(event.target.value)}
              required
              maxLength={200}
            />
          </label>
          <p>Payment source: non-till</p>
          <p>No trading session or till cash movement is created.</p>
          {error && <p role="alert">{error}</p>}
          <button
            type="submit"
            disabled={
              submitting ||
              (envelope === null && (amountCents === null || description.trim().length === 0))
            }
          >
            {submitting ? 'Recording…' : 'Record off-session expense'}
          </button>
        </form>
      )}
    </Section>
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

function OwnerOperatingExpenseForm({
  account,
  sessionId,
  sessionState,
}: {
  account: NonNullable<ReturnType<typeof useAccess>['account']>;
  sessionId: string;
  sessionState: 'OPEN' | 'ACTIVE' | 'CLOSING' | 'CLOSED';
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
        await queryClient.invalidateQueries({
          queryKey: ownerModulePrefix(
            account.shopId,
            account.authGeneration,
            'expense-register-v3',
          ),
        });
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

  return (
    <Section title="Record operating expense">
      <p>
        Operating expenses are immutable records. Till cash changes cash on hand; non-till payments
        do not create cash movements.
      </p>
      <p>
        Session attribution: {sessionId} ({sessionState}).
      </p>
      {!canStart && <p role="status">A current ACTIVE or CLOSING session is required.</p>}
      {result ? (
        <div role={result.kind === 'result' && result.state === 'accepted' ? 'status' : 'alert'}>
          {result.kind === 'result' ? (
            <p>
              {result.state === 'accepted'
                ? 'Expense recorded.'
                : `Expense result: ${result.code}.`}
              {result.replayed ? ' Exact replay returned the original result.' : ''}
            </p>
          ) : (
            <p>Operation ID conflict. This expense was not changed.</p>
          )}
          <button type="button" onClick={resetForNextExpense}>
            Record another expense
          </button>
        </div>
      ) : (
        <form onSubmit={submit}>
          <label>
            Category{' '}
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
          </label>{' '}
          <label>
            Amount{' '}
            <input
              inputMode="decimal"
              value={amount}
              disabled={Boolean(envelope) || submitting}
              onChange={(event) => setAmount(event.target.value)}
              required
            />
          </label>{' '}
          <label>
            Description{' '}
            <input
              maxLength={200}
              value={description}
              disabled={Boolean(envelope) || submitting}
              onChange={(event) => setDescription(event.target.value)}
              required
            />
          </label>{' '}
          <label>
            Payment source{' '}
            <select
              value={paymentSource}
              disabled={Boolean(envelope) || submitting}
              onChange={(event) => setPaymentSource(event.target.value as typeof paymentSource)}
            >
              <option value="non_till">Non-till payment</option>
              <option value="till_cash">Till cash</option>
            </select>
          </label>{' '}
          <button
            type="submit"
            disabled={!canStart || !amountCents || !description.trim() || submitting}
          >
            {submitting ? 'Submitting…' : envelope ? 'Retry same submission' : 'Record expense'}
          </button>
          {error && (
            <p role="alert">
              Submission status is uncertain. Retry this same operation to receive its exact result.
              ({error})
            </p>
          )}
        </form>
      )}
    </Section>
  );
}

export function OwnerStockRoutePage() {
  const [searchParams] = useSearchParams();
  const stockViews = ['overview', 'products', 'procurement', 'reconciliation', 'costing'] as const;
  const requested = searchParams.get('view');
  const view = stockViews.find((item) => item === requested) ?? 'overview';
  return (
    <div className="owner-page">
      <OwnerPageTitle>Shop Stock</OwnerPageTitle>
      <nav className="owner-stock-navigation" aria-label="Stock sections">
        {stockViews.map((item) => (
          <Link
            key={item}
            to={`/owner/stock?view=${item}`}
            aria-current={view === item ? 'page' : undefined}
            className={view === item ? 'owner-stock-navigation-active' : ''}
          >
            {item[0]!.toUpperCase() + item.slice(1)}
          </Link>
        ))}
      </nav>
      <p className="owner-stock-context">
        {view === 'overview' && 'Current stock position, selling risk and integrity.'}
        {view === 'products' && 'Manage stock visibility, thresholds and opening quantities.'}
        {view === 'procurement' && 'Track suppliers, purchase orders and recorded receipts.'}
        {view === 'reconciliation' && 'Review submitted differences and inventory exceptions.'}
        {view === 'costing' && 'Review stock valuation and guided acquisition-cost setup.'}
      </p>
      {view === 'overview' || view === 'costing' ? <OwnerStockSummary view={view} /> : null}
      <ExistingStock showTitle={false} section={view} />
    </div>
  );
}
function OwnerStockSummary({ view }: { readonly view: 'overview' | 'costing' }) {
  const data = useOwnerRead('stock', null, (shop) => ownerDashboardReads.stock(readClient(), shop));
  const valuation = useOwnerRead('stock', 'valuation', (shop) =>
    ownerDashboardReads.inventoryValuationV1(readClient(), shop),
  );
  const d = data.data;
  return (
    <>
      {view === 'overview' && (
        <Section title="Stock at a glance">
          <ReadState loading={data.isLoading} failed={data.isError} />
          {d?.status === 'UNAVAILABLE' && (
            <p role="alert">Stock summary is unavailable. Retry when the connection is restored.</p>
          )}
          {d?.status === 'AVAILABLE' && d.counts && (
            <div className="owner-stock-summary-grid">
              <p>
                <strong>{d.counts.physical}</strong>
                <span>Physical products</span>
              </p>
              <p>
                <strong>{d.counts.outOfStock}</strong>
                <span>Out of stock</span>
              </p>
              <p>
                <strong>{d.counts.lowStock}</strong>
                <span>Low stock</span>
              </p>
              <p>
                <strong>{d.counts.notInitialized}</strong>
                <span>Opening stock needed</span>
              </p>
              <p>
                <strong>{d.inTransitThousandths === '0' ? 'None' : 'Expected'}</strong>
                <span>Stock still due from orders</span>
              </p>
              <p>
                <strong>{d.reconciliationRequiredCount}</strong>
                <span>Count decisions</span>
              </p>
              <p>
                <strong>{d.unresolvedDiscrepancyCount}</strong>
                <span>Unresolved differences</span>
              </p>
              <p>
                <strong>{d.receivingExceptionCount}</strong>
                <span>Receiving exceptions</span>
              </p>
            </div>
          )}
          {d?.status === 'AVAILABLE' && (
            <>
              <p>
                Integrity: <Quality value={d.quality} />
              </p>
              <p>Count state: {d.countState ? stockCountCopy[d.countState] : 'Not confirmed'}</p>
              <p>
                Updated {formatOwnerTime(d.sourceAsOf)}. Unsynced device activity:{' '}
                {d.possibleUnsynced ? 'possible' : 'none reported'}.
              </p>
            </>
          )}
          <Link to="/owner/stock?view=products">Review products</Link>
          {' · '}
          <Link to="/owner/stock?view=reconciliation">Review stock exceptions</Link>
        </Section>
      )}
      {view === 'costing' && (
        <Section title="Selling risk and inventory integrity">
          {view === 'costing' && <ReadState loading={data.isLoading} failed={data.isError} />}
          {view === 'costing' && d?.status === 'UNAVAILABLE' && (
            <p role="alert">Stock summary unavailable.</p>
          )}
          {view === 'costing' && d?.status === 'AVAILABLE' && d.counts && (
            <>
              <p>Out of stock: {d.counts.outOfStock}</p>
              <p>Low stock: {d.counts.lowStock}</p>
              <p>Not initialised: {d.counts.notInitialized}</p>
              <Quality value={d.quality} />
            </>
          )}
          {view === 'costing' && d?.status === 'AVAILABLE' && d.counts && (
            <p>
              In stock with threshold: {d.counts.inStockWithThreshold} · without threshold:{' '}
              {d.counts.missingThreshold}
            </p>
          )}
        </Section>
      )}
      {view === 'costing' && (
        <OwnerStockValuation
          data={valuation.data}
          loading={valuation.isLoading}
          failed={valuation.isError}
          retry={() => void valuation.refresh()}
        />
      )}
    </>
  );
}

function OwnerStockValuation({
  data,
  loading,
  failed,
  retry,
}: {
  data: OwnerInventoryValuationV1 | undefined;
  loading: boolean;
  failed: boolean;
  retry: () => void;
}) {
  return (
    <Section title="Stock Valuation">
      <ReadState loading={loading} failed={false} />
      {failed && (
        <p role="alert">
          Valuation could not be loaded.{' '}
          <button type="button" onClick={retry}>
            Retry valuation
          </button>
        </p>
      )}
      {data && (
        <>
          <h3>Inventory at cost</h3>
          {data.costValuationState === 'INTEGRITY_ERROR' ? (
            <p role="alert">Cost integrity needs review. No cost total is available.</p>
          ) : data.costValuationState === 'UNAVAILABLE' ? (
            <p role="alert">Cost valuation is unavailable.</p>
          ) : data.costValuationState === 'NOT_ACTIVATED' ? (
            <p>Costing has not been activated for this shop. Acquisition cost is unknown.</p>
          ) : data.costValuationState === 'NO_STOCK' ? (
            <p>No stock is currently recorded.</p>
          ) : data.costValuationState === 'UNKNOWN' ? (
            <p>All stocked products have unknown acquisition cost. No cost amount is assumed.</p>
          ) : (
            <p>
              Known cost value: <Money cents={data.knownCostValueCents} />
            </p>
          )}
          {data.costValuationState !== 'INTEGRITY_ERROR' &&
            data.costValuationState !== 'UNAVAILABLE' && (
              <p>
                {data.costValuationState === 'NOT_ACTIVATED'
                  ? 'Costing is not activated.'
                  : `Cost coverage: ${valuationCostCoverageCopy[data.costValuationState]}.`}{' '}
                {data.costCoverage.completeProducts} products complete;{' '}
                {data.costCoverage.partialProducts} partial; {data.costCoverage.unknownProducts}{' '}
                unknown.
              </p>
            )}
          {data.costValuationState === 'PARTIAL' && (
            <p>
              Known cost value covers only the costed portion. Partial or unknown cost affects{' '}
              {data.costCoverage.stockedProductsWithPartialOrUnknownCost} stocked products; this is
              not total inventory acquisition cost.
            </p>
          )}
          {(data.costValuationState === 'PARTIAL' || data.costValuationState === 'UNKNOWN') && (
            <p>
              Unknown acquisition cost remains unknown until that stock is depleted. New known-cost
              receipts do not retroactively resolve it.
            </p>
          )}
          {data.costValuationState === 'NOT_ACTIVATED' && data.costCoverage.unknownProducts > 0 && (
            <p>
              {data.costCoverage.unknownProducts} stocked products have no known acquisition cost
              because costing has not been activated.
            </p>
          )}
          <h3>Stock at retail</h3>
          {data.retailValuationState === 'INTEGRITY_ERROR' ||
          data.retailValuationState === 'UNAVAILABLE' ? (
            <p role="alert">
              Retail valuation is unavailable because its source could not be verified.
            </p>
          ) : data.retailValuationState === 'NO_STOCK' ? (
            <p>No stock is currently recorded.</p>
          ) : (
            <p>
              Potential value at current selling prices: <Money cents={data.retailValueCents} /> ·{' '}
              {valuationRetailStateCopy[data.retailValuationState]} coverage.
            </p>
          )}
          {data.retailExclusions.totalExcludedProducts > 0 && (
            <p>
              Excluded products ({data.retailExclusions.totalExcludedProducts}):{' '}
              {data.retailExclusions.negativeStockProducts} negative stock,{' '}
              {data.retailExclusions.inactiveProducts} inactive,{' '}
              {data.retailExclusions.notForSaleProducts} not for sale,{' '}
              {data.retailExclusions.unsupportedPricingProducts} without fixed pricing, and{' '}
              {data.retailExclusions.missingPriceProducts} without a current price.
            </p>
          )}
          <h3>Product values</h3>
          {data.costProducts.length === 0 ? (
            <p>No stocked products.</p>
          ) : (
            <div className="owner-stock-valuation-table-wrap">
              <table>
                <caption>Stock quantities and valuation by product</caption>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Stock</th>
                    <th>Cost coverage</th>
                    <th>Known cost value</th>
                    <th>Average known cost per unit</th>
                    <th>Current price</th>
                    <th>Potential retail value</th>
                    <th>Missing data</th>
                  </tr>
                </thead>
                <tbody>
                  {data.costProducts.map((p) => (
                    <tr key={p.productId}>
                      <th scope="row">{p.name}</th>
                      <td>
                        {formatOwnerInventoryQuantity(
                          p.stockQuantity,
                          p.unitMaxDecimals,
                          p.unitCode,
                        ) ?? 'Unavailable'}
                      </td>
                      <td>{valuationCostCoverageCopy[p.costCoverage]}</td>
                      <td>
                        <Money cents={p.knownCostCents} />
                      </td>
                      <td>
                        {p.averageKnownCostCents === null ? (
                          'Unavailable'
                        ) : (
                          <Money cents={p.averageKnownCostCents} />
                        )}
                        {p.costCoverage === 'PARTIAL' ? ' (costed portion only)' : ''}
                      </td>
                      <td>
                        <Money cents={p.sellingPriceCents} />
                      </td>
                      <td>
                        {p.retailExclusionReason ? (
                          valuationExclusionCopy[p.retailExclusionReason]
                        ) : (
                          <Money cents={p.retailValueCents} />
                        )}
                      </td>
                      <td>
                        {(p.retailExclusionReason
                          ? valuationExclusionCopy[p.retailExclusionReason]
                          : null) ??
                          (p.costCoverage === 'UNKNOWN'
                            ? 'Acquisition cost unknown'
                            : p.costCoverage === 'PARTIAL'
                              ? 'Some stock has unknown cost'
                              : '—')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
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
      <OwnerPageTitle>Shop Credit</OwnerPageTitle>
      <ReadState loading={data.isLoading} failed={data.isError} />
      {d?.status === 'UNAVAILABLE' && <p role="alert">Credit information unavailable.</p>}
      {d?.status === 'AVAILABLE' && (
        <>
          <Quality value={d.quality} />
          <p>
            Outstanding is recorded credit obligations remaining after recorded repayments. Overdue
            uses each obligation’s recorded due date; headroom is the current limit less outstanding
            and does not promise future approval.
          </p>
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
          <OwnerCreditCustomerPages />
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

function nextBusinessDate(date: string) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

function OwnerLastVerifiedCash() {
  const data = useOwnerRead('last-verified-cash-v1', null, (shop) =>
    ownerDashboardReads.lastVerifiedCashV1(readClient(), shop),
  );
  return (
    <Section title="Last verified cash">
      <ReadState loading={data.isLoading} failed={data.isError} />
      {data.data?.availability === 'NO_VERIFIED_CASH' ? (
        <p role="status">No normal closed session has a verified cash count.</p>
      ) : data.data?.availability === 'AVAILABLE' ? (
        <dl>
          <dt>Counted cash</dt>
          <dd>
            <Money cents={data.data.countedCashCents} />
          </dd>
          <dt>Business date</dt>
          <dd>{data.data.businessDate}</dd>
          <dt>Session</dt>
          <dd>{data.data.sessionId}</dd>
          <dt>Count recorded</dt>
          <dd>{formatOwnerTime(data.data.countedAt)}</dd>
          <dt>Expected cash</dt>
          <dd>
            {data.data.expectedCashCents === null ? (
              'Unknown: no verified cash basis'
            ) : (
              <Money cents={data.data.expectedCashCents} />
            )}
          </dd>
          <dt>Variance</dt>
          <dd>
            {data.data.varianceCents === null
              ? 'Unknown: no verified cash basis'
              : cashVarianceCopy(data.data.varianceCents)}
          </dd>
          <dt>Cash basis</dt>
          <dd>{data.data.basisSource === 'none' ? 'Unknown' : data.data.basisSource}</dd>
        </dl>
      ) : null}
      <p>
        Definition: latest effective count from a normally closed session; exception closes are
        excluded.
      </p>
    </Section>
  );
}

function OwnerSessionHistory() {
  const [cursors, setCursors] = useState<OwnerSessionHistoryV1['nextCursor'][]>([null]);
  const cursor = cursors[cursors.length - 1] ?? null;
  const data = useOwnerRead('session-history-v1', { limit: 25, cursor }, (shop) =>
    ownerDashboardReads.sessionHistoryV1(readClient(), shop, 25, cursor),
  );
  const page = data.data;
  return (
    <Section title="Session history">
      <ReadState loading={data.isLoading} failed={data.isError} />
      {page && page.items.length === 0 ? <p>No sessions recorded.</p> : null}
      {page && page.items.length > 0 && (
        <div className="owner-table-scroll">
          <table>
            <caption>
              Business date, close and cash count facts for each session. Missing counts are
              unavailable, not zero.
            </caption>
            <thead>
              <tr>
                <th>Business date</th>
                <th>State / close</th>
                <th>Cash close</th>
                <th>Stock close</th>
                <th>Basis</th>
                <th>Expected</th>
                <th>Counted</th>
                <th>Variance / review</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map((row) => (
                <tr key={row.sessionId}>
                  <th scope="row">{row.businessDate}</th>
                  <td>
                    {row.state} · {row.closeMode ?? 'not closed'}
                  </td>
                  <td>
                    {row.cashCloseStatus ?? 'Not closed'}
                    {row.missingCount ? ' · count missing' : ''}
                  </td>
                  <td>{row.stockCloseStatus ?? 'Not closed'}</td>
                  <td>{row.basisSource ?? 'Unknown'}</td>
                  <td>
                    {row.expectedCashCents === null ? (
                      'Unavailable'
                    ) : (
                      <Money cents={row.expectedCashCents} />
                    )}
                  </td>
                  <td>
                    {row.countedCashCents === null ? (
                      'Not counted'
                    ) : (
                      <Money cents={row.countedCashCents} />
                    )}
                  </td>
                  <td>
                    {row.varianceCents === null ? (
                      'Not recorded'
                    ) : (
                      <>
                        {cashVarianceCopy(row.varianceCents)} · {row.reviewState}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <button
        type="button"
        disabled={!page?.hasMore || data.isLoading}
        onClick={() => {
          if (page?.nextCursor) setCursors((items) => [...items, page.nextCursor]);
        }}
      >
        Show older sessions
      </button>
      {cursors.length > 1 && (
        <button type="button" onClick={() => setCursors((items) => items.slice(0, -1))}>
          Previous page
        </button>
      )}
    </Section>
  );
}

function OwnerCreditCustomerPages() {
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const cursor = cursors[cursors.length - 1] ?? null;
  const data = useOwnerRead('credit-customers-page-v1', { limit: 50, cursor }, (shop) =>
    ownerDashboardReads.creditCustomersPageV1(readClient(), shop, 50, cursor),
  );
  const page = data.data;
  return (
    <Section title="Customers with outstanding credit">
      <ReadState loading={data.isLoading} failed={data.isError} />
      {page && page.items.length === 0 ? <p>No customers have an outstanding balance.</p> : null}
      {page && page.items.length > 0 && <OwnerCreditCustomerRows customers={page.items} />}
      <p>Customers are ordered by stable customer ID; each page contains at most 50 rows.</p>
      <button
        type="button"
        disabled={!page?.hasMore || data.isLoading}
        onClick={() => {
          if (page?.nextCursor) setCursors((items) => [...items, page.nextCursor]);
        }}
      >
        Next customers
      </button>
      {cursors.length > 1 && (
        <button type="button" onClick={() => setCursors((items) => items.slice(0, -1))}>
          Previous page
        </button>
      )}
    </Section>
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
    <section aria-labelledby="expense-register-heading">
      <h3 id="expense-register-heading">Expense register</h3>
      <p>
        Original expense facts remain visible. Accepted bookkeeping corrections appear beside their
        original and affect the correction accounting period.
      </p>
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
      <ReadState loading={data.isLoading} failed={data.isError} />
      {page?.items.length === 0 && <p>No expenses match this period and filter.</p>}
      {page && page.items.length > 0 && (
        <div className="owner-table-scroll">
          <table>
            <caption>{page.definition}</caption>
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
                  <td>{item.paymentSource}</td>
                  <td>
                    <Money cents={item.amountCents} />
                  </td>
                  <td>
                    <Money cents={item.effectiveAmountCents} /> · {item.effectiveCategory}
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

export function OwnerCustomersPage() {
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
  return (
    <div className="owner-page">
      <OwnerPageTitle>Shop Customers</OwnerPageTitle>
      <p>
        Registration and credit approval are separate. A new customer cannot buy on credit until you
        approve a limit.
      </p>
      <ReadState loading={data.isLoading} failed={data.isError} />
      {data.isError && (
        <button type="button" onClick={() => void data.refresh()}>
          Retry loading customers
        </button>
      )}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      <Section title="Register customer">
        <form onSubmit={(event) => void submitRegistration(event)}>
          <label>
            First name
            <input
              required
              maxLength={100}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label>
            Surname
            <input
              required
              maxLength={100}
              value={surname}
              onChange={(event) => setSurname(event.target.value)}
            />
          </label>
          <label>
            Phone number
            <input
              required
              inputMode="tel"
              autoComplete="tel"
              value={phone}
              onChange={(event) => {
                setPhone(event.target.value);
                setDuplicateReviewed(false);
              }}
            />
          </label>
          <label>
            South African ID number
            <input
              required
              inputMode="numeric"
              autoComplete="off"
              value={idNumber}
              onChange={(event) => setIdNumber(event.target.value)}
            />
          </label>
          <p>
            Enter the ID only to check for duplicates and verify registration. It is sent directly
            to the secure registration service and is not kept in activity history.
          </p>
          <label>
            <input
              required
              type="checkbox"
              checked={identityInspected}
              onChange={(event) => setIdentityInspected(event.target.checked)}
            />{' '}
            I physically inspected this ID
          </label>
          {phoneMatches.length > 0 && (
            <div role="status">
              <p>
                Possible existing customer with this number:{' '}
                {phoneMatches.map((match) => `${match.name} ${match.surname}`).join(', ')}.
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={duplicateReviewed}
                  onChange={(event) => setDuplicateReviewed(event.target.checked)}
                />{' '}
                I checked the match and this is a different person
              </label>
            </div>
          )}
          <button type="submit" disabled={busy}>
            {busy ? 'Saving…' : 'Register customer'}
          </button>
        </form>
      </Section>
      <Section title="Customer list">
        <label>
          Find a customer
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Name or phone number"
          />
        </label>
        <button type="button" disabled={data.isFetching} onClick={() => void data.refresh()}>
          {data.isFetching ? 'Refreshing customers…' : 'Refresh customer list'}
        </button>
        {!data.isLoading && !data.isError && shown.length === 0 ? (
          <p>No customers match this search.</p>
        ) : null}
        {shown.length > 0 && (
          <ul>
            {shown.map((customer) => (
              <li key={customer.customerId}>
                <h3>
                  {customer.name} {customer.surname}
                </h3>
                <p>
                  {customer.phone} · Registered {formatOwnerTime(customer.registeredAt)}
                </p>
                <p>
                  {customerCreditStatus(customer)}
                  {customer.creditLimitCents !== null
                    ? ` · Credit limit ${formatOwnerMoney(customer.creditLimitCents)}`
                    : ''}
                </p>
                <p>
                  Outstanding balance <Money cents={customer.outstandingCents} /> · Available credit{' '}
                  <Money cents={customer.availableCreditCents} />
                </p>
                {editingCredit === customer.customerId ? (
                  <div>
                    <label>
                      Proposed credit limit (rands)
                      <input
                        inputMode="decimal"
                        value={creditLimits[customer.customerId] ?? ''}
                        onChange={(event) =>
                          setCreditLimits((current) => ({
                            ...current,
                            [customer.customerId]: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void saveCredit(customer, true)}
                    >
                      {customer.creditEnabled === true ? 'Save credit limit' : 'Approve credit'}
                    </button>
                    <button type="button" disabled={busy} onClick={() => setEditingCredit(null)}>
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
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
                )}
                {customer.creditEnabled === true && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void saveCredit(customer, false)}
                  >
                    Suspend credit
                  </button>
                )}
                <details>
                  <summary>Credit decision history ({customer.creditHistory.length})</summary>
                  {customer.creditHistory.length === 0 ? (
                    <p>No explicit Owner credit decisions recorded.</p>
                  ) : (
                    <ol>
                      {customer.creditHistory.map((decision, index) => (
                        <li key={`${decision.recordedAt}:${index}`}>
                          {decision.enabled
                            ? 'Credit approved'
                            : decision.version === 1
                              ? 'Credit not enabled at registration'
                              : 'Credit suspended'}{' '}
                          ·{' '}
                          {decision.limitCents ? formatOwnerMoney(decision.limitCents) : 'No limit'}{' '}
                          · {formatOwnerTime(decision.recordedAt)} · Owner
                        </li>
                      ))}
                    </ol>
                  )}
                </details>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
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

function activityFilterInput(iso: string) {
  const instant = new Date(iso);
  if (!Number.isFinite(instant.valueOf())) return '';
  const local = new Date(instant.valueOf() - instant.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export function OwnerActivityV2Page() {
  const { account } = useAccess();
  const [params, setParams] = useSearchParams();
  const [pages, setPages] = useState<
    { scope: string; values: OwnerActivityFeedV2[] } | undefined
  >();
  const [firstSnapshot, setFirstSnapshot] = useState<
    { scope: string; value: OwnerActivityFeedV2 } | undefined
  >();
  const eventClass = params.get('class') ?? 'ALL';
  const sessionId = params.get('session') ?? '';
  const fromText = params.get('from') ?? '';
  const toText = params.get('to') ?? '';
  const classFilter = eventClass === 'ALL' ? null : eventClass;
  const validSession = /^[0-9a-f-]{36}$/i.test(sessionId) ? sessionId : null;
  const parsedFrom =
    fromText && Number.isFinite(Date.parse(fromText)) ? new Date(fromText).toISOString() : null;
  const parsedTo =
    toText && Number.isFinite(Date.parse(toText)) ? new Date(toText).toISOString() : null;
  const filtersValid =
    (!sessionId || Boolean(validSession)) && !(parsedFrom && parsedTo && parsedFrom >= parsedTo);
  const filters = {
    eventClass: classFilter,
    sessionId: validSession,
    from: parsedFrom,
    to: parsedTo,
  };
  const filterScope = JSON.stringify([classFilter, validSession, parsedFrom, parsedTo]);
  const data = useOwnerRead('activity-v2', filters, (shop) => {
    if (!filtersValid) throw new Error('Activity filters are invalid.');
    return ownerDashboardReads.activityFeedV2(
      readClient(),
      shop,
      50,
      null,
      classFilter,
      validSession,
      parsedFrom,
      parsedTo,
    );
  });
  const sessions = useOwnerRead('session', null, (shop) =>
    ownerDashboardReads.session(readClient(), shop),
  );
  const displayedFirst = firstSnapshot?.scope === filterScope ? firstSnapshot.value : data.data;
  const scopedPages = pages?.scope === filterScope ? pages.values : [];
  const loaded = [displayedFirst, ...scopedPages].filter((page): page is OwnerActivityFeedV2 =>
    Boolean(page),
  );
  const last = loaded.at(-1);
  function updateFilter(name: 'class' | 'session' | 'from' | 'to', value: string) {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    next.delete('cursor');
    setParams(next, { replace: true });
  }
  async function older() {
    if (!last?.nextCursor || !account?.shopId || !filtersValid) return;
    if (firstSnapshot?.scope !== filterScope && displayedFirst)
      setFirstSnapshot({ scope: filterScope, value: displayedFirst });
    const next = await ownerDashboardReads
      .activityFeedV2(
        readClient(),
        account.shopId,
        50,
        last.nextCursor,
        classFilter,
        validSession,
        parsedFrom,
        parsedTo,
      )
      .catch(() => null);
    if (next)
      setPages((current) => ({
        scope: filterScope,
        values: [...(current?.scope === filterScope ? current.values : []), next],
      }));
  }
  return (
    <div className="owner-page">
      <OwnerPageTitle>Shop Activity</OwnerPageTitle>
      <p>
        Canonical events use server-recorded ordering. An accepted command does not prove its
        business effect.
      </p>
      <div className="owner-report-controls">
        <label>
          Event type
          <select
            value={eventClass}
            onChange={(event) =>
              updateFilter('class', event.target.value === 'ALL' ? '' : event.target.value)
            }
          >
            <option value="ALL">All activity</option>
            {[
              ['BUSINESS_EVENT', 'Shop activity'],
              ['OWNER_DECISION', 'Owner decisions'],
              ['LIFECYCLE_STEP', 'Process updates'],
              ['EXCEPTION_SIGNAL', 'Needs attention'],
              ['INTEGRITY', 'Record integrity'],
            ].map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Shop session
          <select
            value={sessionId}
            onChange={(event) => updateFilter('session', event.target.value)}
          >
            <option value="">All sessions</option>
            {Array.from(
              new Set([
                ...(sessions.data?.windows.TODAY?.sessionIds ?? []),
                ...(sessions.data?.windows['7_TRADING_SESSIONS']?.sessionIds ?? []),
                ...(sessions.data?.windows['30_TRADING_SESSIONS']?.sessionIds ?? []),
                ...(sessions.data?.currentSession ? [sessions.data.currentSession.sessionId] : []),
              ]),
            ).map((id) => (
              <option key={id} value={id}>
                {sessions.data?.currentSession?.sessionId === id
                  ? 'Current session'
                  : 'Shop session'}{' '}
                · {id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
        <label>
          From (inclusive)
          <input
            type="datetime-local"
            value={parsedFrom ? activityFilterInput(parsedFrom) : ''}
            onChange={(event) =>
              updateFilter(
                'from',
                event.target.value ? new Date(event.target.value).toISOString() : '',
              )
            }
          />
        </label>
        <label>
          To (exclusive)
          <input
            type="datetime-local"
            value={parsedTo ? activityFilterInput(parsedTo) : ''}
            onChange={(event) =>
              updateFilter(
                'to',
                event.target.value ? new Date(event.target.value).toISOString() : '',
              )
            }
          />
        </label>
      </div>
      <ReadState loading={data.isLoading} failed={data.isError} />
      {data.isError && (
        <button type="button" onClick={() => void data.refresh()}>
          Retry loading Activity
        </button>
      )}
      {sessions.isError && (
        <p role="status">
          Session choices are unavailable; clear the session filter or retry them.
        </p>
      )}
      {sessions.isError && (
        <button type="button" onClick={() => void sessions.refresh()}>
          Retry session choices
        </button>
      )}
      {!filtersValid && (
        <p role="alert">Enter a valid session UUID and an increasing time range.</p>
      )}
      {displayedFirst && filtersValid && (
        <>
          <p role="status">
            Snapshot as of {formatOwnerTime(displayedFirst.asOf)} ·{' '}
            {displayedFirst.quality.toLowerCase()} · {displayedFirst.count} events in this page
          </p>
          {loaded.flatMap((page) => page.items).length === 0 ? (
            <p>No recorded activity matches these filters.</p>
          ) : (
            <ol className="owner-activity-feed-v2">
              {loaded
                .flatMap((page) => page.items)
                .map((event) => {
                  const presentation = presentActivity(event);
                  return (
                    <li key={event.eventId}>
                      <article>
                        <h2>
                          <Link to={event.detailRoute}>{presentation.title}</Link>
                        </h2>
                        {presentation.detail && <p>{presentation.detail}</p>}
                        <p>{presentation.status}</p>
                        <p>
                          {actorLabel(event.actorRole)} ·{' '}
                          {event.eventSessionId
                            ? `session ${event.eventSessionId.slice(0, 8)}`
                            : 'no session recorded'}
                        </p>
                        {event.actorUserId && <p>Actor: {event.actorUserId}</p>}
                        {event.amountCents !== undefined && event.amountCents !== null && (
                          <p>Amount: {formatOwnerMoney(event.amountCents)}</p>
                        )}
                        <p>
                          {presentation.referenceLabel} · Record {event.sourceId.slice(-8)}
                        </p>
                        <time dateTime={event.serverTime}>{formatOwnerTime(event.serverTime)}</time>
                        {event.clientCreatedAt && (
                          <p>Worker time: {formatOwnerTime(event.clientCreatedAt)}</p>
                        )}
                      </article>
                    </li>
                  );
                })}
            </ol>
          )}
          {last?.hasMore && (
            <button type="button" onClick={() => void older()}>
              Show older activity
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function OwnerCataloguePage() {
  return (
    <div className="owner-page">
      <OwnerPageTitle>Shop Catalogue</OwnerPageTitle>
      <CatalogueWorkspace owner showTitle={false} />
    </div>
  );
}
