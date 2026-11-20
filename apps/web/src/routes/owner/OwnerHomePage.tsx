import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { formatCents } from '@avyl/domain';
import { useShopSession } from '../../features/sessions/useShopSession';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import type { OwnerSessionWindows } from '@avyl/sync-contracts';
import { formatOwnerTime } from './owner-formatters';
import { ownerClosingContextSchema, ownerDashboardReads } from '../../data/remote/owner-dashboard';
import { useOwnerOnlineGuard } from '../../features/owner/assert-owner-online';
import { invalidateOwnerModules } from '../../data/remote/owner-dashboard';
import { SessionStartActions } from '../../features/sessions/SessionStartActions';
import { ensureSetupSession } from '../../features/sessions/ensure-setup-session';
import { OwnerOpeningFloat } from './OwnerOpeningFloat';

type ClosePrerequisites = {
  state: string;
  closingAttemptSeq?: number;
  missingItems: string[];
  cashStatus?: string;
  stockStatus?: string;
};
const sessionStateCopy = {
  OPEN: 'Open',
  ACTIVE: 'Trading',
  CLOSING: 'Closing',
  CLOSED: 'Closed',
} as const;

function ShopSetupChecklist({ shopId }: { readonly shopId: string }) {
  const clientConfigured = getSupabaseClient().kind === 'ready';
  const [readiness, setReadiness] = useState<{
    products: number;
    missingPrices: number;
    openingStock: number;
    openingFloat: boolean;
    workers: number;
  } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const client = getSupabaseClient();
    if (client.kind !== 'ready') return;
    let live = true;
    void client.client.rpc('luna_owner_setup_readiness_v1', { p_shop_id: shopId }).then(
      ({ data, error }) => {
        if (!live) return;
        if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
          setFailed(true);
          return;
        }
        const value = data as Record<string, unknown>;
        if (
          [
            value.activeProducts,
            value.fixedPriceProductsMissingPrice,
            value.productsWithOpeningStock,
            value.activeWorkers,
          ].some((entry) => typeof entry !== 'number')
        ) {
          setFailed(true);
          return;
        }
        setReadiness({
          products: value.activeProducts as number,
          missingPrices: value.fixedPriceProductsMissingPrice as number,
          openingStock: value.productsWithOpeningStock as number,
          openingFloat: value.openingFloatRecorded === true,
          workers: value.activeWorkers as number,
        });
      },
      () => {
        // A rejected request (offline, aborted) is shown as unavailable, never as loading forever.
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [shopId]);
  if (!clientConfigured || failed)
    return (
      <aside className="owner-pulse" aria-label="Shop setup status">
        <h2>Shop setup status unavailable</h2>
        <p>
          Connect to check setup progress. Your business-day controls still determine when trading
          can begin.
        </p>
      </aside>
    );
  if (!readiness)
    return (
      <aside className="owner-pulse" aria-label="Shop setup status">
        <p role="status">Checking your shop setup…</p>
      </aside>
    );
  const tasks = [
    {
      label: 'Add at least one product and set its price',
      done: readiness.products > 0 && readiness.missingPrices === 0,
      to: '/owner/catalogue',
      action: 'Open Catalogue',
      required: true,
    },
    {
      label: 'Record opening stock for products you carry',
      done: readiness.openingStock > 0,
      to: '/owner/stock',
      action: 'Open Stock',
      required: false,
    },
    {
      label: 'Record the opening cash float',
      done: readiness.openingFloat,
      to: '/owner/cash',
      action: 'Open Cash',
      required: true,
    },
    {
      label: 'Invite Workers who need shop access',
      done: readiness.workers > 0,
      to: '/owner/settings/workers',
      action: 'Manage Workers',
      required: false,
    },
  ];
  return (
    <aside className="owner-pulse luna-setup-checklist" aria-labelledby="shop-setup-title">
      <h2 id="shop-setup-title">Get your shop ready</h2>
      <p>
        Setup progress comes from your shop records. This checklist helps you prepare; existing
        session and transaction controls decide when an operation is allowed.
      </p>
      <ul>
        {tasks.map((task) => (
          <li key={task.label}>
            <span aria-label={task.done ? 'Complete' : 'Needs attention'}>
              {task.done ? '✓' : '○'}
            </span>
            <div>
              <strong>{task.label}</strong>
              <small>
                {task.required ? 'Needed for the supported opening workflow' : 'Recommended'}
              </small>
            </div>
            <Link to={task.to}>{task.action}</Link>
          </li>
        ))}
      </ul>
    </aside>
  );
}

