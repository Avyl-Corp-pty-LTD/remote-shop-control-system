import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getSupabaseClient } from '../../data/remote/client';
import {
  OPENING_CASH_UNCONFIRMED,
  openingCashView,
  parseOpeningCash,
  recordOpeningCash,
  type OpeningCashReadiness,
  type OpeningCashSession,
} from './opening-cash';
import { cashBasisSourceLabel } from './cash-presentation';
import { StatePanel, WorkspacePanel } from './owner-workspace-ui';

/*
 * Shop Cash → Movements: the actions an Owner takes on the till. Overview only reports; every action
 * that changes cash lives here. Nothing in this file is a financial writer of its own: opening cash uses
 * the server's record_opening_cash_float through opening-cash.ts, and the cash-out actions are the
 * existing expense and custody forms further down the page.
 */

function useOpeningCashReadiness(shopId: string): {
  readonly readiness: OpeningCashReadiness;
  readonly retry: () => void;
} {
  const query = useQuery({
    queryKey: ['owner-opening-cash-readiness', shopId],
    enabled: shopId !== '',
    retry: 1,
    queryFn: async () => {
      const client = getSupabaseClient();
      if (client.kind !== 'ready') throw new Error('unavailable');
      const { data, error } = await client.client.rpc('luna_owner_setup_readiness_v1', {
        p_shop_id: shopId,
      });
      if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('unavailable');
      }
      const recorded = (data as Record<string, unknown>).openingFloatRecorded;
      if (typeof recorded !== 'boolean') throw new Error('unavailable');
      return recorded;
    },
  });
  const readiness: OpeningCashReadiness = query.isError
    ? { kind: 'failed' }
    : query.data === undefined
      ? { kind: 'loading' }
      : { kind: 'loaded', recorded: query.data };
  return { readiness, retry: () => void query.refetch() };
}

