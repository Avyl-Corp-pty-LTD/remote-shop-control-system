import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, LoaderCircle, Search, TriangleAlert } from 'lucide-react';
import { formatCents } from '@avyl/domain';
import { Link } from 'react-router-dom';
import { useAccess } from '../../auth/useAccess';
import {
  readWorkerCreditPosition,
  searchWorkerCreditCustomers,
  type WorkerCreditCustomer,
  type WorkerCreditPosition,
} from '../../features/sales/credit-client';
import { useShopSession } from '../../features/sessions/useShopSession';
import {
  checkWorkerCreditRepayment,
  clearWorkerCreditRepaymentDraft,
  prepareWorkerCreditRepayment,
  readWorkerCreditRepaymentDraft,
  recordWorkerCreditRepayment,
  type WorkerCreditRepaymentDraft,
  type WorkerCreditRepaymentResult,
} from '../../features/credit/worker-credit-repayment-client';
import {
  repaymentAmountProblem,
  repaymentAmountToCents,
  repaymentResultMessage,
} from '../../features/credit/worker-repayment-domain';
import { WorkerShell } from './WorkerShell';

function sessionLabel(state: string | undefined): string {
  if (state === 'active') return 'Shop open';
  if (state === 'closing') return 'Closing in progress';
  if (state === 'open') return 'Shop preparing to open';
  return 'Shop closed';
}

function resultHeading(result: WorkerCreditRepaymentResult): string {
  if (result.kind === 'recorded') return 'Credit repayment recorded';
  if (result.kind === 'rejected') return 'Credit repayment rejected';
  if (result.kind === 'blocked') return 'Credit repayment needs attention';
  return 'Credit repayment outcome unknown';
}

