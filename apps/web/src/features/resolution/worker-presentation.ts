import type { DeviceSettlement } from '@avyl/sync';

// Worker status presentation (design §8.3.2–§8.3.3, §8.4, §8.9). Status comes from the same pure
// settlement classifier that decides projection clearing, so "This tablet no longer counts it" is
// true exactly when the projection stopped counting it. The Worker never sees acknowledgements.

export type WorkerHeadlineKey =
  | 'integrity_alarm'
  | 'claim_envelope_unreadable'
  | 'claim_unconfirmed'
  | 'claim_submitted'
  | 'local_recovery'
  | 'confirmed_by_shop_records'
  | 'accepted'
  | 'rejected'
  | 'needs_attention'
  | 'awaiting_dependency'
  | 'pending_check'
  | 'pending_sync';

export interface WorkerHeadlineInput {
  readonly deliveryState:
    | 'QUEUED'
    | 'LEASED'
    | 'AWAITING_DEPENDENCIES'
    | 'DELIVERED'
    | 'LOCAL_RECOVERY';
  readonly businessOutcome: 'NONE' | 'ACCEPTED' | 'REJECTED' | 'NEEDS_ATTENTION';
  readonly attemptCount: number;
  readonly settlement: DeviceSettlement | null;
  /** A persistent observation fault, a claim conflict or a journal integrity fault on the claim. */
  readonly integrityAlarm: boolean;
  readonly envelopeReadable: boolean;
  readonly openClaimAttempt: 'PREPARED' | 'SUBMITTED' | null;
  readonly claimRegistered: boolean;
}

function everyPresentDomainSettledByMovement(settlement: DeviceSettlement): boolean {
  const present: boolean[] = [];
  if (settlement.cash.effect === 'present')
    present.push(settlement.cash.state === 'settled_by_movement');
  // Conservative reading of rule 6: a stock effect that could not be derived is not confirmed.
  if (settlement.inventory.effect === 'underivable') present.push(false);
  if (settlement.inventory.effect === 'present')
    present.push(
      ...settlement.inventory.products.map((product) => product.state === 'settled_by_movement'),
    );
  // With no device-projected domain there is nothing a movement could confirm: stay "Recorded".
  return present.length > 0 && present.every(Boolean);
}

/** design §8.3.3 headline precedence. "Confirmed by shop records" only in rule 6. */
export function deriveWorkerHeadline(input: WorkerHeadlineInput): WorkerHeadlineKey {
  if (input.integrityAlarm) return 'integrity_alarm';
  if (input.deliveryState === 'LOCAL_RECOVERY') {
    if (!input.envelopeReadable) return 'claim_envelope_unreadable';
    if (input.openClaimAttempt === 'SUBMITTED') return 'claim_unconfirmed';
    if (input.claimRegistered) return 'claim_submitted';
    return 'local_recovery';
  }
  if (input.deliveryState === 'DELIVERED') {
    if (input.businessOutcome === 'ACCEPTED')
      return input.settlement && everyPresentDomainSettledByMovement(input.settlement)
        ? 'confirmed_by_shop_records'
        : 'accepted';
    if (input.businessOutcome === 'REJECTED') return 'rejected';
    if (input.businessOutcome === 'NEEDS_ATTENTION') return 'needs_attention';
  }
  if (input.deliveryState === 'AWAITING_DEPENDENCIES') return 'awaiting_dependency';
  if (input.deliveryState === 'LEASED' || input.attemptCount > 0) return 'pending_check';
  return 'pending_sync';
}

export const workerHeadlineCopy: Record<
  WorkerHeadlineKey,
  { readonly label: string; readonly copy: string }
> = {
  pending_sync: { label: 'Saved on this tablet', copy: 'Waiting to send. Do not enter it again.' },
  pending_check: {
    label: 'Checking with the server',
    copy: 'AVYL is confirming this. Do not enter it again.',
  },
  awaiting_dependency: {
    label: 'Waiting for related work',
    copy: 'This will be checked after an earlier item. Do not enter it again.',
  },
  accepted: {
    label: 'Recorded',
    copy: 'Saved in the shop records. This tablet will update its totals after the next sync.',
  },
  confirmed_by_shop_records: {
    label: 'Confirmed by shop records',
    copy: "The shop's records include this entry.",
  },
  rejected: { label: 'Not recorded', copy: 'Tell the Owner. Do not enter it again.' },
  needs_attention: {
    label: 'Needs Owner review',
    copy: 'Do not enter it again. The Owner will check it.',
  },
  local_recovery: {
    label: 'Kept on this tablet',
    copy: 'AVYL could not send this safely. It is kept here so nothing is lost. Do not enter it again.',
  },
  claim_unconfirmed: {
    label: 'Not sure it was sent',
    copy: 'We could not confirm whether this reached the Owner. Sending the same request again is safe: if it already arrived, AVYL shows the saved result instead of sending a second report.',
  },
  claim_submitted: {
    label: 'Sent to the Owner',
    copy: 'Still kept on this tablet. The Owner decides what happened.',
  },
  claim_envelope_unreadable: {
    label: "Can't send from this tablet",
    copy: 'This saved item could not be read for sending. Show this screen to the Owner. Do not enter it again.',
  },
  integrity_alarm: {
    label: 'Records do not agree',
    copy: 'This tablet found shop records that do not agree. This item stays counted on this tablet. Do not change anything. Tell the Owner.',
  },
};

