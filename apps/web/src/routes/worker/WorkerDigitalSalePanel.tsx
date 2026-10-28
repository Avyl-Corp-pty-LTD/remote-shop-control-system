import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Banknote, Check, CheckCircle2, CreditCard, WifiOff } from 'lucide-react';
import { formatCents } from '@avyl/domain';
import { Link } from 'react-router-dom';
import { useAccess } from '../../auth/useAccess';
import type { CatalogueProductProjection } from '../../data/local/database';
import {
  readDigitalSalePolicy,
  parseDigitalAmount,
  digitalAttemptDetails,
  confirmRecordedDigitalSale,
  digitalCeilingLabel,
  prepareDigitalSaleAttempt,
  submitDigitalSale,
  type DigitalSaleAttempt,
  type DigitalSalePolicy,
  type DigitalSaleResult,
} from '../../features/sales/digital-sale-client';

interface StoredDigitalDraft {
  readonly productId: string;
  readonly amount: string;
  readonly paymentMethod: 'cash' | 'card';
  readonly cardTerminalApproved: boolean;
  readonly attempt: DigitalSaleAttempt | null;
  readonly result: DigitalSaleResult | null;
}

const emptyDraft: StoredDigitalDraft = {
  productId: '',
  amount: '',
  paymentMethod: 'cash',
  cardTerminalApproved: false,
  attempt: null,
  result: null,
};

function draftStorageKey(shopId: string, actorId: string) {
  return `luna-digital-sale-draft:${shopId}:${actorId}`;
}

function readDraft(key: string): StoredDigitalDraft {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return emptyDraft;
    const value = JSON.parse(raw) as StoredDigitalDraft;
    if (typeof value.productId !== 'string' || typeof value.amount !== 'string') return emptyDraft;
    return {
      ...emptyDraft,
      ...value,
      paymentMethod: value.paymentMethod === 'card' ? 'card' : 'cash',
      cardTerminalApproved: value.cardTerminalApproved === true,
    };
  } catch {
    return emptyDraft;
  }
}

