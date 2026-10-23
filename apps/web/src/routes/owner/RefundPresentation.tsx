import { refundAttentionSchema } from '@avyl/sync-contracts/owner-refund-compat';
import { Link } from 'react-router-dom';
import {
  formatRefundActivity,
  formatRefundAmount,
  parseActivityFallbackMetadata,
  parseAttentionPage,
  parseAttentionRecord,
  parseRefundActivity,
  parseRefundLifecycle,
  refundReasonDetailCopy,
  refundReasonRowCopy,
  severityClass,
  type ParsedAttention,
} from './RefundPresentation.helpers.ts';

export function RefundDetailPanel({ value }: { value: unknown }) {
  const parsed = refundAttentionSchema.safeParse(value);
  if (!parsed.success) {
    return (
      <p role="status" className="owner-expense-attention">
        Refund details could not be shown.
      </p>
    );
  }
  const item = parsed.data;
  const reasonCode = item.params.reasonCode;
  const attemptLabels = item.childReasons.map((child) => {
    if (child.reasonCode === 'refund_attempt_unresolved') return 'Attempt outcome not reported';
    return 'Attempt reported done; payout not confirmed';
  });

  return (
    <section className="owner-attention" aria-label="Refund detail">
      <h3>Refund detail</h3>
      <dl>
        <dt>Sale reference</dt>
        <dd>{item.canonicalRef.saleId}</dd>
        <dt>Refund authorisation</dt>
        <dd>Authorised</dd>
        <dt>Authorised amount</dt>
        <dd>{formatRefundAmount(item.params.amountCents)}</dd>
        <dt>Current status</dt>
        <dd>{refundReasonRowCopy[reasonCode]}</dd>
        {attemptLabels.length > 0 && (
          <>
            <dt>Reported attempts</dt>
            <dd>{attemptLabels.join('; ')}</dd>
          </>
        )}
        {reasonCode === 'refund_financial_finalization_pending' && (
          <>
            <dt>Financial finalisation</dt>
            <dd>Pending</dd>
          </>
        )}
        {reasonCode === 'refund_attempt_unresolved' && (
          <>
            <dt>Execution outcome</dt>
            <dd>Uncertain; outcome not reported</dd>
          </>
        )}
        {reasonCode === 'refund_authorizer_revoked' && (
          <>
            <dt>Execution</dt>
            <dd>No attempt has started</dd>
          </>
        )}
      </dl>
      <p>{refundReasonDetailCopy[reasonCode]}</p>
      <p>
        Approval is not proof that a refund happened. Only a reported and finalised refund changes
        cash, card or credit records.
      </p>
    </section>
  );
}

function AttentionRecord({
  item,
  pageMetadataAvailable,
}: {
  item: ParsedAttention;
  pageMetadataAvailable: boolean;
}) {
  return (
    <li>
      {item.kind === 'unsupported' && !pageMetadataAvailable && (
        <p role="status">Attention status unavailable</p>
      )}
      <strong>
        {item.kind === 'refund'
          ? 'Refund needs attention'
          : item.kind === 'known'
            ? item.title
            : item.title}
      </strong>
      {item.kind === 'unsupported' ? (
        <>
          <span className={severityClass(item.severity)}>{item.severity}</span>
          <p role="status">{item.message}</p>
          {item.openedAt && <time dateTime={item.openedAt}>{item.openedAt}</time>}
        </>
      ) : item.kind === 'refund' ? (
        <RefundDetailPanel value={item.item} />
      ) : (
        <span className={severityClass(item.severity)}>{item.severity} · still open</span>
      )}
    </li>
  );
}

/** Read-only detail/fallback surface for a single possibly unrecognised Attention record. */
export function AttentionDetailFallback({ value }: { value: unknown }) {
  return (
    <ul className="owner-attention-list">
      <AttentionRecord item={parseAttentionRecord(value)} pageMetadataAvailable={false} />
    </ul>
  );
}

