import type { ReactNode } from 'react';
import type { OwnerSaleDetailV2, OwnerSaleRefundPreviewV1 } from '@avyl/sync-contracts';
import { Link } from 'react-router-dom';
import { InfoRow } from './owner-workspace-ui';
import { formatOwnerTime } from './owner-formatters';
import {
  AUTHORIZATION_STATUS,
  REFUND_STAGES,
  RETURN_CONDITION_LABELS,
  SETTLEMENT_STATE_COPY,
  codeLabel,
  inventoryEffectLabel,
  isPastExpiry,
  money,
  type BadgeState,
  type RefundStageId,
} from './refund-presentation';

/*
 * Presentational pieces of the Owner Refunds workspace. They render what the refund readers
 * returned and hold no refund logic: no amount, eligibility or lifecycle state is derived here.
 */

export function RefundBadge({ state, children }: { state: BadgeState; children: ReactNode }) {
  return (
    <span className="luna-fp-badge luna-refunds-badge" data-state={state}>
      {children}
    </span>
  );
}

/**
 * The four refund stages with the last recorded one marked. Every stage says in words whether it
 * is recorded, so colour is never the only cue.
 */
export function StageTrack({ reached, label }: { reached: RefundStageId; label: string }) {
  const reachedIndex = REFUND_STAGES.findIndex((stage) => stage.id === reached);
  return (
    <ol className="luna-refunds-stages" aria-label={label}>
      {REFUND_STAGES.map((stage, index) => {
        const done = index <= reachedIndex;
        return (
          <li
            key={stage.id}
            data-done={done ? 'true' : undefined}
            aria-current={index === reachedIndex ? 'step' : undefined}
          >
            <span className="luna-refunds-stage-dot" aria-hidden="true" />
            <span className="luna-refunds-stage-label">{stage.label}</span>
            <span className="sr-only">{done ? ' — recorded' : ' — not yet recorded'}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** What each refund stage proves, behind a disclosure so the cards stay short. */
export function StageExplainer() {
  return (
    <details className="luna-refunds-about">
      <summary>What each refund stage means</summary>
      <ul>
        <li>
          <strong>Authorized</strong> — the refund is approved and reserved. No money has been paid.
        </li>
        <li>
          <strong>Payout started</strong> — a Worker began handing over till cash. Starting does not
          prove the customer was paid.
        </li>
        <li>
          <strong>Payout reported</strong> — the Worker reported what happened. LUNA records their
          statement; it does not independently verify the physical handover.
        </li>
        <li>
          <strong>Completed</strong> — the refund is finalized and its accounting records (refund,
          till outflow, any credit reduction) are created once.
        </li>
      </ul>
    </details>
  );
}

type AuthorizationSummary = OwnerSaleRefundPreviewV1['authorizationHistory'][number];

/**
 * Every authorization the sale preview returned (at most 100). Only the open authorization has
 * attempt and reserved-line detail in this reader; past ones show their summary only.
 */
export function AuthorizationHistory({
  history,
  openAuthorizationId,
}: {
  history: readonly AuthorizationSummary[];
  openAuthorizationId: string | null;
}) {
  if (history.length === 0)
    return (
      <p className="luna-fp-muted" role="status">
        No refund has been authorized for this sale.
      </p>
    );
  const ordered = [...history].sort(
    (a, b) => Date.parse(b.authorizedAt) - Date.parse(a.authorizedAt),
  );
  return (
    <details className="luna-refunds-disclosure" data-testid="authorization-history">
      <summary>
        Authorization history{' '}
        <span className="luna-fp-muted">
          ({history.length} {history.length === 1 ? 'authorization' : 'authorizations'})
        </span>
      </summary>
      <ol className="luna-refunds-history">
        {ordered.map((item) => {
          const status = AUTHORIZATION_STATUS[item.state];
          const open = item.authorizationId === openAuthorizationId;
          const expired =
            (item.state === 'authorized' || item.state === 'executing') &&
            isPastExpiry(item.expiresAt);
          return (
            <li key={item.authorizationId} className="luna-refunds-row">
              <div className="luna-refunds-row-head">
                <strong>{money(item.refundAmountCents)}</strong>
                <RefundBadge state={status.badge}>{status.text}</RefundBadge>
                {expired && <RefundBadge state="UNAVAILABLE">Expiry passed</RefundBadge>}
                {open && <span className="luna-fp-muted">Open authorization, shown above</span>}
              </div>
              <dl className="luna-fp-list luna-refunds-compact-rows">
                <InfoRow label="Authorized">{formatOwnerTime(item.authorizedAt)}</InfoRow>
                <InfoRow label="Authorization expiry">{formatOwnerTime(item.expiresAt)}</InfoRow>
              </dl>
            </li>
          );
        })}
      </ol>
      <p className="luna-fp-definition">
        {history.length >= 100
          ? 'Showing the 100 authorizations this reader returns. Older ones for this sale may exist and are not shown.'
          : 'This reader returns up to 100 authorizations per sale.'}{' '}
        Payout attempts and reserved items are shown only for the open authorization. Completed
        refunds’ amounts are under “Completed refund settlement”.
      </p>
    </details>
  );
}

export type SettlementRead =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; detail: OwnerSaleDetailV2 };

/**
 * Completed refund settlement from the Owner sale detail reader. It shows the reader's own
 * principal, payout and credit-reduction figures; nothing is recalculated here.
 */
export function SettlementDetail({ read, onRetry }: { read: SettlementRead; onRetry: () => void }) {
  if (read.status === 'idle') return null;
  if (read.status === 'loading')
    return (
      <p className="luna-fp-inline-status" role="status">
        Checking completed refunds for this sale…
      </p>
    );
  if (read.status === 'error')
    return (
      <div className="luna-refunds-inline-alert" role="alert">
        <p>Completed refund settlement couldn’t be loaded. This is not the same as no refunds.</p>
        <button type="button" className="luna-fp-link-button" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  const refunds = read.detail.amendments.filter((amendment) => amendment.kind === 'refund');
  const productNames = new Map(read.detail.lines.map((line) => [line.productId, line.productName]));
  if (refunds.length === 0)
    return (
      <p className="luna-fp-muted" role="status">
        No refund has been recorded against this sale yet.
      </p>
    );
  return (
    <>
      <ol className="luna-refunds-history" aria-label="Recorded refunds for this sale">
        {refunds.map((refund) => {
          const settlement = refund.refundSettlement;
          const state = settlement ? SETTLEMENT_STATE_COPY[settlement.settlementState] : null;
          const complete =
            settlement &&
            (settlement.settlementState === 'RECONCILED' ||
              settlement.settlementState === 'MISMATCH');
          return (
            <li key={refund.amendmentId} className="luna-refunds-row">
              <div className="luna-refunds-row-head">
                <strong>Refund recorded {formatOwnerTime(refund.recordedAt)}</strong>
                {state ? (
                  <RefundBadge state={state.badge}>{state.text}</RefundBadge>
                ) : (
                  <RefundBadge state="UNAVAILABLE">Settlement unavailable</RefundBadge>
                )}
                <span className="luna-fp-muted">
                  by {refund.actorRole === 'owner' ? 'the Owner' : 'a Worker'}
                </span>
              </div>
              {settlement?.settlementState === 'MISMATCH' && (
                <p className="luna-refunds-inline-alert" role="alert">
                  The recorded payout and credit amounts don’t add up to the refund principal.
                  Review the full sale record.
                </p>
              )}
              {complete && settlement ? (
                <dl className="luna-fp-list luna-refunds-compact-rows">
                  <InfoRow
                    label="Refund principal"
                    note="The value of the goods or service refunded."
                  >
                    {money(settlement.principalCents!)}
                  </InfoRow>
                  <InfoRow label="Cash paid out from the till">
                    {money(settlement.cashPayoutCents!)}
                  </InfoRow>
                  {settlement.cardPayoutCents !== '0' && (
                    <InfoRow
                      label="Card payout (historical record)"
                      note="Recorded by LUNA; not confirmed by a card processor."
                    >
                      {money(settlement.cardPayoutCents!)}
                    </InfoRow>
                  )}
                  <InfoRow
                    label="Customer credit balance reduced"
                    note="Reduces what the customer owes. No cash moves for this part."
                  >
                    {money(settlement.creditReductionCents!)}
                  </InfoRow>
                  <InfoRow label="Settled in total" emphasis>
                    {money(settlement.totalSettlementEvidenceCents!)}
                  </InfoRow>
                  <InfoRow label="Completed">{formatOwnerTime(settlement.completedAt)}</InfoRow>
                </dl>
              ) : settlement?.settlementState === 'NOT_COMPLETED' ? (
                <p className="luna-fp-muted">This refund is not completed; no amounts are final.</p>
              ) : (
                <p className="luna-fp-muted">
                  Settlement amounts are unavailable from the refund records.
                </p>
              )}
              {refund.lines.length > 0 && (
                <ul className="luna-refunds-lines" aria-label="Refunded items and stock effect">
                  {refund.lines.map((line) => (
                    <li key={line.lineId}>
                      <span>
                        {productNames.get(line.productId) ?? 'Item'} · {line.quantity}{' '}
                        {line.unitCode} · {money(line.lineTotalCents)}
                      </span>
                      <span className="luna-fp-muted">
                        {line.returnDisposition
                          ? codeLabel(line.returnDisposition, RETURN_CONDITION_LABELS)
                          : 'Condition not recorded'}{' '}
                        · {inventoryEffectLabel(line.inventoryEffectState)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
      <p className="luna-refunds-more">
        <Link to={`/owner/reports/sale/${read.detail.saleId}`}>
          Open the full sale record and payout sources
        </Link>
      </p>
    </>
  );
}
