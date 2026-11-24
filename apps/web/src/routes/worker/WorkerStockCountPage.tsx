import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Minus, Plus } from 'lucide-react';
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
import { WorkerClosingJourney } from './WorkerClosingJourney';
import { WorkerShell } from './WorkerShell';
import { WorkerPageHeader } from './WorkerWorkspace';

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
  // State updates are asynchronous, so a ref is what actually stops a fast second tap.
  const submitting = useRef(false);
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
    if (submitting.current) return;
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
    submitting.current = true;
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
      submitting.current = false;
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

  const counting =
    !result && scope && pendingPhysicalCount === 0 && current && currentProduct && !reviewing;
  const countedSoFar = entries.length - missing.length;
  const decimalsAllowed = currentProduct ? currentProduct.unitMaxDecimals > 0 : false;

  return (
    <WorkerShell>
      <div className="worker-luna-workspace worker-count">
        <WorkerPageHeader eyebrow="CLOSING MODE" title="Stock count" titleId="stock-count-title">
          <p>
            Count the products you can see. Expected stock and stock warnings stay hidden until the
            server confirms your count.
          </p>
        </WorkerPageHeader>
        <WorkerClosingJourney current="stock" />
        {resultAttemptInvalidated ? (
          <p className="worker-luna-notice" role="status">
            This count belongs to an earlier attempt. Its result is hidden.
          </p>
        ) : message ? (
          <p className="worker-luna-notice" role="status">
            {message}
          </p>
        ) : null}
        {canRevealResult && result ? (
          <section
            aria-labelledby="stock-result-title"
            className="worker-luna-group worker-count-card"
          >
            <div className="worker-luna-group-head">
              <h2 id="stock-result-title">Your count result</h2>
            </div>
            <ul className="worker-count-result-list">
              {result.lines.map((line) => (
                <li key={line.productId}>
                  <strong>{line.productName}</strong>
                  <span>
                    Expected {formatThousandths(line.expectedThousandths, line.unitMaxDecimals)} ·
                    Counted {formatThousandths(line.countedThousandths, line.unitMaxDecimals)} ·
                    Difference {formatThousandths(line.differenceThousandths, line.unitMaxDecimals)}{' '}
                    {line.unitCode}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {result && !canRevealResult && !resultAttemptInvalidated ? (
          <div className="worker-count-next">
            <Link className="worker-button worker-button-primary" to="/worker/cash-deposits">
              Continue to Bank deposit custody
            </Link>
          </div>
        ) : null}
        {!canRevealResult && !scope ? (
          <p className="worker-luna-notice" role="status">
            {message ?? 'Checking the current closing attempt…'}
          </p>
        ) : null}
        {!result && scope && pendingPhysicalCount === null ? (
          <p className="worker-luna-notice" role="status">
            Checking this tablet for pending physical sales…
          </p>
        ) : null}
        {!result && scope && (pendingPhysicalCount ?? 0) > 0 ? (
          <section
            aria-label="Pending physical sales"
            className="worker-luna-group worker-count-card"
          >
            <p className="worker-luna-notice worker-luna-notice-warn" role="status">
              {pendingPhysicalCount} pending physical sale
              {pendingPhysicalCount === 1 ? '' : 's'} need to sync before counting. This tablet
              cannot check work on other tablets.
            </p>
            <div className="worker-count-actions">
              <button
                className="worker-button worker-button-secondary"
                disabled={busy}
                onClick={() => void refreshPendingPhysicalCount()}
                type="button"
              >
                Check again
              </button>
            </div>
          </section>
        ) : null}
        {counting ? (
          <section
            aria-label={`Product ${index + 1} of ${entries.length}`}
            className="worker-luna-group worker-count-card"
          >
            <div className="worker-count-progress">
              <p className="worker-count-progress-label">
                Product {index + 1} of {entries.length}
              </p>
              <div
                aria-label="Counting progress"
                aria-valuemax={entries.length}
                aria-valuemin={0}
                aria-valuenow={countedSoFar}
                aria-valuetext={`${countedSoFar} of ${entries.length} products counted`}
                className="worker-count-progress-bar"
                role="progressbar"
              >
                <span style={{ width: `${(countedSoFar / entries.length) * 100}%` }} />
              </div>
            </div>
            <div className="worker-count-product">
              <h2 className="stock-count-product">{currentProduct.name}</h2>
              <p>Count in {currentProduct.unitCode}</p>
            </div>
            <div className="worker-count-field">
              <label htmlFor="stock-count-quantity">Quantity</label>
              <div className="worker-count-stepper">
                {!decimalsAllowed ? (
                  <button
                    aria-label="Decrease quantity"
                    className="worker-count-step"
                    disabled={!current.quantityText || current.quantityText === '0'}
                    onClick={() => void stepWholeQuantity(-1)}
                    type="button"
                  >
                    <Minus aria-hidden="true" size={20} />
                  </button>
                ) : null}
                <input
                  autoComplete="off"
                  autoFocus
                  enterKeyHint="next"
                  id="stock-count-quantity"
                  inputMode={decimalsAllowed ? 'decimal' : 'numeric'}
                  onChange={(event) =>
                    void persist(
                      entries.map((line, i) =>
                        i === index
                          ? { ...line, quantityText: event.target.value, zeroConfirmed: false }
                          : line,
                      ),
                    )
                  }
                  placeholder="0"
                  value={current.quantityText}
                />
                {!decimalsAllowed ? (
                  <button
                    aria-label="Increase quantity"
                    className="worker-count-step"
                    onClick={() => void stepWholeQuantity(1)}
                    type="button"
                  >
                    <Plus aria-hidden="true" size={20} />
                  </button>
                ) : null}
              </div>
              <div className="worker-count-zero">
                <button
                  aria-pressed={current.zeroConfirmed}
                  className="worker-button worker-button-secondary"
                  onClick={() =>
                    void persist(
                      entries.map((line, i) =>
                        i === index ? { ...line, quantityText: '0', zeroConfirmed: true } : line,
                      ),
                    )
                  }
                  type="button"
                >
                  Confirm zero
                </button>
                {current.zeroConfirmed ? (
                  <span className="worker-count-zero-note">Zero confirmed</span>
                ) : (
                  <span className="worker-count-zero-note">
                    An empty field is not zero. Confirm zero if there is none.
                  </span>
                )}
              </div>
            </div>
            <div className="worker-count-nav">
              <button
                className="worker-button worker-button-secondary"
                disabled={index === 0}
                onClick={() => setIndex((value) => value - 1)}
                type="button"
              >
                Back
              </button>
              <button
                className="worker-button worker-button-primary"
                onClick={() => {
                  if (index + 1 < entries.length) setIndex((value) => value + 1);
                  else setReviewing(true);
                }}
                type="button"
              >
                Next
              </button>
            </div>
            <button className="worker-count-link" onClick={() => setReviewing(true)} type="button">
              Review count
            </button>
          </section>
        ) : null}
        {!result && scope && pendingPhysicalCount === 0 && entries.length === 0 && !reviewing ? (
          <section className="worker-luna-group worker-count-card">
            <p>No initialized products need counting for this attempt.</p>
            <div className="worker-count-actions">
              <button
                className="worker-button worker-button-primary"
                onClick={() => setReviewing(true)}
                type="button"
              >
                Review count
              </button>
            </div>
          </section>
        ) : null}
        {!result && scope && pendingPhysicalCount === 0 && reviewing ? (
          <section
            aria-labelledby="count-review-title"
            className="worker-luna-group worker-count-card"
          >
            <div className="worker-luna-group-head">
              <h2 id="count-review-title">Review your count</h2>
            </div>
            {missing.length ? (
              <p className="worker-luna-notice worker-luna-notice-alert" role="alert">
                Enter a quantity or confirm zero for every product.
              </p>
            ) : null}
            <ul className="worker-count-review-list">
              {scope.products.map((product, i) => (
                <li key={product.productId}>
                  <button
                    className="worker-count-review-row"
                    onClick={() => {
                      setIndex(i);
                      setReviewing(false);
                      setReviewConfirmed(false);
                    }}
                    type="button"
                  >
                    {product.name} · {entries[i]?.quantityText || 'Not counted'} {product.unitCode}
                  </button>
                </li>
              ))}
            </ul>
            <label className="worker-count-confirm">
              <input
                checked={reviewConfirmed}
                onChange={(event) => setReviewConfirmed(event.target.checked)}
                type="checkbox"
              />
              <span>I have finished counting every product</span>
            </label>
            <div className="worker-count-nav">
              <button
                className="worker-button worker-button-secondary"
                disabled={busy}
                onClick={() => setReviewing(false)}
                type="button"
              >
                Back to counting
              </button>
              <button
                className="worker-button worker-button-primary"
                disabled={busy || missing.length > 0 || !reviewConfirmed}
                onClick={() => void submit()}
                type="button"
              >
                Confirm and submit count
              </button>
            </div>
          </section>
        ) : null}
        {!result && identity && draftScope && (
          <div className="worker-count-status">
            <span>Interrupted while submitting? Your entries are saved on this tablet.</span>
            <button
              className="worker-button worker-button-secondary"
              disabled={busy}
              onClick={() => void recover()}
              type="button"
            >
              Check saved submission status
            </button>
          </div>
        )}
        <p className="worker-count-back">
          <Link to="/worker/operations#closing">Back to closing</Link>
        </p>
      </div>
    </WorkerShell>
  );
}
