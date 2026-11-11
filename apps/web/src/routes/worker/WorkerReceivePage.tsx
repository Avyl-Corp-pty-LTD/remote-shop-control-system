import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import { getSupabaseClient } from '../../data/remote/client';
import { useShopSession } from '../../features/sessions/useShopSession';
import {
  createRecordContext,
  loadReceivingLines,
  NOT_SENT_MESSAGE,
  submitReceive,
  UNRESOLVED_MESSAGE,
  type InventorySubmitResult,
  type ReceivingLine,
} from '../../features/inventory/inventory-client';
import {
  formatThousandths,
  refusalCopy,
  reviewReceive,
  type LineChoice,
} from '../../features/inventory/inventory-domain';
import { useOnline } from '../../features/inventory/use-online';
import { WorkerShell } from './WorkerShell';

interface Draft {
  readonly key: string;
  readonly attemptId: string;
  readonly receiptId: string;
  readonly receiptLineIds: Record<string, string>;
}

export default function WorkerReceivePage() {
  const { account } = useAccess();
  const sessionState = useShopSession({ includeClosed: false });
  const session = sessionState.session;
  const accountShopId = account?.shopId;
  const online = useOnline();
  const [lines, setLines] = useState<ReceivingLine[] | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [choices, setChoices] = useState<Record<string, LineChoice>>({});
  const [purchaseId, setPurchaseId] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<InventorySubmitResult | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const draft = useRef<Draft | null>(null);

  const refresh = useCallback(() => {
    const state = getSupabaseClient();
    setLoadState('loading');
    setLines(null);
    const task =
      accountShopId && state.kind === 'ready'
        ? loadReceivingLines(state.client, accountShopId)
        : Promise.reject(new Error('Deliveries are unavailable.'));
    task
      .then((rows) => {
        setLoadState('loaded');
        setLines(rows);
      })
      .catch(() => {
        setLoadState('failed');
        setLines(null);
      });
  }, [accountShopId]);
  useEffect(() => {
    // Explicit loading state is shown before the asynchronous delivery read begins.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refresh();
  }, [refresh]);

  const deliveries = useMemo(() => {
    const groups = new Map<
      string,
      { purchaseId: string; supplierName: string; purchaseDate: string; lines: ReceivingLine[] }
    >();
    for (const line of lines ?? []) {
      const group = groups.get(line.purchaseId) ?? {
        purchaseId: line.purchaseId,
        supplierName: line.supplierName,
        purchaseDate: line.purchaseDate,
        lines: [],
      };
      group.lines.push(line);
      groups.set(line.purchaseId, group);
    }
    return [...groups.values()];
  }, [lines]);

  const delivery = deliveries.find((d) => d.purchaseId === purchaseId) ?? null;
  const review = delivery ? reviewReceive(delivery.lines, choices) : null;

  async function confirm() {
    if (!delivery || !review?.ok || !account || !session) return;
    const state = getSupabaseClient();
    if (state.kind !== 'ready') return setResult({ kind: 'not_sent', message: NOT_SENT_MESSAGE });
    const key = JSON.stringify(review.lines);
    // A retry of the same unchanged lines reuses the identity; changed lines start a new attempt.
    if (!draft.current || draft.current.key !== key) {
      const receiptLineIds: Record<string, string> = {};
      for (const line of review.lines) receiptLineIds[line.purchaseLineId] = crypto.randomUUID();
      draft.current = {
        key,
        attemptId: crypto.randomUUID(),
        receiptId: crypto.randomUUID(),
        receiptLineIds,
      };
    }
    const current = draft.current;
    setSubmitting(true);
    setResult(null);
    const outcome = await submitReceive(
      createRecordContext({
        db: localDatabase,
        client: state.client,
        shopId: account.shopId,
        actorId: account.userId,
        deviceId: account.deviceId,
        membershipId: account.membershipId,
        shopSessionId: session.id,
      }),
      {
        attemptId: current.attemptId,
        receiptId: current.receiptId,
        purchaseId: delivery.purchaseId,
        lines: review.lines,
        receiptLineIds: current.receiptLineIds,
      },
    );
    setSubmitting(false);
    setResult(outcome);
    if (outcome.kind === 'recorded') {
      draft.current = null;
      setChoices({});
      setReviewing(false);
      setPurchaseId(null);
      setNotice(null);
      refresh();
    }
  }

  return (
    <WorkerShell
      shopName={account?.shopName ?? 'Your shop'}
      sessionLabel="Receive"
      connection={online ? 'online' : 'offline'}
    >
      <main className="inventory-page" aria-labelledby="receive-title">
        <h1 id="receive-title">Receive expected delivery</h1>
        <p className="inventory-caption">
          Choose a delivery, then confirm each line as Received or Short.
        </p>
        {!online ? (
          <p role="alert" className="inventory-alert">
            Receiving needs a connection. Nothing is saved while offline.
          </p>
        ) : null}
        {!session || session.state !== 'active' ? (
          <p role="alert" className="inventory-alert">
            An active shop session is required to record a receipt. Open the shop from{' '}
            <Link to="/worker">Worker Home</Link> when trading is ready.
          </p>
        ) : null}
        {loadState === 'loading' ? <p role="status">Loading expected deliveries…</p> : null}
        {loadState === 'failed' ? (
          <p role="alert" className="inventory-alert">
            Deliveries could not be loaded. The list is not confirmed.{' '}
            <button type="button" className="inventory-touch" onClick={refresh}>
              Retry deliveries
            </button>
          </p>
        ) : null}
        {result?.kind === 'recorded' ? (
          <p role="status" className="inventory-success">
            Receipt recorded. Expected stock is updating.
          </p>
        ) : null}
        {result && result.kind !== 'recorded' ? (
          <p role="alert" className="inventory-alert">
            {result.kind === 'unresolved'
              ? UNRESOLVED_MESSAGE
              : result.kind === 'not_sent'
                ? result.message
                : refusalCopy(result.code)}
          </p>
        ) : null}

        {delivery === null ? (
          loadState === 'loaded' ? (
            <ul className="inventory-list">
              {deliveries.length === 0 && lines !== null ? (
                <li>No expected deliveries are waiting.</li>
              ) : null}
              {deliveries.map((d) => (
                <li key={d.purchaseId}>
                  <button
                    type="button"
                    className="inventory-touch"
                    onClick={() => setPurchaseId(d.purchaseId)}
                  >
                    <strong>{d.supplierName}</strong> · {d.purchaseDate} · {d.lines.length} line
                    {d.lines.length === 1 ? '' : 's'}
                  </button>
                </li>
              ))}
            </ul>
          ) : null
        ) : (
          <section aria-label={`Delivery from ${delivery.supplierName}`}>
            <p>
              <strong>{delivery.supplierName}</strong> · {delivery.purchaseDate}
            </p>
            <ul className="inventory-list">
              {delivery.lines.map((line) => {
                const choice = choices[line.purchaseLineId];
                return (
                  <li key={line.purchaseLineId} className="inventory-line">
                    <div>
                      {line.productName} · expected{' '}
                      {formatThousandths(line.remainingThousandths, line.unitMaxDecimals)}{' '}
                      {line.unitCode}
                    </div>
                    <div
                      className="inventory-choice"
                      role="group"
                      aria-label={`Confirm ${line.productName}`}
                    >
                      <button
                        type="button"
                        className="inventory-touch"
                        aria-pressed={choice?.kind === 'received'}
                        disabled={result?.kind === 'unresolved'}
                        onClick={() =>
                          setChoices({ ...choices, [line.purchaseLineId]: { kind: 'received' } })
                        }
                      >
                        Received
                      </button>
                      <button
                        type="button"
                        className="inventory-touch"
                        aria-pressed={choice?.kind === 'short'}
                        disabled={result?.kind === 'unresolved'}
                        onClick={() =>
                          setChoices({
                            ...choices,
                            [line.purchaseLineId]: { kind: 'short', text: '' },
                          })
                        }
                      >
                        Short
                      </button>
                    </div>
                    {choice?.kind === 'short' ? (
                      <label className="inventory-field">
                        Quantity received
                        <input
                          inputMode="decimal"
                          value={choice.text}
                          disabled={result?.kind === 'unresolved'}
                          onChange={(event) =>
                            setChoices({
                              ...choices,
                              [line.purchaseLineId]: { kind: 'short', text: event.target.value },
                            })
                          }
                        />
                      </label>
                    ) : null}
                    {choice?.kind === 'short' && choice.text.trim() === '0' ? (
                      <p className="inventory-caption">
                        No quantity recorded. This item remains outstanding.
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {reviewing && review && !review.ok ? (
              review.problems.some(
                (problem) => problem.message === 'No quantity was marked as received.',
              ) ? (
                <p role="alert" className="inventory-alert">
                  No received quantities to record. Nothing was saved; this delivery remains open.
                </p>
              ) : (
                <ul role="alert" className="inventory-alert">
                  {review.problems.map((p) => (
                    <li key={p.purchaseLineId + p.message}>{p.message}</li>
                  ))}
                </ul>
              )
            ) : null}
            {!reviewing ? (
              <button
                type="button"
                className="inventory-touch inventory-primary"
                onClick={() => setReviewing(true)}
              >
                Review receipt
              </button>
            ) : review?.ok ? (
              <div className="inventory-review">
                <p>
                  Recording {review.lines.length} line{review.lines.length === 1 ? '' : 's'}.
                  Nothing is added to stock until the server confirms.
                </p>
                <button
                  type="button"
                  className="inventory-touch inventory-primary"
                  disabled={
                    submitting ||
                    !online ||
                    session?.state !== 'active' ||
                    result?.kind === 'unresolved'
                  }
                  onClick={confirm}
                >
                  {submitting
                    ? 'Recording…'
                    : result?.kind === 'unresolved'
                      ? 'Submission pending'
                      : 'Record receipt'}
                </button>
                <button
                  type="button"
                  className="inventory-touch"
                  disabled={result?.kind === 'unresolved'}
                  onClick={() => setReviewing(false)}
                >
                  Change
                </button>
              </div>
            ) : null}
            {result?.kind === 'unresolved' ? (
              <p role="alert" className="inventory-alert">
                The outcome is uncertain. Do not change or submit these quantities again. Ask the
                Owner to check this device’s unfinished inventory entry in Stock → Reconciliation.
              </p>
            ) : null}
            <button
              type="button"
              className="inventory-touch"
              disabled={result?.kind === 'unresolved'}
              onClick={() => {
                setPurchaseId(null);
                setReviewing(false);
              }}
            >
              Back to deliveries
            </button>
            {notice ? <p>{notice}</p> : null}
          </section>
        )}
      </main>
    </WorkerShell>
  );
}
