import type { OwnerActivityFeedV2 } from '@avyl/sync-contracts';

type ActivityEvent = OwnerActivityFeedV2['items'][number];

const eventTitles: Record<string, string> = {
  'session.open': 'Shop opened',
  'session.active': 'Trading started',
  'session.closing': 'Shop closing started',
  'session.closed': 'Shop closed',
  'sale.recorded': 'Sale recorded',
  'sale.credit_recorded': 'Credit sale recorded',
  'sale.corrected': 'Sale corrected',
  'sale.refund.completed': 'Refund completed',
  'expense.recorded': 'Expense recorded',
  'deposit.recorded': 'Bank deposit recorded',
  'cash.custody_handed_over': 'Cash handed to custodian',
  'cash.counted': 'Cash count submitted',
  'stock.count_submitted': 'Stock count submitted',
  'credit.repayment.recorded': 'Credit repayment recorded',
  'purchase.recorded': 'Stock purchase recorded',
  'purchase.received': 'Stock received',
  'inventory.converted': 'Stock conversion recorded',
  'inventory.write_off.recorded': 'Stock write-off recorded',
  'inventory.opening_recorded': 'Opening stock recorded',
  'catalogue.price_changed': 'Product price changed',
  'customer.registered': 'Customer registered',
  'customer.credit_limit_changed': 'Customer credit access changed',
  'operation.resolution_recorded': 'Owner reviewed an operation',
  // Further types the activity feed emits (owner_activity_feed_v2 and its later patches).
  'session.exception_closed': 'Shop closed with missing evidence',
  'sale.refund.attempt_started': 'Refund started',
  'sale.refund.attempt_reported': 'Refund outcome reported',
  'sale.refund.payout_recorded': 'Refund payout recorded',
  'catalogue.threshold_changed': 'Low-stock level changed',
  'stock.reconciliation_decided': 'Stock reconciliation decided',
  'local_recovery.claim_registered': 'Offline work submitted for review',
};

const statusLabels: Record<string, string> = {
  RECORDED_EVENT: 'Recorded',
  BUSINESS_EFFECT_RECORDED: 'Completed',
  FINANCIAL_EFFECT_FINALISED: 'Completed',
  FINANCIAL_EFFECT_RECORDED: 'Completed',
  INVENTORY_EFFECT_RECORDED: 'Completed',
  OBSERVATION_RECORDED: 'Count recorded',
  CUSTOMER_RECORD_CREATED: 'Registered',
  CUSTOMER_CREDIT_POLICY_RECORDED: 'Credit decision recorded',
  CATALOGUE_EFFECT_RECORDED: 'Price updated',
  OWNER_DECISION_RECORDED: 'Reviewed',
  LIFECYCLE_STEP_RECORDED: 'Step recorded',
  COMMAND_ACCEPTED_EFFECT_NOT_IMPLIED: 'Command accepted; effect not confirmed',
  COMMAND_REJECTED_EFFECT_NOT_IMPLIED: 'Rejected',
  EFFECT_UNRESOLVED: 'Needs attention',
};

export function presentActivity(event: OwnerActivityFeedV2['items'][number]) {
  const knownTitle = eventTitles[event.eventType];
  const fallback = event.summaryCode
    .split('_')
    .filter(Boolean)
    .map((part) => part[0]?.toUpperCase() + part.slice(1))
    .join(' ');
  return {
    title: knownTitle ?? (fallback || 'Recorded shop event'),
    detail: knownTitle ? '' : `Event type: ${event.eventType}`,
    status: statusLabels[event.effectStatus] ?? 'Status unavailable',
    eventTypeLabel: event.eventType.replaceAll('.', ' ').replaceAll('_', ' '),
    referenceLabel: (event.canonicalRef?.kind ?? 'record').replaceAll('_', ' '),
    amountCents: event.amountCents ?? null,
    actorUserId: event.actorUserId ?? null,
  };
}

const dayKeyFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Johannesburg',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const dayLabelFormat = new Intl.DateTimeFormat('en-ZA', {
  timeZone: 'Africa/Johannesburg',
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

/**
 * Consecutive runs of events recorded on the same Johannesburg calendar day. The server order is
 * kept exactly; a day can only appear twice if the server order itself crosses back over it.
 */
export function groupByJohannesburgDay(events: readonly ActivityEvent[]) {
  const groups: { key: string; label: string; events: ActivityEvent[] }[] = [];
  for (const event of events) {
    const instant = new Date(event.serverTime);
    const valid = Number.isFinite(instant.valueOf());
    const key = valid ? dayKeyFormat.format(instant) : 'unknown';
    const current = groups.at(-1);
    if (current?.key === key) current.events.push(event);
    else
      groups.push({
        key,
        label: valid ? dayLabelFormat.format(instant) : 'Time not recorded',
        events: [event],
      });
  }
  return groups;
}