export default function WorkerCreditRepaymentPage() {
  const { account, startupState, capabilities } = useAccess();
  const sessionState = useShopSession({ includeClosed: true });
  const session = sessionState.session;
  const onlineActive = Boolean(
    account?.role === 'worker' &&
    startupState === 'ONLINE_READY' &&
    capabilities.canCreateOfflineOperation &&
    session?.state === 'active' &&
    !sessionState.stale,
  );
  const [searchText, setSearchText] = useState('');
  const [customers, setCustomers] = useState<readonly WorkerCreditCustomer[]>([]);
  const [selected, setSelected] = useState<WorkerCreditCustomer | null>(null);
  const [position, setPosition] = useState<WorkerCreditPosition | null>(null);
  const [amountText, setAmountText] = useState('');
  const [draft, setDraft] = useState<WorkerCreditRepaymentDraft | null>(null);
  const [result, setResult] = useState<WorkerCreditRepaymentResult | null>(null);
  const [updatedOutstanding, setUpdatedOutstanding] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [positionLoading, setPositionLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const accountRef = useRef(account);
  const accountKey = account?.role === 'worker' ? `${account.shopId}:${account.userId}` : null;
  const [draftLoadedFor, setDraftLoadedFor] = useState<string | null>(null);
  const loadingDraft = Boolean(accountKey && draftLoadedFor !== accountKey);
  const [message, setMessage] = useState<string | null>(null);
  const submitLock = useRef(false);

  useEffect(() => {
    accountRef.current = account;
  }, [account]);

  const refreshPosition = useCallback(async (customerId: string) => {
    const shopId = accountRef.current?.shopId;
    if (!shopId) return null;
    try {
      const next = await readWorkerCreditPosition(shopId, customerId);
      setPosition(next);
      return next;
    } catch {
      setMessage(
        'The repayment result is saved, but the updated balance could not be loaded. Check the balance again before another credit transaction.',
      );
      return null;
    }
  }, []);

  const showResult = useCallback(
    async (next: WorkerCreditRepaymentResult, repaymentDraft: WorkerCreditRepaymentDraft) => {
      setResult(next);
      if (next.kind === 'recorded') {
        const current = await refreshPosition(repaymentDraft.customer.id);
        setUpdatedOutstanding(current?.outstandingCents ?? null);
      }
    },
    [refreshPosition],
  );

  useEffect(() => {
    if (!accountKey) return;
    const currentAccount = accountRef.current;
    if (!currentAccount || currentAccount.role !== 'worker') return;
    let active = true;
    void readWorkerCreditRepaymentDraft(currentAccount)
      .then(async (saved) => {
        if (!active) return;
        if (!saved) return;
        setDraft(saved);
        setSelected({
          customerId: saved.customer.id,
          name: saved.customer.name,
          surname: saved.customer.surname,
          phone: null,
        });
        await refreshPosition(saved.customer.id);
        if (!active) return;
        if (saved.state === 'recorded') {
          const recorded: WorkerCreditRepaymentResult = {
            kind: 'recorded',
            operationId: saved.envelope.operationId,
            repaymentId: String(saved.envelope.payload.repaymentId),
          };
          await showResult(recorded, saved);
        } else if (saved.state === 'rejected') {
          setResult({
            kind: 'rejected',
            operationId: saved.envelope.operationId,
            code: saved.resultCode ?? 'rejected',
          });
        } else if (saved.state === 'submitted' || saved.state === 'uncertain') {
          const checked = await checkWorkerCreditRepayment(currentAccount, saved);
          await showResult(checked, saved);
        }
      })
      .catch(() =>
        setMessage(
          'This tablet could not check its saved repayment. Do not enter it again; ask the Owner to check the customer account.',
        ),
      )
      .finally(() => {
        if (active) setDraftLoadedFor(accountKey);
      });
    return () => {
      active = false;
    };
  }, [accountKey, refreshPosition, showResult]);

  async function searchCustomers(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!account || !onlineActive || searchText.trim().length < 2) return;
    setSearching(true);
    setMessage(null);
    setSelected(null);
    setPosition(null);
    try {
      setCustomers(await searchWorkerCreditCustomers(account.shopId, searchText));
    } catch {
      setCustomers([]);
      setMessage('Customers could not be checked. Connect to the internet and try again.');
    } finally {
      setSearching(false);
    }
  }

  async function chooseCustomer(customer: WorkerCreditCustomer) {
    if (!account || draft || !onlineActive) return;
    setSelected(customer);
    setPosition(null);
    setPositionLoading(true);
    setMessage(null);
    try {
      setPosition(await readWorkerCreditPosition(account.shopId, customer.customerId));
    } catch {
      setMessage(
        'This customer’s balance could not be checked. Try again before accepting a repayment.',
      );
    } finally {
      setPositionLoading(false);
    }
  }

  async function prepareReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!account || !session || !selected || !position || !onlineActive || draft) return;
    let amountCents: string;
    try {
      amountCents = repaymentAmountToCents(amountText);
    } catch {
      setMessage(repaymentAmountProblem(amountText));
      return;
    }
    if (BigInt(amountCents) > BigInt(position.outstandingCents)) {
      setMessage(
        'The repayment cannot be more than the outstanding debt. Check the balance again.',
      );
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const prepared = await prepareWorkerCreditRepayment({
        account,
        startupState,
        capabilities,
        session: { id: session.id, state: session.state, stale: sessionState.stale },
        customer: {
          customerId: selected.customerId,
          name: selected.name,
          surname: selected.surname,
        },
        amountCents,
      });
      setDraft(prepared);
    } catch {
      const saved = await readWorkerCreditRepaymentDraft(account).catch(() => null);
      if (saved) {
        setDraft(saved);
        setSelected({
          customerId: saved.customer.id,
          name: saved.customer.name,
          surname: saved.customer.surname,
          phone: null,
        });
        setMessage(
          'A repayment is already saved for this account. Check or finish that same repayment first.',
        );
      } else {
        setMessage(
          'The repayment could not be prepared safely. No repayment was sent. Check the shop session and try again.',
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function confirmRepayment() {
    if (!account || !session || !draft || submitLock.current) return;
    submitLock.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const next = await recordWorkerCreditRepayment({
        account,
        startupState,
        capabilities,
        session: { id: session.id, state: session.state, stale: sessionState.stale },
        draft,
      });
      await showResult(next, draft);
      if (next.kind === 'rejected') setMessage(repaymentResultMessage(next.code));
      if (next.kind === 'uncertain')
        setMessage(
          'Do not record this repayment again or take another payment. Check or retry this same saved repayment when the connection is ready.',
        );
      if (next.kind === 'blocked') setMessage(next.message);
    } finally {
      submitLock.current = false;
      setBusy(false);
    }
  }

  async function checkOrRetrySameRepayment() {
    if (!account || !draft || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const checked = await checkWorkerCreditRepayment(account, draft);
      if (checked.kind !== 'uncertain') {
        await showResult(checked, draft);
        if (checked.kind === 'rejected') setMessage(repaymentResultMessage(checked.code));
        return;
      }
      if (!onlineActive || !session || session.id !== draft.sessionId) {
        setResult(checked);
        setMessage(
          'The same shop session is not active. This repayment remains saved; ask the Owner to check its outcome.',
        );
        return;
      }
      const retried = await recordWorkerCreditRepayment({
        account,
        startupState,
        capabilities,
        session: { id: session.id, state: session.state, stale: sessionState.stale },
        draft,
      });
      await showResult(retried, draft);
      if (retried.kind === 'rejected') setMessage(repaymentResultMessage(retried.code));
      if (retried.kind === 'uncertain')
        setMessage(
          'The outcome is still unknown. Keep the cash aside and ask the Owner to check this same repayment. Do not enter it again.',
        );
      if (retried.kind === 'blocked') setMessage(retried.message);
    } finally {
      setBusy(false);
    }
  }

  async function cancelUnsentReview() {
    if (!account || !draft || draft.state !== 'ready') return;
    await clearWorkerCreditRepaymentDraft(account);
    setDraft(null);
    setSelected(null);
    setPosition(null);
    setAmountText('');
    setResult(null);
  }

  async function startAnotherRepayment() {
    if (!account || (result?.kind !== 'recorded' && result?.kind !== 'rejected')) return;
    await clearWorkerCreditRepaymentDraft(account);
    setDraft(null);
    setResult(null);
    setUpdatedOutstanding(null);
    setSelected(null);
    setPosition(null);
    setCustomers([]);
    setSearchText('');
    setAmountText('');
  }

  const amountProblem = repaymentAmountProblem(amountText);
  const overOutstanding = Boolean(
    amountProblem === null &&
    position &&
    BigInt(repaymentAmountToCents(amountText)) > BigInt(position.outstandingCents),
  );
  const recoveryLocked = Boolean(draft && draft.state !== 'ready' && result?.kind !== 'recorded');
  const sessionStatus = sessionState.stale
    ? 'Shop status unavailable'
    : sessionLabel(session?.state);
  const unavailableReason =
    startupState !== 'ONLINE_READY'
      ? 'Credit repayments need an internet connection. Nothing is saved offline.'
      : sessionState.loading || sessionState.stale
        ? 'Wait until the shop session has been checked.'
        : session?.state !== 'active'
          ? 'The shop must be actively trading before a repayment can be recorded.'
          : 'Credit repayment is unavailable for this account.';

  return (
    <WorkerShell
      connection={
        startupState === 'ONLINE_READY'
          ? 'online'
          : startupState === 'OFFLINE_READY'
            ? 'offline'
            : 'checking'
      }
      roleLabel="Worker"
      sessionLabel={sessionStatus}
      shopName={account?.shopName ?? 'Shop'}
      repaymentEnabled={onlineActive && !recoveryLocked}
      repaymentUnavailableReason={
        recoveryLocked
          ? 'Finish checking the saved repayment before starting another.'
          : unavailableReason
      }
    >
      <div className="worker-home worker-repayment-page">
        <div className="worker-page-heading">
          <p className="worker-eyebrow">CUSTOMER PAYMENTS</p>
          <h1>Record Credit Repayment</h1>
          <p>Record cash paid toward a customer’s existing credit debt.</p>
        </div>

        {loadingDraft ? (
          <p role="status">Checking saved repayment…</p>
        ) : result ? (
          <section
            aria-labelledby="worker-repayment-result-title"
            className="worker-expense-secondary-action"
          >
            <div>
              <h2 id="worker-repayment-result-title">{resultHeading(result)}</h2>
              {result.kind === 'recorded' ? (
                <>
                  <p>
                    {selected?.name} {selected?.surname} · {formatCents(draft?.amountCents ?? '0')}{' '}
                    cash recorded.
                  </p>
                  {updatedOutstanding !== null ? (
                    <p>
                      <strong>
                        Updated outstanding balance: {formatCents(updatedOutstanding)}
                      </strong>
                    </p>
                  ) : (
                    <p>
                      The repayment is recorded. Refresh the balance before another credit
                      transaction.
                    </p>
                  )}
                </>
              ) : result.kind === 'rejected' ? (
                <p>{repaymentResultMessage(result.code)}</p>
              ) : result.kind === 'uncertain' ? (
                <p>
                  Do not enter this repayment again or take another payment. The saved operation
                  identity is {result.operationId}.
                </p>
              ) : (
                <p>{result.message}</p>
              )}
            </div>
            {result.kind === 'recorded' ? (
              <div className="worker-repayment-result-actions">
                <button
                  className="worker-button worker-button-primary"
                  onClick={() => void startAnotherRepayment()}
                  type="button"
                >
                  Record another repayment
                </button>
                <Link className="worker-button worker-button-secondary" to="/worker">
                  Home
                </Link>
              </div>
            ) : result.kind === 'rejected' ? (
              <div className="worker-repayment-result-actions">
                <button
                  className="worker-button worker-button-primary"
                  onClick={() => void startAnotherRepayment()}
                  type="button"
                >
                  Start another repayment
                </button>
                <Link className="worker-button worker-button-secondary" to="/worker">
                  Home
                </Link>
              </div>
            ) : result.kind === 'uncertain' && draft ? (
              <div className="worker-repayment-result-actions">
                <button
                  className="worker-button worker-button-primary"
                  disabled={busy || startupState !== 'ONLINE_READY'}
                  onClick={() => void checkOrRetrySameRepayment()}
                  type="button"
                >
                  Check or retry this same repayment
                </button>
                <Link className="worker-button worker-button-secondary" to="/worker">
                  Home
                </Link>
              </div>
            ) : (
              <Link className="worker-button worker-button-secondary" to="/worker">
                Home
              </Link>
            )}
          </section>
        ) : draft ? (
          <section
            aria-labelledby="worker-repayment-review-title"
            className="worker-expense-secondary-action"
          >
            <div>
              <h2 id="worker-repayment-review-title">Review repayment</h2>
              <dl className="worker-repayment-review">
                <div>
                  <dt>Customer</dt>
                  <dd>
                    {draft.customer.name} {draft.customer.surname}
                  </dd>
                </div>
                <div>
                  <dt>Outstanding before payment</dt>
                  <dd>{position ? formatCents(position.outstandingCents) : 'Checking…'}</dd>
                </div>
                <div>
                  <dt>Repayment amount</dt>
                  <dd>{formatCents(draft.amountCents)}</dd>
                </div>
                <div>
                  <dt>Payment method</dt>
                  <dd>Cash</dd>
                </div>
              </dl>
              <p>
                Count and receive this cash before recording it. A recorded cash repayment is added
                to this shop session’s till total.
              </p>
              {draft.state === 'ready' && !onlineActive && (
                <p role="status">{unavailableReason} This review remains saved on this tablet.</p>
              )}
              {message && <p role="alert">{message}</p>}
            </div>
            <div className="worker-repayment-result-actions">
              {draft.state === 'ready' ? (
                <>
                  <button
                    className="worker-button worker-button-primary"
                    disabled={busy || !onlineActive || !position}
                    onClick={() => void confirmRepayment()}
                    type="button"
                  >
                    {busy ? 'Recording…' : 'Confirm and record repayment'}
                  </button>
                  <button
                    className="worker-text-button"
                    disabled={busy}
                    onClick={() => void cancelUnsentReview()}
                    type="button"
                  >
                    Change customer or amount
                  </button>
                </>
              ) : (
                <button
                  className="worker-button worker-button-primary"
                  disabled={busy || startupState !== 'ONLINE_READY'}
                  onClick={() => void checkOrRetrySameRepayment()}
                  type="button"
                >
                  Check or retry this same repayment
                </button>
              )}
              <Link className="worker-button worker-button-secondary" to="/worker">
                Home
              </Link>
            </div>
          </section>
        ) : (
          <>
            {!onlineActive && (
              <p className="worker-data-error" role="status">
                {unavailableReason}
              </p>
            )}
            {startupState === 'ONLINE_READY' && session?.state === 'active' && (
              <p className="worker-muted">
                Only cash repayments are available here. Card repayments need a separate terminal
                reconciliation workflow.
              </p>
            )}
            <section
              aria-labelledby="worker-repayment-customer-title"
              className="worker-expense-secondary-action"
            >
              <div>
                <h2 id="worker-repayment-customer-title">Find the customer</h2>
                <form
                  className="worker-repayment-search"
                  onSubmit={(event) => void searchCustomers(event)}
                >
                  <label htmlFor="worker-repayment-search">Customer name or phone</label>
                  <div>
                    <input
                      id="worker-repayment-search"
                      autoComplete="off"
                      maxLength={80}
                      onChange={(event) => setSearchText(event.currentTarget.value)}
                      value={searchText}
                    />
                    <button
                      className="worker-button worker-button-secondary"
                      disabled={!onlineActive || searching || searchText.trim().length < 2}
                      type="submit"
                    >
                      {searching ? (
                        <LoaderCircle aria-hidden="true" className="worker-spin" size={18} />
                      ) : (
                        <Search aria-hidden="true" size={18} />
                      )}
                      Search
                    </button>
                  </div>
                </form>
                {customers.length > 0 && (
                  <ul
                    className="worker-repayment-customer-list"
                    aria-label="Customer search results"
                  >
                    {customers.map((customer) => (
                      <li key={customer.customerId}>
                        <button
                          className="worker-repayment-customer-choice"
                          disabled={!onlineActive || positionLoading}
                          onClick={() => void chooseCustomer(customer)}
                          type="button"
                        >
                          <span>
                            {customer.name} {customer.surname}
                          </span>
                          <span>Select</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {customers.length === 0 && searchText.trim().length >= 2 && !searching && (
                  <p role="status">No matching customers were found.</p>
                )}
                {selected && (
                  <div className="worker-repayment-selected">
                    <p>
                      <strong>
                        {selected.name} {selected.surname}
                      </strong>
                    </p>
                    {positionLoading ? (
                      <p role="status">Checking outstanding debt…</p>
                    ) : position ? (
                      <p>
                        Outstanding debt: <strong>{formatCents(position.outstandingCents)}</strong>
                      </p>
                    ) : (
                      <p>Balance unavailable. Search and select the customer again.</p>
                    )}
                  </div>
                )}
                {position && BigInt(position.outstandingCents) === 0n && (
                  <p role="status">This customer has no outstanding debt to repay.</p>
                )}
              </div>
              {selected && position && BigInt(position.outstandingCents) > 0n && (
                <form
                  className="worker-repayment-amount"
                  onSubmit={(event) => void prepareReview(event)}
                >
                  <label htmlFor="worker-repayment-amount">Repayment amount (R)</label>
                  <input
                    id="worker-repayment-amount"
                    autoComplete="off"
                    inputMode="decimal"
                    maxLength={22}
                    onChange={(event) => {
                      setAmountText(event.currentTarget.value);
                      setMessage(null);
                    }}
                    value={amountText}
                  />
                  {amountText && amountProblem && <p role="alert">{amountProblem}</p>}
                  {overOutstanding && (
                    <p role="alert">
                      The amount cannot be more than {formatCents(position.outstandingCents)}{' '}
                      outstanding.
                    </p>
                  )}
                  <button
                    className="worker-button worker-button-primary"
                    disabled={
                      !onlineActive ||
                      positionLoading ||
                      busy ||
                      !amountText ||
                      amountProblem !== null ||
                      overOutstanding
                    }
                    type="submit"
                  >
                    Review repayment
                  </button>
                </form>
              )}
              {message && <p role="alert">{message}</p>}
              {!selected && !searching && customers.length === 0 && (
                <p>
                  Choose the customer carefully. Their outstanding balance is checked from the
                  shop’s credit ledger.
                </p>
              )}
            </section>
          </>
        )}

        <p className="worker-repayment-safety">
          <TriangleAlert aria-hidden="true" size={18} /> Repayments change the customer’s credit
          balance and, for cash, the shop session’s till total.
        </p>
        <Link className="worker-text-button worker-repayment-back" to="/worker">
          <ArrowLeft aria-hidden="true" size={17} /> Back to Home
        </Link>
      </div>
    </WorkerShell>
  );
}
