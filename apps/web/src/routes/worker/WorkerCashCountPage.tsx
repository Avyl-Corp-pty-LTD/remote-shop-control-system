import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatCents } from '@avyl/domain';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import { getSupabaseClient } from '../../data/remote/client';
import { useShopSession } from '../../features/sessions/useShopSession';
import {
  cashTextToCents,
  countLocalPendingCashOperations,
  loadCashContext,
  loadCashResult,
  loadCashVisibility,
  recoverCashCount,
  recoverSessionClose,
  submitCashCount,
  type CashCountResult,
} from '../../features/cash/cash-count-client';
import { useWorkerCashVisibility } from '../../features/cash/useWorkerCashVisibility';
import { WorkerClosingJourney } from './WorkerClosingJourney';
import { WorkerShell } from './WorkerShell';
import { WorkerPageHeader } from './WorkerWorkspace';

/** Exact canonical cents only: malformed or missing server values are unavailable, never coerced. */
function money(cents?: string | null) {
  if (cents == null) return 'Not available';
  try {
    return formatCents(cents);
  } catch {
    return 'Not available';
  }
}

/**
 * PostgREST reports an RPC failure as a plain `{ code, message }` object, not an Error instance,
 * so the code has to be read from either shape. Reading only `Error` hid every specific reason.
 */
function errorDetail(error: unknown): string {
  if (error instanceof Error) return error.message.toLowerCase();
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const { message } = error as { message: unknown };
    if (typeof message === 'string') return message.toLowerCase();
  }
  return '';
}

type ContextFailure = { readonly text: string; readonly guidance: string };

const CONTEXT_GUIDANCE =
  'Ask the Owner to check closing setup. Submit count stays unavailable until the server confirms the blind count context.';

function cashContextFailure(error: unknown, state: string | undefined): ContextFailure {
  const detail = errorDetail(error);
  if (detail.includes('session_not_closing') && state === 'closing')
    return {
      text: "The server can't start the blind count for this session. Either closing isn't set up for this shop, or the session is no longer in closing mode. Nothing has been counted or recorded.",
      guidance:
        'Ask the Owner to open Home and check the session. If it is still closing, press Resume trading to return the shop to trading, then tell AVYL that closing needs to be set up.',
    };
  if (detail.includes('session_not_closing'))
    return { text: 'The shop session is not in closing mode.', guidance: CONTEXT_GUIDANCE };
  if (detail.includes('count_client_required') || detail.includes('blind_context_invalid'))
    return {
      text: 'The blind cash-count context is incomplete. Ask the Owner to check the closing setup.',
      guidance: CONTEXT_GUIDANCE,
    };
  return {
    text: 'The cash-count setup could not be loaded. Check the connection and try again.',
    guidance: CONTEXT_GUIDANCE,
  };
}

type CashCountMessage = { readonly text: string; readonly severity: 'alert' | 'status' };

