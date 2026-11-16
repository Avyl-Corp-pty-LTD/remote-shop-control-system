import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CircleAlert, ReceiptText } from 'lucide-react';
import { getSupabaseClient } from '../../data/remote/client';
import {
  fetchOwnerExpenseAttentionPage,
  type OwnerExpenseAttentionCursor,
  type OwnerExpenseAttentionReason,
  type OwnerExpenseAttentionRow,
} from '../../data/remote/owner-expense-attention';
import { formatOwnerMoney } from '../../routes/owner/owner-formatters';
import { formatBusinessDate } from '../../routes/owner/report-period';

function reasonCopy(reason: OwnerExpenseAttentionReason): string {
  switch (reason) {
    case 'session_not_active':
      return 'The shop day was no longer open when it arrived.';
    case 'session_unresolved':
      return 'The shop day could not be found.';
    case 'actor_membership_revoked':
      return "The Worker's shop access changed before it arrived.";
    case 'not_authorized':
      return 'This kind of expense could not be recorded from that account.';
    case 'amount_out_of_range':
      return 'The amount could not be recorded.';
  }
}

const dateTime = new Intl.DateTimeFormat('en-ZA', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Africa/Johannesburg',
});
function when(value: string): string {
  const time = Date.parse(value);
  return Number.isFinite(time) ? dateTime.format(new Date(time)) : 'Unknown time';
}

export interface OwnerExpenseAttentionSummary {
  readonly status: 'loading' | 'ready' | 'failed';
  /** The reader's exact total, as text; null until a page has loaded. */
  readonly total: string | null;
}

function ExpenseAttemptRow({
  row,
  onReviewOperation,
}: {
  row: OwnerExpenseAttentionRow;
  onReviewOperation?: ((attentionId: string) => void) | undefined;
}) {
  const titleId = useId();
  // The issue list carries the same operation as `operation:<id>` while it is open; an attempt
  // whose shop day could not be found has no session row and never appears there.
  const reviewable = row.resultCode !== 'session_unresolved';
  const attentionId = `operation:${row.operationId}`;
  return (
    <li className="luna-attn-expense" aria-labelledby={titleId}>
      <span className="luna-attn-row-icon" aria-hidden="true">
        <ReceiptText />
      </span>
      <div className="luna-attn-expense-main">
        <p className="luna-attn-expense-title" id={titleId}>
          <strong className="luna-fp-value">
            {formatOwnerMoney(row.amountCents) ?? 'Amount unavailable'}
          </strong>
          <span>{row.categoryLabel}</span>
          <span className="luna-ws-status" data-tone="bad">
            Rejected — not recorded
          </span>
        </p>
        <p className="luna-attn-meta">{reasonCopy(row.resultCode)}</p>
        <dl className="luna-fp-list luna-attn-facts">
          <div className="luna-fp-row">
            <dt>Business day</dt>
            <dd>{row.businessDate ? formatBusinessDate(row.businessDate) : 'Not recorded'}</dd>
          </div>
          <div className="luna-fp-row">
            <dt>Submitted on the tablet</dt>
            <dd>
              <time dateTime={row.clientCreatedAt}>{when(row.clientCreatedAt)}</time>
            </dd>
            <dd className="luna-fp-row-note">
              The tablet&apos;s own clock. It can differ if the tablet&apos;s time is wrong.
            </dd>
          </div>
          <div className="luna-fp-row">
            <dt>Received by LUNA</dt>
            <dd>
              <time dateTime={row.receivedAt}>{when(row.receivedAt)}</time>
            </dd>
            <dd className="luna-fp-row-note">When LUNA&apos;s server received the attempt.</dd>
          </div>
          <div className="luna-fp-row">
            <dt>Submitted from</dt>
            <dd>Worker expense screen</dd>
          </div>
          <div className="luna-fp-row">
            <dt>Reference</dt>
            <dd>
              Operation {row.operationId.slice(-8)} · Session {row.sessionId.slice(-8)}
            </dd>
          </div>
        </dl>
        {reviewable && onReviewOperation && (
          <Link
            className="luna-attn-link"
            to={{ search: `?item=${attentionId}` }}
            onClick={(event) => {
              event.preventDefault();
              onReviewOperation(attentionId);
            }}
          >
            Find in the issue list
          </Link>
        )}
      </div>
    </li>
  );
}

/**
 * Read-only Owner list of till-cash expense attempts that a Worker submitted and the shop system
 * refused to record (list_owner_expense_attention). It is not the cash ledger and never states that
 * cash left the till; it offers no approve, edit, resolve or reverse action.
 */