/** Exact integer cents only; a malformed or out-of-range value is shown as unavailable, never rounded. */
function closeMoney(value: unknown): string {
  try {
    return formatCents(String(value));
  } catch {
    return 'Not available';
  }
}

export default function OwnerHomePage({
  showTitle = true,
  canonicalSession,
  canonicalSessionStatus,
  onSessionMutationSuccess,
}: {
  readonly showTitle?: boolean;
  readonly canonicalSession: OwnerSessionWindows['currentSession'];
  readonly canonicalSessionStatus: OwnerSessionWindows['status'];
  readonly onSessionMutationSuccess?: () => Promise<unknown>;
}) {
  const session = useShopSession({ includeClosed: true });
  const assertOnline = useOwnerOnlineGuard();
  const queryClient = useQueryClient();
  const { account } = useAccess();
  const [prerequisiteRead, setPrerequisiteRead] = useState<{
    readonly shopId: string;
    readonly sessionId: string;
    readonly value: ClosePrerequisites;
  } | null>(null);
  const [prerequisiteRefreshKey, setPrerequisiteRefreshKey] = useState(0);
  const canonicalSessionId = canonicalSession?.sessionId ?? null;
  const canonicalClosing = canonicalSession?.state === 'CLOSING';
  const prerequisites =
    prerequisiteRead &&
    prerequisiteRead.shopId === account?.shopId &&
    prerequisiteRead.sessionId === canonicalSessionId &&
    canonicalClosing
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
  const [closingContext, setClosingContext] = useState<ReturnType<
    typeof ownerClosingContextSchema.parse
  > | null>(null);
  const [resumeConfirmation, setResumeConfirmation] = useState<{
    sessionId: string;
    attemptSeq: number;
    startedAt: string;
  } | null>(null);
  const activeResumeConfirmation =
    resumeConfirmation &&
    resumeConfirmation.sessionId === canonicalSessionId &&
    closingContext?.state === 'closing' &&
    closingContext.closingAttemptSeq === resumeConfirmation.attemptSeq
      ? resumeConfirmation
      : null;
  const [resumeMessage, setResumeMessage] = useState<string | null>(null);
  const [resumeStatusCheckAvailable, setResumeStatusCheckAvailable] = useState(false);
  const closeIntent = useRef<{ key: string; id: string } | null>(null);

  async function refreshOwnerModules(modules: readonly string[]) {
    if (modules.length === 0) return;
    if (account?.shopId && account.authGeneration != null)
      await invalidateOwnerModules(queryClient, account.shopId, account.authGeneration, modules);
    await onSessionMutationSuccess?.();
  }

  useEffect(() => {
    if (
      account?.role !== 'owner' ||
      !account.shopId ||
      !canonicalSessionId ||
      !canonicalClosing ||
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
        p_session_id: canonicalSessionId,
      })
      .then(({ data, error }) => {
        if (!live) return;
        if (error || !data || typeof data !== 'object') return;
        setPrerequisiteRead({
          shopId: account.shopId,
          sessionId: canonicalSessionId,
          value: data as ClosePrerequisites,
        });
      });
    return () => {
      live = false;
    };
  }, [account, canonicalSessionId, canonicalClosing, session.isOnline, prerequisiteRefreshKey]);

  useEffect(() => {
    if (!account?.shopId || !canonicalSessionId || !canonicalClosing || !session.isOnline) return;
    const client = getSupabaseClient();
    if (client.kind !== 'ready') return;
    let live = true;
    void ownerDashboardReads
      .closingContext(client.client, account.shopId, canonicalSessionId)
      .then((value) => {
        if (live) setClosingContext(value);
      })
      .catch(() => {
        if (live) setClosingContext(null);
      });
    return () => {
      live = false;
    };
  }, [account?.shopId, canonicalSessionId, canonicalClosing, session.isOnline]);

  async function readClosingContext() {
    if (!account?.shopId || !canonicalSessionId) throw new Error('context_unavailable');
    const client = getSupabaseClient();
    if (client.kind !== 'ready') throw new Error('context_unavailable');
    const value = await ownerDashboardReads.closingContext(
      client.client,
      account.shopId,
      canonicalSessionId,
    );
    setClosingContext(value);
    return value;
  }

  async function resume() {
    try {
      assertOnline();
      const context = await readClosingContext();
      if (
        context.state !== 'closing' ||
        context.closingAttemptSeq == null ||
        !context.closingStartedAt
      ) {
        setResumeMessage('The session changed. Review its current state before resuming.');
        return;
      }
      setResumeMessage(null);
      setResumeStatusCheckAvailable(false);
      setResumeConfirmation({
        sessionId: context.sessionId,
        attemptSeq: context.closingAttemptSeq,
        startedAt: context.closingStartedAt,
      });
    } catch (error) {
      if (error instanceof Error && error.message.includes('owner_offline'))
        setResumeMessage('Connect to make this change.');
      else setResumeMessage('Closing details are unavailable. Refresh and try again.');
    }
  }

  async function checkResumeStatus() {
    if (!resumeStatusCheckAvailable) return;
    try {
      assertOnline();
      setBusy(true);
      const latest = await readClosingContext();
      setResumeConfirmation(null);
      setResumeStatusCheckAvailable(false);
      if (latest.state === 'active') setResumeMessage('Trading is active.');
      else if (latest.state === 'closed') setResumeMessage('This session is closed.');
      else if (latest.state === 'closing')
        setResumeMessage('Not confirmed. The session is still closing.');
      else setResumeMessage('This session is open.');
      await refreshOwnerModules(['session', 'home']);
    } catch {
      setResumeMessage("We couldn't check the session. Try again.");
      setResumeStatusCheckAvailable(true);
    } finally {
      setBusy(false);
    }
  }

  async function confirmResume() {
    const intent = activeResumeConfirmation;
    if (!intent) return;
    setBusy(true);
    setResumeMessage(null);
    setResumeStatusCheckAvailable(false);
    try {
      assertOnline();
      const latest = await readClosingContext();
      if (
        latest.state !== 'closing' ||
        latest.sessionId !== intent.sessionId ||
        latest.closingAttemptSeq !== intent.attemptSeq
      ) {
        setResumeConfirmation(null);
        setResumeMessage('A new closing attempt started. Review it before resuming.');
        await refreshOwnerModules(['session', 'home', 'attention']);
        return;
      }
      await session.runAsync('resume', intent.sessionId, intent.attemptSeq);
      setResumeConfirmation(null);
      setResumeMessage('Trading resumed.');
      setPrerequisiteRead(null);
      await refreshOwnerModules([
        'session',
        'home',
        'cash',
        'stock',
        'attention',
        'sales',
        'activity',
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (message.includes('owner_offline')) {
        setResumeConfirmation(null);
        setResumeMessage('Connect to make this change.');
        setResumeStatusCheckAvailable(false);
        return;
      }
      if (message.includes('attempt_stale')) {
        setResumeMessage('A new closing attempt started. Review it before resuming.');
        setResumeConfirmation(null);
        setPrerequisiteRead(null);
        setPrerequisiteRefreshKey((value) => value + 1);
        await readClosingContext().catch(() => undefined);
        await refreshOwnerModules(['session', 'home', 'attention']);
        return;
      }
      // A lost response is reconciled from canonical session state; Resume is never
      // repeated automatically because it is not an idempotent command.
      try {
        const canonical = await readClosingContext();
        setResumeConfirmation(null);
        let modules: readonly string[] = [];
        if (canonical.state === 'active') {
          setResumeMessage(
            message.includes('illegal_transition')
              ? 'Trading is already active.'
              : 'Trading resumed.',
          );
          modules = ['session', 'home', 'cash', 'stock', 'attention', 'sales', 'activity'];
        } else if (
          canonical.state === 'closing' &&
          canonical.closingAttemptSeq === intent.attemptSeq
        )
          setResumeMessage('Not confirmed. The session is still closing.');
        else if (canonical.state === 'closing') {
          setResumeMessage('A new closing attempt started. Review it before resuming.');
          modules = ['session', 'home', 'attention'];
        } else {
          setResumeMessage(
            canonical.state === 'closed' ? 'This session is closed.' : 'Review the session status.',
          );
          modules = ['session', 'home', 'cash', 'stock', 'attention', 'sales', 'activity'];
        }
        setResumeStatusCheckAvailable(false);
        await refreshOwnerModules(modules);
      } catch {
        setResumeMessage("We couldn't check the session. Try again.");
        setResumeStatusCheckAvailable(true);
      }
    } finally {
      setBusy(false);
    }
  }

  async function exceptionClose() {
    if (
      !account?.shopId ||
      !canonicalSessionId ||
      !prerequisites?.closingAttemptSeq ||
      prerequisites.missingItems.length === 0 ||
      !acknowledgedCurrentMissingSet
    )
      return;
    const supabase = getSupabaseClient();
    if (supabase.kind !== 'ready') return;
    try {
      assertOnline();
    } catch {
      setCloseMessage('Connect to make this change.');
      return;
    }
    setBusy(true);
    setCloseMessage(null);
    try {
      const intentKey = JSON.stringify([
        canonicalSessionId,
        prerequisites.closingAttemptSeq,
        prerequisites.missingItems,
        reason,
        note.trim(),
      ]);
      if (closeIntent.current?.key !== intentKey)
        closeIntent.current = { key: intentKey, id: crypto.randomUUID() };
      const closeId = closeIntent.current.id;
      const { error } = await supabase.client.rpc('close_shop_session_with_exception', {
        p_session_id: canonicalSessionId,
        p_closing_attempt_seq: prerequisites.closingAttemptSeq,
        p_close_id: closeId,
        p_reason_code: reason,
        p_note: note.trim(),
        p_acknowledged_items: prerequisites.missingItems,
      });
      const result = await supabase.client.rpc('get_session_close_result', {
        p_shop_id: account.shopId,
        p_session_id: canonicalSessionId,
      });
      if (result.error) throw error ?? result.error;
      if (!result.data || typeof result.data !== 'object' || !('closeId' in result.data))
        throw error ?? new Error('Canonical close result is not available yet.');
      const canonical = result.data as Record<string, unknown>;
      setCloseResult(canonical);
      setPrerequisiteRead(null);
      closeIntent.current = null;
      // Only the canonical result says who closed the session and how; never claim this request did.
      setCloseMessage(
        canonical.closeId === closeId && canonical.mode === 'exception'
          ? 'The session closed with the missing evidence recorded.'
          : 'This session was already closed by another action, so this request did not close it. The saved close result is shown.',
      );
      await refreshOwnerModules([
        'session',
        'home',
        'cash',
        'stock',
        'attention',
        'sales',
        'activity',
      ]);
      window.dispatchEvent(new Event('avyl:projection-changed'));
    } catch (cause) {
      const code =
        cause instanceof Error
          ? cause.message
          : typeof cause === 'object' &&
              cause !== null &&
              'message' in cause &&
              typeof cause.message === 'string'
            ? cause.message
            : '';
      if (code.includes('owner_offline')) setCloseMessage('Connect to make this change.');
      else if (code.includes('no_exception_needed')) {
        setCloseMessage('Nothing is missing now. The Worker can finish closing.');
        setPrerequisiteRead(null);
        setPrerequisiteRefreshKey((value) => value + 1);
        await refreshOwnerModules(['session', 'home', 'attention']);
      } else if (code.includes('closing_regime_not_active')) {
        setCloseMessage("Closing with missing evidence isn't available for this shop.");
      } else if (code.includes('close_id_conflict')) {
        setCloseMessage("We couldn't safely match this closing request. Refresh and try again.");
      } else if (code.includes('session_already_closed')) {
        setCloseMessage('This session is already closed. Load its canonical close details.');
        setPrerequisiteRead(null);
        setPrerequisiteRefreshKey((value) => value + 1);
        await refreshOwnerModules(['session', 'home', 'attention']);
      } else if (code.includes('attempt_stale') || code.includes('missing_items_changed')) {
        setCloseMessage('Closing status changed. Refresh and review the missing items again.');
        setPrerequisiteRead(null);
        setPrerequisiteRefreshKey((value) => value + 1);
        await readClosingContext().catch(() => undefined);
        await refreshOwnerModules(['session', 'home', 'attention']);
      } else
        setCloseMessage(
          'The exception close was not confirmed. Refresh the missing prerequisites and try again.',
        );
    } finally {
      setBusy(false);
    }
  }

  async function loadCloseResult() {
    if (!account?.shopId || !canonicalSessionId) return;
    const supabase = getSupabaseClient();
    if (supabase.kind !== 'ready') return;
    const result = await supabase.client.rpc('get_session_close_result', {
      p_shop_id: account.shopId,
      p_session_id: canonicalSessionId,
    });
    if (!result.error && result.data && typeof result.data === 'object' && 'closeId' in result.data)
      setCloseResult(result.data as Record<string, unknown>);
  }

  async function openNextShopSession() {
    try {
      await session.runAsync('open');
      await refreshOwnerModules(['session', 'home', 'cash']);
    } catch {
      // The session hook exposes the canonical action error for this panel.
    }
  }

  async function activateShopSession() {
    if (!canonicalSession || canonicalSession.state !== 'OPEN') return;
    try {
      await session.runAsync('activate', canonicalSession.sessionId);
      await refreshOwnerModules(['session', 'home', 'cash']);
    } catch {
      // The session hook exposes the canonical action error for this panel.
    }
  }

  const sessionStartState =
    session.loading || !session.isOnline
      ? 'unavailable'
      : canonicalSession
        ? (canonicalSession.state.toLowerCase() as 'open' | 'active' | 'closing' | 'closed')
        : canonicalSessionStatus === 'NO_CURRENT_BUSINESS_SESSION'
          ? 'closed'
          : 'unavailable';

  return (
    // Inside the Home "Decisions and closing support" panel: setup checklist and the current
    // session side by side when there is room, closing tools across the full width below.
    <section className="luna-decisions-body">
      {showTitle && <h1>Owner home</h1>}
      {account?.role === 'owner' && account.shopId && (
        <ShopSetupChecklist shopId={account.shopId} />
      )}
      <div className="luna-decisions-session">
        <h2>Current shop session</h2>
        {canonicalSession ? (
          <>
            <p>
              State: <strong>{sessionStateCopy[canonicalSession.state]}</strong>
            </p>
            <p>Business date: {canonicalSession.businessDate}</p>
            <p>Opened: {formatOwnerTime(canonicalSession.openedAt)}</p>
            {canonicalSession.continuesPastMidnight && <p>This session continues past midnight.</p>}
            {canonicalSession.orderBasis === 'unknown' && <p>Session order is uncertain.</p>}
          </>
        ) : (
          <p>
            {canonicalSessionStatus === 'NO_CURRENT_BUSINESS_SESSION'
              ? 'No current business session.'
              : 'Session status unavailable.'}
          </p>
        )}
        {account?.role === 'owner' &&
          account.shopId &&
          (canonicalSession?.state === 'OPEN' ||
            (!canonicalSession && canonicalSessionStatus === 'NO_CURRENT_BUSINESS_SESSION')) && (
            <OwnerOpeningFloat
              shopId={account.shopId}
              sessionId={canonicalSession?.sessionId ?? null}
              ensureSession={() => ensureSetupSession(session)}
              online={session.isOnline && !session.loading}
              onRecorded={() => void refreshOwnerModules(['home', 'cash'])}
            />
          )}
        {account?.role === 'owner' && (
          <SessionStartActions
            state={sessionStartState}
            online={session.isOnline}
            busy={session.busy || session.loading}
            error={session.error}
            onOpen={() => void openNextShopSession()}
            onActivate={() => void activateShopSession()}
          />
        )}
      </div>
      {canonicalClosing && account?.role === 'owner' && (
        <section className="luna-decisions-wide" aria-labelledby="owner-close-tools">
          <h2 id="owner-close-tools">Closing support</h2>
          <p>
            Resuming cancels this closing attempt. The Worker must repeat both counts for the next
            attempt.
          </p>
          <button
            disabled={
              !session.isOnline ||
              session.busy ||
              !closingContext ||
              closingContext.state !== 'closing' ||
              closingContext.sessionId !== canonicalSessionId
            }
            onClick={() => void resume()}
            type="button"
          >
            Resume shop trading
          </button>
          {activeResumeConfirmation && (
            <div
              className="owner-inline-confirmation"
              role="group"
              aria-labelledby="resume-confirm-title"
            >
              <h3 id="resume-confirm-title">Resume this closing attempt?</h3>
              <p>
                Closing started {formatOwnerTime(activeResumeConfirmation.startedAt)}. Resuming
                cancels this attempt; both counts must be repeated before closing again.
              </p>
              <button
                type="button"
                disabled={busy || session.busy}
                onClick={() => void confirmResume()}
              >
                Confirm resume
              </button>
              <button
                type="button"
                disabled={busy || session.busy}
                onClick={() => setResumeConfirmation(null)}
              >
                Cancel
              </button>
            </div>
          )}
          {resumeMessage && (
            <p role="status" aria-live="polite">
              {resumeMessage}
            </p>
          )}
          {resumeStatusCheckAvailable && (
            <button
              type="button"
              disabled={busy || !session.isOnline}
              onClick={() => void checkResumeStatus()}
            >
              Check status
            </button>
          )}
          {session.error && <p role="status">{session.error}</p>}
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
      {canonicalSession?.state === 'CLOSED' && account?.role === 'owner' && (
        <section className="luna-decisions-wide" aria-labelledby="owner-close-result">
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
    </section>
  );
}
