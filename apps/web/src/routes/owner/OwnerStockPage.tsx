import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { InventoryRecoveryPanel } from './InventoryRecoveryPanel';
import { OwnerStockReconciliation } from './OwnerStockReconciliation';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import { invalidateOwnerModules } from '../../data/remote/owner-dashboard';
import { useOwnerOnlineGuard } from '../../features/owner/assert-owner-online';
import {
  loadEmergencyCostAttention,
  loadExcessAttention,
  loadStockProducts,
  setLowStockThreshold,
  type ExcessAttentionPage,
  type StockProductRow,
} from '../../features/inventory/inventory-client';
import {
  EXPECTED_STOCK_CAPTION,
  formatThousandths,
  STOCK_STATE_LABEL,
  stockStateFor,
} from '../../features/inventory/inventory-domain';

type CostAttention = Awaited<ReturnType<typeof loadEmergencyCostAttention>>;

export default function OwnerStockPage({
  showTitle = true,
}: { readonly showTitle?: boolean } = {}) {
  const { account, capabilities } = useAccess();
  const assertOnline = useOwnerOnlineGuard();
  const queryClient = useQueryClient();
  const [rows, setRows] = useState<StockProductRow[] | null>(null);
  const [excess, setExcess] = useState<ExcessAttentionPage | null>(null);
  const [excessItems, setExcessItems] = useState<ExcessAttentionPage['items']>([]);
  const [costs, setCosts] = useState<CostAttention | null>(null);
  const [thresholds, setThresholds] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  async function reloadProducts() {
    const state = getSupabaseClient();
    if (!account || state.kind !== 'ready') throw new Error('Stock is unavailable.');
    setRows(await loadStockProducts(state.client, account.shopId));
  }

  useEffect(() => {
    const state = getSupabaseClient();
    if (!account || state.kind !== 'ready') {
      Promise.reject(new Error('Stock is unavailable.')).catch(() => setFailed(true));
      return;
    }
    Promise.all([
      loadStockProducts(state.client, account.shopId),
      loadExcessAttention(state.client, account.shopId),
      loadEmergencyCostAttention(state.client, account.shopId),
    ])
      .then(([stock, attention, cost]) => {
        setRows(stock);
        setExcess(attention);
        setExcessItems(attention.items);
        setCosts(cost);
      })
      .catch(() => setFailed(true));
  }, [account]);

  async function saveThreshold(row: StockProductRow, clear: boolean) {
    const state = getSupabaseClient();
    if (!account || state.kind !== 'ready') return;
    const text = clear ? null : (thresholds[row.productId] ?? '');
    try {
      assertOnline();
      const outcome = await setLowStockThreshold(state.client, account.shopId, row.productId, text);
      if (outcome.code === 'unchanged') {
        setNotice('No change was needed.');
        return;
      }
      setNotice(`${row.name}: threshold saved.`);
      void invalidateOwnerModules(queryClient, account.shopId, account.authGeneration, [
        'stock',
        'attention',
        'home',
        'activity',
      ]).catch(() => undefined);
      try {
        await reloadProducts();
      } catch {
        setNotice("Threshold saved, but the stock list couldn't refresh.");
      }
    } catch (error) {
      setNotice(
        error instanceof Error && error.message.includes('owner_offline')
          ? 'Connect to make this change.'
          : 'The threshold was not saved. Check the value; inactive products cannot get a new threshold.',
      );
    }
  }

  async function loadMore() {
    const state = getSupabaseClient();
    if (!account || state.kind !== 'ready' || !excess?.nextCursor) return;
    const page = await loadExcessAttention(state.client, account.shopId, excess.nextCursor);
    setExcess(page);
    setExcessItems((items) => [...items, ...page.items]);
  }

  return (
    <main className="inventory-page" aria-labelledby="owner-stock-title">
      {showTitle && <h1 id="owner-stock-title">Stock</h1>}
      <p className="inventory-caption">{EXPECTED_STOCK_CAPTION}</p>
      {failed ? (
        <p role="alert" className="inventory-alert">
          Stock could not be loaded. Check the connection and try again.
        </p>
      ) : null}
      {notice ? (
        <p role="status">
          {notice}
          {notice.includes("couldn't refresh") && (
            <button
              type="button"
              onClick={() =>
                void reloadProducts()
                  .then(() => setNotice('Stock refreshed.'))
                  .catch(() => setNotice("Threshold saved, but the stock list couldn't refresh."))
              }
            >
              Refresh
            </button>
          )}
        </p>
      ) : null}

      <section aria-labelledby="owner-products">
        <h2 id="owner-products">Products</h2>
        <ul className="inventory-list">
          {(rows ?? []).map((row) => {
            const state = stockStateFor(row);
            return (
              <li key={row.productId} className={`inventory-item inventory-item-${state}`}>
                <strong>{row.name}</strong> · {STOCK_STATE_LABEL[state]} ·{' '}
                {row.isInitialized
                  ? `${formatThousandths(row.expectedQuantityThousandths, row.unitMaxDecimals)} ${row.unitCode}`
                  : 'No opening stock yet'}
                {row.lowStockThresholdThousandths !== null ? (
                  <span>
                    {' '}
                    · threshold{' '}
                    {formatThousandths(row.lowStockThresholdThousandths, row.unitMaxDecimals)}
                  </span>
                ) : (
                  <span> · no threshold</span>
                )}
                <div className="inventory-threshold">
                  <label className="inventory-field">
                    Low-stock threshold
                    <input
                      inputMode="decimal"
                      value={thresholds[row.productId] ?? ''}
                      onChange={(event) =>
                        setThresholds({ ...thresholds, [row.productId]: event.target.value })
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className="inventory-touch"
                    disabled={!account || !capabilities.canSync}
                    onClick={() => saveThreshold(row, false)}
                  >
                    Save threshold
                  </button>
                  <button
                    type="button"
                    className="inventory-touch"
                    disabled={!account || !capabilities.canSync}
                    onClick={() => saveThreshold(row, true)}
                  >
                    Clear threshold
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="owner-excess">
        <h2 id="owner-excess">Unconfirmed delivery reports</h2>
        <p className="inventory-caption">
          Delivery quantity exceeded the amount still expected. Not recorded as stock.
        </p>
        {excessItems.length === 0 ? <p>No reports.</p> : null}
        <ul className="inventory-list">
          {excessItems.map((item) => (
            <li
              key={item.operationId + item.purchaseLineId}
              className="inventory-item inventory-item-attention"
            >
              <strong>UNCONFIRMED DELIVERY REPORT</strong> · {item.productName} ·{' '}
              {item.supplierName}
              <div>
                Submitted {formatThousandths(item.submittedThousandths, 3)} · still expected{' '}
                {formatThousandths(item.remainingThousandths, 3)} · Not recorded as stock.
              </div>
            </li>
          ))}
        </ul>
        {excess?.hasMore ? (
          <button type="button" className="inventory-touch" onClick={loadMore}>
            Load more reports
          </button>
        ) : null}
        {excess ? (
          <p className="inventory-caption">
            {excess.totalCount} report{excess.totalCount === '1' ? '' : 's'} in total.
          </p>
        ) : null}
      </section>

      <InventoryRecoveryPanel />
      {account?.role === 'owner' ? <OwnerStockReconciliation /> : null}

      <section aria-labelledby="owner-costs">
        <h2 id="owner-costs">Emergency purchases with unknown cost</h2>
        <p className="inventory-caption">Stock is recorded. The cost still needs review.</p>
        {costs && costs.length === 0 ? <p>None.</p> : null}
        <ul className="inventory-list">
          {(costs ?? []).map((item) => (
            <li key={item.purchaseLineId} className="inventory-item">
              {item.productName} · {item.supplierName} · {item.recordedAt.slice(0, 10)} · Cost
              unknown
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
