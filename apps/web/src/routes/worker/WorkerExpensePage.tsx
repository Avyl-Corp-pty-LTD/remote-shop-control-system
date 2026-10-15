import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CircleCheck,
  Delete,
  Ellipsis,
  HandCoins,
  ShoppingBasket,
  Truck,
  TriangleAlert,
  WifiOff,
  Wrench,
  Zap,
} from 'lucide-react';
import { formatCents } from '@avyl/domain';
import {
  EXPENSE_NOTE_MAX_LENGTH,
  EXPENSE_OTHER_PREFIX,
  expenseNoteProblem,
  normalizeExpenseNote,
  WORKER_EXPENSE_CATEGORIES,
  type WorkerExpenseCategoryCode,
} from '@avyl/sync-contracts';
import { Link } from 'react-router-dom';
import { useAccess } from '../../auth/useAccess';
import { localDatabase, type ExpenseAttemptRecord } from '../../data/local/database';
import { listPreparedExpenseAttempts } from '../../data/local/expense-attempts';
import { useShopSession } from '../../features/sessions/useShopSession';
import { loadWorkerOperationalProjection } from '../../offline/projection-coordinator';
import { createCoordinationChannel } from '../../offline/browser-coordination';
import { WorkerShell, type WorkerConnectionState } from './WorkerShell';
import { workerExpenseAvailability } from '../../features/expenses/expense-availability';
import {
  amountTextDisplay,
  amountTextToCents,
  applyKeypadKey,
  expectedCashAfterExpense,
  expenseReviewReason,
  noteProblemCopy,
  type KeypadKey,
} from '../../features/expenses/expense-domain';
import {
  confirmWorkerExpense,
  discardExpenseDraft,
  loadExpenseAttempt,
  readWorkerExpenseStatus,
  startExpenseReview,
} from '../../features/expenses/expense-client';
import {
  clearExpenseDraft,
  expenseDraftKey,
  readExpenseDraft,
  writeExpenseDraft,
  type ExpensePageDraft,
} from '../../features/expenses/expense-draft-store';

const CATEGORY_ICONS: Record<WorkerExpenseCategoryCode, typeof Truck> = {
  purchase_transport: Truck,
  supplies: ShoppingBasket,
  repairs_maintenance: Wrench,
  utilities: Zap,
  other: Ellipsis,
};
const CATEGORY_HELP: Partial<Record<WorkerExpenseCategoryCode, string>> = {
  purchase_transport: 'For shop work',
};

const KEYPAD: readonly KeypadKey[] = [
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  '.',
  '0',
  'back',
];

function connectionState(startupState: string): WorkerConnectionState {
  if (startupState === 'ONLINE_READY') return 'online';
  if (startupState === 'OFFLINE_READY') return 'offline';
  return 'checking';
}

function sessionLabel(state: string | undefined): string {
  switch (state) {
    case 'active':
      return 'Shop open';
    case 'closing':
      return 'Closing in progress';
    case 'open':
      return 'Shop preparing to open';
    default:
      return 'Shop closed';
  }
}

function categoryLabel(code: WorkerExpenseCategoryCode): string {
  return WORKER_EXPENSE_CATEGORIES.find((category) => category.code === code)!.label;
}

function noteOf(attempt: ExpenseAttemptRecord): string {
  return attempt.categoryCode === 'other'
    ? attempt.description.slice(EXPENSE_OTHER_PREFIX.length)
    : '';
}

function amountTextOf(attempt: ExpenseAttemptRecord): string {
  const cents = BigInt(attempt.amountCents);
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
}

