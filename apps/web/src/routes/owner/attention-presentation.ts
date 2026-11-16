import type { ComponentType } from 'react';
import {
  CreditCard,
  PackageCheck,
  RotateCcw,
  Smartphone,
  Store,
  Truck,
  Wallet,
  Workflow,
} from 'lucide-react';
import type {
  AttentionEnvelope,
  OwnerAttentionItem,
  OwnerAttentionItemsPage,
  OwnerAttentionQualityTotalsV1,
} from '@avyl/sync-contracts';
import { resolutionSubjectOf } from '../../features/resolution/resolution-subject';
import { formatOwnerMoney, formatOwnerQuantity } from './owner-formatters';

/*
 * Shop Attention presentation. Everything here describes values the canonical Attention readers
 * already returned (owner_attention_page, owner_attention_quality_totals). Nothing derives a
 * severity, a count or a resolution; grouping only reflects which existing review control an item
 * opens on this page.
 */

export const severityCopy = {
  CRITICAL: 'Critical',
  ACTION_REQUIRED: 'Action required',
  WARNING: 'Warning',
  INFORMATIONAL: 'Information',
} as const;

export const titleCopy: Record<AttentionEnvelope['type'], string> = {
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

export const reasonCopy = {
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
} as const satisfies Record<NonNullable<AttentionEnvelope['params']['reasonCode']>, string>;

export const riskCopy = {
  NO_EXTERNAL_EFFECT: 'No external effect identified',
  POSSIBLE_CASH_CUSTODY: 'May involve cash held by the shop',
  POSSIBLE_EXTERNAL_PAYMENT: 'May involve an external payment',
  POSSIBLE_PHYSICAL_GOODS: 'May involve physical goods',
  POSSIBLE_COMBINED: 'May involve cash and goods',
  UNKNOWN_EFFECT: 'Effect is unknown',
} as const;

export const itemQualityCopy = {
  GOOD: 'Good',
  INCOMPLETE: 'Incomplete — some related records have not reached LUNA',
  NEEDS_ATTENTION: 'Needs attention',
  UNKNOWN: 'Unknown — LUNA could not assess this item',
} as const;

/** The canonical reason, unless it only repeats the item's title. */
export function distinctReason(item: AttentionEnvelope): string | null {
  const reason = item.params.reasonCode ? reasonCopy[item.params.reasonCode] : null;
  return reason && reason !== attentionTitle(item) ? reason : null;
}

/** Plain-language "what happened" for each canonical Attention type. */
const whatHappenedCopy: Record<AttentionEnvelope['type'], string> = {
  C1: 'A submitted operation did not complete normally. LUNA has not confirmed whether it changed cash, payments or stock.',
  A1: 'A submitted operation did not complete normally. LUNA has not confirmed its outcome.',
  A2: 'An operation is waiting for related work while the shop is closing.',
  W7: 'An operation is waiting for related work to reach LUNA before it can be processed.',
  A3: 'The shop cannot finish closing until the listed steps are done.',
  A4: 'The cash counted at closing differs from the cash LUNA expected.',
  W1: 'A bank deposit was recorded with a different amount from the amount expected.',
  A6: 'A stock count found a difference between counted and expected stock that has not been decided.',
  A7: 'Expected stock for this product is below zero, so the recorded movements do not add up.',
  A8: 'A delivery was reported with more than the quantity still outstanding on its order.',
  A9: 'A credit customer has an overdue balance.',
  W4: 'Credit is blocked for this customer. Credit bans follow automatically from overdue balances.',
  W2: 'Expected stock is at or below the low-stock threshold.',
  W3: 'No stock is expected for this product.',
  I1: 'Some products have no low-stock threshold, so LUNA cannot warn when they run low.',
  W5: 'A Worker tablet’s latest check-in needs your attention.',
  W6: 'The opening cash basis for this shop session has not been verified.',
  W8: 'Cash handed over for banking is still with the custodian.',
};

export function isRefundAttention(item: AttentionEnvelope): boolean {
  return item.canonicalRef.kind === 'refund_authorization';
}

export function attentionTitle(item: AttentionEnvelope): string {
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

export function whatHappened(item: AttentionEnvelope): string {
  if (isRefundAttention(item))
    return 'An approved refund has not reached a final, recorded outcome.';
  if (item.canonicalRef.kind === 'local_recovery_claim')
    return 'A Worker tablet reported an entry it could not confirm with LUNA. The report is not a shop record.';
  return whatHappenedCopy[item.type];
}

export function actionCountCopy(count: number) {
  return `${count} ${count === 1 ? 'item needs' : 'items need'} action`;
}

/** The operational area an item belongs to, for its icon and a short label. */
export function attentionArea(item: AttentionEnvelope): {
  label: string;
  icon: ComponentType<{ 'aria-hidden'?: boolean | 'true' }>;
} {
  if (isRefundAttention(item)) return { label: 'Refunds', icon: RotateCcw };
  if (item.canonicalRef.kind === 'local_recovery_claim')
    return { label: 'Tablet report', icon: Smartphone };
  switch (item.type) {
    case 'C1':
    case 'A1':
    case 'A2':
    case 'W7':
      return { label: 'Operations', icon: Workflow };
    case 'A3':
      return { label: 'Closing', icon: Store };
    case 'A4':
    case 'W1':
    case 'W6':
    case 'W8':
      return { label: 'Cash', icon: Wallet };
    case 'A8':
      return { label: 'Deliveries', icon: Truck };
    case 'A6':
    case 'A7':
    case 'W2':
    case 'W3':
    case 'I1':
      return { label: 'Stock', icon: PackageCheck };
    case 'A9':
    case 'W4':
      return { label: 'Credit', icon: CreditCard };
    case 'W5':
      return { label: 'Devices', icon: Smartphone };
  }
}

export interface AttentionDestination {
  readonly to: string;
  readonly label: string;
}

/**
 * Where the authoritative workflow for an item lives. Items reviewed on the Attention page itself
 * (operations, device claims) return no destination: a link back to this page would go nowhere.
 */
export function attentionDestinations(item: AttentionEnvelope): AttentionDestination[] {
  if (isRefundAttention(item)) {
    const saleId = item.canonicalRef.saleId;
    return saleId
      ? [
          { to: `/owner/refunds?saleId=${saleId}`, label: 'Open in Refunds' },
          { to: `/owner/reports/sale/${saleId}`, label: 'Open original sale and refund history' },
        ]
      : [{ to: '/owner/refunds?view=exceptions', label: 'Open Refunds' }];
  }
  switch (item.type) {
    case 'A3':
    case 'A4':
      return [{ to: '/owner/cash/reconciliation', label: 'Open Cash reconciliation' }];
    case 'W1':
    case 'W8':
      return [{ to: '/owner/cash/movements', label: 'Open Cash movements' }];
    case 'W6':
      return [{ to: '/owner/cash/overview', label: 'Open Cash overview' }];
    case 'A6':
    case 'A7':
      return [{ to: '/owner/stock?view=reconciliation', label: 'Open Stock reconciliation' }];
    case 'A8':
      return [
        { to: '/owner/stock?view=procurement&procurement=deliveries', label: 'Open deliveries' },
      ];
    case 'W2':
    case 'W3':
    case 'I1':
      return [{ to: '/owner/stock?view=products', label: 'Open Stock products' }];
    case 'A9':
    case 'W4':
      return [{ to: '/owner/credit-customers/credit', label: 'Open Credit' }];
    case 'W5':
      return [{ to: '/owner#system', label: 'Open System status' }];
    default:
      return [];
  }
}

/** Where the issue is handled, in words, when no control on this page applies. */
export function handledElsewhereCopy(item: AttentionEnvelope): string | null {
  if (isRefundAttention(item))
    return 'Refund decisions, payout reports and finalisation are handled in Refunds.';
  switch (item.type) {
    case 'A2':
    case 'W7':
      return 'No Owner decision is available. This clears when the related work reaches LUNA from the Worker tablet.';
    case 'A3':
      return 'Workers complete closing counts in the Worker app. Cash reconciliation shows the closing status.';
    case 'A6':
    case 'A7':
      return 'Stock differences are decided in Stock reconciliation.';
    case 'A8':
      return 'Delivery reports are reviewed with the order in Stock deliveries.';
    case 'A9':
    case 'W4':
      return 'Credit balances and repayments are managed in Credit Customers.';
    case 'W2':
    case 'W3':
    case 'I1':
      return 'Stock levels and thresholds are managed in Stock products.';
    case 'W5':
      return 'Ask the Worker to connect the tablet and open the Worker app. System status shows each tablet’s check-in.';
    case 'W1':
    case 'W8':
    case 'W6':
      return 'Cash custody and deposits are managed in Shop Cash.';
    default:
      return null;
  }
}

/** True when this page carries an existing Owner review control for the item. */
export function hasOwnerDecisionHere(item: OwnerAttentionItem): boolean {
  if (item.kind !== 'envelope') return false;
  const value = item.value;
  if (resolutionSubjectOf(value)) return true;
  return Boolean(
    value.type === 'A4' && value.canonicalRef.sessionId && value.canonicalRef.attemptSeq,
  );
}

/** Items that open a review panel when selected or expanded (refund status is read-only). */
export function hasReviewPanel(item: AttentionEnvelope) {
  return (
    isRefundAttention(item) ||
    item.canonicalRef.kind === 'local_recovery_claim' ||
    (item.canonicalRef.kind === 'operation' && (item.type === 'C1' || item.type === 'A1'))
  );
}

export interface AttentionEntry {
  readonly item: OwnerAttentionItem;
  /** attentionId, or `unparsed:<page>:<index>` for a placeholder that has no valid id. */
  readonly key: string;
}

/** Loaded pages in server order, de-duplicated by attentionId. */
export function attentionEntries(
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

/**
 * Splits loaded entries into those with an Owner decision on this page and the rest. Each group
 * keeps the server's severity and category order; nothing is added, dropped or re-ranked.
 */
export function groupAttentionEntries(entries: readonly AttentionEntry[]) {
  const decisions = entries.filter((entry) => hasOwnerDecisionHere(entry.item));
  const issues = entries.filter((entry) => !hasOwnerDecisionHere(entry.item));
  return { decisions, issues, ordered: [...decisions, ...issues] };
}

/** Status wording for an open item, from its canonical reason only. */
export function attentionStatus(item: AttentionEnvelope): {
  text: string;
  tone: 'bad' | 'warn' | 'neutral';
} {
  switch (item.params.reasonCode) {
    case 'owner_acknowledged':
      return { text: 'Acknowledged — not verified', tone: 'warn' };
    case 'partially_verified':
      return { text: 'Partly verified — still open', tone: 'warn' };
    case 'cash_variance_unreviewed':
      return { text: 'Not reviewed', tone: 'warn' };
    case 'cash_variance_reopened':
      return { text: 'Review reopened', tone: 'warn' };
    case 'refund_attempt_unresolved':
      return { text: 'Outcome not reported', tone: 'bad' };
    case 'refund_financial_finalization_pending':
      return { text: 'Not yet finalised', tone: 'warn' };
    case 'refund_authorizer_revoked':
      return { text: 'Approver no longer has access', tone: 'warn' };
    case 'awaiting_dependencies':
      return { text: 'Waiting for related work', tone: 'neutral' };
    default:
      return { text: 'Open', tone: 'neutral' };
  }
}

export function severityText(severity: OwnerAttentionItem['severity']) {
  return severity === 'UNKNOWN' ? 'Unknown' : severityCopy[severity];
}

export function severityClassName(severity: OwnerAttentionItem['severity']) {
  return severity === 'UNKNOWN' ? '' : ` owner-severity-${severity.toLowerCase()}`;
}

/** One short fact that identifies an item in a row: the amount, product, customer or count. */
export function attentionKeyFact(item: AttentionEnvelope): string | null {
  const parts: string[] = [];
  if (item.params.productName) parts.push(item.params.productName);
  if (item.params.customerName) parts.push(item.params.customerName);
  if (item.params.amountCents !== undefined && item.type !== 'A4') {
    const money = formatOwnerMoney(item.params.amountCents) ?? 'Amount unavailable';
    parts.push(isRefundAttention(item) ? `Authorised ${money}` : money);
  }
  if (item.params.quantityThousandths !== undefined && item.type !== 'I1')
    parts.push(formatOwnerQuantity(item.params.quantityThousandths, 'units') ?? '');
  if (item.type === 'I1' && item.params.productCount !== undefined)
    parts.push(
      `${item.params.productCount} ${item.params.productCount === 1 ? 'product' : 'products'}`,
    );
  if (
    item.type === 'W5' &&
    item.params.smallInteger !== undefined &&
    item.params.smallInteger !== null &&
    item.params.smallInteger > 0
  )
    parts.push(`${item.params.smallInteger} waiting on the tablet`);
  return parts.filter(Boolean).join(' · ') || null;
}

// ---------------------------------------------------------------------------------------------
// Assessment: how far the Owner can rely on the queue. It combines the snapshot freshness of the
// page read with the separate quality-totals read; the two are different requests and may describe
// slightly different moments, so neither alone can declare an all-clear.
// ---------------------------------------------------------------------------------------------

export type AttentionAssessment =
  | { kind: 'STALE'; tone: 'warn' }
  | { kind: 'FRESHNESS_UNKNOWN'; tone: 'warn' }
  | { kind: 'QUALITY_UNAVAILABLE'; tone: 'warn' }
  | { kind: 'QUALITY_LOADING'; tone: 'neutral' }
  | { kind: 'PARTIAL'; tone: 'warn' }
  | { kind: 'RECENT'; tone: 'neutral' }
  | { kind: 'ALL_CLEAR'; tone: 'good' }
  | { kind: 'COMPLETE'; tone: 'neutral' };

/** The quality read says it could not vouch for every open item. */
export function qualityDegraded(quality: OwnerAttentionQualityTotalsV1): boolean {
  return (
    quality.status !== 'AVAILABLE' ||
    quality.freshness !== 'CURRENT' ||
    quality.qualityCounts.UNKNOWN > 0 ||
    quality.couldNotBeFullyAssessed > 0 ||
    quality.itemsTruncated
  );
}

export function assessAttention(input: {
  readonly page: Pick<OwnerAttentionItemsPage, 'totals'>;
  readonly snapshotAge: 'CURRENT' | 'RECENT' | 'STALE' | 'UNKNOWN';
  readonly online: boolean;
  readonly quality: OwnerAttentionQualityTotalsV1 | undefined;
  readonly qualityFailed: boolean;
}): AttentionAssessment {
  if (input.snapshotAge === 'STALE' || !input.online) return { kind: 'STALE', tone: 'warn' };
  if (input.snapshotAge === 'UNKNOWN') return { kind: 'FRESHNESS_UNKNOWN', tone: 'warn' };
  if (!input.quality)
    return input.qualityFailed
      ? { kind: 'QUALITY_UNAVAILABLE', tone: 'warn' }
      : { kind: 'QUALITY_LOADING', tone: 'neutral' };
  if (qualityDegraded(input.quality)) return { kind: 'PARTIAL', tone: 'warn' };
  if (input.snapshotAge === 'RECENT') return { kind: 'RECENT', tone: 'neutral' };
  if (input.page.totals.openParents === 0 && input.quality.allClear)
    return { kind: 'ALL_CLEAR', tone: 'good' };
  return { kind: 'COMPLETE', tone: 'neutral' };
}