export function OwnerExpenseAttention({
  shopId,
  onSummary,
  onReviewOperation,
}: {
  readonly shopId: string;
  readonly onSummary?: ((summary: OwnerExpenseAttentionSummary) => void) | undefined;
  readonly onReviewOperation?: ((attentionId: string) => void) | undefined;
}) {
  const [rows, setRows] = useState<readonly OwnerExpenseAttentionRow[]>([]);
  const [total, setTotal] = useState<string | null>(null);
  const [cursor, setCursor] = useState<OwnerExpenseAttentionCursor | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);
  const request = useRef(0);

  const load = useCallback(
    async (after: OwnerExpenseAttentionCursor | null) => {
      const clientState = getSupabaseClient();
      if (clientState.kind !== 'ready') {
        setFailed(true);
        setLoading(false);
        return;
      }
      const thisRequest = ++request.current;
      setLoading(true);
      if (after) setMoreFailed(false);
      else setFailed(false);
      try {
        const page = await fetchOwnerExpenseAttentionPage(clientState.client, shopId, after);
        if (thisRequest !== request.current) return;
        setRows((current) => {
          if (!after) return page.rows;
          const seen = new Set(current.map((row) => row.operationId));
          return [...current, ...page.rows.filter((row) => !seen.has(row.operationId))];
        });
        setTotal(page.totalCount);
        setHasMore(page.hasMore);
        setCursor(page.nextCursor);
        setFailed(false);
      } catch {
        if (thisRequest !== request.current) return;
        // A failed "Show more" keeps the rows already shown; a failed first read shows none.
        if (after) setMoreFailed(true);
        else {
          setRows([]);
          setTotal(null);
          setFailed(true);
        }
      } finally {
        if (thisRequest === request.current) setLoading(false);
      }
    },
    [shopId],
  );

  useEffect(() => {
    const initial = window.setTimeout(() => void load(null), 0);
    return () => {
      window.clearTimeout(initial);
      request.current += 1;
    };
  }, [load]);

  const firstRead = rows.length === 0 && total === null;
  const status: OwnerExpenseAttentionSummary['status'] = failed
    ? 'failed'
    : loading && firstRead
      ? 'loading'
      : 'ready';
  useEffect(() => {
    onSummary?.({ status, total: status === 'ready' ? total : null });
  }, [onSummary, status, total]);

  return (
    <section
      id="attention-expenses"
      aria-labelledby="owner-expense-attention-title"
      className="owner-card luna-panel luna-fp-panel luna-attn-expenses"
      tabIndex={-1}
    >
      <div className="luna-ws-panel-head">
        <h2 id="owner-expense-attention-title">Rejected Worker Expense Attempts</h2>
        {status === 'ready' && total !== null && (
          <span className="luna-fp-chip">{total} in total</span>
        )}
      </div>
      <p className="luna-fp-panel-description">
        Review Worker expense attempts that were rejected before being recorded in the shop&apos;s
        financial ledger.
      </p>
      <div className="luna-attn-ledger-note" role="note">
        <p>
          <strong>Not an expense.</strong> Nothing here has been added to the cash ledger, expected
          cash or any report. A rejected attempt does not show that money was removed from the till.
          Check with the Worker whether any cash was physically taken.
        </p>
        <p>
          If a real expense was paid from the till, record it yourself in{' '}
          <Link to="/owner/cash/movements">Cash movements</Link>. This list keeps every rejected
          attempt, including ones already reviewed in the issue list.
        </p>
      </div>
      {failed && (
        <div className="luna-attn-inline-state" data-kind="failure" role="alert">
          <p>
            <CircleAlert aria-hidden="true" />
            Rejected expense attempts could not be loaded. This does not mean there are none.
          </p>
          <button className="luna-ws-button" onClick={() => void load(null)} type="button">
            Try again
          </button>
        </div>
      )}
      {status === 'loading' && (
        <div className="luna-attn-loading" aria-busy="true">
          <p className="luna-fp-inline-status" role="status">
            Loading rejected expense attempts…
          </p>
          <span className="luna-fp-skeleton-line" aria-hidden="true" />
          <span className="luna-fp-skeleton-line luna-fp-skeleton-short" aria-hidden="true" />
        </div>
      )}
      {status === 'ready' && rows.length === 0 && (
        <p className="luna-attn-inline-state" data-kind="empty" role="status">
          No rejected Worker expense attempts.
        </p>
      )}
      {rows.length > 0 && (
        <>
          <p className="luna-fp-muted" role="status">
            Showing {rows.length} of {total}
          </p>
          <ul className="luna-attn-expense-list">
            {rows.map((row) => (
              <ExpenseAttemptRow
                key={row.operationId}
                row={row}
                onReviewOperation={onReviewOperation}
              />
            ))}
          </ul>
          {moreFailed && (
            <p className="luna-fp-inline-status" role="alert">
              More attempts could not be loaded.{' '}
              <button
                className="luna-fp-link-button"
                onClick={() => void load(cursor)}
                type="button"
              >
                Try again
              </button>
            </p>
          )}
          {hasMore && !moreFailed && (
            <button
              className="luna-ws-button luna-attn-more"
              disabled={loading}
              onClick={() => void load(cursor)}
              type="button"
            >
              {loading ? 'Loading…' : 'Show more'}
            </button>
          )}
        </>
      )}
    </section>
  );
}
