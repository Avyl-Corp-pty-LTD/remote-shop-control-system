import { useEffect, useState } from 'react';
import { formatCents } from '@avyl/domain';
import { useShopSession } from '../../features/sessions/useShopSession';
import { CatalogueWorkspace } from '../../features/catalogue/CatalogueWorkspace';
import { OwnerExpenseAttention } from '../../features/expenses/OwnerExpenseAttention';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';

type ClosePrerequisites = {
  state: string;
  closingAttemptSeq?: number;
  missingItems: string[];
  cashStatus?: string;
  stockStatus?: string;
};

/** Exact integer cents only; a malformed or out-of-range value is shown as unavailable, never rounded. */
function closeMoney(value: unknown): string {
  try {
    return formatCents(String(value));
  } catch {
    return 'Not available';
  }
}

export default function OwnerHomePage() {
  const session = useShopSession({ includeClosed: true });
  const { account } = useAccess();
  const [prerequisiteRead, setPrerequisiteRead] = useState<{
    readonly shopId: string;
    readonly sessionId: string;
    readonly value: ClosePrerequisites;
  } | null>(null);
  const prerequisites =
    prerequisiteRead &&
    session.session &&
    prerequisiteRead.shopId === account?.shopId &&
    prerequisiteRead.sessionId === session.session.id &&
    session.session.state === 'closing'
      ? prerequisiteRead.value
      : null;
  const [reason, setReason] = useState('worker_unavailable');
  const [note, setNote] = useState('');
  const [acknowledgedMissingSet, setAcknowledgedMissingSet] = useState<string | null>(null);
  const currentMissingSet = prerequisites?.missingItems.join('|') ?? '';
  const acknowledgedCurrentMissingSet =
    currentMissingSet.length > 0 && acknowledgedMissingSet === currentMissingSet;
  const [closeMessage, setCloseMessage] = useState<string | null>(null);
  const [closeResult, setCloseResult] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const currentSession = session.session;
    if (
      account?.role !== 'owner' ||
      !account.shopId ||
      !currentSession?.id ||
      currentSession.state !== 'closing' ||
      !session.isOnline
    ) {
      return;
    }
    const supabase = getSupabaseClient();
    if (supabase.kind !== 'ready') return;
    let live = true;
    void supabase.client
      .rpc('get_session_close_prerequisites', {
        p_shop_id: account.shopId,
        p_session_id: currentSession.id,
      })
      .then(({ data, error }) => {
        if (!live) return;
        if (error || !data || typeof data !== 'object') return;
        setPrerequisiteRead({
          shopId: account.shopId,
          sessionId: currentSession.id,
          value: data as ClosePrerequisites,
        });
      });
    return () => {
      live = false;
    };
  }, [account, session.session, session.isOnline]);

  async function resume() {
    if (
      !window.confirm(
        'Resume shop trading? This cancels the current closing attempt. The Worker must repeat the stock count and cash count before closing again.',
      )
    )
      return;
    session.run('resume');
  }

  async function exceptionClose() {
    if (
      !account?.shopId ||
      !session.session?.id ||
      !prerequisites?.closingAttemptSeq ||
      prerequisites.missingItems.length === 0 ||
      !acknowledgedCurrentMissingSet
    )
      return;
    const supabase = getSupabaseClient();
    if (supabase.kind !== 'ready') return;
    setBusy(true);
    setCloseMessage(null);
    try {
      const closeId = crypto.randomUUID();
      const { error } = await supabase.client.rpc('close_shop_session_with_exception', {
        p_session_id: session.session.id,
        p_closing_attempt_seq: prerequisites.closingAttemptSeq,
        p_close_id: closeId,
        p_reason_code: reason,
        p_note: note.trim(),
        p_acknowledged_items: prerequisites.missingItems,
      });
      const result = await supabase.client.rpc('get_session_close_result', {
        p_shop_id: account.shopId,
        p_session_id: session.session.id,
      });
      if (result.error) throw error ?? result.error;
      if (!result.data || typeof result.data !== 'object' || !('closeId' in result.data))
        throw error ?? new Error('Canonical close result is not available yet.');
      const canonical = result.data as Record<string, unknown>;
      setCloseResult(canonical);
      // Only the canonical result says who closed the session and how; never claim this request did.
      setCloseMessage(
        canonical.closeId === closeId && canonical.mode === 'exception'
          ? 'The session closed with the missing evidence recorded.'
          : 'This session was already closed by another action, so this request did not close it. The saved close result is shown.',
      );
      window.dispatchEvent(new Event('avyl:projection-changed'));
    } catch {
      setCloseMessage(
        'The exception close was not confirmed. Refresh the missing prerequisites and try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function loadCloseResult() {
    if (!account?.shopId || !session.session?.id) return;
    const supabase = getSupabaseClient();
    if (supabase.kind !== 'ready') return;
    const result = await supabase.client.rpc('get_session_close_result', {
      p_shop_id: account.shopId,
      p_session_id: session.session.id,
    });
    if (!result.error && result.data && typeof result.data === 'object' && 'closeId' in result.data)
      setCloseResult(result.data as Record<string, unknown>);
  }
  return (
    <section className="placeholder">
      <p>OWNER SURFACE</p>
      <h1>Owner home</h1>
      <h2>Current shop session</h2>
      {!session.isOnline && (
        <p role="status">Offline. Showing last known session state; reconnect to verify.</p>
      )}
      {session.session ? (
        <>
          <p>
            State: <strong>{session.session.state}</strong>
          </p>
          <p>Business date: {session.session.businessDate}</p>
        </>
      ) : (
        <p>{session.loading ? 'Loading session…' : 'No open session.'}</p>
      )}
      <h2>Session history</h2>
      <ol>
        {session.history.map((row) => (
          <li key={row.id}>
            {row.from_state ?? 'New'} → {row.to_state} · {new Date(row.changed_at).toLocaleString()}
          </li>
        ))}
      </ol>
      {session.session?.state === 'closing' && account?.role === 'owner' && (
        <section aria-labelledby="owner-close-tools">
          <h2 id="owner-close-tools">Closing support</h2>
          <p>
            Resuming cancels this closing attempt. The Worker must repeat both counts for the next
            attempt.
          </p>
          <button
            disabled={!session.isOnline || session.busy}
            onClick={() => void resume()}
            type="button"
          >
            Resume shop trading
          </button>
          <h3>Close with missing evidence</h3>
          <p>
            Any missing count will remain missing. AVYL will not invent a cash count, stock count,
            Expected amount, or difference.
          </p>
          {prerequisites ? (
            <>
              <p>
                Missing:{' '}
                {prerequisites.missingItems.length
                  ? prerequisites.missingItems
                      .map((item) => (item === 'cash_count_missing' ? 'cash count' : 'stock count'))
                      .join(', ')
                  : 'nothing'}
              </p>
              <label htmlFor="exception-reason">Reason</label>
              <select
                id="exception-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              >
                <option value="worker_unavailable">Worker unavailable</option>
                <option value="physical_count_unavailable">Physical count unavailable</option>
                <option value="device_or_system_failure">Device or system failure</option>
                <option value="unresolved_operation_recovery">Unresolved operation recovery</option>
                <option value="operational_emergency">Operational emergency</option>
              </select>
              <label htmlFor="exception-note">Note (optional)</label>
              <textarea
                id="exception-note"
                maxLength={200}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
              {prerequisites.missingItems.length > 0 && (
                <label>
                  <input
                    type="checkbox"
                    checked={acknowledgedCurrentMissingSet}
                    onChange={(event) =>
                      setAcknowledgedMissingSet(event.target.checked ? currentMissingSet : null)
                    }
                  />
                  I understand these exact items will stay missing.
                </label>
              )}
              <button
                disabled={
                  !session.isOnline ||
                  busy ||
                  prerequisites.missingItems.length === 0 ||
                  !acknowledgedCurrentMissingSet
                }
                onClick={() => void exceptionClose()}
                type="button"
              >
                Close with missing evidence
              </button>
            </>
          ) : (
            <p role="status">Connect and refresh to check the exact missing counts.</p>
          )}
          {closeMessage && <p role="status">{closeMessage}</p>}
        </section>
      )}
      {session.session?.state === 'closed' && account?.role === 'owner' && (
        <section aria-labelledby="owner-close-result">
          <h2 id="owner-close-result">Close result</h2>
          <button disabled={!session.isOnline} onClick={() => void loadCloseResult()} type="button">
            Load close details
          </button>
          {closeResult && (
            <dl>
              <dt>Close type</dt>
              <dd>{String(closeResult.mode ?? 'unknown')}</dd>
              <dt>Cash counted</dt>
              <dd>
                {closeResult.countedCents == null
                  ? 'Not counted'
                  : closeMoney(closeResult.countedCents)}
              </dd>
              <dt>Expected cash</dt>
              <dd>
                {closeResult.expectedCents == null
                  ? 'Not available'
                  : closeMoney(closeResult.expectedCents)}
              </dd>
              <dt>Difference</dt>
              <dd>
                {closeResult.varianceCents == null
                  ? 'Not available'
                  : closeMoney(closeResult.varianceCents)}
              </dd>
              <dt>Exception</dt>
              <dd>{closeResult.exception ? 'Yes' : 'No'}</dd>
              <dt>Closed at</dt>
              <dd>{String(closeResult.closedAt ?? 'Not available')}</dd>
            </dl>
          )}
        </section>
      )}
      {account?.role === 'owner' && <OwnerExpenseAttention shopId={account.shopId} />}
      <CatalogueWorkspace owner />
    </section>
  );
}
