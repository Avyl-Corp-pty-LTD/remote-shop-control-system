import { useState, type ReactNode } from 'react';
import { OwnerProductCostEntry, type ProductCostWriter } from './OwnerProductCostEntry';
import { Link } from 'react-router-dom';
import type { OwnerInventoryValuationV1 } from '@avyl/sync-contracts';
import type {
  loadEmergencyCostAttention,
  StockProductRow,
} from '../../features/inventory/inventory-client';
import { costingBannerCopy, coverageLabel, exclusionLabel } from './ownerCostingCopy';
import {
  CLIENT_UNAVAILABLE,
  declarationCondition,
  latestRevisionByProduct,
  type CostingSetupState,
  type ReaderLoadState,
} from './ownerCostingSetupState';
import { Money } from './OwnerMoney';
import {
  formatOwnerInventoryQuantity,
  formatOwnerMoney,
  formatOwnerTime,
} from './owner-formatters';

export type CostingValuationRead = {
  readonly data: OwnerInventoryValuationV1 | undefined;
  readonly loading: boolean;
  readonly failed: boolean;
  /** Support token for the last failure (see readerDiagnostic), or null. */
  readonly diagnostic?: string | null;
  readonly retry: () => unknown;
};

export type EmergencyCostItem = Awaited<ReturnType<typeof loadEmergencyCostAttention>>[number];

/** The all-time emergency purchase lines that entered stock without a recorded cost. */
export type EmergencyCostRead = {
  readonly state: ReaderLoadState;
  readonly items: readonly EmergencyCostItem[] | null;
  readonly diagnostic: string | null;
  readonly retry: () => unknown;
};

type Product = OwnerInventoryValuationV1['costProducts'][number];

type Props = {
  readonly valuation: CostingValuationRead | null;
  readonly setup: CostingSetupState;
  readonly retrySetup: () => unknown;
  readonly rows: readonly StockProductRow[] | null;
  readonly children: ReactNode; // the Activate costing card
  readonly emergency: EmergencyCostRead;
  /** Lets the Owner enter an opening cost from a product's Details; null hides the form. */
  readonly costWriter?: ProductCostWriter | null;
};

/** Amounts are shown only when the reader says they are trustworthy. Null is never zero. */
function hasAmount(value: string | null | undefined): value is string {
  return value !== null && value !== undefined;
}

type CardView = { value: ReactNode; note: ReactNode };

function recordedCostCard(v: OwnerInventoryValuationV1): CardView {
  switch (v.costValuationState) {
    case 'NOT_ACTIVATED':
      return { value: 'Not available', note: 'Costing has not been activated for this shop.' };
    case 'UNAVAILABLE':
      return { value: 'Unavailable', note: 'Cost valuation could not be read.' };
    case 'INTEGRITY_ERROR':
      return { value: 'Unavailable', note: 'Cost integrity needs review. No total is shown.' };
    case 'NO_STOCK':
      return { value: 'No stock', note: 'No stock is currently recorded.' };
    case 'UNKNOWN':
      return { value: 'Not available', note: 'Acquisition cost is unknown for all stock.' };
    case 'PARTIAL':
      return hasAmount(v.knownCostValueCents)
        ? {
            value: <Money cents={v.knownCostValueCents} />,
            note: 'Known-cost stock only. Some stock has unknown cost.',
          }
        : { value: 'Unavailable', note: 'Cost valuation could not be read.' };
    case 'COMPLETE':
      return hasAmount(v.knownCostValueCents)
        ? {
            value: <Money cents={v.knownCostValueCents} />,
            note: 'Cost is known for all recorded stock.',
          }
        : { value: 'Unavailable', note: 'Cost valuation could not be read.' };
  }
}

function potentialSalesCard(v: OwnerInventoryValuationV1): CardView {
  const excluded = v.retailExclusions.totalExcludedProducts;
  const base = 'Value of eligible stock at current selling prices. Not profit or expected cash.';
  switch (v.retailValuationState) {
    case 'UNAVAILABLE':
    case 'INTEGRITY_ERROR':
      return { value: 'Unavailable', note: 'Selling-price valuation could not be verified.' };
    case 'NO_STOCK':
      return { value: 'No stock', note: 'No stock is currently recorded.' };
    case 'PARTIAL':
    case 'COMPLETE':
      if (!hasAmount(v.retailValueCents))
        return { value: 'Unavailable', note: 'Selling-price valuation could not be read.' };
      return {
        value: <Money cents={v.retailValueCents} />,
        note:
          v.retailValuationState === 'PARTIAL' ? (
            <>
              {base} {excluded} {excluded === 1 ? 'product is' : 'products are'} not included.
            </>
          ) : (
            base
          ),
      };
  }
}