export function OwnerOpeningCashPanel({
  shopId,
  session,
  basisSource,
  cashStarted,
  online,
  ensureSession,
  onRecorded,
}: {
  readonly shopId: string;
  readonly session: OpeningCashSession;
  /** The cash summary's basis source for the current session, for display only. */
  readonly basisSource: string | null | undefined;
  /** Cash activity already visible in the cash summary (see cashAlreadyStarted). */
  readonly cashStarted: boolean;
  readonly online: boolean;
  /** Opens a not-yet-trading setup session when there is none. Never starts trading. */
  readonly ensureSession: () => Promise<
    | { readonly ok: true; readonly sessionId: string }
    | { readonly ok: false; readonly message: string }
  >;
  /** Re-reads the cash figures. Resolves false when the re-read failed. */
  readonly onRecorded: () => Promise<boolean>;
}) {
  const ids = useId();
  const queryClient = useQueryClient();
  const { readiness, retry } = useOpeningCashReadiness(shopId);
  const [amount, setAmount] = useState('');
  const [stage, setStage] = useState<'edit' | 'confirm'>('edit');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ display: string; refreshed: boolean } | null>(null);
  // Once the server has said cash already exists, the form stays withdrawn until a refresh.
  const [serverSaysCashStarted, setServerSaysCashStarted] = useState(false);
  const alive = useRef(true);
  const confirmRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // Moving to the confirmation step must move keyboard and screen-reader focus with it.
  useEffect(() => {
    if (stage === 'confirm') confirmRef.current?.focus();
  }, [stage]);

  const parsed = parseOpeningCash(amount);
  const view = openingCashView({
    readiness,
    session,
    cashStarted: cashStarted || serverSaysCashStarted,
  });

  function review(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    if (!online) {
      setError('Connect to the internet to set opening cash.');
      return;
    }
    setStage('confirm');
  }

  async function confirm() {
    if (!parsed.ok || busy) return;
    setBusy(true);
    setError(null);
    try {
      const client = getSupabaseClient();
      if (!online || client.kind !== 'ready') {
        setError('Connect to the internet to set opening cash.');
        setStage('edit');
        return;
      }
      let sessionId: string | null = session.kind === 'state' ? session.sessionId : null;
      if (sessionId === null) {
        const prepared = await ensureSession();
        if (!prepared.ok) {
          setError(prepared.message);
          setStage('edit');
          return;
        }
        sessionId = prepared.sessionId;
      }
      const outcome = await recordOpeningCash(client.client, {
        shopId,
        sessionId,
        cents: parsed.cents,
      });
      if (!alive.current) return;
      if (outcome.kind === 'recorded') {
        // The server accepted it. A failed re-read afterwards must never make that look like a failure.
        setDone({ display: parsed.display, refreshed: true });
        void queryClient.invalidateQueries({ queryKey: ['owner-opening-cash-readiness', shopId] });
        const refreshed = await onRecorded().catch(() => false);
        if (alive.current) setDone({ display: parsed.display, refreshed });
        return;
      }
      if (outcome.kind === 'refused' && outcome.reason === 'cash_already_started') {
        setServerSaysCashStarted(true);
      }
      setError(outcome.message);
      setStage('edit');
      if (outcome.kind === 'refused') retry();
    } catch {
      if (alive.current) {
        setError(OPENING_CASH_UNCONFIRMED);
        setStage('edit');
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  let body: ReactNode;
  if (done) {
    body = (
      <>
        <p className="luna-cash-opening-result" role="status">
          Opening cash set to <strong>{done.display}</strong>. It is protected and cannot be
          changed.
        </p>
        {!done.refreshed && (
          <p className="luna-cash-opening-warning" role="status">
            Opening cash was recorded, but LUNA could not refresh the figures on this page. Refresh
            the page to see the updated cash position.
          </p>
        )}
      </>
    );
  } else if (view.kind === 'checking') {
    body = (
      <p className="luna-fp-muted" role="status">
        Checking whether opening cash has been set…
      </p>
    );
  } else if (view.kind === 'unavailable') {
    body = (
      <StatePanel
        kind="failure"
        title="Opening cash status unavailable"
        action={
          <button className="luna-ws-button" onClick={retry} type="button">
            Try again
          </button>
        }
      >
        LUNA could not tell whether opening cash has been set, so it is not offering to set it. Try
        again when you are connected.
      </StatePanel>
    );
  } else if (view.kind === 'recorded') {
    body = (
      <p className="luna-cash-opening-result">
        Opening cash is set for this shop. It is protected and cannot be changed.
        {basisSource
          ? ` For this session, the cash basis is: ${cashBasisSourceLabel(basisSource)}.`
          : ''}
      </p>
    );
  } else if (view.kind === 'not_allowed') {
    body = <p className="luna-fp-muted">{view.message}</p>;
  } else {
    body = (
      <form className="luna-cash-opening-form" noValidate onSubmit={review}>
        <div className="luna-cash-opening-field">
          <label htmlFor={`${ids}-amount`}>Cash in the till (R)</label>
          <div className="luna-cash-opening-input">
            <span aria-hidden="true">R</span>
            <input
              aria-describedby={`${ids}-hint${error ? ` ${ids}-error` : ''}`}
              aria-invalid={error ? true : undefined}
              autoComplete="off"
              disabled={stage === 'confirm' || busy}
              id={`${ids}-amount`}
              inputMode="decimal"
              onChange={(event) => {
                setAmount(event.target.value);
                setError(null);
              }}
              placeholder="0.00"
              value={amount}
            />
          </div>
          <p className="luna-fp-muted" id={`${ids}-hint`}>
            Count the cash in the till before trading starts. Enter 0.00 if the till is empty. This
            is not a cash count, a deposit, an expense or a sale.
          </p>
        </div>
        {error && (
          <p className="luna-cash-opening-error" id={`${ids}-error`} role="alert">
            {error}
          </p>
        )}
        {stage === 'edit' ? (
          <button
            className="luna-ws-button luna-ws-button-primary"
            disabled={!online || busy}
            type="submit"
          >
            Set opening cash
          </button>
        ) : (
          <div
            aria-label="Confirm opening cash"
            className="luna-cash-opening-confirm"
            ref={confirmRef}
            role="group"
            tabIndex={-1}
          >
            <p>
              Set opening cash to <strong>{parsed.ok ? parsed.display : ''}</strong>? It can only be
              set once and cannot be changed afterwards.
            </p>
            <div className="luna-fp-actions">
              <button
                className="luna-ws-button luna-ws-button-primary"
                disabled={busy}
                onClick={() => void confirm()}
                type="button"
              >
                {busy ? 'Setting…' : 'Confirm opening cash'}
              </button>
              <button
                className="luna-ws-button"
                disabled={busy}
                onClick={() => setStage('edit')}
                type="button"
              >
                Change amount
              </button>
            </div>
          </div>
        )}
        {!online && (
          <p className="luna-fp-muted" role="status">
            You are offline. Setting opening cash needs a connection.
          </p>
        )}
      </form>
    );
  }

  return (
    <WorkspacePanel
      className="luna-cash-opening"
      description="The cash in the till before trading starts. Set once for the shop."
      id="cash-opening"
      title="Opening cash"
    >
      {body}
    </WorkspacePanel>
  );
}

// ---------------------------------------------------------------------------
// Which action fits what happened

function AnchorLink({ to, children }: { readonly to: string; readonly children: ReactNode }) {
  return (
    <a
      className="luna-cash-guide-link"
      href={`#${to}`}
      onClick={(event) => {
        const target = document.getElementById(to);
        if (!target) return;
        event.preventDefault();
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }}
    >
      {children}
    </a>
  );
}

export function CashRecordGuide() {
  return (
    <WorkspacePanel
      className="luna-cash-guide"
      description="Pick the action that matches what happened. Each is recorded differently, so your till, expenses and sales stay accurate."
      id="cash-guide"
      title="What do you want to record?"
    >
      <h3 className="luna-cash-guide-group">Starting cash</h3>
      <ul className="luna-cash-guide-list">
        <li>
          <strong>Set opening cash</strong>
          <span>
            The cash in the till before trading starts. Set once, and only before the first cash is
            recorded.
          </span>
          <AnchorLink to="cash-opening">Opening cash</AnchorLink>
        </li>
      </ul>
      <h3 className="luna-cash-guide-group">Cash into the till</h3>
      <ul className="luna-cash-guide-list">
        <li data-availability="unavailable">
          <strong>
            Add cash to the till <em>Not available yet</em>
          </strong>
          <span>
            LUNA has no separate record for cash you put into the till yourself. Do not record it as
            a sale or an expense: that would overstate your sales or expenses.
          </span>
        </li>
      </ul>
      <h3 className="luna-cash-guide-group">Cash out of the till</h3>
      <ul className="luna-cash-guide-list">
        <li>
          <strong>Expense paid from the till</strong>
          <span>A business cost paid in cash. Reduces expected cash and counts as an expense.</span>
          <AnchorLink to="cash-till-expense">Record an expense</AnchorLink>
        </li>
        <li>
          <strong>Cash handed over for banking</strong>
          <span>Cash taken out to be banked. Reduces the till; it is not an expense.</span>
          <AnchorLink to="cash-custody">Hand over cash</AnchorLink>
        </li>
        <li>
          <strong>Expense paid outside the till</strong>
          <span>Paid from somewhere else. Recorded as an expense only; the till is unchanged.</span>
          <AnchorLink to="cash-off-till-expense">Record an expense</AnchorLink>
        </li>
        <li data-availability="unavailable">
          <strong>
            Owner withdrawal <em>Not available yet</em>
          </strong>
          <span>
            Money you take for yourself has no separate record yet. Do not record it as a business
            expense.
          </span>
        </li>
      </ul>
    </WorkspacePanel>
  );
}