export function WorkerDigitalSalePanel({
  products,
  session,
  sessionStale,
}: {
  readonly products: readonly CatalogueProductProjection[];
  readonly session: { readonly id: string; readonly state: string } | null;
  readonly sessionStale: boolean;
}) {
  const { account, startupState, capabilities } = useAccess();
  const worker = account?.role === 'worker' ? account : null;
  const key = worker
    ? draftStorageKey(worker.shopId, worker.userId)
    : 'luna-digital-sale-draft:none';
  const [draft, setDraft] = useState<StoredDigitalDraft>(() => readDraft(key));
  const [policy, setPolicy] = useState<DigitalSalePolicy | null>(null);
  const [policyError, setPolicyError] = useState(false);
  const [loadingPolicy, setLoadingPolicy] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false);
  const digitalServiceSelect = useRef<HTMLSelectElement>(null);
  const focusNewSale = useRef(false);
  const digitalProducts = useMemo(
    () =>
      products.filter(
        (product) =>
          product.isActive &&
          product.kind === 'digital_service' &&
          product.pricingMode === 'entered_at_sale',
      ),
    [products],
  );
  const selected = digitalProducts.find((product) => product.id === draft.productId) ?? null;
  const amountCents = parseDigitalAmount(draft.amount);
  const networkReady = startupState === 'ONLINE_READY' && !sessionStale;
  const ceilingExceeded = Boolean(
    amountCents &&
    policy?.ceilingCents !== null &&
    policy?.ceilingCents !== undefined &&
    amountCents > policy.ceilingCents,
  );
  const amountError =
    draft.amount.length > 0 && amountCents === null
      ? 'Enter a positive rand amount with no more than two decimal places.'
      : ceilingExceeded && policy
        ? `Amount exceeds the Owner’s maximum of ${digitalCeilingLabel(policy)}.`
        : '';
  const recordingBlock = !worker
    ? 'Worker access is unavailable. Refresh your sign-in and try again.'
    : !networkReady
      ? 'Digital sales require an internet connection.'
      : loadingPolicy
        ? 'Checking the Owner’s digital-sale policy…'
        : policyError || !policy
          ? 'Digital-sale policy could not be checked. Reconnect and try again.'
          : !policy.enabled || policy.ceilingCents === null
            ? 'Digital sales are disabled by the Owner.'
            : !session || session.state !== 'active'
              ? 'An active shop session is required.'
              : !selected
                ? digitalProducts.length === 0
                  ? 'No digital services are configured for this shop.'
                  : 'Select a digital service.'
                : !draft.amount
                  ? 'Enter a transaction value.'
                  : amountError
                    ? amountError
                    : draft.paymentMethod === 'card' && !draft.cardTerminalApproved
                      ? 'Confirm the external terminal approved this amount.'
                      : '';

  useEffect(() => {
    if (!worker) return;
    let live = true;
    void readDigitalSalePolicy(worker.shopId)
      .then((value) => {
        if (!live) return;
        setPolicy(value);
        setPolicyError(false);
      })
      .catch(() => {
        if (!live) return;
        setPolicy(null);
        setPolicyError(true);
      })
      .finally(() => {
        if (live) setLoadingPolicy(false);
      });
    const refresh = () => {
      void readDigitalSalePolicy(worker.shopId)
        .then(setPolicy)
        .catch(() => {
          setPolicy(null);
          setPolicyError(true);
        });
    };
    window.addEventListener('online', refresh);
    window.addEventListener('focus', refresh);
    return () => {
      live = false;
      window.removeEventListener('online', refresh);
      window.removeEventListener('focus', refresh);
    };
  }, [worker]);

  useEffect(() => {
    if (!focusNewSale.current || draft.result || draft.attempt) return;
    focusNewSale.current = false;
    digitalServiceSelect.current?.focus();
  }, [draft.attempt, draft.result]);

  function update(next: StoredDigitalDraft) {
    setDraft(next);
    try {
      sessionStorage.setItem(key, JSON.stringify(next));
    } catch {
      // The form remains available in memory; no operation is queued locally.
    }
  }

  async function submit(sameAttempt?: DigitalSaleAttempt) {
    if (!worker || !session || session.state !== 'active' || submitLock.current) return;
    submitLock.current = true;
    setSubmitting(true);
    try {
      if (!networkReady) throw new Error('Digital sales require an internet connection.');
      if (sameAttempt) {
        const recorded = await confirmRecordedDigitalSale(sameAttempt);
        if (recorded) {
          update({ ...draft, attempt: null, result: recorded });
          return;
        }
        const currentPolicy = await readDigitalSalePolicy(worker.shopId);
        setPolicy(currentPolicy);
        const details = digitalAttemptDetails(sameAttempt);
        const retryProduct = details
          ? digitalProducts.find((product) => product.id === details.productId)
          : null;
        const retryAmount = details?.amountCents;
        if (!session || session.state !== 'active')
          throw new Error(
            'This sale remains uncertain because the shop session is no longer active. Ask the Owner to review it.',
          );
        if (!currentPolicy.enabled || currentPolicy.ceilingCents === null)
          throw new Error(
            'This sale remains uncertain. The Owner’s digital-sale policy is unavailable or disabled; ask the Owner to review it.',
          );
        if (!retryProduct?.isActive || retryProduct.kind !== 'digital_service')
          throw new Error(
            'This sale remains uncertain because the service is no longer active. Ask the Owner to review it.',
          );
        if (!retryAmount || BigInt(retryAmount) > currentPolicy.ceilingCents)
          throw new Error(
            'This sale remains uncertain because the current Owner ceiling is lower. Ask the Owner to review it.',
          );
        const result = await submitDigitalSale(sameAttempt);
        update({
          ...draft,
          attempt:
            result.kind === 'uncertain' ||
            (draft.paymentMethod === 'card' && result.kind !== 'accepted')
              ? sameAttempt
              : null,
          result,
        });
        return;
      }
      const currentPolicy = await readDigitalSalePolicy(worker.shopId);
      setPolicy(currentPolicy);
      setPolicyError(false);
      if (!currentPolicy.enabled || currentPolicy.ceilingCents === null)
        throw new Error('Digital sale recording is disabled. Ask the Owner to enable it.');
      if (
        !selected ||
        !selected.isActive ||
        selected.kind !== 'digital_service' ||
        selected.pricingMode !== 'entered_at_sale'
      )
        throw new Error('This digital service is no longer available. Refresh the catalogue.');
      if (!amountCents || amountCents > currentPolicy.ceilingCents)
        throw new Error('Enter a valid amount within the Owner’s current ceiling.');
      const attempt =
        sameAttempt ??
        draft.attempt ??
        (await prepareDigitalSaleAttempt({
          account: worker,
          startupState,
          capabilities,
          sessionId: session.id,
          productId: selected.id,
          amountCents,
          paymentMethod: draft.paymentMethod,
          cardTerminalApproved: draft.cardTerminalApproved,
        }));
      update({ ...draft, attempt, result: null });
      const result = await submitDigitalSale(attempt);
      update({
        ...draft,
        attempt:
          result.kind === 'uncertain' ||
          (draft.paymentMethod === 'card' && result.kind !== 'accepted')
            ? attempt
            : null,
        result,
      });
    } catch (error) {
      update({
        ...draft,
        result: {
          kind: sameAttempt ? 'uncertain' : 'rejected',
          operationId: sameAttempt?.operationId ?? '',
          message: error instanceof Error ? error.message : 'Digital sale could not be recorded.',
        },
      });
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  }

  function newSale() {
    focusNewSale.current = true;
    update(emptyDraft);
  }

  return (
    <section aria-labelledby="worker-digital-sale-title" className="worker-digital-sale">
      {draft.attempt && !draft.result ? (
        <section aria-live="polite" className="worker-digital-sale-state is-uncertain" role="alert">
          <div className="worker-digital-sale-state-heading">
            <AlertTriangle aria-hidden="true" size={22} />
            <div>
              <h2 id="worker-digital-sale-title">Sale outcome uncertain</h2>
              <p>
                This sale has an existing operation identity. Check this same sale before starting
                another.
              </p>
            </div>
          </div>
          {!networkReady && (
            <p className="worker-digital-sale-state-note">
              Digital sales require an internet connection.
            </p>
          )}
          <button
            className="worker-button worker-button-primary"
            type="button"
            disabled={submitting || !networkReady}
            onClick={() => void submit(draft.attempt!)}
          >
            {submitting ? 'Checking…' : 'Check same sale status'}
          </button>
        </section>
      ) : draft.result ? (
        <section
          aria-live="polite"
          className={`worker-digital-sale-state ${draft.result.kind === 'accepted' ? 'is-recorded' : draft.result.kind === 'uncertain' ? 'is-uncertain' : 'is-rejected'}`}
          role={draft.result.kind === 'uncertain' ? 'alert' : 'status'}
        >
          <div className="worker-digital-sale-state-heading">
            {draft.result.kind === 'accepted' ? (
              <CheckCircle2 aria-hidden="true" size={25} />
            ) : (
              <AlertTriangle aria-hidden="true" size={22} />
            )}
            <div>
              <h2 id="worker-digital-sale-title">
                {draft.result.kind === 'accepted'
                  ? 'Sale recorded'
                  : draft.result.kind === 'uncertain'
                    ? 'Sale outcome uncertain'
                    : 'Sale not recorded'}
              </h2>
              <p>
                {draft.result.kind === 'accepted'
                  ? 'Recorded in LUNA. This does not confirm airtime or electricity fulfilment by your provider.'
                  : draft.paymentMethod === 'card' && draft.cardTerminalApproved
                    ? `The external terminal was approved, but LUNA has not confirmed this sale. Do not charge the card again or enter a new sale. Ask the Owner to review operation ${draft.result.operationId || 'in progress'}.`
                    : draft.result.message}
              </p>
            </div>
          </div>
          {draft.result.kind === 'accepted' && selected && amountCents && (
            <dl className="worker-digital-sale-confirmation">
              <div>
                <dt>Service</dt>
                <dd>{selected.name}</dd>
              </div>
              <div>
                <dt>Amount</dt>
                <dd>{formatCents(amountCents)}</dd>
              </div>
              <div>
                <dt>Payment</dt>
                <dd>{draft.paymentMethod === 'card' ? 'Card' : 'Cash'}</dd>
              </div>
              <div>
                <dt>Sale reference</dt>
                <dd>{draft.result.saleId?.slice(0, 8) ?? 'Confirmed'}</dd>
              </div>
            </dl>
          )}
          {draft.result.kind === 'uncertain' && draft.attempt && (
            <button
              className="worker-button worker-button-primary"
              type="button"
              disabled={submitting || !networkReady}
              onClick={() => void submit(draft.attempt!)}
            >
              {submitting ? 'Checking…' : 'Check same sale status'}
            </button>
          )}
          <div className="worker-digital-sale-state-actions">
            {(draft.result.kind === 'accepted' ||
              (draft.result.kind === 'rejected' &&
                !(draft.paymentMethod === 'card' && draft.cardTerminalApproved))) && (
              <button
                className="worker-button worker-button-primary"
                type="button"
                onClick={newSale}
              >
                New sale
              </button>
            )}
            {draft.result.kind === 'accepted' && (
              <Link className="worker-button worker-button-secondary" to="/worker">
                Back to Home
              </Link>
            )}
          </div>
        </section>
      ) : (
        <section className="worker-digital-sale-workspace">
          <header className="worker-digital-sale-header">
            <div>
              <h2 id="worker-digital-sale-title">Digital sale</h2>
              <p>Record airtime or electricity sold through your provider.</p>
            </div>
            {policy?.enabled && policy.ceilingCents !== null && (
              <p className="worker-digital-sale-ceiling" role="status">
                Maximum per sale: <strong>{digitalCeilingLabel(policy)}</strong>
              </p>
            )}
          </header>

          <p className="worker-digital-sale-fulfilment">
            LUNA records the sale and payment. Your provider fulfils the digital service; LUNA does
            not.
          </p>

          <div className="worker-digital-sale-fields">
            <label className="worker-digital-field">
              <span>Digital service</span>
              <select
                ref={digitalServiceSelect}
                value={draft.productId}
                aria-label="Digital service"
                onChange={(event) =>
                  update({
                    ...draft,
                    productId: event.currentTarget.value,
                    cardTerminalApproved: false,
                  })
                }
              >
                <option value="">Choose service</option>
                {digitalProducts.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name}
                  </option>
                ))}
              </select>
              {digitalProducts.length === 0 && (
                <small>No entered-at-sale Airtime or Electricity products are configured.</small>
              )}
            </label>

            <label className="worker-digital-field">
              <span>Transaction value</span>
              <span className="worker-digital-amount-input">
                <span aria-hidden="true">R</span>
                <input
                  autoComplete="off"
                  aria-label="Transaction value (R)"
                  aria-invalid={Boolean(amountError)}
                  aria-describedby={
                    amountError ? 'worker-digital-amount-error' : 'worker-digital-amount-hint'
                  }
                  inputMode="decimal"
                  maxLength={24}
                  value={draft.amount}
                  onChange={(event) =>
                    update({
                      ...draft,
                      amount: event.currentTarget.value,
                      cardTerminalApproved: false,
                      attempt: null,
                      result: null,
                    })
                  }
                  placeholder="20.00"
                />
              </span>
              {amountError ? (
                <small
                  className="worker-digital-field-error"
                  id="worker-digital-amount-error"
                  role="alert"
                >
                  {amountError}
                </small>
              ) : (
                <small id="worker-digital-amount-hint">Enter a value in rand.</small>
              )}
            </label>
          </div>

          <fieldset aria-label="Payment method" className="worker-digital-payment-method">
            <legend>Payment</legend>
            <div className="worker-digital-payment-options">
              <label
                className={`worker-digital-payment-tile ${draft.paymentMethod === 'cash' ? 'is-selected' : ''}`}
              >
                <input
                  aria-label="Cash"
                  checked={draft.paymentMethod === 'cash'}
                  name="digital-payment-method"
                  type="radio"
                  onChange={() =>
                    update({ ...draft, paymentMethod: 'cash', cardTerminalApproved: false })
                  }
                />
                <span className="worker-digital-payment-icon">
                  <Banknote aria-hidden="true" size={21} />
                </span>
                <span className="worker-digital-payment-copy">
                  <strong>Cash</strong>
                  <small>No terminal approval required</small>
                </span>
                {draft.paymentMethod === 'cash' && (
                  <span className="worker-digital-payment-selected">
                    <Check aria-hidden="true" size={16} /> Selected
                  </span>
                )}
              </label>
              <label
                className={`worker-digital-payment-tile ${draft.paymentMethod === 'card' ? 'is-selected' : ''}`}
              >
                <input
                  aria-label="Card"
                  checked={draft.paymentMethod === 'card'}
                  name="digital-payment-method"
                  type="radio"
                  onChange={() =>
                    update({ ...draft, paymentMethod: 'card', cardTerminalApproved: false })
                  }
                />
                <span className="worker-digital-payment-icon">
                  <CreditCard aria-hidden="true" size={21} />
                </span>
                <span className="worker-digital-payment-copy">
                  <strong>Card</strong>
                  <small>External terminal only · LUNA does not charge cards</small>
                </span>
                {draft.paymentMethod === 'card' && (
                  <span className="worker-digital-payment-selected">
                    <Check aria-hidden="true" size={16} /> Selected
                  </span>
                )}
              </label>
            </div>
          </fieldset>

          {draft.paymentMethod === 'card' && (
            <label
              className={`worker-digital-card-attestation ${draft.cardTerminalApproved ? 'is-approved' : ''}`}
            >
              <input
                type="checkbox"
                checked={draft.cardTerminalApproved}
                onChange={(event) =>
                  update({ ...draft, cardTerminalApproved: event.currentTarget.checked })
                }
              />
              <span>
                I confirm the external card terminal approved{' '}
                {amountCents ? formatCents(amountCents) : 'this amount'}.
              </span>
            </label>
          )}

          {selected && amountCents && !ceilingExceeded && (
            <section aria-label="Review digital sale" className="worker-digital-sale-review">
              <h3>Review sale</h3>
              <dl>
                <div>
                  <dt>{selected.name}</dt>
                  <dd>{formatCents(amountCents)}</dd>
                </div>
                <div>
                  <dt>Payment</dt>
                  <dd>{draft.paymentMethod === 'card' ? 'Card' : 'Cash'}</dd>
                </div>
                {draft.paymentMethod === 'card' && (
                  <div>
                    <dt>Terminal approval</dt>
                    <dd>{draft.cardTerminalApproved ? 'Confirmed' : 'Required'}</dd>
                  </div>
                )}
                <div className="worker-digital-sale-total">
                  <dt>Total</dt>
                  <dd>{formatCents(amountCents)}</dd>
                </div>
              </dl>
            </section>
          )}

          <div className="worker-digital-sale-submit">
            <button
              className="worker-button worker-button-primary"
              type="button"
              disabled={Boolean(recordingBlock) || submitting}
              onClick={() => void submit()}
            >
              {submitting ? 'Recording…' : `Record ${draft.paymentMethod} sale`}
            </button>
            {recordingBlock && (
              <p role="status">
                {!networkReady && <WifiOff aria-hidden="true" size={16} />}
                {recordingBlock}
              </p>
            )}
          </div>
        </section>
      )}
    </section>
  );
}
