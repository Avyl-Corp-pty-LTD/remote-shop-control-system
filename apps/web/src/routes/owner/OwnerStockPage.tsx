import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { InventoryRecoveryPanel } from './InventoryRecoveryPanel';
import { OwnerStockReconciliation } from './OwnerStockReconciliation';
import { OwnerCostSetup } from './OwnerCostSetup';
import { OwnerEmergencyPurchasePanel } from './OwnerEmergencyPurchasePanel';
import { OwnerProcurementPanel } from './OwnerProcurementPanel';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import { getSupabaseClient } from '../../data/remote/client';
import { invalidateOwnerModules } from '../../data/remote/owner-dashboard';
import { useOwnerOnlineGuard } from '../../features/owner/assert-owner-online';
import { useShopSession } from '../../features/sessions/useShopSession';
import { listOpenInventoryAttemptRecovery } from '../../data/local/inventory-attempts';
import {
  loadEmergencyCostAttention,
  loadExcessAttention,
  loadStockProducts,
  setLowStockThreshold,
  createRecordContext,
  submitOpeningStock,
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
type ReaderLoadState = 'loading' | 'loaded' | 'failed';

function openingNoticeRole(notice: string | null): 'alert' | 'status' {
  if (!notice) return 'status';
  return /^(Choose at least one|Select |Connect to set|Open a current|An opening-stock operation|Opening stock was not recorded|Opening stock may have been recorded)/u.test(
    notice,
  )
    ? 'alert'
    : 'status';
}

export default function OwnerStockPage({
  showTitle = true,
  section = 'all',
}: {
  readonly showTitle?: boolean;
  readonly section?: 'overview' | 'products' | 'procurement' | 'reconciliation' | 'costing' | 'all';
} = {}) {
  const { account, capabilities } = useAccess();
  const assertOnline = useOwnerOnlineGuard();
  const shopSession = useShopSession();
  const queryClient = useQueryClient();
  const invalidateStockReads = useCallback(async () => {
    if (!account) return;
    await invalidateOwnerModules(queryClient, account.shopId, account.authGeneration, ['stock']);
  }, [account, queryClient]);
  const [stockRows, setStockRows] = useState<StockProductRow[] | null>(null);
  const [stockReaderState, setStockReaderState] = useState<ReaderLoadState>('loading');
  const [stockStateShopId, setStockStateShopId] = useState<string | null>(null);
  const [excess, setExcess] = useState<ExcessAttentionPage | null>(null);
  const [excessItems, setExcessItems] = useState<ExcessAttentionPage['items']>([]);
  const [excessReaderState, setExcessReaderState] = useState<ReaderLoadState>('loading');
  const [excessStateShopId, setExcessStateShopId] = useState<string | null>(null);
  const [costs, setCosts] = useState<CostAttention | null>(null);
  const [costsReaderState, setCostsReaderState] = useState<ReaderLoadState>('loading');
  const [costsStateShopId, setCostsStateShopId] = useState<string | null>(null);
  const [thresholds, setThresholds] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [openingQuantities, setOpeningQuantities] = useState<Record<string, string>>({});
  const [openingSelected, setOpeningSelected] = useState<Record<string, boolean>>({});
  const [openingBusy, setOpeningBusy] = useState(false);
  const [openingOutcomeUnknown, setOpeningOutcomeUnknown] = useState(false);
  const [productSearch, setProductSearch] = useState('');
  const [productFilter, setProductFilter] = useState<'all' | 'attention' | 'uninitialized'>('all');
  const openingSubmitLock = useRef(false);
  const stockLoadState = stockStateShopId === account?.shopId ? stockReaderState : 'loading';
  const rows =
    stockStateShopId === account?.shopId && stockReaderState === 'loaded' ? stockRows : null;
  const excessLoadState = excessStateShopId === account?.shopId ? excessReaderState : 'loading';
  const currentExcess = excessStateShopId === account?.shopId ? excess : null;
  const currentExcessItems = excessStateShopId === account?.shopId ? excessItems : [];
  const costsLoadState = costsStateShopId === account?.shopId ? costsReaderState : 'loading';
  const currentCosts = costsStateShopId === account?.shopId ? costs : null;

  async function reloadProducts() {
    const state = getSupabaseClient();
    setStockStateShopId(account?.shopId ?? null);
    setStockReaderState('loading');
    setStockRows(null);
    if (!account || state.kind !== 'ready') {
      setStockReaderState('failed');
      throw new Error('Stock is unavailable.');
    }
    try {
      const stock = await loadStockProducts(state.client, account.shopId);
      setStockRows(stock);
      setStockReaderState('loaded');
    } catch (error) {
      setStockRows(null);
      setStockReaderState('failed');
      throw error;
    }
  }

  useEffect(() => {
    let current = true;
    const state = getSupabaseClient();
    if (!account || state.kind !== 'ready') {
      void Promise.resolve().then(() => {
        if (!current) return;
        setStockStateShopId(account?.shopId ?? null);
        setStockRows(null);
        setStockReaderState('failed');
        setExcessStateShopId(account?.shopId ?? null);
        setExcess(null);
        setExcessItems([]);
        setExcessReaderState('failed');
        setCostsStateShopId(account?.shopId ?? null);
        setCosts(null);
        setCostsReaderState('failed');
      });
      return () => {
        current = false;
      };
    }

    void loadStockProducts(state.client, account.shopId)
      .then((stock) => {
        if (!current) return;
        setStockStateShopId(account.shopId);
        setStockRows(stock);
        setStockReaderState('loaded');
      })
      .catch(() => {
        if (!current) return;
        setStockStateShopId(account.shopId);
        setStockRows(null);
        setStockReaderState('failed');
      });

    if (section === 'reconciliation' || section === 'all') {
      void Promise.resolve().then(() => {
        if (!current) return;
        setExcessStateShopId(account.shopId);
        setExcessReaderState('loading');
      });
      void loadExcessAttention(state.client, account.shopId)
        .then((attention) => {
          if (!current) return;
          setExcess(attention);
          setExcessItems(attention.items);
          setExcessReaderState('loaded');
        })
        .catch(() => {
          if (!current) return;
          setExcess(null);
          setExcessItems([]);
          setExcessReaderState('failed');
        });
    } else {
      void Promise.resolve().then(() => {
        if (!current) return;
        setExcessStateShopId(account.shopId);
        setExcess(null);
        setExcessItems([]);
        setExcessReaderState('loading');
      });
    }

    if (section === 'costing' || section === 'all') {
      void Promise.resolve().then(() => {
        if (!current) return;
        setCostsStateShopId(account.shopId);
        setCostsReaderState('loading');
      });
      void loadEmergencyCostAttention(state.client, account.shopId)
        .then((cost) => {
          if (!current) return;
          setCosts(cost);
          setCostsReaderState('loaded');
        })
        .catch(() => {
          if (!current) return;
          setCosts(null);
          setCostsReaderState('failed');
        });
    } else {
      void Promise.resolve().then(() => {
        if (!current) return;
        setCostsStateShopId(account.shopId);
        setCosts(null);
        setCostsReaderState('loading');
      });
    }

    return () => {
      current = false;
    };
  }, [account, section]);

  async function reloadExcessAttention() {
    const state = getSupabaseClient();
    if (!account || state.kind !== 'ready') {
      setExcessStateShopId(account?.shopId ?? null);
      setExcessReaderState('failed');
      return;
    }
    setExcessStateShopId(account.shopId);
    setExcessReaderState('loading');
    try {
      const attention = await loadExcessAttention(state.client, account.shopId);
      setExcess(attention);
      setExcessItems(attention.items);
      setExcessReaderState('loaded');
    } catch {
      setExcess(null);
      setExcessItems([]);
      setExcessReaderState('failed');
    }
  }

  async function reloadEmergencyCostAttention() {
    const state = getSupabaseClient();
    if (!account || state.kind !== 'ready') {
      setCostsStateShopId(account?.shopId ?? null);
      setCostsReaderState('failed');
      return;
    }
    setCostsStateShopId(account.shopId);
    setCostsReaderState('loading');
    try {
      setCosts(await loadEmergencyCostAttention(state.client, account.shopId));
      setCostsReaderState('loaded');
    } catch {
      setCosts(null);
      setCostsReaderState('failed');
    }
  }

  useEffect(() => {
    const refreshOpeningRecovery = () => {
      if (!account) return;
      void listOpenInventoryAttemptRecovery(localDatabase, account.shopId)
        .then((entries) => {
          setOpeningOutcomeUnknown(
            entries.some((entry) => entry.operationType === 'inventory.opening_balance'),
          );
        })
        .catch(() => setOpeningOutcomeUnknown(true));
    };
    refreshOpeningRecovery();
    window.addEventListener('avyl:inventory-attempt-resolved', refreshOpeningRecovery);
    return () =>
      window.removeEventListener('avyl:inventory-attempt-resolved', refreshOpeningRecovery);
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
    if (!account || state.kind !== 'ready' || !currentExcess?.nextCursor) return;
    setExcessReaderState('loading');
    try {
      const page = await loadExcessAttention(
        state.client,
        account.shopId,
        currentExcess.nextCursor,
      );
      setExcess(page);
      setExcessItems([...currentExcessItems, ...page.items]);
      setExcessReaderState('loaded');
    } catch {
      setExcessReaderState('failed');
    }
  }

  async function saveOpeningStock() {
    if (openingSubmitLock.current || openingOutcomeUnknown) return;
    const state = getSupabaseClient();
    const selected = (rows ?? []).filter(
      (row) => !row.isInitialized && row.isActive && openingSelected[row.productId],
    );
    const typedButUnselected = (rows ?? []).find(
      (row) =>
        !row.isInitialized &&
        row.isActive &&
        !openingSelected[row.productId] &&
        (openingQuantities[row.productId] ?? '').trim() !== '',
    );
    if (typedButUnselected) {
      setNotice(`Select ${typedButUnselected.name} or clear its opening quantity.`);
      return;
    }
    if (!account || account.role !== 'owner' || !selected.length) {
      setNotice('Choose at least one active product with no opening stock.');
      return;
    }
    if (state.kind !== 'ready' || !capabilities.canSync) {
      setNotice('Connect to set opening stock. Nothing was recorded.');
      return;
    }
    if (
      !shopSession.session ||
      !['open', 'active'].includes(shopSession.session.state) ||
      shopSession.stale
    ) {
      setNotice('Open a current shop session before setting opening stock.');
      return;
    }
    const attemptId = crypto.randomUUID();
    openingSubmitLock.current = true;
    setOpeningBusy(true);
    setNotice(null);
    try {
      const unresolvedOpening = (
        await listOpenInventoryAttemptRecovery(localDatabase, account.shopId)
      ).some((entry) => entry.operationType === 'inventory.opening_balance');
      if (unresolvedOpening) {
        setOpeningOutcomeUnknown(true);
        setNotice(
          'An opening-stock operation is still unresolved. Check its status below before continuing.',
        );
        return;
      }
      assertOnline();
      const outcome = await submitOpeningStock(
        {
          ...createRecordContext({
            db: localDatabase,
            client: state.client,
            shopId: account.shopId,
            actorId: account.userId,
            deviceId: account.deviceId,
            membershipId: account.membershipId,
            shopSessionId: shopSession.session.id,
          }),
          sessionAvailable: async () => {
            const { data } = await state.client.auth.getSession();
            return data.session !== null;
          },
        },
        {
          attemptId,
          openingId: crypto.randomUUID(),
          lines: selected.map((row) => ({
            productId: row.productId,
            productName: row.name,
            unitCode: row.unitCode,
            unitMaxDecimals: row.unitMaxDecimals,
            quantityText: openingQuantities[row.productId] ?? '',
          })),
        },
      );
      if (outcome.kind === 'recorded') {
        setNotice('Opening stock recorded. Stock values are refreshing.');
        void invalidateStockReads().catch(() => undefined);
        setOpeningSelected({});
        setOpeningQuantities({});
        try {
          await reloadProducts();
        } catch {
          setNotice(
            'Opening stock was recorded, but the stock position could not refresh. Use Retry stock loading.',
          );
        }
      } else if (outcome.kind === 'unresolved') {
        setOpeningOutcomeUnknown(true);
        setNotice(
          'Opening stock may have been recorded. Do not submit it again; check its status below.',
        );
      } else if (outcome.kind === 'rejected' || outcome.kind === 'needs_attention') {
        setNotice(
          `Opening stock was not recorded (${outcome.code}). Refresh the list and review the session.`,
        );
      } else if (outcome.kind === 'not_sent') {
        setNotice(outcome.message);
      } else {
        setNotice(`Opening stock was not recorded (${outcome.code}).`);
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Opening stock was not recorded.');
    } finally {
      openingSubmitLock.current = false;
      setOpeningBusy(false);
    }
  }

  const ownerCostClient = getSupabaseClient();
  const latestReceiptAt =
    rows
      ?.map((row) => row.lastReceiptAt)
      .filter((value): value is string => value !== null)
      .sort((a, b) => b.localeCompare(a))[0] ?? null;
  return (
    <main className="inventory-page" aria-labelledby="owner-stock-title">
      {showTitle && <h1 id="owner-stock-title">Stock</h1>}
      <p className="inventory-caption">{EXPECTED_STOCK_CAPTION}</p>
      {stockLoadState === 'loading' && rows === null ? (
        <p role="status">Loading stock products…</p>
      ) : null}
      {stockLoadState === 'failed' ? (
        <p role="alert" className="inventory-alert">
          Stock could not be loaded. Check the connection and try again.{' '}
          <button type="button" onClick={() => void reloadProducts().catch(() => undefined)}>
            Retry stock loading
          </button>
        </p>
      ) : null}
      {notice ? (
        <p role={openingNoticeRole(notice)}>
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

      {section === 'overview' && stockLoadState === 'loaded' && rows && (
        <section aria-labelledby="owner-stock-attention">
          <h2 id="owner-stock-attention">Products needing attention</h2>
          {rows.length === 0 ? <p>No physical products are in the catalogue.</p> : null}
          {rows.length > 0 &&
          rows.filter((row) => row.isActive && stockStateFor(row) !== 'in_stock').length === 0 ? (
            <p>No active products currently need stock attention.</p>
          ) : null}
          <ul className="inventory-list">
            {rows
              .filter((row) => row.isActive && stockStateFor(row) !== 'in_stock')
              .slice(0, 6)
              .map((row) => {
                const state = stockStateFor(row);
                const label =
                  state === 'not_initialized'
                    ? 'Opening stock not recorded'
                    : state === 'negative_expected'
                      ? 'Expected stock is below zero'
                      : STOCK_STATE_LABEL[state];
                return (
                  <li className="inventory-item" key={row.productId}>
                    <strong>{row.name}</strong> · {label} ·{' '}
                    {row.isInitialized
                      ? `${formatThousandths(row.expectedQuantityThousandths, row.unitMaxDecimals)} ${row.unitCode}`
                      : 'Opening quantity needed'}
                  </li>
                );
              })}
          </ul>
          <p>
            <Link to="/owner/stock?view=products">View all products and thresholds</Link>
          </p>
          {latestReceiptAt && (
            <p>
              Latest recorded receipt:{' '}
              {new Intl.DateTimeFormat('en-ZA', {
                dateStyle: 'medium',
                timeStyle: 'short',
                timeZone: 'Africa/Johannesburg',
              }).format(new Date(latestReceiptAt))}
            </p>
          )}
        </section>
      )}

      {(section === 'costing' || section === 'all') &&
      account?.role === 'owner' &&
      rows !== null &&
      rows !== undefined &&
      ownerCostClient.kind === 'ready' ? (
        <OwnerCostSetup
          shopId={account.shopId}
          actorId={account.userId}
          deviceId={account.deviceId}
          membershipId={account.membershipId}
          shopSessionId={shopSession.session?.id ?? null}
          sessionActive={shopSession.session?.state === 'active' && !shopSession.stale}
          canSync={capabilities.canSync}
          client={ownerCostClient.client}
          db={localDatabase}
          rows={rows}
          onValuationChange={invalidateStockReads}
        />
      ) : null}

      {(section === 'procurement' || section === 'all') &&
      account?.role === 'owner' &&
      rows !== null &&
      rows !== undefined &&
      ownerCostClient.kind === 'ready' ? (
        <OwnerProcurementPanel
          shopId={account.shopId}
          actorId={account.userId}
          deviceId={account.deviceId}
          membershipId={account.membershipId}
          shopSessionId={shopSession.session?.id ?? null}
          sessionActive={
            ['open', 'active'].includes(shopSession.session?.state ?? '') && !shopSession.stale
          }
          canSync={capabilities.canSync}
          client={ownerCostClient.client}
          db={localDatabase}
          products={rows}
          onValuationChange={invalidateStockReads}
        />
      ) : null}

      {(section === 'procurement' || section === 'all') &&
      account?.role === 'owner' &&
      rows !== null &&
      rows !== undefined &&
      ownerCostClient.kind === 'ready' ? (
        <details>
          <summary>Record an emergency purchase</summary>
          <OwnerEmergencyPurchasePanel
            shopId={account.shopId}
            actorId={account.userId}
            deviceId={account.deviceId}
            membershipId={account.membershipId}
            shopSessionId={shopSession.session?.id ?? null}
            sessionActive={shopSession.session?.state === 'active' && !shopSession.stale}
            canSync={capabilities.canSync}
            client={ownerCostClient.client}
            db={localDatabase}
            products={rows}
            onValuationChange={invalidateStockReads}
          />
        </details>
      ) : null}

      {(section === 'products' || section === 'all') &&
      stockLoadState === 'loaded' &&
      rows !== null ? (
        <>
          <section aria-labelledby="owner-opening-stock">
            <h2 id="owner-opening-stock">Set opening stock</h2>
            <p>
              Record what is on hand when stock tracking begins. A zero quantity is a valid,
              permanent opening record.
            </p>
            <p>
              Opening balances cannot be edited as ordinary stock values; later changes use stock
              movements.
            </p>
            {rows.filter((row) => !row.isInitialized && row.isActive).length === 0 ? (
              <p>All active physical products have an opening stock record.</p>
            ) : (
              <details open>
                <summary>
                  Set opening quantities for{' '}
                  {rows.filter((row) => !row.isInitialized && row.isActive).length} products
                </summary>
                <>
                  <ul className="inventory-list">
                    {rows
                      .filter((row) => !row.isInitialized && row.isActive)
                      .map((row) => (
                        <li
                          className="inventory-item inventory-item-not_initialized"
                          key={row.productId}
                        >
                          <label>
                            <input
                              type="checkbox"
                              checked={openingSelected[row.productId] ?? false}
                              onChange={(event) =>
                                setOpeningSelected({
                                  ...openingSelected,
                                  [row.productId]: event.target.checked,
                                })
                              }
                            />{' '}
                            <strong>{row.name}</strong> · {row.unitCode} (up to{' '}
                            {row.unitMaxDecimals} decimal places)
                          </label>
                          <label className="inventory-field">
                            Opening quantity
                            <input
                              inputMode="decimal"
                              value={openingQuantities[row.productId] ?? ''}
                              onChange={(event) =>
                                setOpeningQuantities({
                                  ...openingQuantities,
                                  [row.productId]: event.target.value,
                                })
                              }
                              placeholder="Enter 0 if none is on hand"
                            />
                          </label>
                        </li>
                      ))}
                  </ul>
                  <button
                    className="inventory-touch"
                    type="button"
                    disabled={
                      openingBusy ||
                      openingOutcomeUnknown ||
                      !capabilities.canSync ||
                      account?.role !== 'owner'
                    }
                    onClick={() => void saveOpeningStock()}
                  >
                    {openingBusy ? 'Recording opening stock…' : 'Record opening stock'}
                  </button>
                  {openingOutcomeUnknown && (
                    <p role="alert">
                      This opening request is still being checked. Do not make another opening entry
                      until its status is confirmed below.
                    </p>
                  )}
                </>
              </details>
            )}
          </section>

          <section aria-labelledby="owner-products">
            <h2 id="owner-products">Products</h2>
            <p>
              <Link to="/owner/catalogue">Manage product catalogue</Link>
            </p>
            <div className="stock-product-controls">
              <label>
                Search products{' '}
                <input
                  type="search"
                  value={productSearch}
                  onChange={(event) => setProductSearch(event.target.value)}
                />
              </label>
              <label>
                Show{' '}
                <select
                  value={productFilter}
                  onChange={(event) => setProductFilter(event.target.value as typeof productFilter)}
                >
                  <option value="all">All products</option>
                  <option value="attention">Stock needs attention</option>
                  <option value="uninitialized">Opening stock needed</option>
                </select>
              </label>
            </div>
            {rows.length === 0 ? <p>No physical products are available in the catalogue.</p> : null}
            <ul className="inventory-list">
              {rows
                .filter((row) =>
                  row.name.toLocaleLowerCase().includes(productSearch.trim().toLocaleLowerCase()),
                )
                .filter(
                  (row) =>
                    productFilter === 'all' ||
                    (productFilter === 'uninitialized'
                      ? !row.isInitialized
                      : stockStateFor(row) !== 'in_stock'),
                )
                .map((row) => {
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
                      <span>
                        {' '}
                        · {row.isActive ? 'Active' : 'Inactive'}
                        {row.lastReceiptAt
                          ? ` · Last receipt ${row.lastReceiptAt.slice(0, 10)}`
                          : ''}
                      </span>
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
        </>
      ) : null}

      {(section === 'reconciliation' || section === 'all') && (
        <section aria-labelledby="owner-excess">
          <h2 id="owner-excess">Unconfirmed delivery reports</h2>
          <p className="inventory-caption">
            Delivery quantity exceeded the amount still expected. Not recorded as stock.
          </p>
          {excessLoadState === 'loading' ? <p role="status">Loading delivery reports…</p> : null}
          {excessLoadState === 'failed' ? (
            <p role="alert">
              Delivery reports could not be loaded.{' '}
              <button type="button" onClick={() => void reloadExcessAttention()}>
                Retry delivery reports
              </button>
            </p>
          ) : null}
          {excessLoadState === 'loaded' && currentExcessItems.length === 0 ? (
            <p>No reports.</p>
          ) : null}
          <ul className="inventory-list">
            {currentExcessItems.map((item) => (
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
          {currentExcess?.hasMore ? (
            <button type="button" className="inventory-touch" onClick={loadMore}>
              Load more reports
            </button>
          ) : null}
          {currentExcess ? (
            <p className="inventory-caption">
              {currentExcess.totalCount} report{currentExcess.totalCount === '1' ? '' : 's'} in
              total.
            </p>
          ) : null}
        </section>
      )}

      {(section === 'reconciliation' || section === 'all') && (
        <>
          <InventoryRecoveryPanel />
          {account?.role === 'owner' ? <OwnerStockReconciliation /> : null}
        </>
      )}

      {(section === 'costing' || section === 'all') && (
        <section aria-labelledby="owner-costs">
          <h2 id="owner-costs">Emergency purchases with unknown recorded cost</h2>
          <p className="inventory-caption">
            Stock is recorded; no acquisition cost was available for these lines.
          </p>
          {costsLoadState === 'loading' ? (
            <p role="status">Loading emergency cost attention…</p>
          ) : null}
          {costsLoadState === 'failed' ? (
            <p role="alert">
              Emergency cost attention could not be loaded.{' '}
              <button type="button" onClick={() => void reloadEmergencyCostAttention()}>
                Retry emergency cost attention
              </button>
            </p>
          ) : null}
          {costsLoadState === 'loaded' && currentCosts?.length === 0 ? <p>None.</p> : null}
          <ul className="inventory-list">
            {(currentCosts ?? []).map((item) => (
              <li key={item.purchaseLineId} className="inventory-item">
                {item.productName} · {item.supplierName} · {item.recordedAt.slice(0, 10)} · Cost
                unknown
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