export const WORKER_INTEGRITY_NOTICE =
  'This tablet found shop records that do not agree. This item stays counted on this tablet. Do not change anything. Tell the Owner.';
export const WORKER_JOURNAL_INTEGRITY_NOTICE =
  'This tablet received answers about sending this report that do not agree. The first answer is kept. Show this screen to the Owner. Do not enter it again.';
/** design §8.3.3 offline modifier (status line). */
export const WORKER_OFFLINE_MODIFIER = 'Connect to the internet to send this.';
/** design §4.2 W-WF4: the reason shown with the disabled send control. */
export const WORKER_OFFLINE_SEND = 'Connect to the internet to send this to the Owner.';

/** Modifiers are chips, never headlines (design §8.3.3). */
export function workerModifiers(settlement: DeviceSettlement | null): readonly string[] {
  if (!settlement?.anyClearedByResolution) return [];
  return [settlement.countedByDevice ? 'Partly accounted for' : 'No longer counted on this tablet'];
}

/** design §8.3.2 per-domain lines, from the same DeviceSettlement the builders consumed. */
export function workerDomainLines(
  settlement: DeviceSettlement | null,
  options: {
    readonly accepted: boolean;
    readonly productName: (productId: string) => string;
    readonly formatAmount: (cents: string) => string;
  },
): readonly { readonly domain: 'cash' | 'stock'; readonly text: string }[] {
  if (!settlement)
    return [
      {
        domain: 'stock',
        text: 'Stock and cash effects for this kind of entry are not shown on this tablet.',
      },
    ];
  const lines: { domain: 'cash' | 'stock'; text: string }[] = [];
  const cash = settlement.cash;
  if (cash.effect === 'present') {
    const amount = cash.deltaCents.startsWith('-') ? cash.deltaCents.slice(1) : cash.deltaCents;
    lines.push({
      domain: 'cash',
      text:
        cash.state === 'settled_by_movement'
          ? "Cash: included in the shop's cash records."
          : cash.state === 'cleared_by_verified_resolution'
            ? 'Cash: accounted for in shop records after Owner review. This tablet no longer counts it.'
            : options.accepted
              ? 'Cash: recorded; this tablet will match the shop total after the next sync.'
              : `Cash: this tablet still counts ${options.formatAmount(amount)} in its till total, pending review.`,
    });
  }
  if (settlement.inventory.effect === 'present')
    for (const product of settlement.inventory.products) {
      const name = options.productName(product.productId);
      lines.push({
        domain: 'stock',
        text:
          product.state === 'settled_by_movement'
            ? `Stock for ${name}: included in the shop's stock records.`
            : product.state === 'cleared_by_verified_resolution'
              ? `Stock for ${name}: accounted for in shop records after Owner review. This tablet no longer counts it.`
              : product.state === 'reference_pending'
                ? `Stock for ${name}: waiting for product details.`
                : options.accepted
                  ? `Stock for ${name}: recorded; this tablet will match after the next sync.`
                  : `Stock for ${name}: this tablet still counts it, pending review.`,
      });
    }
  // `underivable` contributes no device inventory effect (design §8.3.1), so no stock line is shown.
  return lines;
}

/** design §8.4 LOCAL_RECOVERY reason lines from `lastTransportMessageCode`. */
export function localRecoveryReasonLine(code: string | null): string {
  switch (code) {
    case 'membership_provenance_unavailable':
    case 'legacy_membership_provenance_missing':
      return 'The account that saved this could not be confirmed.';
    case 'revoked_preservation_unavailable':
    case 'revoked_actor_unavailable_owner_verified':
      return 'The account that saved this no longer has access.';
    case 'local_sequence_conflict':
      return "This tablet's numbering did not match the server.";
    case 'operation_id_conflict':
      return 'A different entry already uses this number.';
    default:
      return 'AVYL kept this safely for review.';
  }
}

const TYPE_LABELS: Readonly<Record<string, string>> = {
  'sale.create': 'Sale',
  'expense.record': 'Expense',
  'credit.repayment.record': 'Credit repayment',
  'bank_deposit.record': 'Bank deposit',
  'purchase.receive': 'Stock delivery',
  'purchase.record_emergency': 'Emergency purchase',
  'inventory.stock_receive': 'Stock received',
  'inventory.cost_resolution': 'Stock cost resolved',
  'stock.count_submit': 'Stock count',
  'cash.count': 'Cash count',
  'inventory.write_off': 'Stock write-off',
  'inventory.convert': 'Stock conversion',
  'sale.correct': 'Sale correction',
};
/** design §8.9 generic operation-type labels. */
export function operationTypeLabel(operationType: string): string {
  return TYPE_LABELS[operationType] ?? 'Saved entry';
}