export default function WorkerCashCountPage() {
  const { account, startupState } = useAccess();
  const session = useShopSession({ includeClosed: true });
  const visibility = useWorkerCashVisibility();
  const [amount, setAmount] = useState('');
  const [context, setContext] = useState<Awaited<ReturnType<typeof loadCashContext>> | null>(null);
  const [result, setResult] = useState<CashCountResult | null>(null);
  const [pending, setPending] = useState<Awaited<
    ReturnType<typeof countLocalPendingCashOperations>
  > | null>(null);
  const [attemptId, setAttemptId] = useState<string | null>(null);
  const [savedAttemptState, setSavedAttemptState] = useState<'PREPARED' | 'SUBMITTED' | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<CashCountMessage | null>(null);
  const [contextError, setContextError] = useState<ContextFailure | null>(null);
  const [closeId] = useState(() => crypto.randomUUID());
  // State updates are asynchronous, so a ref is what actually stops a fast second tap or Enter.
  const submitting = useRef(false);
  const connected = startupState === 'ONLINE_READY';
  const online = connected && !session.stale;
  const shopId = account?.shopId;
  const sessionId = session.session?.id;

  useEffect(() => {
    if (
      account?.role !== 'worker' ||
      !shopId ||
      !sessionId ||
      session.session?.state !== 'closing' ||
      !online
    )
      return;
    const supabase = getSupabaseClient();
    if (supabase.kind !== 'ready') return;
    let live = true;
    void Promise.all([
      loadCashContext(supabase.client, shopId, sessionId)
        .then((value) => ({ value, error: null as unknown }))
        .catch((error: unknown) => ({ value: null, error })),
      countLocalPendingCashOperations(localDatabase, shopId, sessionId),
      loadCashResult(supabase.client, shopId, sessionId).catch(() => null),
      localDatabase.inventoryOperationAttempts
        .filter(
          (row) =>
            row.shopId === shopId &&
            row.actorId === account.userId &&
            row.shopSessionId === sessionId &&
            row.operationType === 'cash.count' &&
            (row.state === 'PREPARED' || row.state === 'SUBMITTED'),
        )
        .toArray(),
    ])
      .then(([contextState, pendingCount, savedResult, attempts]) => {
        if (!live) return;
        setContext(contextState.value);
        setContextError(
          contextState.error
            ? cashContextFailure(contextState.error, session.session?.state)
            : null,
        );
        setPending(pendingCount);
        setResult(savedResult?.visibility === 'revealed_post_count' ? savedResult : null);
        const saved = attempts.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
        if (saved) {
          setAttemptId(saved.attemptId);
          setSavedAttemptState(saved.state === 'PREPARED' ? 'PREPARED' : 'SUBMITTED');
          const savedPayload = saved.envelope.payload as { countedCents?: string };
          if (
            saved.state === 'PREPARED' &&
            savedPayload.countedCents &&
            /^\d+$/u.test(savedPayload.countedCents)
          ) {
            const cents = BigInt(savedPayload.countedCents);
            setAmount(`${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`);
          }
        }
      })
      .catch(() => {
        if (!live) return;
        setContext(null);
        setContextError(cashContextFailure(new Error('unknown'), undefined));
      });
    return () => {
      live = false;
    };
  }, [account?.role, account?.userId, shopId, sessionId, session.session?.state, online]);

  const attemptFor = () => {
    if (attemptId) return attemptId;
    const next = crypto.randomUUID();
    setAttemptId(next);
    return next;
  };

  async function countCash() {
    if (submitting.current) return;
    if (!account || !shopId || !sessionId || !context || !online) return;
    const countedCents = cashTextToCents(amount);
    if (countedCents === null) {
      setMessage({ text: 'Enter a whole amount or up to two decimal places.', severity: 'alert' });
      return;
    }
    const supabase = getSupabaseClient();
    if (supabase.kind !== 'ready') {
      setMessage({ text: 'Reconnect before counting cash.', severity: 'alert' });
      return;
    }
    submitting.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const outcome = await submitCashCount({
        client: supabase.client,
        db: localDatabase,
        shopId,
        actorId: account.userId,
        membershipId: account.membershipId,
        deviceId: account.deviceId,
        sessionId,
        attemptId: attemptFor(),
        context,
        countedCents,
      });
      if (outcome.state === 'accepted') {
        setSavedAttemptState(null);
        visibility.refresh();
        const nextVisibility = await loadCashVisibility(supabase.client, shopId, sessionId);
        if (nextVisibility.state === 'CASH_REVEALED_POST_COUNT') {
          setResult(outcome.result);
          setMessage({
            text: 'Cash count recorded. You can now review the closing figures.',
            severity: 'status',
          });
        } else
          setMessage({
            text: 'Your count was saved. Reconnect and refresh to review it.',
            severity: 'status',
          });
      } else if (outcome.state === 'unknown') {
        setAttemptId(outcome.attemptId);
        setSavedAttemptState('SUBMITTED');
        setMessage({
          text: 'The answer is not confirmed. Check the saved result before trying again.',
          severity: 'alert',
        });
      } else
        setMessage({
          text:
            outcome.code === 'cash_operations_pending'
              ? 'Cash work is still syncing. Wait, then refresh.'
              : 'The count was not saved. Refresh before trying again.',
          severity: 'alert',
        });
    } catch (error) {
      setMessage({
        text: error instanceof Error ? error.message : 'The count could not be saved.',
        severity: 'alert',
      });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  async function recover() {
    if (!account || !shopId || !attemptId) return;
    const supabase = getSupabaseClient();
    if (supabase.kind !== 'ready') return;
    setBusy(true);
    setMessage(null);
    try {
      const outcome = await recoverCashCount({
        client: supabase.client,
        db: localDatabase,
        shopId,
        actorId: account.userId,
        attemptId,
      });
      if (outcome.state === 'accepted' && outcome.result.visibility === 'revealed_post_count') {
        await loadCashResult(supabase.client, shopId, sessionId!);
        visibility.refresh();
        setResult(outcome.result);
        setSavedAttemptState(null);
      } else
        setMessage({
          text:
            outcome.state === 'rejected'
              ? 'The saved count was not accepted.'
              : 'The result is still being checked. Refresh again shortly.',
          severity: 'alert',
        });
    } catch {
      setMessage({
        text: 'The saved result is not available yet. Refresh to check again.',
        severity: 'alert',
      });
    } finally {
      setBusy(false);
    }
  }

  async function closeShop() {
    if (!shopId || !sessionId || !context || !online) return;
    const supabase = getSupabaseClient();
    if (supabase.kind !== 'ready') return;
    setBusy(true);
    setMessage(null);
    try {
      const { error } = await supabase.client.rpc('close_shop_session_v2', {
        p_session_id: sessionId,
        p_closing_attempt_seq: context.closingAttemptSeq,
        p_close_id: closeId,
        p_blind_contract: { countId: result?.countId ?? null },
      });
      if (error) {
        const canonical = await recoverSessionClose({
          client: supabase.client,
          shopId,
          sessionId,
        });
        if (canonical.state !== 'closed') throw error;
      }
      window.dispatchEvent(new Event('avyl:projection-changed'));
    } catch {
      setMessage({
        text: 'The shop did not close. Refresh to check the saved close result or ask the Owner for help.',
        severity: 'alert',
      });
    } finally {
      setBusy(false);
    }
  }

  const canReveal = Boolean(
    visibility.authorized &&
    visibility.state?.state === 'CASH_REVEALED_POST_COUNT' &&
    visibility.state.closingAttemptSeq === result?.closingAttemptSeq,
  );
  const blockingPendingCount = pending
    ? pending.queued + pending.leased + pending.awaitingDependencies
    : null;
  const closing = session.session?.state === 'closing';
  const showEntry = closing && !result && (!attemptId || savedAttemptState === 'PREPARED');
  const submitDisabled =
    busy ||
    !online ||
    session.stale ||
    Boolean(contextError) ||
    !context ||
    blockingPendingCount === null ||
    blockingPendingCount > 0;

  return (
    <WorkerShell>
      <div className="worker-luna-workspace worker-count">
        <WorkerPageHeader eyebrow="CLOSING MODE" title="Count cash" titleId="cash-count-title">
          <p>Count the physical cash in the shop and enter the total.</p>
        </WorkerPageHeader>
        <WorkerClosingJourney current="cash" />
        {!connected && (
          <p className="worker-luna-notice worker-luna-notice-warn" role="status">
            Connect to the internet before counting or closing.
          </p>
        )}
        {connected && session.stale && (
          <p className="worker-luna-notice worker-luna-notice-warn" role="status">
            Shop status is out of date. Refresh before counting.
          </p>
        )}
        {!closing && (
          <p className="worker-luna-notice" role="status">
            There is no active closing count. Return to the shop home.
          </p>
        )}
        {closing && online && !context && !contextError && (
          <p className="worker-luna-notice" role="status">
            Checking the closing count setup…
          </p>
        )}
        {closing && contextError && (
          <div className="worker-luna-notice worker-luna-notice-alert" role="alert">
            <p>{contextError.text}</p>
            <p>{contextError.guidance}</p>
          </div>
        )}
        {showEntry && (
          <section
            aria-labelledby="cash-count-card-title"
            className="worker-luna-group worker-count-card"
          >
            <div className="worker-luna-group-head">
              <h2 id="cash-count-card-title">Cash in the shop</h2>
              <div className="worker-luna-group-intro">
                <p>Include notes and coins. Enter 0.00 if there is no cash.</p>
              </div>
            </div>
            <div className="worker-count-field">
              <label htmlFor="cash-count-amount">Total cash counted (R)</label>
              <div className="worker-count-money">
                <span aria-hidden="true">R</span>
                <input
                  autoComplete="off"
                  disabled={savedAttemptState === 'PREPARED'}
                  id="cash-count-amount"
                  inputMode="decimal"
                  onChange={(event) => setAmount(event.target.value)}
                  placeholder="0.00"
                  value={amount}
                />
              </div>
            </div>
            {blockingPendingCount !== null && blockingPendingCount > 0 && (
              <p className="worker-luna-notice worker-luna-notice-warn" role="status">
                {blockingPendingCount} cash operation
                {blockingPendingCount === 1 ? ' is' : 's are'} still syncing. Wait before counting.
              </p>
            )}
            <div className="worker-count-actions">
              <button
                className="worker-button worker-button-primary"
                disabled={submitDisabled}
                onClick={() => void countCash()}
                type="button"
              >
                {busy
                  ? 'Submitting count…'
                  : savedAttemptState === 'PREPARED'
                    ? 'Submit saved count'
                    : 'Submit count'}
              </button>
            </div>
          </section>
        )}
        {attemptId && !result && savedAttemptState !== 'PREPARED' && (
          <section
            aria-labelledby="cash-recover-title"
            className="worker-luna-group worker-count-recovery"
          >
            <h2 id="cash-recover-title">Saved count</h2>
            <p className="worker-luna-group-intro">The saved count is being checked.</p>
            <div className="worker-count-actions">
              <button
                className="worker-button worker-button-secondary"
                disabled={busy || !online}
                onClick={() => void recover()}
                type="button"
              >
                Check saved result
              </button>
            </div>
          </section>
        )}
        {result && canReveal && (
          <section
            aria-labelledby="cash-review-title"
            className="worker-luna-group worker-count-card"
          >
            <div className="worker-luna-group-head">
              <h2 id="cash-review-title">Closing figures</h2>
            </div>
            <dl className="worker-count-figures">
              <dt>Expected cash</dt>
              <dd>{money(result.expectedCents)}</dd>
              <dt>Cash counted</dt>
              <dd>{money(result.countedCents)}</dd>
              <dt>Difference</dt>
              <dd>{money(result.varianceCents)}</dd>
              <dt>Cash to keep</dt>
              <dd>{money(result.retainedCents)}</dd>
              <dt>Expected deposit</dt>
              <dd>{money(result.expectedDepositCents)}</dd>
            </dl>
            {result.expectedCents === null && (
              <p className="worker-luna-notice worker-luna-notice-warn">
                Expected cash could not be calculated from an earlier verified count.
              </p>
            )}
            <div className="worker-count-actions">
              <button
                className="worker-button worker-button-primary"
                disabled={busy || !online}
                onClick={() => void closeShop()}
                type="button"
              >
                Close shop
              </button>
              <Link className="worker-button worker-button-secondary" to="/worker/cash-deposits">
                Bank deposit custody
              </Link>
            </div>
          </section>
        )}
        {result && !canReveal && (
          <p className="worker-luna-notice" role="status">
            Reconnect and refresh to confirm your cash review.
          </p>
        )}
        {message && (
          <p
            className={`worker-luna-notice${message.severity === 'alert' ? ' worker-luna-notice-alert' : ''}`}
            role={message.severity}
          >
            {message.text}
          </p>
        )}
        <p className="worker-count-back">
          <Link to="/worker/operations#closing">Back to closing</Link>
        </p>
      </div>
    </WorkerShell>
  );
}