function coverageCard(v: OwnerInventoryValuationV1): CardView {
  const c = v.costCoverage;
  const stocked = c.completeProducts + c.partialProducts + c.unknownProducts;
  if (v.costValuationState === 'UNAVAILABLE' || v.costValuationState === 'INTEGRITY_ERROR')
    return { value: 'Unavailable', note: 'Cost coverage could not be verified.' };
  if (v.costValuationState === 'NOT_ACTIVATED')
    return {
      value: 'Not available',
      note: `Costing is not active, so cost coverage is not measured${stocked > 0 ? ` for ${stocked} stocked ${stocked === 1 ? 'product' : 'products'}` : ''}.`,
    };
  if (v.costValuationState === 'NO_STOCK')
    return { value: 'No stock', note: 'No stock is currently recorded.' };
  return {
    value: `${c.completeProducts} of ${stocked}`,
    note: `${c.completeProducts} fully costed · ${c.partialProducts} partly costed · ${c.unknownProducts} unknown cost`,
  };
}

/** What each card measures, shown while its value is loading or unavailable. */
const cardPurpose = {
  cost: 'Known acquisition cost of stock on hand. Unknown cost is never counted as zero.',
  sales: 'Value of eligible stock at current selling prices. Not profit or expected cash.',
  coverage: 'Products whose stock on hand has a fully known acquisition cost.',
} as const;

/**
 * The three cards keep their place while valuation loads or fails, so the page does not jump
 * and a missing reading is never presented as R0.
 */
function SummaryCards({
  v,
  phase,
}: {
  v: OwnerInventoryValuationV1 | undefined;
  phase: ReaderLoadState;
}) {
  const pending = (id: keyof typeof cardPurpose): CardView => ({
    value:
      phase === 'loading' ? (
        <span className="costing-card-pending">Loading…</span>
      ) : (
        <span className="costing-card-pending">Unavailable</span>
      ),
    note: cardPurpose[id],
  });
  const cards = [
    { id: 'cost', label: 'Recorded cost of stock', ...(v ? recordedCostCard(v) : pending('cost')) },
    {
      id: 'sales',
      label: 'Potential sales value',
      ...(v ? potentialSalesCard(v) : pending('sales')),
    },
    {
      id: 'coverage',
      label: 'Products fully costed',
      ...(v ? coverageCard(v) : pending('coverage')),
    },
  ];
  return (
    <ul className="costing-cards" aria-label="Costing summary" aria-busy={phase === 'loading'}>
      {cards.map((card) => (
        <li key={card.id} className="costing-summary-card">
          <span className="costing-card-label">{card.label}</span>
          <strong className="costing-card-value">{card.value}</strong>
          <span className="costing-card-note">{card.note}</span>
        </li>
      ))}
    </ul>
  );
}

const untrusted = (state: string) => state === 'UNAVAILABLE' || state === 'INTEGRITY_ERROR';

function productCostCell(v: OwnerInventoryValuationV1, p: Product): ReactNode {
  if (v.costValuationState === 'NOT_ACTIVATED') return 'Not available';
  if (untrusted(v.costValuationState)) return 'Unavailable';
  if (p.costCoverage === 'INTEGRITY_ERROR' || p.integrityState === 'INTEGRITY_ERROR')
    return 'Unavailable';
  if (p.costCoverage === 'UNKNOWN') return 'Unknown';
  if (!hasAmount(p.knownCostCents)) return 'Unavailable';
  return <Money cents={p.knownCostCents} />;
}

function productCoverageText(v: OwnerInventoryValuationV1, p: Product) {
  if (v.costValuationState === 'NOT_ACTIVATED') return 'Not activated';
  if (untrusted(v.costValuationState)) return coverageLabel.INTEGRITY_ERROR;
  return coverageLabel[p.costCoverage];
}

/** The badge style follows the state actually shown, not the raw per-product coverage. */
function productCoverageTone(v: OwnerInventoryValuationV1, p: Product) {
  if (v.costValuationState === 'NOT_ACTIVATED') return 'not_activated';
  if (untrusted(v.costValuationState)) return 'integrity_error';
  return p.costCoverage.toLowerCase();
}

