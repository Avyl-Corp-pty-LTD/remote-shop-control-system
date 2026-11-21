import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { formatCents } from '@avyl/domain';
import { parseQuantityThousandths } from '../../features/inventory/inventory-domain';
import type { OpeningLineCost, StockProductRow } from '../../features/inventory/inventory-client';
import { StockCostFields } from './StockCostFields';
import {
  EMPTY_OPENING_COST_DRAFT,
  resolveOpeningCost,
  type OpeningCostDraft,
} from './opening-stock-cost';

/**
 * Stock → Receive stock: add quantity to existing products and say what it cost. No supplier, no purchase order, no
 * payment (what you paid is a cost, not cash leaving the till). The Owner states each line's cost as the total paid,
 * free, or unknown; a Worker only records the quantity that arrived and the Owner adds the cost. The same panel
 * serves both roles. Two honesty rules: a receipt is never shown as recorded unless the server accepted it, and the
 * panel never resends a request that may already have been recorded.
 */

export type StockReceiveOutcome =
  | { readonly kind: 'recorded' }
  | { readonly kind: 'not_sent'; readonly message: string }
  | { readonly kind: 'refused'; readonly code: string }
  | { readonly kind: 'unresolved' };

export interface StockReceiveSubmission {
  readonly attemptId: string;
  readonly receiptId: string;
  readonly role: 'owner' | 'worker';
  readonly lines: readonly {
    readonly productId: string;
    readonly productName: string;
    readonly unitMaxDecimals: number;
    readonly quantityText: string;
    readonly lineId: string;
    readonly cost?: OpeningLineCost;
  }[];
}

export interface ReceiveStockPanelProps {
  readonly role: 'owner' | 'worker';
  readonly online: boolean;
  readonly products: readonly StockProductRow[] | null;
  readonly productsState: 'loading' | 'loaded' | 'failed';
  readonly onRetryProducts: () => void;
  readonly submit: (input: StockReceiveSubmission) => Promise<StockReceiveOutcome>;
  readonly restorePending: () => Promise<readonly string[]>;
  readonly recover: (attemptId: string) => Promise<StockReceiveOutcome>;
  readonly onReceived?: () => void;
}

const REFUSALS: Readonly<Record<string, string>> = {
  inventory_not_initialized:
    'One of these products has no starting stock record yet. Add it with Add product (or set its opening stock) first.',
  quantity_invalid_for_unit: 'One of the quantities has more decimals than that unit allows.',
  worker_cost_not_permitted: 'A Worker records the quantity received. The Owner adds what it cost.',
  product_not_found: 'One of these products could not be found. Refresh the list and try again.',
  session_not_active: 'The shop is closing, so stock cannot be received now.',
  session_not_current:
    'The shop session changed. Refresh and check the shop status, then try again.',
  not_authorized: 'This account cannot receive stock.',
  entity_id_conflict: 'This receipt clashed with an earlier one. Refresh and try again.',
};

interface LineDraft {
  readonly key: string;
  readonly productId: string;
  readonly quantity: string;
  readonly cost: OpeningCostDraft;
}
const newLine = (): LineDraft => ({
  key: crypto.randomUUID(),
  productId: '',
  quantity: '',
  cost: EMPTY_OPENING_COST_DRAFT,
});

interface Identity {
  readonly attemptId: string;
  readonly receiptId: string;
  readonly lineIds: Map<string, string>;
}
const newIdentity = (): Identity => ({
  attemptId: crypto.randomUUID(),
  receiptId: crypto.randomUUID(),
  lineIds: new Map(),
});

function costSummary(cost: OpeningLineCost | undefined): string {
  if (!cost || cost.basis === 'unknown') return 'cost unknown';
  if (cost.basis === 'known_zero') return 'free (R0.00)';
  return `total paid ${formatCents(BigInt(cost.totalCostCents))}`;
}