export function AttentionPagePresentation({ value }: { value: unknown }) {
  const page = parseAttentionPage(value);
  return (
    <section className="owner-attention" aria-label="Attention items">
      {page.kind === 'unavailable' ? (
        <p role="status" className="owner-attention-headline">
          Attention status unavailable
        </p>
      ) : (
        <p className="owner-attention-headline">{page.totals.openParents} open Attention items</p>
      )}
      {page.items.length > 0 ? (
        <ul className="owner-attention-list">
          {page.items.map((item, index) => (
            <AttentionRecord
              key={item.attentionId ?? `attention-row:${index}`}
              item={item}
              pageMetadataAvailable={page.kind === 'available'}
            />
          ))}
        </ul>
      ) : page.kind === 'unavailable' ? (
        <p role="status">Attention items could not be loaded. Their status is not known.</p>
      ) : page.totals.openParents === 0 ? (
        <AttentionEmptyState />
      ) : (
        <p role="status">Attention items have not loaded yet.</p>
      )}
    </section>
  );
}

export function RefundActivityLabel({ value }: { value: unknown }) {
  const parsed = parseRefundActivity(value);
  return (
    <span className="owner-severity-label">
      {parsed.success ? formatRefundActivity(parsed.data) : 'Shop activity recorded'}
    </span>
  );
}

export function RefundActivityFeed({ value }: { value: unknown }) {
  if (!Array.isArray(value)) return <p role="status">Activity is unavailable.</p>;
  return (
    <ul className="owner-activity-list">
      {value.map((record, index) => {
        const parsed = parseRefundActivity(record);
        const fallbackMetadata = parsed.success ? null : parseActivityFallbackMetadata(record);
        return (
          <li key={`refund-activity:${index}`}>
            {parsed.success ? (
              <>
                <RefundActivityLabel value={parsed.data} />
                <span>{parsed.data.actorRole}</span>
                <time dateTime={parsed.data.serverTime}>{parsed.data.serverTime}</time>
              </>
            ) : (
              <>
                <RefundActivityLabel value={record} />
                {fallbackMetadata?.success && (
                  <>
                    <span>{fallbackMetadata.data.actorRole}</span>
                    <time dateTime={fallbackMetadata.data.serverTime}>
                      {fallbackMetadata.data.serverTime}
                    </time>
                  </>
                )}
              </>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function RefundLifecycleTile({ value }: { value: unknown }) {
  const result = parseRefundLifecycle(value);
  if (!result.success) {
    return (
      <section className="owner-attention" aria-label="Refund status unavailable">
        Refund status unavailable.
      </section>
    );
  }

  const lifecycle = result.data;
  const entries = [
    [lifecycle.unresolvedAttempts, 'unresolved attempt', 'unresolved attempts'],
    [
      lifecycle.executedNotCompleted,
      'refund step reported done; finalisation pending',
      'refund steps reported done; finalisation pending',
    ],
    [
      lifecycle.revokedAuthorizerUntouched,
      'approval with an Owner who no longer has access',
      'approvals with an Owner who no longer has access',
    ],
    [lifecycle.nearExpiry, 'approval nearing expiry', 'approvals nearing expiry'],
  ] as const;
  const active = entries.filter(([count]) => count > 0);
  return (
    <section className="owner-attention" aria-label="Refunds needing action">
      <h2>Refunds needing action</h2>
      {active.length === 0 ? (
        <p>No refunds need action.</p>
      ) : (
        <>
          <ul>
            {active.map(([count, singular, plural]) => (
              <li key={singular}>
                {count} {count === 1 ? singular : plural}
              </li>
            ))}
          </ul>
          <Link to="/owner/attention">Open Attention</Link>
        </>
      )}
    </section>
  );
}

export function AttentionEmptyState() {
  return <p className="owner-attention-empty">No open attention items.</p>;
}