function ProductRow({
  v,
  p,
  costWriter,
}: {
  v: OwnerInventoryValuationV1;
  p: Product;
  costWriter: ProductCostWriter | null;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = `costing-detail-${p.productId}`;
  const qty = (value: string) =>
    formatOwnerInventoryQuantity(value, p.unitMaxDecimals, p.unitCode) ?? 'Unavailable';
  const costed = v.costValuationState !== 'NOT_ACTIVATED';
  const costTrusted = !untrusted(v.costValuationState);
  const retailTrusted = !untrusted(v.retailValuationState);
  return (
    <>
      <tr>
        <th scope="row" data-label="Product">
          <span className="costing-product-name">{p.name}</span>
          <span className="costing-secondary">
            {hasAmount(p.sellingPriceCents)
              ? `Sells at ${formatOwnerMoney(p.sellingPriceCents)}`
              : 'No current selling price'}
          </span>
        </th>
        <td data-label="On hand">{qty(p.stockQuantity)}</td>
        <td data-label="Cost coverage">
          <span className={`costing-badge costing-badge-${productCoverageTone(v, p)}`}>
            {productCoverageText(v, p)}
          </span>
        </td>
        <td data-label="Known cost">{productCostCell(v, p)}</td>
        <td data-label="Potential sales">
          {!retailTrusted ? (
            'Unavailable'
          ) : p.retailExclusionReason ? (
            <span className="costing-secondary">Not included</span>
          ) : hasAmount(p.retailValueCents) ? (
            <Money cents={p.retailValueCents} />
          ) : (
            'Unavailable'
          )}
        </td>
        <td className="costing-expander-cell">
          <button
            type="button"
            className="costing-expander"
            aria-expanded={open}
            aria-controls={detailsId}
            onClick={() => setOpen(!open)}
          >
            {open ? 'Hide details' : 'Details'}{' '}
            <span className="costing-visually-hidden">for {p.name}</span>
          </button>
        </td>
      </tr>
      {open ? (
        <tr id={detailsId} className="costing-detail-row">
          <td colSpan={6}>
            <dl className="costing-detail-list">
              {!costTrusted ? (
                <div>
                  <dt>Cost</dt>
                  <dd>Cost information needs review, so no cost amounts are shown.</dd>
                </div>
              ) : costed ? (
                <>
                  <div>
                    <dt>Known-cost quantity</dt>
                    <dd>{qty(p.costedQuantity)}</dd>
                  </div>
                  <div>
                    <dt>Unknown-cost quantity</dt>
                    <dd>{qty(p.unknownQuantity)}</dd>
                  </div>
                  <div>
                    <dt>Average known unit cost</dt>
                    <dd>
                      {hasAmount(p.averageKnownCostCents) ? (
                        <>
                          <Money cents={p.averageKnownCostCents} />
                          {p.costCoverage === 'PARTIAL' ? ' (costed portion only)' : ''}
                        </>
                      ) : (
                        'Not available'
                      )}
                    </dd>
                  </div>
                </>
              ) : (
                <div>
                  <dt>Cost</dt>
                  <dd>Costing is not active, so no acquisition cost is recorded.</dd>
                </div>
              )}
              <div>
                <dt>Selling price</dt>
                <dd>
                  {hasAmount(p.sellingPriceCents) ? (
                    <Money cents={p.sellingPriceCents} />
                  ) : (
                    'Not set'
                  )}
                </dd>
              </div>
              <div>
                <dt>Potential sales value</dt>
                <dd>
                  {!retailTrusted
                    ? 'Unavailable'
                    : p.retailExclusionReason
                      ? `Not included: ${exclusionLabel[p.retailExclusionReason]}`
                      : hasAmount(p.retailValueCents)
                        ? formatOwnerMoney(p.retailValueCents)
                        : 'Unavailable'}
                </dd>
              </div>
            </dl>
            <OwnerProductCostEntry productId={p.productId} writer={costWriter} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

function ProductValuation({
  v,
  phase,
  costWriter,
}: {
  v: OwnerInventoryValuationV1 | undefined;
  phase: ReaderLoadState;
  costWriter: ProductCostWriter | null;
}) {
  return (
    <section aria-labelledby="costing-products-title" className="costing-card">
      <h2 id="costing-products-title">Product valuation</h2>
      {!v ? (
        <p className="costing-secondary" aria-busy={phase === 'loading'}>
          {phase === 'loading'
            ? 'Loading product values…'
            : 'Product values appear here once stock valuation loads.'}
        </p>
      ) : v.costProducts.length === 0 ? (
        <p>No stocked products. Nothing is valued.</p>
      ) : (
        <div className="costing-table-wrap">
          <table className="costing-table">
            <caption className="costing-visually-hidden">
              Stock quantities and valuation by product
            </caption>
            <thead>
              <tr>
                <th scope="col">Product</th>
                <th scope="col">On hand</th>
                <th scope="col">Cost coverage</th>
                <th scope="col">Known cost</th>
                <th scope="col">Potential sales</th>
                <th scope="col">
                  <span className="costing-visually-hidden">Details</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {v.costProducts.map((p) => (
                <ProductRow key={p.productId} v={v} p={p} costWriter={costWriter} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function EmergencyAttention({ emergency }: { emergency: EmergencyCostRead }) {
  if (emergency.state === 'failed')
    return (
      <p role="alert" className="costing-inline-error">
        Emergency purchases could not be checked for missing costs.{' '}
        <button
          type="button"
          className="costing-text-button"
          onClick={() => void emergency.retry()}
        >
          Retry
        </button>
      </p>
    );
  const items = emergency.state === 'loaded' ? (emergency.items ?? []) : [];
  if (items.length === 0) return null;
  return (
    <>
      <h3>Emergency purchases recorded without a cost</h3>
      <ul className="costing-attention-list">
        {items.map((item) => (
          <li key={item.purchaseLineId}>
            <strong>{item.productName}</strong> — from {item.supplierName},{' '}
            {formatOwnerTime(item.recordedAt)}. No acquisition cost was recorded.
          </li>
        ))}
      </ul>
      <p className="costing-secondary">
        <Link to="/owner/stock?view=procurement&procurement=emergency" preventScrollReset>
          View emergency purchases in Procurement
        </Link>
      </p>
    </>
  );
}

function Attention({
  v,
  setup,
  rows,
  emergency,
}: {
  v: OwnerInventoryValuationV1 | null;
  setup: CostingSetupState;
  rows: readonly StockProductRow[] | null;
  emergency: EmergencyCostRead;
}) {
  const state = setup.status?.state;
  const items: { key: string; name: string; text: string }[] = [];
  const preparing =
    state === 'PREPARING' ||
    state === 'BLOCKED' ||
    state === 'AWAITING_AUTHORIZATION' ||
    state === 'READY';
  // Without a current declarations read, "missing" or "stale" cannot be known; the Activate costing card
  // reports that failure once, so nothing is classified here.
  if (preparing && rows && setup.declarationsState === 'loaded') {
    const latest = latestRevisionByProduct(setup.revisions);
    for (const row of rows) {
      if (BigInt(row.expectedQuantityThousandths) <= 0n) continue;
      const condition = declarationCondition(
        row.expectedQuantityThousandths,
        latest.get(row.productId),
      );
      if (condition === 'missing')
        items.push({ key: row.productId, name: row.name, text: 'Opening cost not declared yet.' });
      if (condition === 'stale')
        items.push({
          key: row.productId,
          name: row.name,
          text: 'Stock changed since the last declaration. A new declaration is needed.',
        });
    }
  } else if (state === 'ACTIVE' && v && !untrusted(v.costValuationState)) {
    for (const p of v.costProducts) {
      if (p.costCoverage === 'PARTIAL')
        items.push({
          key: p.productId,
          name: p.name,
          text: `Part of this stock has unknown cost (${formatOwnerInventoryQuantity(p.unknownQuantity, p.unitMaxDecimals, p.unitCode) ?? 'quantity unavailable'}).`,
        });
      if (p.costCoverage === 'UNKNOWN')
        items.push({ key: p.productId, name: p.name, text: 'Acquisition cost is unknown.' });
    }
  }
  const missingPrice =
    v?.costProducts.filter((p) => p.retailExclusionReason === 'MISSING_PRICE') ?? [];
  const emergencyShown =
    emergency.state === 'failed' ||
    (emergency.state === 'loaded' && (emergency.items?.length ?? 0) > 0);
  if (items.length === 0 && missingPrice.length === 0 && !emergencyShown) return null;
  return (
    <section aria-labelledby="costing-attention-title" className="costing-card">
      <h2 id="costing-attention-title">Products needing attention</h2>
      {items.length > 0 ? (
        <ul className="costing-attention-list">
          {items.map((item) => (
            <li key={item.key}>
              <strong>{item.name}</strong> — {item.text}
            </li>
          ))}
        </ul>
      ) : null}
      {state === 'ACTIVE' && items.length > 0 ? (
        <p className="costing-secondary">
          Unknown acquisition cost stays unknown until that stock is sold. Recording a cost on a
          later purchase does not correct stock that already has unknown cost.
        </p>
      ) : null}
      {missingPrice.length > 0 ? (
        <>
          <h3>Left out of potential sales value</h3>
          <ul className="costing-attention-list">
            {missingPrice.map((p) => (
              <li key={p.productId}>
                <strong>{p.name}</strong> — no current selling price.
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <EmergencyAttention emergency={emergency} />
    </section>
  );
}

const readerStateLabel = (state: ReaderLoadState, diagnostic: string | null | undefined) =>
  state === 'failed'
    ? `failed (${diagnostic ?? 'UNKNOWN'})`
    : state === 'loaded'
      ? 'loaded'
      : 'loading';

function Advanced({
  v,
  setup,
  valuationPhase,
  valuationDiagnostic,
  emergency,
}: {
  v: OwnerInventoryValuationV1 | null;
  setup: CostingSetupState;
  valuationPhase: ReaderLoadState;
  valuationDiagnostic: string | null | undefined;
  emergency: EmergencyCostRead;
}) {
  const ex = v?.retailExclusions;
  return (
    <details className="costing-card costing-advanced">
      <summary>Advanced financial information</summary>
      <div className="costing-advanced-body">
        <h3>What these figures mean</h3>
        <ul>
          <li>
            <strong>Recorded cost of stock</strong> adds up acquisition cost only where it is known.
            Unknown cost is never counted as zero.
          </li>
          <li>
            <strong>Potential sales value</strong> is current stock at current selling prices. It is
            not profit, margin or expected cash.
          </li>
          <li>These are values for stock on hand now, not historical valuations.</li>
        </ul>
        {v ? (
          <>
            {ex && ex.totalExcludedProducts > 0 ? (
              <>
                <h3>Products excluded from potential sales value ({ex.totalExcludedProducts})</h3>
                <ul>
                  <li>Negative stock: {ex.negativeStockProducts}</li>
                  <li>Inactive: {ex.inactiveProducts}</li>
                  <li>Not for sale: {ex.notForSaleProducts}</li>
                  <li>No fixed selling price: {ex.unsupportedPricingProducts}</li>
                  <li>No current selling price: {ex.missingPriceProducts}</li>
                </ul>
              </>
            ) : null}
            <h3>Integrity and rounding</h3>
            <ul>
              <li>Cost integrity: {v.integrity.cost}</li>
              <li>Selling-price integrity: {v.integrity.retail}</li>
              <li>Rounding: {v.rounding.method.replace('_', '-').toLowerCase()}</li>
              <li>Costing method: {v.calculationContractVersion ?? 'Not active'}</li>
              <li>Valuation as of: {formatOwnerTime(v.asOf)}</li>
            </ul>
          </>
        ) : null}
        {setup.status ? (
          <>
            <h3>Support information</h3>
            <ul>
              <li>Status: {setup.status.state}</li>
              <li>Released: {setup.status.globalRelease ? 'yes' : 'no'}</li>
              <li>
                Shop authorization:{' '}
                {setup.status.shopAuthorizationAvailable ? 'issued' : 'not issued'}
              </li>
              <li>Last refusal: {setup.status.lastRefusalCode ?? 'none'}</li>
            </ul>
          </>
        ) : null}
        {emergency.state === 'loaded' ? (
          <p>Emergency purchase lines without a recorded cost: {emergency.items?.length ?? 0}</p>
        ) : null}
        <h3>Support diagnostics</h3>
        <ul className="costing-diagnostics">
          <li>Costing status: {readerStateLabel(setup.loadState, setup.statusDiagnostic)}</li>
          <li>
            Opening declarations:{' '}
            {readerStateLabel(setup.declarationsState, setup.declarationsDiagnostic)}
          </li>
          <li>Stock valuation: {readerStateLabel(valuationPhase, valuationDiagnostic)}</li>
          <li>Emergency cost check: {readerStateLabel(emergency.state, emergency.diagnostic)}</li>
        </ul>
      </div>
    </details>
  );
}

function StatusBanner({
  setup,
  retry,
  sessionActive,
}: {
  setup: CostingSetupState;
  retry: () => unknown;
  sessionActive: boolean;
}) {
  if (setup.loadState === 'loading' && !setup.status)
    return (
      <div className="costing-banner costing-banner-neutral" aria-busy="true">
        <h3>Checking costing status…</h3>
        <p className="costing-secondary">This only takes a moment.</p>
      </div>
    );
  if (!setup.status && setup.statusDiagnostic === CLIENT_UNAVAILABLE)
    return (
      <div className="costing-banner costing-banner-attention" role="alert">
        <h3>Costing status could not be loaded</h3>
        <p>
          LUNA is not connected to its online service on this device. Reload the app, and contact
          support if this continues.
        </p>
      </div>
    );
  if (!setup.status)
    return (
      <div className="costing-banner costing-banner-attention" role="alert">
        <h3>Costing status could not be loaded</h3>
        <p>
          The Activate costing card stays hidden until LUNA can confirm this shop’s costing status.
        </p>
        <p>
          <button type="button" className="costing-text-button" onClick={() => void retry()}>
            Retry costing status
          </button>
        </p>
      </div>
    );
  const copy = costingBannerCopy(setup.status, sessionActive);
  return (
    <div className={`costing-banner costing-banner-${copy.tone}`} role="status">
      <h3>{copy.title}</h3>
      <p>{copy.body}</p>
      {setup.status.state === 'ACTIVE' ? (
        <p>
          <Link to="/owner/stock?view=procurement" preventScrollReset>
            Go to Procurement
          </Link>
        </p>
      ) : null}
    </div>
  );
}

export function OwnerCostingWorkspace({
  valuation,
  setup,
  retrySetup,
  rows,
  children,
  emergency,
  costWriter = null,
}: Props) {
  const [refreshing, setRefreshing] = useState(false);
  const v = valuation && !valuation.failed ? valuation.data : undefined;
  // A failed refetch keeps the last good data in the query cache; it is never shown as current.
  const valuationPhase: ReaderLoadState = v
    ? 'loaded'
    : valuation && valuation.loading && !valuation.failed
      ? 'loading'
      : 'failed';

  async function refreshAll() {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await Promise.allSettled([
        Promise.resolve().then(() => valuation?.retry()),
        Promise.resolve().then(() => retrySetup()),
        Promise.resolve().then(() => emergency.retry()),
      ]);
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div className="costing-workspace">
      <header className="costing-header">
        <div className="costing-heading">
          <h2 className="costing-title">Stock costing</h2>
          <p className="costing-secondary">Current stock valuation and costing status.</p>
        </div>
        <div className="costing-freshness">
          <p className="costing-secondary" aria-live="off">
            {v
              ? `Valuation as of ${formatOwnerTime(v.asOf)}`
              : valuationPhase === 'loading'
                ? 'Loading valuation…'
                : 'Valuation not loaded'}
          </p>
          <button
            type="button"
            className="costing-refresh"
            onClick={() => void refreshAll()}
            disabled={refreshing}
            aria-busy={refreshing}
          >
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </header>
      <StatusBanner
        setup={setup}
        retry={retrySetup}
        sessionActive={costWriter?.sessionActive === true}
      />
      <SummaryCards v={v} phase={valuationPhase} />
      {valuationPhase === 'failed' ? (
        <p role="alert" className="costing-inline-error">
          Stock valuation could not be loaded, so no amounts are shown.{' '}
          <button
            type="button"
            className="costing-text-button"
            onClick={() => void valuation?.retry()}
            disabled={!valuation}
          >
            Retry valuation
          </button>
        </p>
      ) : null}
      <Attention v={v ?? null} setup={setup} rows={rows} emergency={emergency} />
      <ProductValuation v={v} phase={valuationPhase} costWriter={costWriter} />
      {children}
      <Advanced
        v={v ?? null}
        setup={setup}
        valuationPhase={valuationPhase}
        valuationDiagnostic={valuation?.diagnostic}
        emergency={emergency}
      />
    </div>
  );
}
