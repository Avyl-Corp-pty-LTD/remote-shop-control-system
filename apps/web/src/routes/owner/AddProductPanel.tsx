import { useId, useRef, useState, type FormEvent } from 'react';
import { formatCents, parseRandsToCents, validateProductName } from '@avyl/domain';
import { parseQuantityThousandths } from '../../features/inventory/inventory-domain';
import type { OpeningLineCost } from '../../features/inventory/inventory-client';
import { StockCostFields } from './StockCostFields';
import { ADD_PRODUCT_UNITS } from './add-product-units';
import {
  EMPTY_OPENING_COST_DRAFT,
  resolveOpeningCost,
  type OpeningCostDraft,
} from './opening-stock-cost';

/**
 * Stock → Products → Add product: name, selling price, starting stock and what that stock cost, on ONE form that is
 * identical before and after costing activation. Two server steps sit behind it (create the product, then record its
 * starting stock and cost in one operation), so the screen coordinates them honestly:
 *  - nothing is ever shown as complete unless the stock was recorded;
 *  - if only the product was saved, the screen says so and retries ONLY the stock step;
 *  - the product id and ids of an unfinished draft are fixed, so a retry can never create a second product or a
 *    second opening; after a definite refusal the stock step uses a fresh request (the refused one wrote nothing);
 *  - if the stock request may have been recorded, nothing is offered to resend it.
 */

export type StartingStockOutcome =
  | { readonly kind: 'recorded' }
  | { readonly kind: 'not_sent'; readonly message: string }
  | { readonly kind: 'refused'; readonly message: string }
  | { readonly kind: 'unresolved' };

export interface StartingStockInput {
  readonly attemptId: string;
  readonly openingId: string;
  readonly lineId: string;
  readonly productId: string;
  readonly productName: string;
  readonly unitCode: string;
  readonly unitMaxDecimals: number;
  readonly quantityText: string;
  readonly cost?: OpeningLineCost;
}

export interface AddProductPanelProps {
  readonly online: boolean;
  readonly createProduct: (input: {
    readonly productId: string;
    readonly priceId: string;
    readonly name: string;
    readonly unitCode: string;
    readonly priceCents: string;
  }) => Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;
  readonly recordStock: (input: StartingStockInput) => Promise<StartingStockOutcome>;
  /** Refreshes the product list after a product (and its stock) was saved. */
  readonly onChanged: () => void | Promise<void>;
}

interface Identity {
  readonly productId: string;
  readonly priceId: string;
  readonly attemptId: string;
  readonly openingId: string;
  readonly lineId: string;
}
const newIdentity = (previous?: Identity): Identity => ({
  productId: previous?.productId ?? crypto.randomUUID(),
  priceId: previous?.priceId ?? crypto.randomUUID(),
  attemptId: crypto.randomUUID(),
  openingId: crypto.randomUUID(),
  lineId: crypto.randomUUID(),
});

interface Snapshot {
  readonly name: string;
  readonly unitCode: string;
  readonly unitMaxDecimals: number;
  readonly priceCents: string;
  readonly quantityText: string;
  readonly cost: OpeningLineCost | undefined;
}

type Phase =
  | { readonly kind: 'edit' }
  | { readonly kind: 'working' }
  | { readonly kind: 'stock_pending'; readonly message: string; readonly canRetry: boolean }
  | { readonly kind: 'done'; readonly summary: string };

const isZero = (text: string, decimals: number) => parseQuantityThousandths(text, decimals) === '0';

function describeCost(cost: OpeningLineCost | undefined): string {
  if (!cost) return '';
  if (cost.basis === 'unknown') return 'Cost unknown.';
  if (cost.basis === 'known_zero') return 'Recorded as free (R0.00).';
  return `Total paid ${formatCents(BigInt(cost.totalCostCents))}.`;
}

