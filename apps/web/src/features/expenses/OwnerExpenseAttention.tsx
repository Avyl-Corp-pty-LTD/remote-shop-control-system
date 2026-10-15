import { useCallback, useEffect, useRef, useState } from 'react';
import { formatCents } from '@avyl/domain';
import { getSupabaseClient } from '../../data/remote/client';
import {
  fetchOwnerExpenseAttentionPage,
  type OwnerExpenseAttentionCursor,
  type OwnerExpenseAttentionReason,
  type OwnerExpenseAttentionRow,
} from '../../data/remote/owner-expense-attention';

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

/**
 * Narrow read-only Owner list of expense attempts a Worker submitted that the
 * shop system did not record. It is not the cash ledger and never states that
 * cash left the till; it offers no approve, edit, resolve or reverse action.
 */
export function OwnerExpenseAttention({ shopId }: { readonly shopId: string }) {
  const [rows, setRows] = useState<readonly OwnerExpenseAttentionRow[]>([]);
  const [total, setTotal] = useState<string | null>(null);
  const [cursor, setCursor] = useState<OwnerExpenseAttentionCursor | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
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
      try {
        const page = await fetchOwnerExpenseAttentionPage(clientState.client, shopId, after);
        if (thisRequest !== request.current) return;
        setRows((current) => (after ? [...current, ...page.rows] : page.rows));
        setTotal(page.totalCount);
        setHasMore(page.hasMore);
        setCursor(page.nextCursor);
        setFailed(false);
      } catch {
        if (thisRequest === request.current) setFailed(true);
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

  return (
    <section aria-labelledby="owner-expense-attention-title" className="owner-expense-attention">
      <h2 id="owner-expense-attention-title">Submitted expenses not recorded</h2>
      <p>
        These expense attempts were sent from a Worker&apos;s tablet but were not recorded by the
        shop system. Nothing here has been added to the cash ledger. Ask the Worker whether any cash
        was taken.
      </p>
      {failed && (
        <p role="alert">
          Unrecorded expenses could not be loaded.{' '}
          <button className="quiet-button" onClick={() => void load(null)} type="button">
            Try again
          </button>
        </p>
      )}
      {!failed && loading && rows.length === 0 && <p role="status">Loading…</p>}
      {!failed && !loading && rows.length === 0 && (
        <p role="status">No unrecorded expense attempts.</p>
      )}
      {rows.length > 0 && (
        <>
          <p role="status">
            Showing {rows.length} of {total}
          </p>
          <ul className="owner-expense-attention-list">
            {rows.map((row) => (
              <li className="owner-expense-attention-row" key={row.operationId}>
                <span>
                  <strong>{formatCents(row.amountCents)}</strong> · {row.categoryLabel}
                </span>
                <span>Worker</span>
                <small>
                  Not recorded. {reasonCopy(row.resultCode)}
                  {row.businessDate ? ` Business day ${row.businessDate}.` : ''} Submitted{' '}
                  {when(row.clientCreatedAt)} · received {when(row.receivedAt)}.
                </small>
              </li>
            ))}
          </ul>
          {hasMore && (
            <button
              className="quiet-button"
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
