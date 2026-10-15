import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import {
  loadStockCountDraft,
  purgeResumedSessionStockCountDrafts,
  purgeStockCountDraft,
  saveStockCountDraft,
  type StockCountDraftScope,
} from '../../data/local/stock-count-drafts';
import { getSupabaseClient } from '../../data/remote/client';
import { formatThousandths } from '../../features/inventory/inventory-domain';
import {
  countLocalUnsyncedPhysicalOperations,
  loadStockCountScope,
  PendingLocalPhysicalOperationsError,
  recoverStockCount,
  submitStockCount,
  type StockCountResult,
  type StockCountScope,
} from '../../features/inventory/stock-count-client';
import { useShopSession } from '../../features/sessions/useShopSession';
import { useWorkerStockVisibility } from '../../features/inventory/useWorkerStockVisibility';
import { WorkerShell } from './WorkerShell';

type Entry = { productId: string; unitCode: string; quantityText: string; zeroConfirmed: boolean };

export default function WorkerStockCountPage() {
  const { account, startupState } = useAccess();
  const session = useShopSession({ includeClosed: true });
  const sessionId = session.session?.id ?? null;
  const sessionState = session.session?.state ?? null;
  const [scope, setScope] = useState<StockCountScope | null>(null);
  const [draftScope, setDraftScope] = useState<StockCountDraftScope | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [identity, setIdentity] = useState<{ attemptId: string; countId: string } | null>(null);
  const [index, setIndex] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const [reviewConfirmed, setReviewConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pendingPhysicalCount, setPendingPhysicalCount] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [result, setResult] = useState<StockCountResult | null>(null);
  const resultRef = useRef(result);
  useEffect(() => {
    resultRef.current = result;
  }, [result]);
  const [visibilityRefresh, setVisibilityRefresh] = useState(0);
  const visibility = useWorkerStockVisibility(visibilityRefresh);
  const canRevealResult = Boolean(
    result &&
    !session.stale &&
    (sessionState === 'closing' || sessionState === 'closed') &&
    visibility.state === 'REVEALED_POST_WINDOW' &&
    visibility.sessionId === result.sessionId &&
    visibility.sessionState === sessionState &&
    visibility.visibilityGeneration === result.visibilityGeneration &&
    visibility.closingAttemptSeq === result.closingAttemptSeq &&
    visibility.countId === result.countId,
  );
  const resultAttemptInvalidated = Boolean(
    result &&
    !session.stale &&
    (sessionState === 'open' ||
      sessionState === 'active' ||
      (sessionId !== null && sessionId !== result.sessionId)),
  );

  useEffect(() => {
    if (
      account?.role === 'worker' &&
      sessionId &&
      (sessionState === 'open' || sessionState === 'active') &&
      !session.stale &&
      startupState === 'ONLINE_READY'
    ) {
      void purgeResumedSessionStockCountDrafts(
        localDatabase,
        account.shopId,
        account.userId,
        sessionId,
      );
      return;
    }
    if (
      !account ||
      account.role !== 'worker' ||
      !sessionId ||
      sessionState !== 'closing' ||
      session.stale ||
      startupState !== 'ONLINE_READY'
    )
      return;
    const supabase = getSupabaseClient();
    if (supabase.kind !== 'ready') return;
    let alive = true;
    void loadStockCountScope(supabase.client, account.shopId, sessionId)
      .then(async (nextScope) => {
        if (!alive) return;
        if (
          resultRef.current &&
          (resultRef.current.sessionId !== nextScope.blindContext.sessionId ||
            resultRef.current.closingAttemptSeq !== nextScope.blindContext.closingAttemptSeq)
        )
          setResult(null);
        const key: StockCountDraftScope = {
          shopId: account.shopId,
          actorId: account.userId,
          sessionId,
          closingAttemptSeq: nextScope.blindContext.closingAttemptSeq,
        };
        const saved = await loadStockCountDraft(localDatabase, key, true);
        const pendingCount = await countLocalUnsyncedPhysicalOperations(
          localDatabase,
          account.shopId,
          account.userId,
        );
        if (!alive) return;
        const nextEntries: Entry[] = nextScope.products.map((product) => {
          const savedLine = saved?.lines.find((line) => line.productId === product.productId);
          return {
            productId: product.productId,
            unitCode: product.unitCode,
            quantityText: savedLine?.quantityText ?? '',
            zeroConfirmed: savedLine?.explicitlyConfirmedZero ?? false,
          };
        });
        setScope(nextScope);
        setPendingPhysicalCount(pendingCount);
        setDraftScope(key);
        setEntries(nextEntries);
        setIdentity(
          saved?.attemptId && saved.countId
            ? { attemptId: saved.attemptId, countId: saved.countId }
            : { attemptId: crypto.randomUUID(), countId: crypto.randomUUID() },
        );
      })
      .catch(() => {
        if (alive)
          setMessage('The current count could not be loaded. Reconnect and refresh this page.');
      });
    return () => {
      alive = false;
    };
  }, [account, sessionId, sessionState, session.stale, startupState]);

  const missing = useMemo(
    () =>
      entries.filter(
        (line) =>
          !line.quantityText.trim() || (line.quantityText.trim() === '0' && !line.zeroConfirmed),
      ),
    [entries],
  );
  const current = entries[index];
  const currentProduct = scope?.products[index];

  async function persist(next: Entry[], nextIdentity = identity) {
    if (!draftScope) return;
    setEntries(next);
    await saveStockCountDraft(
      localDatabase,
      draftScope,
      next.map((line) => ({
        productId: line.productId,
        unitCode: line.unitCode,
        quantityText: line.quantityText,
        explicitlyConfirmedZero: line.zeroConfirmed,
      })),
      new Date().toISOString(),
      nextIdentity ?? undefined,
    );
  }

  async function stepWholeQuantity(direction: -1 | 1) {
    if (!current) return;
    const currentValue = /^\d+$/u.test(current.quantityText.trim())
      ? BigInt(current.quantityText.trim())
      : 0n;
    const nextValue = currentValue + BigInt(direction);
    if (nextValue < 0n) return;
    await persist(
      entries.map((line, i) =>
        i === index
          ? { ...line, quantityText: nextValue.toString(), zeroConfirmed: nextValue === 0n }
          : line,
      ),
    );
  }

  async function submit() {
    const supabase = getSupabaseClient();
    if (
      !account ||
      !scope ||
      !draftScope ||
      !identity ||
      supabase.kind !== 'ready' ||
      missing.length ||
      session.stale
    )
      return;
    setBusy(true);
    setMessage(null);
    try {
      const outcome = await submitStockCount({
        client: supabase.client,
        db: localDatabase,
        shopId: account.shopId,
        actorId: account.userId,
        membershipId: account.membershipId,
        deviceId: account.deviceId,
        sessionId: draftScope.sessionId,
        attemptId: identity.attemptId,
        countId: identity.countId,
        scope,
        entries,
      });
      if (outcome.state === 'accepted' && outcome.result) {
        setResult(outcome.result);
        setVisibilityRefresh((value) => value + 1);
        await purgeStockCountDraft(localDatabase, draftScope);
        setMessage('Count recorded. The result appears after the server confirms this attempt.');
      } else if (outcome.state === 'unknown') {
        setMessage(
          'The result is not confirmed yet. Your entries are saved. Check the result before trying again.',
        );
      } else {
        setMessage(
          `The count was not accepted (${outcome.code ?? outcome.state}). Your entries are saved.`,
        );
      }
    } catch (error) {
      if (error instanceof PendingLocalPhysicalOperationsError) {
        setPendingPhysicalCount(error.count);
      }
      setMessage(
        error instanceof Error
          ? error.message
          : 'The count could not be submitted. Your entries are saved.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function refreshPendingPhysicalCount() {
    if (!account || account.role !== 'worker') return;
    setBusy(true);
    try {
      setPendingPhysicalCount(
        await countLocalUnsyncedPhysicalOperations(localDatabase, account.shopId, account.userId),
      );
      setMessage(null);
    } finally {
      setBusy(false);
    }
  }

  async function recover() {
    const supabase = getSupabaseClient();
    if (!account || !identity || supabase.kind !== 'ready') return;
    setBusy(true);
    try {
      const recovered = await recoverStockCount({
        client: supabase.client,
        db: localDatabase,
        shopId: account.shopId,
        actorId: account.userId,
        attemptId: identity.attemptId,
      });
      if (recovered.state === 'accepted' && recovered.result) {
        setResult(recovered.result);
        setVisibilityRefresh((value) => value + 1);
        if (draftScope) await purgeStockCountDraft(localDatabase, draftScope);
        setMessage('Count recorded. The result appears after the server confirms this attempt.');
      } else
        setMessage(
          recovered.state === 'pending' || recovered.state === 'unknown'
            ? 'The server has not confirmed a result. Keep this page saved and check again.'
            : `The count was not accepted (${recovered.code ?? recovered.state}).`,
        );
    } finally {
      setBusy(false);
    }
  }

  return (
    <WorkerShell
      shopName={account?.shopName ?? 'Your shop'}
      sessionLabel="Closing in progress"
      connection={startupState === 'ONLINE_READY' ? 'online' : 'offline'}
    >
      <main className="inventory-page" aria-labelledby="stock-count-title">
        <h1 id="stock-count-title">Stock count</h1>
        <p className="inventory-caption">
          Count the products you can see. Expected stock and stock warnings stay hidden until the
          server confirms your count.
        </p>
        {resultAttemptInvalidated ? (
          <p role="status" className="inventory-caption">
            This count belongs to an earlier attempt. Its result is hidden.
          </p>
        ) : message ? (
          <p role="status" className="inventory-success">
            {message}
          </p>
        ) : null}
        {canRevealResult && result ? (
          <section aria-label="Saved count result">
            <h2>Your count result</h2>
            <ul className="inventory-list">
              {result.lines.map((line) => {
                return (
                  <li className="inventory-item" key={line.productId}>
                    <strong>{line.productName}</strong>
                    <div>
                      Expected {formatThousandths(line.expectedThousandths, line.unitMaxDecimals)} ·
                      Counted {formatThousandths(line.countedThousandths, line.unitMaxDecimals)} ·
                      Difference{' '}
                      {formatThousandths(line.differenceThousandths, line.unitMaxDecimals)}{' '}
                      {line.unitCode}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ) : null}
        {!canRevealResult && !scope ? (
          <p role="status">{message ?? 'Checking the current closing attempt…'}</p>
        ) : null}
        {!result && scope && pendingPhysicalCount === null ? (
          <p role="status">Checking this tablet for pending physical sales…</p>
        ) : null}
        {!result && scope && (pendingPhysicalCount ?? 0) > 0 ? (
          <section aria-label="Pending physical sales">
            <p role="status">
              {pendingPhysicalCount} pending physical sale
              {pendingPhysicalCount === 1 ? '' : 's'} need to sync before counting. This tablet
              cannot check work on other tablets.
            </p>
            <button
              type="button"
              className="inventory-touch"
              disabled={busy}
              onClick={() => void refreshPendingPhysicalCount()}
            >
              Check again
            </button>
          </section>
        ) : null}
        {!result &&
        scope &&
        pendingPhysicalCount === 0 &&
        current &&
        currentProduct &&
        !reviewing ? (
          <section aria-label={`Product ${index + 1} of ${entries.length}`}>
            <p className="inventory-caption">
              Product {index + 1} of {entries.length}
            </p>
            <h2 className="stock-count-product">{currentProduct.name}</h2>
            <p>Count in {currentProduct.unitCode}</p>
            <label className="inventory-field">
              Quantity
              <input
                autoFocus
                inputMode={currentProduct.unitMaxDecimals === 0 ? 'numeric' : 'decimal'}
                value={current.quantityText}
                onChange={(event) =>
                  void persist(
                    entries.map((line, i) =>
                      i === index
                        ? { ...line, quantityText: event.target.value, zeroConfirmed: false }
                        : line,
                    ),
                  )
                }
              />
            </label>
            {currentProduct.unitMaxDecimals === 0 ? (
              <div className="inventory-actions" aria-label="Whole unit quantity stepper">
                <button
                  type="button"
                  className="inventory-touch"
                  disabled={!current.quantityText || current.quantityText === '0'}
                  onClick={() => void stepWholeQuantity(-1)}
                >
                  Decrease quantity
                </button>
                <button
                  type="button"
                  className="inventory-touch"
                  onClick={() => void stepWholeQuantity(1)}
                >
                  Increase quantity
                </button>
              </div>
            ) : null}
            <button
              type="button"
              className="inventory-touch"
              onClick={() =>
                void persist(
                  entries.map((line, i) =>
                    i === index ? { ...line, quantityText: '0', zeroConfirmed: true } : line,
                  ),
                )
              }
            >
              Confirm zero
            </button>
            <div className="inventory-actions">
              <button
                type="button"
                className="inventory-touch"
                disabled={index === 0}
                onClick={() => setIndex((value) => value - 1)}
              >
                Back
              </button>
              <button
                type="button"
                className="inventory-touch"
                onClick={() => {
                  if (index + 1 < entries.length) setIndex((value) => value + 1);
                  else setReviewing(true);
                }}
              >
                Next
              </button>
            </div>
            <button type="button" className="inventory-touch" onClick={() => setReviewing(true)}>
              Review count
            </button>
          </section>
        ) : null}
        {!result && scope && pendingPhysicalCount === 0 && entries.length === 0 && !reviewing ? (
          <section>
            <p>No initialized products need counting for this attempt.</p>
            <button type="button" className="inventory-touch" onClick={() => setReviewing(true)}>
              Review count
            </button>
          </section>
        ) : null}
        {!result && scope && pendingPhysicalCount === 0 && reviewing ? (
          <section aria-labelledby="count-review-title">
            <h2 id="count-review-title">Review your count</h2>
            {missing.length ? (
              <p role="alert">Enter a quantity or confirm zero for every product.</p>
            ) : null}
            <ul className="inventory-list">
              {scope.products.map((product, i) => (
                <li className="inventory-item" key={product.productId}>
                  <button
                    type="button"
                    className="inventory-review-row"
                    onClick={() => {
                      setIndex(i);
                      setReviewing(false);
                      setReviewConfirmed(false);
                    }}
                  >
                    {product.name} · {entries[i]?.quantityText || 'Not counted'} {product.unitCode}
                  </button>
                </li>
              ))}
            </ul>
            <label className="inventory-confirm">
              <input
                type="checkbox"
                checked={reviewConfirmed}
                onChange={(event) => setReviewConfirmed(event.target.checked)}
              />{' '}
              I have finished counting every product
            </label>
            <button
              type="button"
              className="inventory-touch"
              disabled={busy || missing.length > 0 || !reviewConfirmed}
              onClick={() => void submit()}
            >
              Confirm and submit count
            </button>
            <button
              type="button"
              className="inventory-touch"
              disabled={busy}
              onClick={() => setReviewing(false)}
            >
              Back to counting
            </button>
          </section>
        ) : null}
        {!result && identity && draftScope && (
          <button
            type="button"
            className="inventory-touch"
            disabled={busy}
            onClick={() => void recover()}
          >
            Check saved submission status
          </button>
        )}
        <Link to="/worker">Back to Home</Link>
      </main>
    </WorkerShell>
  );
}
