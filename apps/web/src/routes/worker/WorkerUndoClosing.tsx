import { useCallback, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Undo2 } from 'lucide-react';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import { getSupabaseClient } from '../../data/remote/client';
import {
  closingUndoRefusalText,
  hasUnconfirmedLocalCount,
  readClosingStatus,
  undoClosing,
  type ClosingStatus,
} from '../../features/sessions/closing-undo';
import { useShopSession } from '../../features/sessions/useShopSession';

type Phase =
  | { readonly kind: 'idle' }
  | { readonly kind: 'checking' }
  | { readonly kind: 'ready'; readonly status: ClosingStatus }
  | { readonly kind: 'refused'; readonly text: string }
  | { readonly kind: 'working' }
  | { readonly kind: 'uncertain' }
  | { readonly kind: 'done'; readonly replayed: boolean };

/**
 * "Undo closing" for a Worker who started closing by mistake. It never changes the session itself: it asks the
 * server, which re-checks everything under lock, and it reports only what the server confirmed. Trading is shown
 * as resumed only after the server answered; the session state the rest of the app reads still comes from the
 * server. Offline or uncertain, nothing is re-enabled.
 */
export function WorkerUndoClosing() {
  const { account, startupState } = useAccess();
  const session = useShopSession({ includeClosed: true });
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const inFlight = useRef(false);
  const opener = useRef<HTMLButtonElement>(null);
  const online = startupState === 'ONLINE_READY' && !session.stale;
  const sessionId = session.session?.id ?? null;
  const closing = session.session?.state === 'closing';

  const refresh = useCallback(async () => {
    if (!account || !sessionId) return;
    const supabase = getSupabaseClient();
    if (supabase.kind !== 'ready') {
      setPhase({ kind: 'refused', text: 'Reconnect before undoing closing.' });
      return;
    }
    setPhase({ kind: 'checking' });
    try {
      let unconfirmed: boolean;
      try {
        unconfirmed = await hasUnconfirmedLocalCount(
          localDatabase,
          account.shopId,
          account.userId,
          sessionId,
        );
      } catch {
        // Fail closed: if this tablet cannot say whether a count is saved, the server cannot either.
        setPhase({
          kind: 'refused',
          text: 'Saved counts on this tablet could not be checked. Try again, or ask the Owner.',
        });
        return;
      }
      if (unconfirmed) {
        setPhase({ kind: 'refused', text: closingUndoRefusalText('local_unsent_count') });
        return;
      }
      const status = await readClosingStatus(supabase.client, sessionId);
      if (status.state === 'active') {
        // The server itself reports trading: a lost reply, or an Owner who resumed first.
        setPhase({ kind: 'done', replayed: true });
        setOpen(false);
        window.dispatchEvent(new Event('avyl:projection-changed'));
      } else if (!status.canUndo)
        setPhase({ kind: 'refused', text: closingUndoRefusalText(status.refusalCode) });
      else setPhase({ kind: 'ready', status });
    } catch {
      setPhase({
        kind: 'refused',
        text: 'The closing status could not be checked. Check the connection and try again.',
      });
    }
  }, [account, sessionId]);

  async function confirm() {
    if (inFlight.current || phase.kind !== 'ready' || !sessionId) return;
    const supabase = getSupabaseClient();
    if (supabase.kind !== 'ready') return;
    const attempt = phase.status.closingAttemptSeq;
    if (attempt === null) return;
    inFlight.current = true;
    setPhase({ kind: 'working' });
    try {
      const outcome = await undoClosing(supabase.client, sessionId, attempt);
      if (outcome.kind === 'undone') {
        setPhase({ kind: 'done', replayed: outcome.replayed });
        setOpen(false);
        window.dispatchEvent(new Event('avyl:projection-changed'));
      } else if (outcome.kind === 'refused') {
        setPhase({ kind: 'refused', text: closingUndoRefusalText(outcome.code) });
      } else {
        setPhase({ kind: 'uncertain' });
      }
    } finally {
      inFlight.current = false;
    }
  }

  function close() {
    if (phase.kind === 'working') return;
    setOpen(false);
    opener.current?.focus();
  }

  if (phase.kind === 'done' && !open) {
    return (
      <p className="worker-luna-notice worker-count-undo-done" role="status">
        Closing undone. The shop is trading again. <Link to="/worker/new-sale">Start selling</Link>
      </p>
    );
  }
  if (!closing) return null;

  const busy = phase.kind === 'checking' || phase.kind === 'working';
  return (
    <div className="worker-count-undo">
      <button
        className="worker-count-link"
        disabled={!online}
        onClick={() => {
          setOpen(true);
          void refresh();
        }}
        ref={opener}
        type="button"
      >
        <Undo2 aria-hidden="true" size={16} /> Undo closing
      </button>
      {!online && (
        <span className="worker-count-undo-note">
          {startupState === 'ONLINE_READY'
            ? 'Refresh to undo closing.'
            : 'Connect to the internet to undo closing.'}
        </span>
      )}
      {open && (
        <div className="worker-dialog-backdrop">
          <section
            aria-labelledby="undo-closing-title"
            aria-modal="true"
            className="worker-dialog"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                close();
              }
            }}
            role="dialog"
          >
            <p className="worker-eyebrow">CLOSING MODE</p>
            <h2 id="undo-closing-title">Undo closing?</h2>
            {phase.kind === 'checking' && (
              <p role="status">Checking whether closing can be undone…</p>
            )}
            {phase.kind === 'ready' && (
              <p>
                The shop will return to trading and sales will be allowed again. You can start
                closing again later. Unsent count entries for this closing on this tablet will be
                discarded.
              </p>
            )}
            {phase.kind === 'working' && <p role="status">Undoing closing…</p>}
            {phase.kind === 'refused' && <p role="alert">{phase.text}</p>}
            {phase.kind === 'uncertain' && (
              <p role="alert">
                The result is not confirmed. The shop is still treated as closing. Check the status
                before trying again.
              </p>
            )}
            <div className="worker-dialog-actions">
              <button
                autoFocus
                className="worker-button worker-button-secondary"
                disabled={phase.kind === 'working'}
                onClick={close}
                type="button"
              >
                Keep closing
              </button>
              {phase.kind === 'uncertain' || phase.kind === 'refused' ? (
                <button
                  className="worker-button worker-button-secondary"
                  disabled={busy}
                  onClick={() => void refresh()}
                  type="button"
                >
                  Check status
                </button>
              ) : null}
              {phase.kind === 'ready' || phase.kind === 'working' ? (
                <button
                  className="worker-button worker-button-primary"
                  disabled={busy || phase.kind !== 'ready'}
                  onClick={() => void confirm()}
                  type="button"
                >
                  {phase.kind === 'working' ? 'Undoing…' : 'Yes, undo closing'}
                </button>
              ) : null}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