export function ReceiveStockPanel({
  role,
  online,
  products,
  productsState,
  onRetryProducts,
  submit,
  restorePending,
  recover,
  onReceived,
}: ReceiveStockPanelProps) {
  const ids = useId();
  const [lines, setLines] = useState<LineDraft[]>(() => [newLine()]);
  const [errors, setErrors] = useState<
    Record<string, { quantity?: string; cost?: string; product?: string }>
  >({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [unresolved, setUnresolved] = useState(false);
  const [recoveryReady, setRecoveryReady] = useState(false);
  const [pendingIds, setPendingIds] = useState<readonly string[]>([]);
  const [recoveryError, setRecoveryError] = useState(false);
  const identity = useRef<Identity>(newIdentity());
  const attempted = useRef<{ contentKey: string; refused: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    void restorePending().then(
      (ids) => {
        if (!live) return;
        setPendingIds(ids);
        setUnresolved(ids.length > 0);
        setRecoveryReady(true);
        setRecoveryError(false);
      },
      () => {
        if (!live) return;
        setRecoveryError(true);
        setRecoveryReady(true);
      },
    );
    return () => {
      live = false;
    };
  }, [restorePending]);

  const eligible = (products ?? [])
    .filter((row) => row.isInitialized && row.isActive)
    .sort((a, b) => a.name.localeCompare(b.name));
  const byId = new Map(eligible.map((row) => [row.productId, row]));

  function update(key: string, patch: Partial<LineDraft>) {
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));
    setErrors((current) => ({ ...current, [key]: {} }));
  }

  function reset() {
    identity.current = newIdentity();
    attempted.current = null;
    setLines([newLine()]);
    setErrors({});
    setFormError(null);
    setDone(null);
    setUnresolved(false);
  }

  function build(): StockReceiveSubmission | null {
    const problems: Record<string, { quantity?: string; cost?: string; product?: string }> = {};
    const chosen = new Set<string>();
    const built: StockReceiveSubmission['lines'][number][] = [];
    for (const line of lines) {
      const problem: { quantity?: string; cost?: string; product?: string } = {};
      const product = byId.get(line.productId);
      if (!product) problem.product = 'Choose a product.';
      else if (chosen.has(product.productId)) problem.product = 'Each product can be added once.';
      else chosen.add(product.productId);
      let cost: OpeningLineCost | undefined;
      if (product) {
        const parsed = parseQuantityThousandths(line.quantity, product.unitMaxDecimals);
        if (parsed === null || parsed === '0')
          problem.quantity =
            product.unitMaxDecimals === 0
              ? 'Enter a whole number above zero.'
              : `Enter a quantity above zero with at most ${product.unitMaxDecimals} decimals.`;
        if (role === 'owner') {
          const resolved = resolveOpeningCost(line.cost, product.name);
          if (resolved.ok) cost = resolved.cost;
          else problem.cost = resolved.message;
        }
        if (!problem.quantity && !problem.cost && !problem.product) {
          let lineId = identity.current.lineIds.get(line.key);
          if (!lineId) {
            lineId = crypto.randomUUID();
            identity.current.lineIds.set(line.key, lineId);
          }
          built.push({
            productId: product.productId,
            productName: product.name,
            unitMaxDecimals: product.unitMaxDecimals,
            quantityText: line.quantity.trim(),
            lineId,
            ...(cost ? { cost } : {}),
          });
        }
      }
      if (Object.keys(problem).length > 0) problems[line.key] = problem;
    }
    setErrors(problems);
    if (Object.keys(problems).length > 0) {
      setFormError('Check the highlighted fields. Nothing was recorded.');
      return null;
    }
    setFormError(null);
    return {
      attemptId: identity.current.attemptId,
      receiptId: identity.current.receiptId,
      role,
      lines: built,
    };
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (busy || done || unresolved) return;
    if (!online) {
      setFormError('Connect to the internet to receive stock. Nothing was recorded.');
      return;
    }
    // A changed draft, or one the server refused, is a new request; an unchanged request that never reached
    // the server is resent identically.
    const contentKey = JSON.stringify(
      lines.map((line) => [line.productId, line.quantity, line.cost]),
    );
    if (
      attempted.current &&
      (attempted.current.contentKey !== contentKey || attempted.current.refused)
    ) {
      identity.current = newIdentity();
    }
    const request = build();
    if (!request) return;
    await send(request, contentKey);
  }

  async function send(request: StockReceiveSubmission, contentKey: string) {
    setBusy(true);
    try {
      const outcome = await submit(request);
      attempted.current = { contentKey, refused: outcome.kind === 'refused' };
      if (outcome.kind === 'recorded') {
        setUnresolved(false);
        setDone(
          `Stock received: ${request.lines
            .map(
              (line) =>
                `${line.quantityText} ${line.productName} (${role === 'owner' ? costSummary(line.cost) : 'cost to be added by the Owner'})`,
            )
            .join('; ')}.`,
        );
        onReceived?.();
      } else if (outcome.kind === 'unresolved') {
        setUnresolved(true);
        setPendingIds((current) =>
          current.includes(request.attemptId) ? current : [...current, request.attemptId],
        );
      } else if (outcome.kind === 'refused') {
        setUnresolved(false);
        setFormError(
          `${REFUSALS[outcome.code] ?? `LUNA did not accept it (${outcome.code}).`} Nothing was recorded.`,
        );
      } else {
        setFormError(`${outcome.message} Nothing was recorded.`);
      }
    } finally {
      setBusy(false);
    }
  }

  /** Re-checks an unresolved receipt by replaying the identical request: the server returns the original result. */
  async function recheck() {
    const attemptId = pendingIds[0];
    if (!attemptId || busy) return;
    if (!online) {
      setFormError('Connect to the internet to check this receipt.');
      return;
    }
    setFormError(null);
    setBusy(true);
    try {
      const outcome = await recover(attemptId);
      if (outcome.kind === 'unresolved') return;
      const remaining = pendingIds.filter((id) => id !== attemptId);
      setPendingIds(remaining);
      if (outcome.kind === 'recorded') {
        if (remaining.length === 0) {
          setDone('The server confirmed that the previous receipt was recorded.');
          setUnresolved(false);
        } else {
          setUnresolved(true);
          setFormError(
            'One saved receipt was confirmed. Another saved receipt still needs checking.',
          );
        }
        onReceived?.();
      } else if (outcome.kind === 'refused') {
        setUnresolved(remaining.length > 0);
        setFormError(
          `${REFUSALS[outcome.code] ?? `LUNA did not accept it (${outcome.code}).`} Nothing was recorded.`,
        );
      } else if (outcome.kind === 'not_sent') {
        setUnresolved(remaining.length > 0);
        setFormError(`${outcome.message} Nothing was recorded.`);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby={`${ids}-title`} className="luna-receive" id="receive-stock">
      <h2 id={`${ids}-title`}>Receive stock</h2>
      <p className="luna-opening-help">
        {role === 'owner'
          ? 'Add stock that has arrived, and say what it cost. You do not need a supplier or an order.'
          : 'Record the stock that has arrived. The Owner will add what it cost.'}
      </p>
      {productsState === 'loading' ? <p role="status">Loading products…</p> : null}
      {productsState === 'failed' ? (
        <p role="alert">
          LUNA could not load the products.{' '}
          <button className="inventory-touch" onClick={onRetryProducts} type="button">
            Try again
          </button>
        </p>
      ) : null}
      {!recoveryReady ? <p role="status">Checking for an unfinished receipt…</p> : null}
      {recoveryError ? (
        <p role="alert">
          LUNA could not check for an unfinished receipt. The form is locked to avoid recording it
          twice.{' '}
          <button
            className="inventory-touch"
            onClick={() => {
              setRecoveryReady(false);
              void restorePending().then(
                (ids) => {
                  setPendingIds(ids);
                  setUnresolved(ids.length > 0);
                  setRecoveryError(false);
                  setRecoveryReady(true);
                },
                () => {
                  setRecoveryError(true);
                  setRecoveryReady(true);
                },
              );
            }}
            type="button"
          >
            Check again
          </button>
        </p>
      ) : null}
      {productsState === 'loaded' && eligible.length === 0 ? (
        <p role="status">
          There are no products with a stock record yet. Add a product first (Stock → Products).
        </p>
      ) : null}
      {done ? (
        <div className="luna-addproduct-result">
          <p role="status">{done}</p>
          <button className="inventory-touch" onClick={reset} type="button">
            Receive more stock
          </button>
        </div>
      ) : recoveryReady && pendingIds.length > 0 ? (
        <div className="luna-addproduct-partial" role="alert">
          <p>
            This receipt may have been recorded. Do not enter it again. Check the saved receipt with
            LUNA.
          </p>
          <button
            className="inventory-touch inventory-primary"
            disabled={busy || !online}
            onClick={() => void recheck()}
            type="button"
          >
            {busy ? 'Checking…' : 'Check this receipt'}
          </button>
          {formError ? <p>{formError}</p> : null}
        </div>
      ) : unresolved ? (
        <div className="luna-addproduct-partial" role="alert">
          <p>
            This receipt may have been recorded. Do not enter it again. Check it now: LUNA will ask
            the server about this exact receipt.
          </p>
          <button
            className="inventory-touch inventory-primary"
            disabled={busy}
            onClick={() => void recheck()}
            type="button"
          >
            {busy ? 'Checking…' : 'Check this receipt'}
          </button>
          {formError ? <p>{formError}</p> : null}
        </div>
      ) : recoveryReady && !recoveryError && productsState === 'loaded' && eligible.length > 0 ? (
        <form className="luna-receive-form" noValidate onSubmit={(event) => void onSubmit(event)}>
          <div className="luna-receive-lines">
            {lines.map((line, index) => {
              const product = byId.get(line.productId);
              const problem = errors[line.key] ?? {};
              return (
                <div className="luna-receive-line" key={line.key}>
                  <div className="luna-receive-line-row">
                    <label htmlFor={`${ids}-product-${line.key}`}>
                      Product
                      <select
                        aria-invalid={problem.product ? true : undefined}
                        disabled={busy}
                        id={`${ids}-product-${line.key}`}
                        onChange={(event) => update(line.key, { productId: event.target.value })}
                        value={line.productId}
                      >
                        <option value="">Choose a product…</option>
                        {eligible.map((row) => (
                          <option key={row.productId} value={row.productId}>
                            {row.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label htmlFor={`${ids}-qty-${line.key}`}>
                      Quantity received{product ? ` (${product.unitCode})` : ''}
                      <input
                        aria-invalid={problem.quantity ? true : undefined}
                        autoComplete="off"
                        disabled={busy}
                        id={`${ids}-qty-${line.key}`}
                        inputMode={product && product.unitMaxDecimals === 0 ? 'numeric' : 'decimal'}
                        onChange={(event) => update(line.key, { quantity: event.target.value })}
                        value={line.quantity}
                      />
                    </label>
                  </div>
                  {problem.product ? (
                    <span className="luna-opening-error">{problem.product}</span>
                  ) : null}
                  {problem.quantity ? (
                    <span className="luna-opening-error">{problem.quantity}</span>
                  ) : null}
                  {role === 'owner' && product ? (
                    <StockCostFields
                      disabled={busy}
                      draft={line.cost}
                      error={problem.cost}
                      idPrefix={`${ids}-cost-${line.key}`}
                      onChange={(patch) => update(line.key, { cost: { ...line.cost, ...patch } })}
                      quantityText={line.quantity || '…'}
                      unitLabel={product.unitCode}
                    />
                  ) : null}
                  {lines.length > 1 ? (
                    <button
                      className="inventory-touch"
                      disabled={busy}
                      onClick={() =>
                        setLines((current) => current.filter((item) => item.key !== line.key))
                      }
                      type="button"
                    >
                      Remove product {index + 1}
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
          <button
            className="inventory-touch"
            disabled={busy || lines.length >= 100}
            onClick={() => setLines((current) => [...current, newLine()])}
            type="button"
          >
            Add another product
          </button>
          {formError ? (
            <p className="luna-opening-message" role="alert">
              {formError}
            </p>
          ) : null}
          <button
            className="inventory-touch inventory-primary luna-opening-submit"
            disabled={busy || !online}
            type="submit"
          >
            {busy ? 'Recording…' : 'Receive stock'}
          </button>
          {!online ? (
            <p className="luna-fp-muted" role="status">
              You are offline. Receiving stock needs a connection.
            </p>
          ) : null}
        </form>
      ) : null}
    </section>
  );
}