export function AddProductPanel({
  online,
  createProduct,
  recordStock,
  onChanged,
}: AddProductPanelProps) {
  const ids = useId();
  const identity = useRef<Identity>(newIdentity());
  const productSaved = useRef(false);
  const snapshot = useRef<Snapshot | null>(null);
  const [name, setName] = useState('');
  const [unitCode, setUnitCode] = useState<string>('each');
  const [price, setPrice] = useState('');
  const [quantity, setQuantity] = useState('');
  const [cost, setCost] = useState<OpeningCostDraft>(EMPTY_OPENING_COST_DRAFT);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'edit' });
  const busy = useRef(false);

  const unit = ADD_PRODUCT_UNITS.find((item) => item.code === unitCode) ?? ADD_PRODUCT_UNITS[0];
  const quantityParsed = parseQuantityThousandths(quantity, unit.decimals);
  const needsCost = quantityParsed !== null && quantityParsed !== '0';
  const locked = phase.kind !== 'edit';

  function reset() {
    identity.current = newIdentity();
    productSaved.current = false;
    snapshot.current = null;
    setName('');
    setUnitCode('each');
    setPrice('');
    setQuantity('');
    setCost(EMPTY_OPENING_COST_DRAFT);
    setErrors({});
    setFormError(null);
    setPhase({ kind: 'edit' });
  }

  function validate(): Snapshot | null {
    const problems: Record<string, string> = {};
    let cleanName = '';
    try {
      cleanName = validateProductName(name);
    } catch {
      problems.name = 'Enter the product name (up to 80 characters).';
    }
    let priceCents = '';
    try {
      priceCents = String(parseRandsToCents(price));
    } catch {
      problems.price = 'Enter the selling price in rands, for example 25.00.';
    }
    if (quantity.trim() === '') {
      problems.quantity = 'Enter the starting stock. Enter 0 if you have none yet.';
    } else if (quantityParsed === null) {
      problems.quantity =
        unit.decimals === 0
          ? 'Enter a whole number, such as 0 or 12.'
          : `Use at most ${unit.decimals} decimal places, such as 0, 12 or 2.5.`;
    }
    let lineCost: OpeningLineCost | undefined;
    if (needsCost) {
      const resolved = resolveOpeningCost(cost, cleanName || 'this product');
      if (resolved.ok) lineCost = resolved.cost;
      else problems.cost = resolved.message;
    }
    setErrors(problems);
    if (Object.keys(problems).length > 0) {
      setFormError('Check the highlighted fields. Nothing was saved.');
      const first = ['name', 'price', 'quantity', 'cost'].find((key) => problems[key]);
      const target =
        first === 'cost' ? `${ids}-cost-choice` : first ? `${ids}-${first}` : undefined;
      if (target) window.setTimeout(() => document.getElementById(target)?.focus(), 0);
      return null;
    }
    setFormError(null);
    return {
      name: cleanName,
      unitCode: unit.code,
      unitMaxDecimals: unit.decimals,
      priceCents,
      quantityText: quantity.trim(),
      cost: lineCost,
    };
  }

  async function run(values: Snapshot) {
    if (busy.current) return;
    busy.current = true;
    setPhase({ kind: 'working' });
    try {
      if (!productSaved.current) {
        const created = await createProduct({
          productId: identity.current.productId,
          priceId: identity.current.priceId,
          name: values.name,
          unitCode: values.unitCode,
          priceCents: values.priceCents,
        });
        if (!created.ok) {
          setFormError(`${created.message} Nothing was saved.`);
          setPhase({ kind: 'edit' });
          return;
        }
        productSaved.current = true;
        snapshot.current = values;
        void Promise.resolve(onChanged()).catch(() => undefined);
      }
      const outcome = await recordStock({
        attemptId: identity.current.attemptId,
        openingId: identity.current.openingId,
        lineId: identity.current.lineId,
        productId: identity.current.productId,
        productName: values.name,
        unitCode: values.unitCode,
        unitMaxDecimals: values.unitMaxDecimals,
        quantityText: values.quantityText,
        ...(values.cost ? { cost: values.cost } : {}),
      });
      if (outcome.kind === 'recorded') {
        setPhase({
          kind: 'done',
          summary: isZero(values.quantityText, values.unitMaxDecimals)
            ? `${values.name} was added with no starting stock. Use Receive stock when it arrives.`
            : `${values.name} was added with ${values.quantityText} ${values.unitCode} in stock. ${describeCost(values.cost)}`,
        });
        void Promise.resolve(onChanged()).catch(() => undefined);
      } else if (outcome.kind === 'unresolved') {
        setPhase({
          kind: 'stock_pending',
          canRetry: false,
          message: `${values.name} was added. Its starting stock may have been recorded: do not enter it again. Refresh the list to check.`,
        });
      } else {
        // A refusal wrote nothing, so the next try is a fresh request; a never-sent request is reused.
        if (outcome.kind === 'refused') identity.current = newIdentity(identity.current);
        setPhase({
          kind: 'stock_pending',
          canRetry: true,
          message: `${values.name} was added, but its starting stock was NOT recorded. ${outcome.message}`,
        });
      }
    } finally {
      busy.current = false;
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (locked) return;
    if (!online) {
      setFormError('Connect to the internet to add a product. Nothing was saved.');
      return;
    }
    const values = validate();
    if (values) void run(values);
  }

  return (
    <section aria-labelledby={`${ids}-title`} className="luna-addproduct" id="owner-add-product">
      <h2 id={`${ids}-title`}>Add product</h2>
      <p className="luna-opening-help">
        Add a product with its selling price and the stock you have now. Say what that stock cost so
        your profit stays accurate.
      </p>
      {phase.kind === 'done' ? (
        <div className="luna-addproduct-result">
          <p role="status">{phase.summary}</p>
          <button className="inventory-touch" onClick={reset} type="button">
            Add another product
          </button>
        </div>
      ) : (
        <form className="luna-addproduct-form" noValidate onSubmit={submit}>
          <div className="luna-addproduct-grid">
            <label htmlFor={`${ids}-name`}>Product name</label>
            <input
              aria-invalid={errors.name ? true : undefined}
              autoComplete="off"
              disabled={locked}
              id={`${ids}-name`}
              onChange={(event) => setName(event.target.value)}
              value={name}
            />
            {errors.name ? <span className="luna-opening-error">{errors.name}</span> : null}
            <label htmlFor={`${ids}-unit`}>Unit</label>
            <select
              disabled={locked}
              id={`${ids}-unit`}
              onChange={(event) => setUnitCode(event.target.value)}
              value={unitCode}
            >
              {ADD_PRODUCT_UNITS.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.label}
                </option>
              ))}
            </select>
            <label htmlFor={`${ids}-price`}>Selling price (R)</label>
            <input
              aria-invalid={errors.price ? true : undefined}
              autoComplete="off"
              disabled={locked}
              id={`${ids}-price`}
              inputMode="decimal"
              onChange={(event) => setPrice(event.target.value)}
              placeholder="e.g. 25.00"
              value={price}
            />
            {errors.price ? <span className="luna-opening-error">{errors.price}</span> : null}
            <label htmlFor={`${ids}-quantity`}>Starting stock</label>
            <input
              aria-invalid={errors.quantity ? true : undefined}
              autoComplete="off"
              disabled={locked}
              id={`${ids}-quantity`}
              inputMode={unit.decimals === 0 ? 'numeric' : 'decimal'}
              onChange={(event) => setQuantity(event.target.value)}
              placeholder="0 if none yet"
              value={quantity}
            />
            {errors.quantity ? <span className="luna-opening-error">{errors.quantity}</span> : null}
          </div>
          {needsCost ? (
            <StockCostFields
              disabled={locked}
              draft={cost}
              error={errors.cost}
              idPrefix={`${ids}-cost`}
              onChange={(patch) => {
                setCost({ ...cost, ...patch });
                if (errors.cost) setErrors({ ...errors, cost: '' });
              }}
              quantityText={quantity}
              unitLabel={unit.label.toLowerCase()}
            />
          ) : null}
          {formError ? (
            <p className="luna-opening-message" role="alert">
              {formError}
            </p>
          ) : null}
          {phase.kind === 'stock_pending' ? (
            <div className="luna-addproduct-partial" role="alert">
              <p>{phase.message}</p>
              {phase.canRetry ? (
                <button
                  className="inventory-touch inventory-primary"
                  onClick={() => snapshot.current && void run(snapshot.current)}
                  type="button"
                >
                  Try recording the stock again
                </button>
              ) : null}
              <button className="inventory-touch" onClick={reset} type="button">
                Add a different product
              </button>
            </div>
          ) : (
            <button
              className="inventory-touch inventory-primary luna-opening-submit"
              disabled={!online || phase.kind === 'working'}
              type="submit"
            >
              {phase.kind === 'working' ? 'Adding product…' : 'Add product'}
            </button>
          )}
          {!online ? (
            <p className="luna-fp-muted" role="status">
              You are offline. Adding a product needs a connection.
            </p>
          ) : null}
        </form>
      )}
    </section>
  );
}
