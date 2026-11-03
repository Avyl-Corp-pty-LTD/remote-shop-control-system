import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatCents } from '@avyl/domain';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import { ownerDashboardReads } from '../../data/remote/owner-dashboard';
import type { RefundExecutionTask } from '@avyl/sync-contracts';
import { useShopSession } from '../../features/sessions/useShopSession';
import {
  prepareWorkerRefundAction,
  readWorkerRefundAction,
  submitWorkerRefundAction,
  type WorkerRefundActionDraft,
  type WorkerRefundActionResult,
} from '../../features/refunds/worker-refund-client';
import { WorkerShell } from './WorkerShell';

function money(cents: string): string {
  try {
    return formatCents(BigInt(cents));
  } catch {
    return 'Amount unavailable';
  }
}

function methodLabel(method: RefundExecutionTask['method']): string {
  return method === 'cash' ? 'Cash' : 'Card terminal';
}

function taskOutcome(task: RefundExecutionTask): string {
  if (task.action === 'start') return 'Authorized; attempt not started';
  if (task.attemptOutcome === 'unresolved') return 'Started; outcome has not been reported';
  return 'Previous attempt reported not executed';
}

function resultMessage(result: WorkerRefundActionResult | null): string | null {
  if (!result) return null;
  if (result.kind === 'accepted' && result.recovered) return 'Saved action recovered. Do not pay again; check the canonical task and report what already happened.';
  if (result.kind === 'accepted') return 'Refund update recorded. Refreshing the canonical refund state.';
  if (result.kind === 'rejected') return `The refund action was rejected (${result.code}). Refresh the task before trying again.`;
  if (result.kind === 'uncertain') return 'The server response is uncertain. Do not hand money over again. Check the same saved action.';
  return result.message;
}

