import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { ChevronDown, CircleAlert, CircleCheck, Info, RefreshCw } from 'lucide-react';
import type {
  AttentionEnvelope,
  OwnerAttentionItemsPage as AttentionPageData,
} from '@avyl/sync-contracts';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import {
  acceptOwnerSnapshot,
  ownerDashboardReads,
  ownerModulePrefix,
  ownerQueryKey,
  ownerResponseAge,
  recordOwnerReceipt,
} from '../../data/remote/owner-dashboard';
import { useAttentionSearch } from '../../features/resolution/use-attention-search';
import { resolutionSubjectOf } from '../../features/resolution/resolution-subject';
import {
  OwnerExpenseAttention,
  type OwnerExpenseAttentionSummary,
} from '../../features/expenses/OwnerExpenseAttention';
import { RefundStatusPanel, UnrecognisedAttentionItem } from './AttentionItemViews';
import { CashVarianceReview } from './CashVarianceReview';
import { OwnerPageTitle } from './OwnerPageTitle';
import { ResolutionPanel } from './ResolutionPanel';
import { formatOwnerMoney, formatOwnerQuantity, formatOwnerTime } from './owner-formatters';
import { formatBusinessDate } from './report-period';
import { InfoRow } from './owner-workspace-ui';
import { useOwnerRead } from './use-owner-read';
import {
  actionCountCopy,
  assessAttention,
  attentionArea,
  attentionDestinations,
  attentionEntries,
  attentionKeyFact,
  attentionStatus,
  attentionTitle,
  distinctReason,
  groupAttentionEntries,
  handledElsewhereCopy,
  hasReviewPanel,
  isRefundAttention,
  itemQualityCopy,
  qualityDegraded,
  reasonCopy,
  riskCopy,
  whatHappened,
  type AttentionAssessment,
  type AttentionEntry,
} from './attention-presentation';
import { SeverityBadge } from './AttentionPresentation';
import '../../styles/luna-owner-attention.css';