export default function WorkerExpensePage() {
  const { account, startupState, capabilities } = useAccess();
  const sessionState = useShopSession({ includeClosed: true });
  const actorId = account?.userId ?? 'unavailable';
  const shopId = account?.shopId ?? 'unavailable';
  const draftKey = expenseDraftKey(shopId, actorId);
  const [draftEntry, setDraftEntry] = useState(() => ({
    key: draftKey,
    value: readExpenseDraft(draftKey),
  }));
  const draft = draftEntry.key === draftKey ? draftEntry.value : readExpenseDraft(draftKey);
  const setDraft = useCallback(
    (next: ExpensePageDraft | ((current: ExpensePageDraft) => ExpensePageDraft)) => {
      setDraftEntry((current) => {
        const base = current.key === draftKey ? current.value : readExpenseDraft(draftKey);
        const updated = typeof next === 'function' ? next(base) : next;
        writeExpenseDraft(draftKey, updated);
        return { key: draftKey, value: updated };
      });
    },
    [draftKey],
  );
  const [attempt, setAttempt] = useState<ExpenseAttemptRecord | null>(null);
  const [unfinished, setUnfinished] = useState<readonly ExpenseAttemptRecord[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [noteTouched, setNoteTouched] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [expectedCash, setExpectedCash] = useState<{
    readonly sessionId: string | null;
    readonly projected: string | null;
  } | null>(null);
  const submitLock = useRef(false);
  const stepHeading = useRef<HTMLHeadingElement | null>(null);
  const previousStep = useRef(draft.step);

  const session = sessionState.session;
  const sessionCheckFailed = sessionState.stale && !session && !sessionState.loading;
  const availability = workerExpenseAvailability({
    account,
    capabilities,
    startupState,
    session: session ? { state: session.state, stale: sessionState.stale } : null,
    sessionCheckFailed,
  });
  const connection = connectionState(startupState);
  const sleepNote =
    startupState === 'OFFLINE_READY' ? 'You are offline. Expenses are saved on this tablet.' : null;

  const refreshUnfinished = useCallback(async () => {
    if (account?.role !== 'worker') return;
    try {
      setUnfinished(
        await listPreparedExpenseAttempts(localDatabase, account.shopId, account.userId),
      );
    } catch {
      setUnfinished([]);
    }
  }, [account]);

  const refreshExpectedCash = useCallback(async () => {
    if (account?.role !== 'worker') return;
    try {
      const projection = await loadWorkerOperationalProjection(localDatabase, account.shopId);
      setExpectedCash({
        sessionId: projection?.cash.sessionId ?? null,
        projected: projection?.cash.projectedCurrentCashCents ?? null,
      });
    } catch {
      setExpectedCash(null);
    }
  }, [account]);

  useEffect(() => {
    const initial = window.setTimeout(() => {
      void refreshUnfinished();
      void refreshExpectedCash();
    }, 0);
    const onChanged = () => {
      void refreshUnfinished();
      void refreshExpectedCash();
    };
    window.addEventListener('avyl:projection-changed', onChanged);
    window.addEventListener('avyl:operation-enqueued', onChanged);
    return () => {
      window.clearTimeout(initial);
      window.removeEventListener('avyl:projection-changed', onChanged);
      window.removeEventListener('avyl:operation-enqueued', onChanged);
    };
  }, [refreshExpectedCash, refreshUnfinished]);

  // Restore the frozen attempt for a review that survived navigation or a reload.
  useEffect(() => {
    if (!account || !draft.attemptId || (draft.step !== 'review' && draft.step !== 'result'))
      return;
    if (attempt?.attemptId === draft.attemptId) return;
    let active = true;
    void loadExpenseAttempt(account, draft.attemptId)
      .then((row) => {
        if (!active) return;
        if (row) setAttempt(row);
        else setDraft({ ...readExpenseDraft(draftKey), step: 'category', attemptId: null });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [account, attempt?.attemptId, draft.attemptId, draft.step, draftKey, setDraft]);

  useEffect(() => {
    if (previousStep.current !== draft.step) {
      previousStep.current = draft.step;
      stepHeading.current?.focus();
    }
  }, [draft.step]);

  // Upgrade the result when the canonical outbox state changes.
  useEffect(() => {
    const result = draft.result;
    if (!account || draft.step !== 'result' || result?.kind !== 'saved_locally') return;
    let active = true;
    const refresh = () => {
      void readWorkerExpenseStatus(account, result.operationId)
        .then((next) => {
          if (!active || (next.kind !== 'accepted' && next.kind !== 'needs_owner_review')) return;
          setDraft((current) =>
            current.step === 'result' && current.result?.kind === 'saved_locally'
              ? { ...current, result: next }
              : current,
          );
        })
        .catch(() => undefined);
    };
    const channel = createCoordinationChannel((event) => {
      if (
        event.event === 'SYNC_COMPLETED' &&
        event.shopId === account.shopId &&
        event.deviceId === account.deviceId
      )
        refresh();
    });
    window.addEventListener('avyl:sync-activity-changed', refresh);
    refresh();
    return () => {
      active = false;
      window.removeEventListener('avyl:sync-activity-changed', refresh);
      channel.close();
    };
  }, [account, draft.result, draft.step, setDraft]);

  const amountCents = useMemo(() => amountTextToCents(draft.amountText), [draft.amountText]);
  const noteProblem = draft.categoryCode === 'other' ? expenseNoteProblem(draft.note) : null;

  const pressKey = useCallback(
    (key: KeypadKey) => {
      setMessage(null);
      setDraft((current) => ({ ...current, amountText: applyKeypadKey(current.amountText, key) }));
    },
    [setDraft],
  );

  const goTo = useCallback(
    (step: ExpensePageDraft['step'], patch: Partial<ExpensePageDraft> = {}) => {
      setMessage(null);
      setDraft((current) => ({ ...current, ...patch, step }));
    },
    [setDraft],
  );

  const resetDraft = useCallback(() => {
    clearExpenseDraft(draftKey);
    setAttempt(null);
    setDiscardOpen(false);
    setNoteTouched(false);
    setMessage(null);
    setDraftEntry({ key: draftKey, value: readExpenseDraft(draftKey) });
    void refreshUnfinished();
  }, [draftKey, refreshUnfinished]);

  async function beginReview() {
    if (!account || !session || !draft.categoryCode || amountCents === null) return;
    if (draft.categoryCode === 'other' && noteProblem) {
      setNoteTouched(true);
      return;
    }
    if (submitLock.current) return;
    submitLock.current = true;
    try {
      const attemptId = draft.attemptId ?? crypto.randomUUID();
      const prepared = await startExpenseReview({
        account,
        startupState,
        capabilities,
        session: { id: session.id, state: session.state, stale: sessionState.stale },
        attemptId,
        categoryCode: draft.categoryCode,
        note: normalizeExpenseNote(draft.note),
        amountCents: amountCents.toString(),
      });
      if (prepared.kind === 'blocked') {
        setMessage(prepared.message);
        return;
      }
      setAttempt(prepared.attempt);
      goTo('review', { attemptId: prepared.attempt.attemptId, result: null });
      void refreshUnfinished();
    } finally {
      submitLock.current = false;
    }
  }

  async function leaveReviewForEditing() {
    if (!account || !draft.attemptId) return goTo('amount');
    const discarded = await discardExpenseDraft(account, draft.attemptId);
    if (!discarded) {
      setMessage('This draft could not be changed. Discard it and start again.');
      return;
    }
    setAttempt(null);
    goTo(draft.categoryCode === 'other' ? 'note' : 'amount', { attemptId: null, result: null });
    void refreshUnfinished();
  }

  async function discardDraft() {
    if (account && draft.attemptId) await discardExpenseDraft(account, draft.attemptId);
    resetDraft();
  }

  async function confirm() {
    if (!account || !draft.attemptId || submitLock.current) return;
    submitLock.current = true;
    goTo('saving');
    try {
      const result = await confirmWorkerExpense({
        account,
        startupState,
        capabilities,
        attemptId: draft.attemptId,
      });
      goTo('result', { result });
      void refreshUnfinished();
    } finally {
      submitLock.current = false;
    }
  }

  async function resumeAttempt(row: ExpenseAttemptRecord) {
    setAttempt(row);
    setDraft({
      step: 'review',
      categoryCode: row.categoryCode,
      amountText: amountTextOf(row),
      note: noteOf(row),
      attemptId: row.attemptId,
      result: null,
    });
  }

  async function discardUnfinished(row: ExpenseAttemptRecord) {
    if (account) await discardExpenseDraft(account, row.attemptId);
    await refreshUnfinished();
  }

  if (!account || account.role !== 'worker') {
    return (
      <WorkerShell
        connection={connection}
        sessionLabel={sessionLabel(session?.state)}
        shopName={account?.shopName ?? 'Your shop'}
      >
        <section className="worker-expense-page">
          <p className="worker-sale-gate">Expenses are recorded from a Worker account.</p>
        </section>
      </WorkerShell>
    );
  }

  const step = draft.step;
  const frozenAmount = attempt ? formatCents(BigInt(attempt.amountCents)) : null;
  const after =
    attempt && expectedCash && expectedCash.sessionId === attempt.sessionId
      ? expectedCashAfterExpense(expectedCash.projected, attempt.amountCents)
      : null;
  const blocked =
    !availability.enabled &&
    (step === 'category' || step === 'amount' || step === 'note') &&
    !discardOpen;

  return (
    <WorkerShell
      connection={connection}
      expenseEnabled={availability.enabled}
      expenseUnavailableReason={availability.reason}
      saleEnabled={availability.enabled}
      saleUnavailableReason={
        session?.state === 'closing'
          ? 'Sales are paused while the shop is closing.'
          : 'The shop must be open before a sale can be entered.'
      }
      sessionLabel={session ? sessionLabel(session.state) : sessionLabel(undefined)}
      shopName={account.shopName || 'Your shop'}
    >
      <section
        className="worker-expense-page"
        onKeyDown={(event) => {
          if (step !== 'amount') return;
          if (/^[0-9]$/u.test(event.key)) pressKey(event.key as KeypadKey);
          else if (event.key === '.' || event.key === ',') pressKey('.');
          else if (event.key === 'Backspace') pressKey('back');
          else return;
          event.preventDefault();
        }}
      >
        <div className="worker-sale-heading">
          <Link className="worker-sale-back" to="/worker">
            <ArrowLeft aria-hidden="true" size={19} />
            Home
          </Link>
          <div>
            <p className="worker-eyebrow">CASH EXPENSE</p>
            <h1>Record expense</h1>
          </div>
          {sleepNote && (
            <p className="worker-sale-offline-note">
              <WifiOff aria-hidden="true" size={17} />
              Offline ready
            </p>
          )}
        </div>

        {blocked && (
          <div className="worker-expense-panel" role="status">
            <TriangleAlert aria-hidden="true" size={22} />
            <h2 ref={stepHeading} tabIndex={-1}>
              Expenses are paused
            </h2>
            <p>{availability.reason}</p>
            <Link className="worker-button worker-button-secondary" to="/worker">
              Back to home
            </Link>
          </div>
        )}

        {!blocked && step === 'category' && (
          <div className="worker-expense-panel">
            <h2 ref={stepHeading} tabIndex={-1}>
              What was the cash for?
            </h2>
            <p className="worker-sale-cart-help">
              For physical cash taken from the till for the shop. Buying stock? Use Receive Stock,
              not Expense.
            </p>
            <div className="worker-expense-categories" role="group" aria-label="Expense category">
              {WORKER_EXPENSE_CATEGORIES.map((category) => {
                const Icon = CATEGORY_ICONS[category.code];
                return (
                  <button
                    aria-pressed={draft.categoryCode === category.code}
                    className="worker-expense-tile"
                    key={category.code}
                    onClick={() => goTo('amount', { categoryCode: category.code })}
                    type="button"
                  >
                    <Icon aria-hidden="true" size={30} />
                    <span className="worker-expense-tile-label">{category.label}</span>
                    {CATEGORY_HELP[category.code] && <small>{CATEGORY_HELP[category.code]}</small>}
                  </button>
                );
              })}
            </div>
            {unfinished.length > 0 && (
              <div className="worker-expense-unfinished">
                <h3>Unfinished expense</h3>
                <p className="worker-muted">
                  Not saved yet. Do not take cash for these until they are saved.
                </p>
                <ul>
                  {unfinished.map((row) => (
                    <li key={row.attemptId}>
                      <span>
                        {categoryLabel(row.categoryCode)} · {formatCents(BigInt(row.amountCents))}
                      </span>
                      <button
                        className="worker-button worker-button-secondary"
                        onClick={() => void resumeAttempt(row)}
                        type="button"
                      >
                        Review
                      </button>
                      <button
                        className="worker-text-button"
                        onClick={() => void discardUnfinished(row)}
                        type="button"
                      >
                        Discard draft
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {!blocked && step === 'amount' && draft.categoryCode && (
          <div className="worker-expense-panel">
            <p className="worker-eyebrow">{categoryLabel(draft.categoryCode).toUpperCase()}</p>
            <h2 ref={stepHeading} tabIndex={-1}>
              How much cash?
            </h2>
            <p
              aria-label="Amount entered"
              aria-live="polite"
              className="worker-expense-amount"
              role="status"
            >
              {amountTextDisplay(draft.amountText)}
            </p>
            <div className="worker-expense-keypad" role="group" aria-label="Amount keypad">
              {KEYPAD.map((key) => (
                <button
                  aria-label={
                    key === 'back' ? 'Delete last digit' : key === '.' ? 'Decimal point' : key
                  }
                  className="worker-expense-key"
                  key={key}
                  onClick={() => pressKey(key)}
                  type="button"
                >
                  {key === 'back' ? <Delete aria-hidden="true" size={24} /> : key}
                </button>
              ))}
            </div>
            <button
              className="worker-text-button"
              disabled={draft.amountText === ''}
              onClick={() => pressKey('clear')}
              type="button"
            >
              Clear amount
            </button>
            {message && (
              <p className="worker-data-error" role="alert">
                {message}
              </p>
            )}
            <div className="worker-sale-result-actions">
              <button
                className="worker-button worker-button-secondary"
                onClick={() => goTo('category')}
                type="button"
              >
                Back
              </button>
              <button
                className="worker-button worker-button-primary"
                disabled={amountCents === null}
                onClick={() => (draft.categoryCode === 'other' ? goTo('note') : void beginReview())}
                type="button"
              >
                Continue
              </button>
            </div>
          </div>
        )}

        {!blocked && step === 'note' && draft.categoryCode === 'other' && (
          <div className="worker-expense-panel">
            <p className="worker-eyebrow">OTHER · {formatCents(amountCents ?? 0n)}</p>
            <h2 ref={stepHeading} tabIndex={-1}>
              Add a short note
            </h2>
            <label className="worker-expense-note">
              <span>What was the cash for?</span>
              <input
                aria-describedby="worker-expense-note-help"
                aria-invalid={noteTouched && noteProblem !== null}
                autoComplete="off"
                maxLength={EXPENSE_NOTE_MAX_LENGTH + 20}
                onChange={(event) => {
                  setNoteTouched(true);
                  setDraft((current) => ({ ...current, note: event.target.value }));
                }}
                type="text"
                value={draft.note}
              />
            </label>
            <p className="worker-muted" id="worker-expense-note-help">
              Do not enter personal or card details. Up to {EXPENSE_NOTE_MAX_LENGTH} characters.
            </p>
            {noteTouched && noteProblem && (
              <p className="worker-data-error" role="alert">
                {noteProblemCopy(noteProblem)}
              </p>
            )}
            {message && (
              <p className="worker-data-error" role="alert">
                {message}
              </p>
            )}
            <div className="worker-sale-result-actions">
              <button
                className="worker-button worker-button-secondary"
                onClick={() => goTo('amount')}
                type="button"
              >
                Back
              </button>
              <button
                className="worker-button worker-button-primary"
                disabled={noteProblem !== null}
                onClick={() => void beginReview()}
                type="button"
              >
                Review
              </button>
            </div>
          </div>
        )}

        {step === 'review' && attempt && (
          <div className="worker-expense-panel">
            <p className="worker-eyebrow">REVIEW</p>
            <h2 ref={stepHeading} tabIndex={-1}>
              Check before you take cash.
            </h2>
            <dl className="worker-expense-summary">
              <div>
                <dt>Category</dt>
                <dd>{categoryLabel(attempt.categoryCode)}</dd>
              </div>
              {attempt.categoryCode === 'other' && (
                <div>
                  <dt>Note</dt>
                  <dd>{noteOf(attempt)}</dd>
                </div>
              )}
              <div>
                <dt>Cash amount</dt>
                <dd className="worker-expense-review-amount">{frozenAmount}</dd>
              </div>
            </dl>
            <div className="worker-sale-warning" role="note">
              <TriangleAlert aria-hidden="true" size={19} />
              <span>Do not take cash from the till until this expense is saved.</span>
            </div>
            {after?.negative && (
              <div className="worker-sale-warning" role="status">
                <TriangleAlert aria-hidden="true" size={19} />
                <span>
                  Expected cash would be {formatCents(after.cents)} after this expense. Check the
                  till and tell the Owner.
                </span>
              </div>
            )}
            {!availability.enabled && (
              <p className="worker-data-error" role="alert">
                {availability.reason} This expense cannot be saved now. Discard it.
              </p>
            )}
            {message && (
              <p className="worker-data-error" role="alert">
                {message}
              </p>
            )}
            <div className="worker-sale-result-actions">
              <button
                className="worker-button worker-button-secondary"
                onClick={() => void leaveReviewForEditing()}
                type="button"
              >
                Change
              </button>
              <button
                className="worker-button worker-button-secondary"
                onClick={() => setDiscardOpen(true)}
                type="button"
              >
                Discard draft
              </button>
              <button
                className="worker-button worker-button-primary"
                disabled={!availability.enabled}
                onClick={() => void confirm()}
                type="button"
              >
                Save first, then take cash
              </button>
            </div>
          </div>
        )}

        {step === 'saving' && (
          <div className="worker-expense-panel" role="status">
            <h2 ref={stepHeading} tabIndex={-1}>
              Saving…
            </h2>
            <p>Do not take cash from the till yet.</p>
          </div>
        )}

        {step === 'result' && draft.result && (
          <div className="worker-expense-panel worker-sale-result" aria-live="polite">
            {draft.result.kind === 'not_saved' ? (
              <>
                <TriangleAlert aria-hidden="true" size={26} />
                <h2 ref={stepHeading} tabIndex={-1}>
                  Expense not saved
                </h2>
                <p>{draft.result.message}</p>
                <div className="worker-sale-result-actions">
                  {draft.result.retrySameAttempt && (
                    <button
                      className="worker-button worker-button-primary"
                      onClick={() => goTo('review')}
                      type="button"
                    >
                      Back to review
                    </button>
                  )}
                  <button
                    className="worker-button worker-button-secondary"
                    onClick={() => void discardDraft()}
                    type="button"
                  >
                    Discard draft
                  </button>
                </div>
              </>
            ) : draft.result.kind === 'needs_owner_review' ? (
              <>
                <TriangleAlert aria-hidden="true" size={26} />
                <h2 ref={stepHeading} tabIndex={-1}>
                  Needs Owner review
                </h2>
                <p>Do not record this expense again.</p>
                <p className="worker-muted">{expenseReviewReason(draft.result.reasonCode)}</p>
                <div className="worker-sale-result-actions">
                  <Link className="worker-button worker-button-primary" to="/worker">
                    Done
                  </Link>
                </div>
              </>
            ) : (
              <>
                <CircleCheck aria-hidden="true" size={26} />
                <h2 ref={stepHeading} tabIndex={-1}>
                  {draft.result.kind === 'accepted'
                    ? 'Expense recorded'
                    : startupState === 'OFFLINE_READY'
                      ? 'Saved on this tablet'
                      : 'Expense saved'}
                </h2>
                {draft.result.kind === 'accepted' ? (
                  <p>Recorded by shop system.</p>
                ) : startupState === 'OFFLINE_READY' ? (
                  <p>
                    Saved on this tablet. You may take {frozenAmount ?? 'the cash'} from the till.
                    Waiting to sync.
                  </p>
                ) : (
                  <p>Expense saved — you may take {frozenAmount ?? 'the cash'} from the till.</p>
                )}
                {draft.result.kind === 'saved_locally' && (
                  <p className="worker-muted">Saved on this tablet · Waiting to sync</p>
                )}
                {after?.negative && (
                  <div className="worker-sale-warning" role="status">
                    <TriangleAlert aria-hidden="true" size={19} />
                    <span>
                      Expected cash is now {formatCents(after.cents)}. Check the till and tell the
                      Owner.
                    </span>
                  </div>
                )}
                <div className="worker-sale-result-actions">
                  <button
                    className="worker-button worker-button-secondary"
                    onClick={resetDraft}
                    type="button"
                  >
                    <HandCoins aria-hidden="true" size={18} />
                    Record another expense
                  </button>
                  <Link className="worker-button worker-button-primary" to="/worker">
                    <Check aria-hidden="true" size={18} />
                    Done
                  </Link>
                </div>
              </>
            )}
          </div>
        )}

        {discardOpen && (
          <div className="worker-dialog-backdrop">
            <section
              aria-labelledby="worker-expense-discard-title"
              aria-modal="true"
              className="worker-dialog"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setDiscardOpen(false);
                }
              }}
              role="dialog"
            >
              <h2 id="worker-expense-discard-title">Discard this draft?</h2>
              <p>Nothing has been saved. This expense will be removed from the tablet.</p>
              <div className="worker-dialog-actions">
                <button
                  autoFocus
                  className="worker-button worker-button-secondary"
                  onClick={() => setDiscardOpen(false)}
                  type="button"
                >
                  Keep draft
                </button>
                <button
                  className="worker-button worker-button-primary"
                  onClick={() => void discardDraft()}
                  type="button"
                >
                  Discard draft
                </button>
              </div>
            </section>
          </div>
        )}
      </section>
    </WorkerShell>
  );
}
