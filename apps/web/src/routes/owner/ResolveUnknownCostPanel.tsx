import { useEffect, useRef, useState, type FormEvent } from 'react';
import { parseRandsToCents } from '@avyl/domain';
import { parseQuantityThousandths } from '../../features/inventory/inventory-domain';
import type {
  InventorySubmitResult,
  UnknownCostStockRead,
} from '../../features/inventory/inventory-client';
import type { ShopLocalDatabase } from '../../data/local/database';
import {
  getInventoryAttempt,
  listOpenInventoryAttemptRecovery,
} from '../../data/local/inventory-attempts';
import { formatOwnerQuantity, formatOwnerTime } from './owner-formatters';
import { Money } from './OwnerMoney';

type Product = UnknownCostStockRead['products'][number];
type ResolutionInput = {
  readonly attemptId: string;
  readonly resolutionId: string;
  readonly productId: string;
  readonly expectedPosition: {
    readonly entryCount: string;
    readonly costedThousandths: string;
    readonly uncostedThousandths: string;
    readonly valueSubminor: string;
  };
  readonly resolveQuantityThousandths: string;
  readonly totalCostCents: string;
  readonly basis: 'known' | 'known_zero';
  readonly evidence: string;
};

export function ResolveUnknownCostPanel({
  data,
  state,
  online,
  submit,
  onRetry,
  onResolved,
  db,
  shopId,
  actorId,
}: {
  readonly data: UnknownCostStockRead | null;
  readonly state: 'loading' | 'loaded' | 'failed';
  readonly online: boolean;
  readonly submit: (input: ResolutionInput) => Promise<InventorySubmitResult>;
  readonly onRetry: () => void;
  readonly onResolved: () => void;
  readonly db: ShopLocalDatabase;
  readonly shopId: string;
  readonly actorId: string;
}) {
  const ids = useRef(new Map<string, { attemptId: string; resolutionId: string }>());
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [free, setFree] = useState<Record<string, boolean>>({});
  const [evidence, setEvidence] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [unresolved, setUnresolved] = useState<string | null>(null);
  const unresolvedAttempt = useRef<{
    productId: string;
    attemptId: string;
    operationId: string;
  } | null>(null);
  const outcomeCheckInFlight = useRef(false);
  const [notices, setNotices] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    let live = true;
    async function restorePendingResolution() {
      try {
        const entries = await listOpenInventoryAttemptRecovery(db, shopId);
        for (const entry of entries) {
          if (
            entry.originActorId !== actorId ||
            entry.operationType !== 'inventory.cost_resolution'
          )
            continue;
          const attempt = await getInventoryAttempt(db, {
            shopId,
            actorId,
            attemptId: entry.attemptId,
          });
          if (!live || !attempt || attempt.state !== 'SUBMITTED') continue;
          const payload = attempt.envelope.payload as { productId?: unknown } | undefined;
          const productId = typeof payload?.productId === 'string' ? payload.productId : 'pending';
          unresolvedAttempt.current = {
            productId,
            attemptId: entry.attemptId,
            operationId: entry.operationId,
          };
          setUnresolved(productId);
          setNotices((current) => ({
            ...current,
            [productId]:
              'A previous cost-resolution result is still being checked. Check it under Stock reconciliation before starting another.',
          }));
          await checkOutcome();
          return;
        }
      } catch {
        if (!live) return;
        setUnresolved('pending');
        setNotices((current) => ({
          ...current,
          pending:
            'Saved stock work could not be checked. Check Stock reconciliation before starting another cost resolution.',
        }));
      }
    }
    void restorePendingResolution();
    async function checkOutcome() {
      const pending = unresolvedAttempt.current;
      if (!pending || outcomeCheckInFlight.current) return;
      outcomeCheckInFlight.current = true;
      try {
        const attempt = await getInventoryAttempt(db, {
          shopId,
          actorId,
          attemptId: pending.attemptId,
        });
        if (!attempt || attempt.state !== 'TERMINAL') return;
        unresolvedAttempt.current = null;
        setUnresolved(null);
        ids.current.delete(pending.productId);
        if (attempt.terminalOutcome === 'ACCEPTED') {
          setNotices((current) => ({
            ...current,
            [pending.productId]: 'Cost resolved. Past sales and profit were not changed.',
          }));
          onResolved();
        } else {
          const code = attempt.resultCode ?? 'unknown';
          setNotices((current) => ({ ...current, [pending.productId]: refusalCopy(code) }));
        }
      } catch {
        // Keep the frozen identity locked; the shared recovery flow will try again on its next event.
      } finally {
        outcomeCheckInFlight.current = false;
      }
    }
    window.addEventListener('avyl:inventory-attempt-resolved', checkOutcome);
    return () => {
      live = false;
      window.removeEventListener('avyl:inventory-attempt-resolved', checkOutcome);
    };
  }, [actorId, db, onResolved, shopId]);

  async function resolve(event: FormEvent<HTMLFormElement>, product: Product) {
    event.preventDefault();
    if (!online || busy || unresolved === product.productId) return;
    const textQuantity =
      quantities[product.productId] ??
      (BigInt(product.uncostedThousandths) / 1000n).toString() +
        (BigInt(product.uncostedThousandths) % 1000n
          ? `.${String(BigInt(product.uncostedThousandths) % 1000n)
              .padStart(3, '0')
              .replace(/0+$/u, '')}`
          : '');
    const quantity = parseQuantityThousandths(textQuantity, product.unitMaxDecimals);
    if (quantity === null || quantity === '0') {
      setErrors((current) => ({
        ...current,
        [product.productId]: 'Enter a valid quantity above zero.',
      }));
      return;
    }
    if (BigInt(quantity) > BigInt(product.uncostedThousandths)) {
      setErrors((current) => ({
        ...current,
        [product.productId]: 'The quantity is greater than the stock with unknown cost.',
      }));
      return;
    }
    const isFree = free[product.productId] ?? false;
    const note = evidence[product.productId]?.trim() ?? '';
    if (!note || note.length > 500 || /\p{Cc}/u.test(note)) {
      setErrors((current) => ({
        ...current,
        [product.productId]: 'Add a reason or source, up to 500 characters.',
      }));
      return;
    }
    let cents = '0';
    if (!isFree) {
      try {
        cents = String(parseRandsToCents((amounts[product.productId] ?? '').trim()));
        if (BigInt(cents) <= 0n || BigInt(cents) > 99999999999n) throw new Error('range');
      } catch {
        setErrors((current) => ({
          ...current,
          [product.productId]: 'Enter the total paid, or choose that it was free.',
        }));
        return;
      }
    }
    let identity = ids.current.get(product.productId);
    if (!identity) {
      identity = { attemptId: crypto.randomUUID(), resolutionId: crypto.randomUUID() };
      ids.current.set(product.productId, identity);
    }
    setErrors((current) => ({ ...current, [product.productId]: '' }));
    setBusy(product.productId);
    setNotices((current) => ({ ...current, [product.productId]: '' }));
    try {
      const result = await submit({
        ...identity,
        productId: product.productId,
        expectedPosition: {
          entryCount: product.entryCount,
          costedThousandths: product.costedThousandths,
          uncostedThousandths: product.uncostedThousandths,
          valueSubminor: product.valueSubminor,
        },
        resolveQuantityThousandths: quantity,
        totalCostCents: cents,
        basis: isFree ? 'known_zero' : 'known',
        evidence: note,
      });
      if (result.kind === 'recorded') {
        ids.current.delete(product.productId);
        setNotices((current) => ({
          ...current,
          [product.productId]: 'Cost resolved. Past sales and profit were not changed.',
        }));
        onResolved();
      } else if (result.kind === 'unresolved') {
        setUnresolved(product.productId);
        unresolvedAttempt.current = {
          productId: product.productId,
          attemptId: identity.attemptId,
          operationId: result.operationId,
        };
        setNotices((current) => ({
          ...current,
          [product.productId]: 'The result is still being checked. Do not submit this cost again.',
        }));
      } else if (result.kind === 'rejected' && result.code === 'position_changed') {
        ids.current.delete(product.productId);
        setNotices((current) => ({
          ...current,
          [product.productId]: 'Stock changed; refresh and check again.',
        }));
        onRetry();
      } else if (result.kind === 'needs_attention') {
        ids.current.delete(product.productId);
        setNotices((current) => ({
          ...current,
          [product.productId]:
            result.code === 'session_not_current'
              ? 'The shop session changed. Refresh and check the shop status.'
              : 'This cost could not be resolved. Refresh the stock and try again.',
        }));
      } else {
        ids.current.delete(product.productId);
        setNotices((current) => ({
          ...current,
          [product.productId]:
            result.kind === 'not_sent' ? result.message : refusalCopy(result.code),
        }));
      }
    } catch {
      setUnresolved(product.productId);
      unresolvedAttempt.current = {
        productId: product.productId,
        attemptId: identity.attemptId,
        operationId: '',
      };
      setNotices((current) => ({
        ...current,
        [product.productId]: 'The result is still being checked. Do not submit this cost again.',
      }));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="luna-stock-flow" aria-labelledby="resolve-unknown-cost-title">
      <header>
        <h2 id="resolve-unknown-cost-title">Resolve unknown stock cost</h2>
        <p>
          Record the cost for stock still on hand. This does not change past sales or past profit.
        </p>
      </header>
      {!online ? (
        <p role="status">Connect to resolve a stock cost. Nothing can be recorded offline.</p>
      ) : null}
      {state === 'loading' ? <p role="status">Loading stock with unknown cost…</p> : null}
      {state === 'failed' ? (
        <div role="alert">
          <p>Unknown stock cost details are unavailable.</p>
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        </div>
      ) : null}
      {state === 'loaded' && data && !data.costingActive ? (
        <p>Costing is not active for this shop.</p>
      ) : null}
      {state === 'loaded' && data?.productsTruncated ? (
        <p role="status">
          Showing the first 200 products with unknown cost. Resolve or review these products, then
          refresh to see more.
        </p>
      ) : null}
      {state === 'loaded' && data?.costingActive && data.products.length === 0 ? (
        <p>There is no stock with unknown cost to resolve.</p>
      ) : null}
      {state === 'loaded' && data?.costingActive
        ? data.products.map((product) => {
            const quantity =
              quantities[product.productId] ??
              formatOwnerQuantity(product.uncostedThousandths, '')?.replace(/\s$/u, '') ??
              '';
            const isFree = free[product.productId] ?? false;
            return (
              <form
                key={product.productId}
                className="luna-stock-flow__line"
                onSubmit={(event) => void resolve(event, product)}
              >
                <h3>{product.name}</h3>
                <p>
                  {formatOwnerQuantity(product.uncostedThousandths, product.unitCode) ??
                    'Unknown quantity unavailable'}{' '}
                  has unknown cost.{' '}
                  {formatOwnerQuantity(product.onHandThousandths, product.unitCode) ??
                    'On-hand quantity unavailable'}{' '}
                  on hand.
                </p>
                <label>
                  Quantity to resolve
                  <input
                    inputMode="decimal"
                    value={quantity}
                    disabled={
                      !online || busy === product.productId || unresolved === product.productId
                    }
                    onChange={(event) =>
                      setQuantities((current) => ({
                        ...current,
                        [product.productId]: event.target.value,
                      }))
                    }
                  />
                </label>
                <label>
                  Total paid (R)
                  <input
                    inputMode="decimal"
                    value={amounts[product.productId] ?? ''}
                    disabled={
                      !online ||
                      isFree ||
                      busy === product.productId ||
                      unresolved === product.productId
                    }
                    onChange={(event) =>
                      setAmounts((current) => ({
                        ...current,
                        [product.productId]: event.target.value,
                      }))
                    }
                  />
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={isFree}
                    disabled={
                      !online || busy === product.productId || unresolved === product.productId
                    }
                    onChange={(event) =>
                      setFree((current) => ({
                        ...current,
                        [product.productId]: event.target.checked,
                      }))
                    }
                  />{' '}
                  It was free (R0.00)
                </label>
                <label>
                  Reason or source
                  <textarea
                    maxLength={500}
                    value={evidence[product.productId] ?? ''}
                    disabled={
                      !online || busy === product.productId || unresolved === product.productId
                    }
                    onChange={(event) =>
                      setEvidence((current) => ({
                        ...current,
                        [product.productId]: event.target.value,
                      }))
                    }
                  />
                </label>
                {errors[product.productId] ? <p role="alert">{errors[product.productId]}</p> : null}
                {notices[product.productId] ? (
                  <p role="status">{notices[product.productId]}</p>
                ) : null}
                {unresolved !== null ? (
                  <a href="/owner/stock?view=reconciliation">Check unfinished stock work</a>
                ) : null}
                <button type="submit" disabled={!online || busy !== null || unresolved !== null}>
                  {busy === product.productId ? 'Saving…' : 'Resolve unknown stock cost'}
                </button>
              </form>
            );
          })
        : null}
      {state === 'loaded' && data?.recentResolutions.length ? (
        <div>
          <h3>Recent resolutions</h3>
          <ul>
            {data.recentResolutions.map((item) => (
              <li key={item.resolutionId}>
                {formatOwnerQuantity(item.resolvedThousandths, item.unitCode)} of {item.productName}
                ;{' '}
                {item.basis === 'known_zero' ? (
                  'free (R0.00)'
                ) : (
                  <Money cents={item.totalCostCents} />
                )}
                ; Owner assertion (not verified documentation): {item.evidence}; Recorded by Owner
                account {item.recordedByUserId}; {formatOwnerTime(item.recordedAt)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function refusalCopy(code: string): string {
  switch (code) {
    case 'not_authorized':
      return 'Only an Owner can resolve unknown stock cost.';
    case 'costing_not_active':
      return 'Costing must be active before stock cost can be resolved.';
    case 'product_not_found':
      return 'This product is no longer available. Refresh the stock list.';
    case 'product_not_physical':
      return 'Only physical stock can have its cost resolved.';
    case 'exceeds_unknown_stock':
      return 'The quantity is greater than the stock with unknown cost.';
    case 'quantity_invalid_for_unit':
      return 'Enter a quantity that this product unit can represent.';
    case 'shop_on_hold':
      return 'Stock changes are paused for this shop.';
    case 'session_not_current':
      return 'The shop session changed. Refresh and check the shop status.';
    case 'entity_id_conflict':
      return 'This resolution conflicts with an earlier record. Refresh and check the history.';
    default:
      return 'The cost was not recorded. Refresh the stock and check again.';
  }
}