const PAGE_SIZE = 50;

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
  const key = ownerQueryKey(shopId, generation, 'attention', { limit: PAGE_SIZE, cursor });
  return queryClient
    .fetchQuery({
      queryKey: key,
      queryFn: async () => {
        const value = await ownerDashboardReads.attention(readClient(), shopId, PAGE_SIZE, cursor);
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

const searchStatusCopy = {
  searching: 'Looking for the linked item…',
  exhausted: 'Not found in the loaded items.',
  bound_reached: 'Not found in the loaded items. More items are available.',
  failed: "Couldn't load more items to look for the linked item.",
} as const;

/** Record kinds whose short reference helps the Owner match records; never device or people ids. */
const referenceKinds: Partial<Record<AttentionEnvelope['canonicalRef']['kind'], string>> = {
  operation: 'Operation',
  shop_session: 'Shop session',
  cash_count: 'Cash count',
  deposit: 'Deposit',
  cash_deposit_request: 'Cash handover',
  stock_count: 'Stock count',
  receipt_report: 'Delivery report',
  inventory_movement: 'Stock movement',
  refund_authorization: 'Refund approval',
};

// ---------------------------------------------------------------------------------------------
// Overview: server totals for the whole shop, never counts of the loaded pages.
// ---------------------------------------------------------------------------------------------

const severityCards = [
  {
    key: 'critical',
    label: 'Critical',
    severity: 'CRITICAL',
    definition: 'May already affect cash, payments or goods. Look at these first.',
  },
  {
    key: 'actionRequired',
    label: 'Action required',
    severity: 'ACTION_REQUIRED',
    definition: 'Needs a decision or follow-up from you.',
  },
  {
    key: 'warning',
    label: 'Warnings',
    severity: 'WARNING',
    definition: 'Follow up when you can.',
  },
  {
    key: 'informational',
    label: 'Information',
    severity: 'INFORMATIONAL',
    definition: 'For your awareness.',
  },
] as const;

function AssessmentNotice({
  assessment,
  page,
  quality,
  onRefresh,
  onRetryQuality,
}: {
  assessment: AttentionAssessment;
  page: AttentionPageData;
  quality: QualityTotals;
  onRefresh: () => void;
  onRetryQuality: () => void;
}) {
  const checked = formatOwnerTime(page.asOf);
  const unassessed = quality
    ? quality.couldNotBeFullyAssessed > 0
      ? `${quality.couldNotBeFullyAssessed} ${quality.couldNotBeFullyAssessed === 1 ? 'item' : 'items'} could not be fully assessed. `
      : quality.qualityCounts.UNKNOWN > 0
        ? `${quality.qualityCounts.UNKNOWN} ${quality.qualityCounts.UNKNOWN === 1 ? 'item has' : 'items have'} unknown source quality. `
        : ''
    : '';
  // A stale or unknown snapshot is reported first; a degraded quality read is still stated.
  const alsoPartial =
    quality && qualityDegraded(quality) ? ` ${unassessed}All-clear status is unavailable.` : '';
  const copy: Record<AttentionAssessment['kind'], { title: string; body: ReactNode }> = {
    STALE: {
      title: 'Earlier snapshot',
      body: `Showing the last loaded attention snapshot (${checked}); refresh to verify current status.${alsoPartial}`,
    },
    FRESHNESS_UNKNOWN: {
      title: 'Freshness unknown',
      body: `Attention snapshot checked at ${checked}; freshness is unknown.${alsoPartial}`,
    },
    QUALITY_UNAVAILABLE: {
      title: 'Completeness can’t be confirmed',
      body: 'Attention quality totals are unavailable; all-clear cannot be verified.',
    },
    QUALITY_LOADING: {
      title: 'Checking completeness…',
      body: `Issues checked ${checked}. LUNA is still confirming whether every item was assessed.`,
    },
    PARTIAL: {
      title: 'Partial assessment',
      body: `${unassessed}All-clear status is unavailable.`,
    },
    RECENT: {
      title: `Checked ${checked}`,
      body: 'This check is a few minutes old. Refresh before relying on it.',
    },
    COMPLETE: {
      title: 'Assessment complete',
      body: `Every open item was assessed. Checked ${checked}.`,
    },
    ALL_CLEAR: {
      title: 'No open issues found',
      body: `Checked ${checked}. This covers records that have reached LUNA.`,
    },
  };
  const { title, body } = copy[assessment.kind];
  const alerting =
    assessment.kind === 'PARTIAL' ||
    assessment.kind === 'QUALITY_UNAVAILABLE' ||
    assessment.kind === 'STALE' ||
    Boolean(alsoPartial);
  const Icon =
    assessment.tone === 'good' ? CircleCheck : assessment.tone === 'warn' ? CircleAlert : Info;
  return (
    <div
      className="luna-attn-assessment owner-attention-quality"
      data-tone={assessment.tone}
      role={alerting ? 'alert' : 'status'}
    >
      <Icon aria-hidden="true" />
      <div>
        <p className="luna-attn-assessment-title">{title}</p>
        <p>{body}</p>
      </div>
      {(assessment.kind === 'STALE' || assessment.kind === 'RECENT') && (
        <button type="button" className="luna-ws-button" onClick={onRefresh}>
          <RefreshCw aria-hidden="true" />
          Refresh now
        </button>
      )}
      {assessment.kind === 'QUALITY_UNAVAILABLE' && (
        <button type="button" className="luna-ws-button" onClick={onRetryQuality}>
          Try again
        </button>
      )}
    </div>
  );
}

function useQualityTotals() {
  return useOwnerRead('attention-quality-totals', null, (shop) =>
    ownerDashboardReads.attentionQualityTotalsV1(readClient(), shop),
  );
}
type QualityTotals = ReturnType<typeof useQualityTotals>['data'];

function AttentionOverview({
  page,
  assessment,
  quality,
  expenses,
  onRefresh,
  onRetryQuality,
}: {
  page: AttentionPageData;
  assessment: AttentionAssessment;
  quality: QualityTotals;
  expenses: OwnerExpenseAttentionSummary;
  onRefresh: () => void;
  onRetryQuality: () => void;
}) {
  const totals = page.totals;
  const areas = (
    [
      ['Cash integrity', totals.categories.cashIntegrity, '/owner/cash/overview'],
      ['Stock integrity', totals.categories.stockIntegrity, '/owner/stock?view=reconciliation'],
      ['Unresolved operations', totals.categories.unresolvedOperations, '/owner/activity'],
      ['Credit', totals.categories.credit, '/owner/credit-customers/credit'],
      ['Stock levels', totals.categories.stockLevel, '/owner/stock?view=products'],
      ['Device freshness', totals.categories.freshness, '/owner#system'],
    ] as const
  ).filter(([, count]) => count > 0);
  return (
    <section
      className="owner-card luna-panel luna-fp-panel luna-attn-overview"
      aria-labelledby="attention-overview-title"
    >
      <div className="luna-ws-panel-head">
        <h2 id="attention-overview-title">Current position</h2>
        <button type="button" className="luna-fp-link-button" onClick={onRefresh}>
          Check again
        </button>
      </div>
      <p className="luna-attn-headline">
        <span className="owner-attention-headline">{actionCountCopy(totals.actionable)}</span>
        <span className="luna-attn-headline-total">
          {totals.openParents} open {totals.openParents === 1 ? 'item' : 'items'} in total
        </span>
      </p>
      <div className="luna-attn-metrics">
        {severityCards.map((card) => (
          <article
            key={card.key}
            className="luna-attn-metric"
            data-severity={card.severity}
            data-zero={totals[card.key] === 0 ? '' : undefined}
            aria-labelledby={`attention-card-${card.key}`}
          >
            <h3 id={`attention-card-${card.key}`}>{card.label}</h3>
            <span className="luna-fp-value luna-fp-value-large">{totals[card.key]}</span>
            <p className="luna-fp-definition">{card.definition}</p>
          </article>
        ))}
      </div>
      <AssessmentNotice
        assessment={assessment}
        page={page}
        quality={quality}
        onRefresh={onRefresh}
        onRetryQuality={onRetryQuality}
      />
      <nav className="luna-attn-areas owner-attention-chips" aria-label="Attention categories">
        {areas.map(([label, count, to]) => (
          <Link key={label} to={to} className="luna-attn-area" aria-label={`${label}: ${count}`}>
            {label} <span aria-hidden="true">{count}</span>
          </Link>
        ))}
        {totals.effectRisk.UNKNOWN_EFFECT > 0 && (
          <span className="luna-attn-area" data-tone="warn" role="status">
            Unknown effects: {totals.effectRisk.UNKNOWN_EFFECT}
          </span>
        )}
        <a href="#attention-expenses" className="luna-attn-area" data-kind="expenses">
          Rejected expense attempts{' '}
          <span>
            {expenses.status === 'ready' && expenses.total !== null
              ? expenses.total
              : expenses.status === 'failed'
                ? 'unavailable'
                : '…'}
          </span>
        </a>
      </nav>
      <details className="luna-attn-about">
        <summary>
          <Info aria-hidden="true" />
          How this assessment works
        </summary>
        <dl className="luna-fp-list">
          <InfoRow label="Issues checked">
            <time dateTime={page.asOf}>{formatOwnerTime(page.asOf)}</time>
          </InfoRow>
          <InfoRow label="Completeness checked">
            {quality ? (
              <time dateTime={quality.asOf}>{formatOwnerTime(quality.asOf)}</time>
            ) : (
              'Not available'
            )}
          </InfoRow>
          {quality && (
            <>
              <InfoRow label="Items assessed">
                {quality.assessedCount} of {quality.openParents}
              </InfoRow>
              <InfoRow
                label="Source quality"
                note="How complete the source records behind each open item are."
              >
                {`Quality: ${quality.qualityCounts.GOOD} good · ${quality.qualityCounts.INCOMPLETE} incomplete · ${quality.qualityCounts.NEEDS_ATTENTION} needs attention · ${quality.qualityCounts.UNKNOWN} unknown.`}
              </InfoRow>
            </>
          )}
        </dl>
        <ul className="luna-fp-limitations">
          <li>
            Counts cover every open item in the shop, not only the items loaded below. LUNA works
            out each item from current shop records; severity comes from LUNA, not from the amount.
          </li>
          <li>
            The issue list and the completeness check are separate reads and can describe slightly
            different moments.
          </li>
          <li>
            A complete assessment covers records that have reached LUNA. Sales or expenses still
            saved only on a Worker tablet are not visible until the tablet syncs.
          </li>
        </ul>
      </details>
    </section>
  );
}

// ---------------------------------------------------------------------------------------------
// Issue detail: one structure for every item, showing only fields the reader returned.
// ---------------------------------------------------------------------------------------------

function amountLabel(item: AttentionEnvelope) {
  if (isRefundAttention(item)) return 'Authorised amount';
  switch (item.type) {
    case 'A4':
      return 'Difference';
    case 'W1':
      return 'Deposit difference';
    case 'W8':
      return 'Amount in custody';
    case 'A9':
      return 'Overdue amount';
    default:
      return 'Amount';
  }
}

function quantityLabel(item: AttentionEnvelope) {
  switch (item.type) {
    case 'A6':
      return 'Count difference';
    case 'A8':
      return 'Quantity above the order';
    default:
      return 'Expected stock';
  }
}

function AffectedRows({ item }: { item: AttentionEnvelope }) {
  const reference = referenceKinds[item.canonicalRef.kind];
  return (
    <>
      {item.params.amountCents !== undefined && (
        <InfoRow
          label={amountLabel(item)}
          note={
            isRefundAttention(item)
              ? 'An approval reserves the refund. Only a reported and finalised refund changes cash, card or credit records.'
              : undefined
          }
        >
          <span className="luna-fp-value">
            {formatOwnerMoney(item.params.amountCents) ?? 'Amount unavailable'}
          </span>
        </InfoRow>
      )}
      {item.params.quantityThousandths !== undefined && (
        <InfoRow label={quantityLabel(item)}>
          <span className="luna-fp-value">
            {formatOwnerQuantity(item.params.quantityThousandths, 'units') ?? 'Unavailable'}
          </span>
        </InfoRow>
      )}
      {item.params.productName && <InfoRow label="Product">{item.params.productName}</InfoRow>}
      {item.params.customerName && <InfoRow label="Customer">{item.params.customerName}</InfoRow>}
      {item.type === 'I1' && item.params.productCount !== undefined && (
        <InfoRow label="Products without a threshold">{item.params.productCount}</InfoRow>
      )}
      {item.type === 'A3' &&
        item.params.smallInteger !== undefined &&
        item.params.smallInteger !== null && (
          <InfoRow label="Closing steps missing">{item.params.smallInteger}</InfoRow>
        )}
      {item.type === 'W5' && (
        <InfoRow
          label="Items the tablet reported waiting"
          note="As reported at the last check-in. Work saved on the tablet after that is not visible here."
        >
          {item.params.smallInteger === undefined || item.params.smallInteger === null
            ? 'Not reported'
            : item.params.smallInteger}
        </InfoRow>
      )}
      {item.params.businessDate && (
        <InfoRow label="Business day">{formatBusinessDate(item.params.businessDate)}</InfoRow>
      )}
      {reference && (
        <InfoRow label="Record">
          {reference} {item.canonicalRef.id.slice(-8)}
        </InfoRow>
      )}
    </>
  );
}

function EvidenceRows({ item }: { item: AttentionEnvelope }) {
  return (
    <>
      {item.type === 'W5' ? (
        <InfoRow label="Last check-in">
          {item.sourceLatestAt ? (
            <time dateTime={item.sourceLatestAt}>{formatOwnerTime(item.sourceLatestAt)}</time>
          ) : (
            'No check-in recorded'
          )}
        </InfoRow>
      ) : (
        <InfoRow label="Opened" note="When the source record behind this item was recorded.">
          <time dateTime={item.openedAt}>{formatOwnerTime(item.openedAt)}</time>
        </InfoRow>
      )}
      {item.type !== 'W5' && item.sourceLatestAt && item.sourceLatestAt !== item.openedAt && (
        <InfoRow label="Latest source update">
          <time dateTime={item.sourceLatestAt}>{formatOwnerTime(item.sourceLatestAt)}</time>
        </InfoRow>
      )}
      <InfoRow label="Source data quality">{itemQualityCopy[item.quality]}</InfoRow>
    </>
  );
}

/** Existing review controls for an item, or where its workflow lives. */
function NextAction({
  item,
  renderPanel,
  showCashReview,
  onAttentionLifecycleChange,
  onReviewStarted,
}: {
  item: AttentionEnvelope;
  renderPanel?: ((item: AttentionEnvelope) => ReactNode) | undefined;
  showCashReview: boolean;
  onAttentionLifecycleChange?: ((outcome: 'accepted' | 'rejected') => void) | undefined;
  onReviewStarted?: (() => void) | undefined;
}) {
  const destinations = attentionDestinations(item);
  const elsewhere = handledElsewhereCopy(item);
  return (
    <div className="luna-attn-next">
      {showCashReview && (
        <CashReviewBlock item={item} {...{ onAttentionLifecycleChange, onReviewStarted }} />
      )}
      {hasReviewPanel(item) && renderPanel?.(item)}
      {resolutionSubjectOf(item) && (
        <p className="luna-fp-muted luna-attn-small">
          Acknowledging records that you have seen the issue; it stays open. Only shop records can
          verify and close it, and a verified outcome can be “no effect”.
        </p>
      )}
      {elsewhere && <p className="luna-attn-small">{elsewhere}</p>}
      {destinations.length > 0 && (
        <p className="luna-attn-links">
          {destinations.map((destination) => (
            <Link key={destination.to} className="luna-attn-link" to={destination.to}>
              {destination.label}
            </Link>
          ))}
        </p>
      )}
    </div>
  );
}

function canReviewCash(item: AttentionEnvelope) {
  return Boolean(item.type === 'A4' && item.canonicalRef.sessionId && item.canonicalRef.attemptSeq);
}

function CashReviewBlock({
  item,
  onAttentionLifecycleChange,
  onReviewStarted,
}: {
  item: AttentionEnvelope;
  onAttentionLifecycleChange?: ((outcome: 'accepted' | 'rejected') => void) | undefined;
  onReviewStarted?: (() => void) | undefined;
}) {
  if (!canReviewCash(item) || !item.canonicalRef.sessionId || !item.canonicalRef.attemptSeq)
    return null;
  return (
    <div className="luna-attn-cash-review">
      <p className="luna-attn-small">
        Review records your acknowledgement of the variance. It does not change the cash balance,
        the count or the expected amount.
      </p>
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
    </div>
  );
}

function IssueDetailBody({
  item,
  renderPanel,
  showCashReview,
  reasonShown = false,
  onAttentionLifecycleChange,
  onReviewStarted,
}: {
  item: AttentionEnvelope;
  /** The row summary above already shows the canonical reason. */
  reasonShown?: boolean;
  renderPanel?: ((item: AttentionEnvelope) => ReactNode) | undefined;
  showCashReview: boolean;
  onAttentionLifecycleChange?: ((outcome: 'accepted' | 'rejected') => void) | undefined;
  onReviewStarted?: (() => void) | undefined;
}) {
  const status = attentionStatus(item);
  return (
    <div className="luna-attn-detail-body">
      <section className="luna-attn-detail-block" aria-label="What happened">
        <h4>What happened</h4>
        <p>{whatHappened(item)}</p>
      </section>
      <section className="luna-attn-detail-block" aria-label="Why it matters">
        <h4>Why it matters</h4>
        {!reasonShown && distinctReason(item) && <p>{distinctReason(item)}</p>}
        {item.effectRisk && <p>{riskCopy[item.effectRisk]}</p>}
        {item.childReasons.length > 0 && (
          <ul className="luna-attn-reasons" aria-label="Supporting details">
            {item.childReasons.map((reason, i) => (
              <li key={`${reason.reasonCode}:${i}`}>{reasonCopy[reason.reasonCode]}</li>
            ))}
          </ul>
        )}
        {item.type === 'W5' && (
          <p className="luna-attn-small">
            A recent check-in does not prove that every sale or expense on the tablet has reached
            LUNA, and zero items waiting does not rule out work still saved only on the tablet.
          </p>
        )}
      </section>
      <section className="luna-attn-detail-block" aria-label="Affected record and evidence">
        <h4>Affected record and evidence</h4>
        <dl className="luna-fp-list">
          <AffectedRows item={item} />
          <EvidenceRows item={item} />
          <InfoRow label="Current status">
            <span className="luna-ws-status" data-tone={status.tone}>
              {status.text}
            </span>
          </InfoRow>
        </dl>
      </section>
      <section className="luna-attn-detail-block" aria-label="Next action">
        <h4>Next action</h4>
        <NextAction
          item={item}
          renderPanel={renderPanel}
          showCashReview={showCashReview}
          onAttentionLifecycleChange={onAttentionLifecycleChange}
          onReviewStarted={onReviewStarted}
        />
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Rows. Inline rows are used below 1024px; the master/detail layout above it.
// ---------------------------------------------------------------------------------------------

function RowSummary({ item, updating }: { item: AttentionEnvelope; updating: boolean }) {
  const area = attentionArea(item);
  const fact = attentionKeyFact(item);
  const status = attentionStatus(item);
  return (
    <>
      <p className="luna-attn-meta">
        <SeverityBadge severity={item.severity} />
        {status.text !== 'Open' && (
          <span className="luna-ws-status" data-tone={status.tone}>
            {status.text}
          </span>
        )}
        <span>
          {area.label} · <time dateTime={item.openedAt}>{formatOwnerTime(item.openedAt)}</time>
        </span>
      </p>
      {updating && <p className="luna-attn-meta">Updating…</p>}
      {fact && (
        <p className="luna-attn-fact">
          {isRefundAttention(item) && item.params.amountCents !== undefined
            ? `Authorised amount: ${formatOwnerMoney(item.params.amountCents) ?? 'unavailable'}`
            : fact}
        </p>
      )}
      {distinctReason(item) && <p className="luna-attn-meta">{distinctReason(item)}</p>}
    </>
  );
}

function InlineRow({
  entry,
  expanded,
  onExpand,
  updating,
  renderPanel,
  onAttentionLifecycleChange,
  onReviewStarted,
}: {
  entry: AttentionEntry;
  expanded: boolean;
  onExpand: (key: string | null) => void;
  updating: boolean;
  renderPanel: (item: AttentionEnvelope) => ReactNode;
  onAttentionLifecycleChange: (outcome: 'accepted' | 'rejected') => void;
  onReviewStarted: () => void;
}) {
  const { item: entryItem, key } = entry;
  const detailId = useId();
  if (entryItem.kind !== 'envelope')
    return (
      <li className="owner-attention luna-attn-row" data-severity={entryItem.severity}>
        <div className="luna-attn-row-main">
          <h4
            tabIndex={-1}
            {...(entryItem.attentionId
              ? { 'data-attention-heading': true, 'data-attention-id': entryItem.attentionId }
              : {})}
          >
            Unrecognised attention item
          </h4>
          <UnrecognisedAttentionItem item={entryItem} />
        </div>
      </li>
    );
  const item = entryItem.value;
  const area = attentionArea(item);
  const Icon = area.icon;
  const destinations = attentionDestinations(item);
  return (
    <li className="owner-attention luna-attn-row" data-severity={item.severity}>
      <span className="luna-attn-row-icon" aria-hidden="true">
        <Icon />
      </span>
      <div className="luna-attn-row-main">
        <h4 tabIndex={-1} data-attention-heading data-attention-id={item.attentionId}>
          {attentionTitle(item)}
        </h4>
        <RowSummary item={item} updating={updating} />
        {canReviewCash(item) && !expanded && (
          <CashReviewBlock
            item={item}
            onAttentionLifecycleChange={onAttentionLifecycleChange}
            onReviewStarted={onReviewStarted}
          />
        )}
        <div className="luna-attn-row-actions">
          <button
            type="button"
            className="luna-attn-toggle owner-attention-expand"
            aria-expanded={expanded}
            aria-controls={detailId}
            onClick={() => onExpand(expanded ? null : key)}
          >
            {expanded ? 'Hide details' : resolutionSubjectOf(item) ? 'Review' : 'Show details'}
            <ChevronDown aria-hidden="true" />
          </button>
          {!expanded &&
            destinations.map((destination) => (
              <Link key={destination.to} className="luna-attn-link" to={destination.to}>
                {destination.label}
              </Link>
            ))}
        </div>
        <div id={detailId} hidden={!expanded}>
          {expanded && (
            <IssueDetailBody
              item={item}
              renderPanel={renderPanel}
              showCashReview={canReviewCash(item)}
              reasonShown
              onAttentionLifecycleChange={onAttentionLifecycleChange}
              onReviewStarted={onReviewStarted}
            />
          )}
        </div>
      </div>
    </li>
  );
}

function GroupHeading({
  id,
  title,
  description,
  count,
  partial,
}: {
  id: string;
  title: string;
  description: string;
  count: number;
  partial: boolean;
}) {
  return (
    <div className="luna-attn-group-head">
      <h3 id={id}>
        {title} <span className="luna-attn-count">{count}</span>
      </h3>
      <p>
        {description}
        {partial ? ' Counted from the loaded items only.' : ''}
      </p>
    </div>
  );
}

const groupCopy = {
  decisions: {
    title: 'Needs Owner Action',
    description: 'Reviews and decisions you can record on this page.',
    empty: 'No loaded item has a review to record on this page.',
  },
  issues: {
    title: 'Operational Issues',
    description: 'Open problems handled in their own workspace or by Workers.',
    empty: 'No other open issues are loaded.',
  },
} as const;

function MasterRow({
  entry,
  selected,
  controls,
  onSelect,
}: {
  entry: AttentionEntry;
  selected: boolean;
  controls: string;
  onSelect: (key: string) => void;
}) {
  const { item, key } = entry;
  if (item.attentionId === null)
    // A placeholder without a valid id is static: not selectable, never in ?item=.
    return (
      <li>
        <span className="owner-attention-master-row owner-attention-master-static luna-attn-master-row">
          <SeverityBadge severity={item.severity} />
          <span className="luna-attn-master-title">Unrecognised attention item</span>
        </span>
      </li>
    );
  const envelope = item.kind === 'envelope' ? item.value : null;
  const Icon = envelope ? attentionArea(envelope).icon : null;
  const fact = envelope ? attentionKeyFact(envelope) : null;
  return (
    <li>
      <button
        type="button"
        className="owner-attention-master-row luna-attn-master-row"
        data-severity={item.severity}
        aria-pressed={selected}
        aria-controls={controls}
        onClick={() => onSelect(key)}
      >
        {Icon && (
          <span className="luna-attn-row-icon" aria-hidden="true">
            <Icon />
          </span>
        )}
        <span className="luna-attn-master-text">
          <span className="luna-attn-master-title">
            {envelope ? attentionTitle(envelope) : 'Unrecognised attention item'}
          </span>
          {fact && <span className="luna-attn-master-fact">{fact}</span>}
          <span className="luna-attn-master-meta">
            <SeverityBadge severity={item.severity} />
            {envelope && (
              <time dateTime={envelope.openedAt}>{formatOwnerTime(envelope.openedAt)}</time>
            )}
          </span>
        </span>
      </button>
    </li>
  );
}

function MasterDetail({
  groups,
  selectedKey,
  onSelect,
  partial,
  updating,
  renderPanel,
  onAttentionLifecycleChange,
  onReviewStarted,
}: {
  groups: ReturnType<typeof groupAttentionEntries>;
  selectedKey: string | null;
  onSelect: (key: string) => void;
  partial: boolean;
  updating: boolean;
  renderPanel: (item: AttentionEnvelope) => ReactNode;
  onAttentionLifecycleChange: (outcome: 'accepted' | 'rejected') => void;
  onReviewStarted: () => void;
}) {
  const headingId = useId();
  const selectable = groups.ordered.filter((entry) => entry.item.attentionId !== null);
  const selected = selectable.find((entry) => entry.key === selectedKey) ?? selectable[0];
  if (groups.ordered.length === 0) return null;
  return (
    <div className="owner-attention-workspace luna-attn-workspace">
      <ul className="owner-attention-master luna-attn-master" aria-label="Open attention items">
        {(['decisions', 'issues'] as const).map((group) => {
          const entries = groups[group];
          const groupId = `${headingId}-${group}`;
          return (
            <li key={group} className="luna-attn-master-group" aria-labelledby={groupId}>
              <GroupHeading
                id={groupId}
                title={groupCopy[group].title}
                description={groupCopy[group].description}
                count={entries.length}
                partial={partial}
              />
              {entries.length ? (
                <ol>
                  {entries.map((entry) => (
                    <MasterRow
                      key={entry.key}
                      entry={entry}
                      selected={selected?.key === entry.key}
                      controls={`${headingId}-detail`}
                      onSelect={onSelect}
                    />
                  ))}
                </ol>
              ) : (
                <p className="luna-attn-group-empty">{groupCopy[group].empty}</p>
              )}
            </li>
          );
        })}
      </ul>
      {selected && (
        <section
          id={`${headingId}-detail`}
          className="owner-attention-detail luna-attn-detail"
          aria-labelledby={headingId}
          aria-live="polite"
        >
          <p className="luna-attn-eyebrow">Issue details</p>
          <h3
            id={headingId}
            tabIndex={-1}
            data-attention-heading
            data-attention-id={selected.item.attentionId ?? undefined}
          >
            {selected.item.kind === 'envelope'
              ? attentionTitle(selected.item.value)
              : 'Unrecognised attention item'}
          </h3>
          {updating && <p className="luna-attn-meta">Updating…</p>}
          <p className="luna-attn-meta">
            <SeverityBadge severity={selected.item.severity} />
            {selected.item.kind === 'envelope' && (
              <span>{attentionArea(selected.item.value).label}</span>
            )}
          </p>
          {selected.item.kind === 'envelope' ? (
            <IssueDetailBody
              item={selected.item.value}
              renderPanel={renderPanel}
              showCashReview={canReviewCash(selected.item.value)}
              onAttentionLifecycleChange={onAttentionLifecycleChange}
              onReviewStarted={onReviewStarted}
            />
          ) : (
            <UnrecognisedAttentionItem item={selected.item} />
          )}
        </section>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------------------------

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
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [expenses, setExpenses] = useState<OwnerExpenseAttentionSummary>({
    status: 'loading',
    total: null,
  });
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
  const first = useOwnerRead('attention', { limit: PAGE_SIZE }, (shop) =>
    ownerDashboardReads.attention(readClient(), shop, PAGE_SIZE),
  );
  const qualityTotals = useQualityTotals();
  const attentionSnapshotAge = ownerResponseAge(
    ownerQueryKey(account?.shopId ?? '', account?.authGeneration ?? -1, 'attention', {
      limit: PAGE_SIZE,
    }),
  );
  const displayedFirst = settlingSnapshot ?? firstSnapshot ?? first.data;
  const updatesAvailable = Boolean(
    first.data && firstSnapshot && first.data.asOf !== firstSnapshot.asOf,
  );
  const loaded = [displayedFirst, ...pages].filter((p): p is AttentionPageData => Boolean(p));
  const entries = attentionEntries(loaded);
  const groups = groupAttentionEntries(entries);
  // Display order: decisions first, then other issues, each in the server's order.
  const selectable = groups.ordered.filter((entry) => entry.item.attentionId !== null);
  // `?item=` holds an attention id only; it never carries a tablet reference or other data.
  const requestedId = params.get('item');
  const requestedEntry = requestedId
    ? selectable.find((entry) => entry.key === requestedId)
    : undefined;
  const selectedEntry = requestedEntry ?? selectable[0];
  const selectedId = selectedEntry?.key ?? null;
  const last = loaded.at(-1);
  const partial = Boolean(last?.hasMore);

  /**
   * Writes the selection to `?item=`. An Owner's own selection is a history entry, so Back and
   * Forward step through it; a selection LUNA makes after a review settles replaces the entry.
   */
  function selectItem(id: string | null, history: 'push' | 'replace' = 'replace') {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (id) next.set('item', id);
        else next.delete('item');
        return next;
      },
      { replace: history === 'replace' },
    );
  }
  const chooseItem = (id: string | null) => selectItem(id, 'push');
  /** Opens an item from elsewhere on the page as a new history entry, then focuses it. */
  const openItem = useCallback(
    (id: string) => {
      focusTarget.current = id;
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.set('item', id);
          return next;
        },
        { replace: false },
      );
    },
    [setParams],
  );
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
        const all = groupAttentionEntries(
          attentionEntries([canonicalFirst, ...rebuilt]),
        ).ordered.filter((entry) => entry.item.attentionId !== null);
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
    const next = groupAttentionEntries(attentionEntries([first.data])).ordered.filter(
      (entry) => entry.item.attentionId !== null,
    );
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
    setLoadingMore(true);
    setMoreFailed(false);
    const result = await appendNextPage();
    setLoadingMore(false);
    if (result === 'failed') setMoreFailed(true);
  }
  const search = useAttentionSearch({
    target: requestedId,
    found: Boolean(requestedEntry),
    hasMore: Boolean(last?.hasMore && last.nextCursor),
    ready: Boolean(displayedFirst) && !settling,
    fetchNext: appendNextPage,
  });
  // A deep-linked item that the bounded search had to load is focused once it arrives. A row the
  // Owner selects keeps focus on the row itself.
  const previousSearch = useRef(search.status);
  useEffect(() => {
    if (
      search.status === 'found' &&
      previousSearch.current === 'searching' &&
      requestedId &&
      focusTarget.current === null
    )
      focusTarget.current = requestedId;
    previousSearch.current = search.status;
    if (
      (search.status === 'exhausted' ||
        search.status === 'bound_reached' ||
        search.status === 'failed') &&
      focusTarget.current === requestedId
    )
      focusTarget.current = null;
  }, [search.status, requestedId]);
  // Focus follows a selection change only once its heading is on screen; runs after every render.
  useEffect(() => {
    const target = focusTarget.current;
    if (!target) return;
    const frame = requestAnimationFrame(() => {
      const node =
        target === '__empty__'
          ? Array.from(document.querySelectorAll<HTMLElement>('[data-attention-empty]')).find(
              (candidate) => candidate.getClientRects().length > 0,
            )
          : Array.from(document.querySelectorAll<HTMLElement>('[data-attention-heading]')).find(
              (candidate) =>
                candidate.dataset.attentionId === target && candidate.getClientRects().length > 0,
            );
      if (!node) return;
      node.focus();
      if (focusTarget.current === target) focusTarget.current = null;
    });
    return () => cancelAnimationFrame(frame);
  });
  async function refreshList() {
    setPages([]);
    setNotice(false);
    setMoreFailed(false);
    setFirstSnapshot(undefined);
    await first.refresh();
    setSettlingSnapshot(null);
  }
  function refreshAll() {
    void refreshList();
    void qualityTotals.refresh();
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
  const onLifecycle = (outcome: 'accepted' | 'rejected') => void resetAfterReview(outcome);
  const onReviewStarted = () => {
    if (displayedFirst) setFirstSnapshot(displayedFirst);
  };
  const assessment = displayedFirst
    ? assessAttention({
        page: displayedFirst,
        snapshotAge: attentionSnapshotAge,
        online: navigator.onLine,
        quality: qualityTotals.data,
        qualityFailed: qualityTotals.isError,
      })
    : null;

  return (
    <div className="owner-page luna-fp luna-attention">
      <OwnerPageTitle>Shop Attention</OwnerPageTitle>
      <div className="luna-attn-intro">
        <p className="luna-ws-intro">
          Review operational issues and decisions requiring your attention.
        </p>
        <details className="luna-attn-about luna-attn-about-inline">
          <summary>
            <Info aria-hidden="true" />
            How Attention works
          </summary>
          <p>
            LUNA checks current shop records for problems across cash, stock, credit, refunds,
            deliveries, operations and Worker tablets. Severity comes from LUNA. Items with a review
            you can record here are listed under Needs Owner Action; the rest link to the workspace
            where they are handled. An item leaves the list only when its source records show it is
            done — reviewing or acknowledging does not change cash, stock or sales.
          </p>
        </details>
      </div>

      {first.isLoading && !displayedFirst && (
        <section className="luna-fp-skeleton" aria-busy="true" aria-label="Loading Shop Attention">
          <p className="luna-fp-inline-status" role="status">
            Loading Shop Attention…
          </p>
          <div className="luna-attn-metrics" aria-hidden="true">
            {severityCards.map((card) => (
              <div key={card.key} className="luna-attn-metric">
                <span className="luna-fp-skeleton-line luna-fp-skeleton-short" />
                <span className="luna-fp-skeleton-line luna-fp-skeleton-value" />
              </div>
            ))}
          </div>
        </section>
      )}
      {!displayedFirst && first.isError && (
        <section className="owner-card luna-panel luna-ws-state luna-fp-failure" role="alert">
          <h2>
            <CircleAlert aria-hidden="true" className="luna-fp-heading-icon" />
            Attention is unavailable
          </h2>
          <p>
            The issue list could not be loaded, so LUNA cannot show whether anything needs your
            attention. This does not mean there are no issues.
          </p>
          <div className="luna-fp-actions">
            <button type="button" className="luna-fp-button" onClick={() => void refreshList()}>
              Try again
            </button>
          </div>
        </section>
      )}
      {!displayedFirst && !first.isLoading && !first.isError && (
        <section className="owner-card luna-panel luna-ws-state" role="status">
          <h2>Attention hasn’t loaded</h2>
          <p>LUNA needs an online connection to check the shop. Issues are not shown until then.</p>
        </section>
      )}

      {updatesAvailable && (
        <p role="status" className="luna-attn-banner">
          Updates available —{' '}
          <button type="button" className="luna-fp-link-button" onClick={() => void refreshList()}>
            Refresh
          </button>
        </p>
      )}
      {notice && (
        <p role="status" className="luna-attn-banner">
          The list changed while loading —{' '}
          <button type="button" className="luna-fp-link-button" onClick={() => void refreshList()}>
            Refresh
          </button>
        </p>
      )}
      {settleFailed && (
        <p role="status" className="luna-attn-banner">
          Couldn't refresh.{' '}
          <button
            type="button"
            className="luna-fp-link-button"
            onClick={() => {
              setSettleFailed(false);
              void refreshList();
            }}
          >
            Refresh
          </button>
        </p>
      )}
      {first.isError && displayedFirst && (
        <p role="alert" className="luna-attn-banner" data-tone="warn">
          The latest check failed; showing the last loaded issues.{' '}
          <button type="button" className="luna-fp-link-button" onClick={() => void refreshList()}>
            Try again
          </button>
        </p>
      )}
      {requestedId &&
        displayedFirst &&
        (search.status === 'searching' ||
          search.status === 'exhausted' ||
          search.status === 'bound_reached' ||
          search.status === 'failed') && (
          <p role="status" className="owner-attention-search-status luna-attn-banner">
            {searchStatusCopy[search.status]}{' '}
            {search.status === 'bound_reached' && (
              <button type="button" className="luna-fp-link-button" onClick={search.keepLooking}>
                Keep looking
              </button>
            )}
            {search.status === 'failed' && (
              <button type="button" className="luna-fp-link-button" onClick={search.retry}>
                Try again
              </button>
            )}
            {(search.status === 'exhausted' || search.status === 'bound_reached') && (
              <button
                type="button"
                className="luna-fp-link-button"
                onClick={() => void refreshList()}
              >
                Refresh
              </button>
            )}
          </p>
        )}
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>

      {displayedFirst && assessment && (
        <>
          <AttentionOverview
            page={displayedFirst}
            assessment={assessment}
            quality={qualityTotals.data}
            expenses={expenses}
            onRefresh={refreshAll}
            onRetryQuality={() => void qualityTotals.refresh()}
          />
          <div className="owner-card luna-panel luna-fp-panel luna-attn-queue">
            <div className="luna-ws-panel-head">
              <h2 id="owner-attention-items-title">Open attention items</h2>
              {entries.length > 0 && (
                <span className="luna-fp-chip">
                  {partial
                    ? `${entries.length} of ${displayedFirst.totals.openParents} loaded`
                    : `All ${entries.length} shown`}
                </span>
              )}
            </div>
            <div className="owner-attention-inline luna-attn-inline" inert={desktop}>
              <section aria-labelledby="owner-attention-items-title">
                {entries.length ? (
                  (['decisions', 'issues'] as const).map((group) => (
                    <div
                      key={group}
                      className="luna-attn-group"
                      role="group"
                      aria-labelledby={`attention-inline-${group}`}
                    >
                      <GroupHeading
                        id={`attention-inline-${group}`}
                        title={groupCopy[group].title}
                        description={groupCopy[group].description}
                        count={groups[group].length}
                        partial={partial}
                      />
                      {groups[group].length ? (
                        <ol className="owner-attention-list luna-attn-list">
                          {groups[group].map((entry) => (
                            <InlineRow
                              key={entry.key}
                              entry={entry}
                              expanded={Boolean(requestedEntry) && requestedId === entry.key}
                              onExpand={chooseItem}
                              updating={settling}
                              renderPanel={renderPanel}
                              onAttentionLifecycleChange={onLifecycle}
                              onReviewStarted={onReviewStarted}
                            />
                          ))}
                        </ol>
                      ) : (
                        <p className="luna-attn-group-empty">{groupCopy[group].empty}</p>
                      )}
                    </div>
                  ))
                ) : (
                  <EmptyQueue page={displayedFirst} allClear={assessment.kind === 'ALL_CLEAR'} />
                )}
              </section>
            </div>
            <div inert={!desktop} className="owner-attention-desktop-host">
              {entries.length ? (
                <MasterDetail
                  groups={groups}
                  selectedKey={selectedId}
                  onSelect={chooseItem}
                  partial={partial}
                  updating={settling}
                  renderPanel={renderPanel}
                  onAttentionLifecycleChange={onLifecycle}
                  onReviewStarted={onReviewStarted}
                />
              ) : (
                <EmptyQueue page={displayedFirst} allClear={assessment.kind === 'ALL_CLEAR'} />
              )}
            </div>
            {last?.hasMore && (
              <div className="luna-attn-more">
                <button
                  type="button"
                  className="luna-ws-button"
                  disabled={loadingMore}
                  onClick={() => void more()}
                >
                  {loadingMore ? 'Loading…' : 'Show more'}
                </button>
                {moreFailed && (
                  <p className="luna-fp-inline-status" role="alert">
                    More items could not be loaded. Try again.
                  </p>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {account?.shopId && (
        <OwnerExpenseAttention
          key={account.shopId}
          shopId={account.shopId}
          onSummary={setExpenses}
          onReviewOperation={openItem}
        />
      )}
    </div>
  );
}

function EmptyQueue({ page, allClear }: { page: AttentionPageData; allClear: boolean }) {
  if (page.totals.openParents === 0 && allClear)
    return (
      <p tabIndex={-1} data-attention-empty className="luna-attn-inline-state" data-kind="empty">
        No open attention items as of {formatOwnerTime(page.asOf)}.
      </p>
    );
  if (page.totals.openParents === 0)
    return (
      <p role="status" tabIndex={-1} data-attention-empty className="luna-attn-inline-state">
        The last loaded page has no open items, but a current all-clear could not be verified.
      </p>
    );
  return (
    <p role="status" tabIndex={-1} data-attention-empty className="luna-attn-inline-state">
      Attention items have not loaded yet.
    </p>
  );
}