export default function WorkerRefundPage() {
  const { account, startupState, capabilities } = useAccess();
  const sessionState = useShopSession({ includeClosed: true });
  const session = sessionState.session;
  const onlineActive = Boolean(
    account?.role === 'worker' && startupState === 'ONLINE_READY' &&
    capabilities.canCreateOfflineOperation && session?.state === 'active' && !sessionState.stale,
  );
  const [tasks, setTasks] = useState<readonly RefundExecutionTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmedStartKey, setConfirmedStartKey] = useState<string | null>(null);
  const [savedDrafts, setSavedDrafts] = useState<Record<string, WorkerRefundActionDraft | null>>({});

  const refresh = useCallback(async () => {
    if (!account || account.role !== 'worker') return;
    setRefreshing(true);
    setError(null);
    const clientState = getSupabaseClient();
    if (clientState.kind !== 'ready') {
      setError('Refund tasks require an internet connection. No refund action was sent.');
      setLoading(false);
      setRefreshing(false);
      return;
    }
    try {
      const result = await ownerDashboardReads.refundTasks(clientState.client, account.shopId);
      setTasks(result.tasks);
      const draftEntries = await Promise.all(result.tasks.map(async (task) => {
        const draft = await readWorkerRefundAction(account, task.authorizationId, task.method);
        return [`${task.authorizationId}:${task.method}`, draft] as const;
      }));
      setSavedDrafts(Object.fromEntries(draftEntries));
    } catch {
      setError('Refund tasks could not be checked. Do not make a payment based on an old screen.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [account]);

  useEffect(() => {
    const timer = window.setTimeout(() => { void refresh(); }, 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  async function act(task: RefundExecutionTask, outcome?: 'executed' | 'not_executed' | 'uncertain') {
    if (!account || account.role !== 'worker' || !session || !onlineActive || busyKey) return;
    const key = `${task.authorizationId}:${task.method}`;
    setBusyKey(key);
    setMessage(null);
    setError(null);
    try {
      const draft = await prepareWorkerRefundAction({
        account,
        startupState,
        capabilities,
        session: { id: session.id, state: session.state, stale: sessionState.stale },
        authorizationId: task.authorizationId,
        method: task.method,
        amountCents: task.amountToExecuteCents,
        ...(task.action === 'report' && task.attemptId && outcome !== undefined
          ? { attemptId: task.attemptId, outcome }
          : {}),
      });
      setSavedDrafts((current) => ({ ...current, [key]: draft }));
      const result = await submitWorkerRefundAction({
        account,
        startupState,
        capabilities,
        session: { id: session.id, state: session.state, stale: sessionState.stale },
        draft,
      });
      setMessage(resultMessage(result));
      if (
        result.kind === 'accepted' && result.code === 'refund_attempt_started' &&
        result.attemptId && !result.recovered
      ) setConfirmedStartKey(`${task.authorizationId}:${task.method}:${result.attemptId}`);
      if (result.kind === 'accepted' && draft.command === 'sale.refund.attempt_report')
        setConfirmedStartKey(null);
      if (result.kind === 'accepted' || result.kind === 'rejected') await refresh();
      else if (result.kind === 'uncertain') {
        const saved = await readWorkerRefundAction(account, task.authorizationId, task.method).catch(() => null);
        setSavedDrafts((current) => ({ ...current, [key]: saved }));
      }
    } catch (caught) {
      const saved = await readWorkerRefundAction(account, task.authorizationId, task.method).catch(() => null);
      setSavedDrafts((current) => ({ ...current, [key]: saved }));
      setError(caught instanceof Error && caught.message === 'refund_recovery_exists'
        ? 'A saved refund action needs recovery. Do not start another attempt.'
        : 'The refund action could not be prepared safely. No new payout instruction was created.');
    } finally {
      setBusyKey(null);
    }
  }

  async function recover(task: RefundExecutionTask) {
    if (!account || account.role !== 'worker' || !session || !onlineActive || busyKey) return;
    const key = `${task.authorizationId}:${task.method}`;
    setBusyKey(key);
    setError(null);
    setMessage(null);
    try {
      const saved = await readWorkerRefundAction(account, task.authorizationId, task.method);
      if (!saved) {
        setError('No saved action was found. Refresh the canonical task before continuing.');
        return;
      }
      const result = await submitWorkerRefundAction({
        account,
        startupState,
        capabilities,
        session: { id: session.id, state: session.state, stale: sessionState.stale },
        draft: saved,
      });
      setMessage(resultMessage(result));
      if (result.kind === 'accepted' && saved.command === 'sale.refund.attempt_start')
        setConfirmedStartKey(null);
      if (result.kind === 'accepted' || result.kind === 'rejected') await refresh();
      const current = await readWorkerRefundAction(account, task.authorizationId, task.method).catch(() => null);
      setSavedDrafts((items) => ({ ...items, [key]: current }));
    } catch {
      setError('The saved refund action could not be recovered. Do not hand money over again.');
    } finally {
      setBusyKey(null);
    }
  }

  const connection = startupState === 'ONLINE_READY' ? 'online' : 'offline';
  return (
    <WorkerShell
      shopName={account?.shopName ?? 'Shop'}
      sessionLabel={session?.state === 'active' ? 'Shop open' : session?.state === 'closing' ? 'Closing in progress' : 'Shop closed'}
      connection={connection}
    >
      <div className="worker-page worker-refund-page">
        <p><Link to="/worker">Back to home</Link></p>
        <h1>Authorized refunds</h1>
        <p>Only work from a current Owner authorization. Refund attempts require an internet connection.</p>
        {!onlineActive && <p role="status">Refund execution is unavailable offline or outside an active shop session.</p>}
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        <p>
          {refreshing ? 'Checking current refund tasks…' : 'Refund task status is checked from AVYL.'}{' '}
          <button type="button" onClick={() => void refresh()} disabled={refreshing}>Refresh tasks</button>
        </p>
        {loading ? <p role="status">Loading refund tasks…</p> : tasks.length === 0 ? (
          <p role="status">No authorized refund steps need Worker action.</p>
        ) : (
          <ul className="worker-refund-list">
            {tasks.map((task) => {
              const key = `${task.authorizationId}:${task.method}`;
              const saved = savedDrafts[key];
              const activeStart = confirmedStartKey?.startsWith(`${task.authorizationId}:${task.method}:`) && task.action === 'report';
              const uncertain = task.action === 'report' && task.attemptOutcome === 'unresolved';
              const canStart = task.action === 'start' || (task.action === 'report' && task.attemptOutcome === 'not_executed');
              const cardMustGoFirst = task.method === 'cash' && !task.cardLegExecuted &&
                tasks.some((candidate) => candidate.authorizationId === task.authorizationId && candidate.method === 'card');
              return (
                <li key={`${task.authorizationId}:${task.method}:${task.attemptId ?? 'start'}`} className="worker-refund-card">
                  <h2>{methodLabel(task.method)} refund</h2>
                  <dl>
                    <dt>Original transaction</dt><dd>{task.saleId}</dd>
                    <dt>Authorization</dt><dd>{task.state === 'authorized' ? 'Authorized' : task.state === 'executing' ? 'Attempt in progress' : 'Execution reported'}</dd>
                    <dt>Refund amount</dt><dd>{money(task.amountToExecuteCents)}</dd>
                    <dt>Refund total</dt><dd>{money(task.amountCents)}</dd>
                    <dt>Attempt status</dt><dd>{taskOutcome(task)}</dd>
                    <dt>Authorization expires</dt><dd><time dateTime={task.expiresAt}>{new Date(task.expiresAt).toLocaleString()}</time></dd>
                  </dl>
                  <p>Customer details are not included in the Worker refund task record. Confirm the transaction with the customer using the shop’s existing process.</p>
                  {task.method === 'cash' ? (
                    <p>Cash leaves the till only when physically handed over. A saved or started attempt does not prove that happened.</p>
                  ) : (
                    <p>Use the payment terminal only for the authorized card refund. AVYL does not independently confirm the terminal.</p>
                  )}
                  {cardMustGoFirst && <p role="status">Complete and report the card refund step before starting the cash step.</p>}
                  {activeStart ? (
                    <section aria-label="New refund attempt instructions">
                      <p role="alert">Attempt started. Complete this exact refund once, then report what actually happened. Do not start another payout.</p>
                      <RefundOutcomeButtons disabled={!onlineActive || busyKey === key} onChoose={(outcome) => void act(task, outcome)} />
                    </section>
                  ) : task.action === 'report' && task.attemptId ? (
                    <section aria-label="Report refund attempt outcome">
                      {uncertain ? (
                        <p role="alert">The physical outcome is uncertain. Do not hand over money again. Check what happened and report the actual outcome for this same attempt.</p>
                      ) : (
                        <p role="status">This attempt was reported not executed. Start a new attempt only if no money was handed over.</p>
                      )}
                      {saved && ['submitted', 'uncertain'].includes(saved.state) && (
                        <button type="button" disabled={!onlineActive || busyKey === key} onClick={() => void recover(task)}>
                          Check the same saved action
                        </button>
                      )}
                      <RefundOutcomeButtons disabled={!onlineActive || busyKey === key} onChoose={(outcome) => void act(task, outcome)} />
                      {canStart && !cardMustGoFirst && (
                        <button type="button" disabled={!onlineActive || busyKey === key} onClick={() => void act({ ...task, action: 'start' })}>
                          Start a new {task.method} attempt
                        </button>
                      )}
                    </section>
                  ) : (
                    <>
                      {saved && ['submitted', 'uncertain'].includes(saved.state) && (
                        <p role="alert">A saved start may have reached AVYL. Do not hand over money. Check the same saved action or refresh tasks.</p>
                      )}
                      <button
                        type="button"
                        disabled={!onlineActive || busyKey === key || cardMustGoFirst}
                        onClick={() => saved && ['submitted', 'uncertain'].includes(saved.state)
                          ? void recover(task)
                          : void act(task)}
                      >
                        {saved && ['submitted', 'uncertain'].includes(saved.state) ? 'Check the same saved start' : `Start ${task.method} refund attempt`}
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </WorkerShell>
  );
}

function RefundOutcomeButtons({
  disabled,
  onChoose,
}: {
  readonly disabled: boolean;
  readonly onChoose: (outcome: 'executed' | 'not_executed' | 'uncertain') => void;
}) {
  return (
    <fieldset>
      <legend>What happened with this refund step?</legend>
      <button type="button" disabled={disabled} onClick={() => onChoose('executed')}>Refund was executed</button>{' '}
      <button type="button" disabled={disabled} onClick={() => onChoose('not_executed')}>Refund was not executed</button>{' '}
      <button type="button" disabled={disabled} onClick={() => onChoose('uncertain')}>Outcome is uncertain</button>
    </fieldset>
  );
}
