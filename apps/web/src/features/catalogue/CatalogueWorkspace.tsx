import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatCents, parseRandsToCents, validateProductName } from '@avyl/domain';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import { localDatabase, type CatalogueProductProjection } from '../../data/local/database';
import { useQueryClient } from '@tanstack/react-query';
import { invalidateOwnerModules } from '../../data/remote/owner-dashboard';
import { useOwnerOnlineGuard } from '../owner/assert-owner-online';
import { Link } from 'react-router-dom';

type Props = { owner: boolean; showTitle?: boolean };
const emptyProduct = {
  name: '',
  kind: 'physical' as 'physical' | 'digital_service',
  unit_code: 'each',
  pricing_mode: 'fixed' as 'fixed' | 'entered_at_sale',
  price: '',
};

export function CatalogueWorkspace({ owner, showTitle = true }: Props) {
  const { capabilities, account } = useAccess();
  const assertOnline = useOwnerOnlineGuard();
  const queryClient = useQueryClient();
  const shopId = capabilities.canViewOperationalProjection ? (account?.shopId ?? null) : null;
  const [rows, setRows] = useState<readonly CatalogueProductProjection[]>([]);
  const [history, setHistory] = useState<
    readonly {
      id: string;
      price_cents: string;
      effective_from: string;
      superseded_at: string | null;
    }[]
  >([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [form, setForm] = useState(emptyProduct);
  const [rename, setRename] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newPhysicalProductName, setNewPhysicalProductName] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'physical' | 'digital_service'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');
  const online = capabilities.canSync;
  const canWrite = owner && capabilities.canAccessOwnerOnlineRoutes;
  const [loading, setLoading] = useState(true);
  const clientState = useMemo(() => getSupabaseClient(), []);

  const refresh = useCallback(
    async (strict = false) => {
      if (!shopId) {
        setLoading(false);
        return;
      }
      let cachedRows: readonly CatalogueProductProjection[] = [];
      try {
        cachedRows = await localDatabase.catalogueProducts.where('shopId').equals(shopId).toArray();
        setRows(cachedRows);
      } catch {
        setRows([]);
      }
      if (!owner || !online || clientState.kind !== 'ready') {
        setLoading(false);
        return;
      }
      try {
        const response = await clientState.client
          .from('shop_catalogue_current')
          .select('*')
          .eq('shop_id', shopId);
        if (response.error) throw response.error;
        const fetchedAt = new Date().toISOString();
        const mapped: CatalogueProductProjection[] = response.data.map((item) => {
          if (
            !item.product_id ||
            !item.shop_id ||
            !item.name ||
            !item.kind ||
            !item.unit_code ||
            item.unit_max_decimals === null ||
            !item.pricing_mode ||
            item.is_active === null ||
            !item.updated_at
          )
            throw new Error('Catalogue response was incomplete.');
          return {
            id: item.product_id,
            shopId: item.shop_id,
            name: item.name,
            kind: item.kind,
            unitCode: item.unit_code,
            unitMaxDecimals: item.unit_max_decimals,
            pricingMode: item.pricing_mode,
            isActive: item.is_active,
            priceId: item.price_id,
            priceCents: item.price_cents === null ? null : String(item.price_cents),
            priceEffectiveFrom: item.price_effective_from,
            updatedAt: item.updated_at,
            fetchedAt,
          };
        });
        setRows(mapped);
        setError(null);
      } catch (cause) {
        setRows(cachedRows);
        setError(cause instanceof Error ? cause.message : 'Catalogue refresh failed.');
        if (strict) throw cause;
      } finally {
        setLoading(false);
      }
    },
    [shopId, owner, online, clientState],
  );
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refresh();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [refresh]);

  const visibleRows = useMemo(
    () =>
      rows
        .filter((row) => owner || row.isActive)
        .filter((row) => row.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
        .filter((row) => kindFilter === 'all' || row.kind === kindFilter)
        .filter(
          (row) =>
            statusFilter === 'all' || (statusFilter === 'active' ? row.isActive : !row.isActive),
        ),
    [rows, owner, search, kindFilter, statusFilter],
  );
  const lastFetched = rows.length ? new Date(rows[0]!.fetchedAt).toLocaleString() : null;

  async function mutate(
    action: () => Promise<void>,
    modules: readonly string[],
    historyProductId?: string,
  ) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      assertOnline();
      if (!canWrite) throw new Error('Verify Owner access online before changing the catalogue.');
      await action();
      setNotice('Saved.');
      if (modules.length && account)
        void invalidateOwnerModules(
          queryClient,
          account.shopId,
          account.authGeneration,
          modules,
        ).catch(() => undefined);
      try {
        await refresh(true);
        if (historyProductId) await showHistory(historyProductId, true);
      } catch {
        setNotice("Saved, but the catalogue couldn't refresh.");
      }
    } catch (cause) {
      const message =
        cause instanceof Error
          ? cause.message
          : typeof cause === 'object' &&
              cause !== null &&
              'message' in cause &&
              typeof cause.message === 'string'
            ? cause.message
            : 'Catalogue change failed.';
      setError(message.includes('owner_offline') ? 'Connect to make this change.' : message);
    } finally {
      setBusy(false);
    }
  }
  async function createProduct(event: React.FormEvent) {
    event.preventDefault();
    await mutate(async () => {
      if (clientState.kind !== 'ready' || !shopId)
        throw new Error('Catalogue service is unavailable.');
      const name = validateProductName(form.name);
      const cents = form.pricing_mode === 'fixed' ? parseRandsToCents(form.price) : null;
      const productId = crypto.randomUUID();
      const { error: rpcError } = await clientState.client.rpc('create_product', {
        p_product_id: productId,
        p_shop_id: shopId,
        p_name: name,
        p_kind: form.kind,
        p_unit_code: form.kind === 'digital_service' ? 'each' : form.unit_code,
        p_pricing_mode: form.kind === 'physical' ? 'fixed' : form.pricing_mode,
        p_price_id: cents === null ? null : crypto.randomUUID(),
        p_price_cents: cents === null ? null : cents.toString(),
      } as never);
      if (rpcError) throw rpcError;
      setNewPhysicalProductName(form.kind === 'physical' ? name : null);
      setForm(emptyProduct);
    }, ['stock', 'home']);
  }
  async function runRpc(
    name: 'rename_product' | 'set_product_active' | 'set_product_price',
    args: Record<string, string | boolean | number>,
  ) {
    if (clientState.kind !== 'ready') throw new Error('Catalogue service is unavailable.');
    const { error: rpcError } = await clientState.client.rpc(name, args as never);
    if (rpcError) throw rpcError;
  }
  async function showHistory(productId: string, strict = false) {
    setSelected(productId);
    if (!capabilities.canSync || clientState.kind !== 'ready') return;
    try {
      const { data, error: readError } = await clientState.client
        .from('shop_product_price_history')
        .select('id,price_cents,effective_from,superseded_at')
        .eq('product_id', productId)
        .order('effective_from', { ascending: false });
      if (readError) throw readError;
      setHistory(
        data.map((item) => {
          const id = item.id;
          const amount = item.price_cents;
          const effectiveFrom = item.effective_from;
          if (
            typeof id !== 'string' ||
            typeof amount !== 'string' ||
            typeof effectiveFrom !== 'string'
          )
            throw new Error('Price history response was incomplete.');
          return {
            id,
            price_cents: amount,
            effective_from: effectiveFrom,
            superseded_at: item.superseded_at,
          };
        }),
      );
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load price history.');
      if (strict) throw cause;
    }
  }

  return (
    <section className="catalogue">
      <header>
        {owner && (
          <Link className="catalogue-back-link" to="/owner/stock?view=products">
            ← Back to Stock
          </Link>
        )}
        <p className="eyebrow">{owner ? 'OWNER CATALOGUE' : 'SHOP CATALOGUE'}</p>
        {showTitle && <h1>{owner ? 'Products and prices' : 'Catalogue'}</h1>}
        <p role="status">
          {online
            ? `Connected · last fetched ${lastFetched ?? 'not yet'}.`
            : `Offline · showing last known catalogue${lastFetched ? ` from ${lastFetched}` : ''}.`}
        </p>
      </header>
      {error && <p role="alert">{error}</p>}
      {notice && (
        <p role="status">
          {notice}
          {notice.includes("couldn't refresh") && (
            <button
              type="button"
              onClick={() =>
                void refresh(true)
                  .then(async () => {
                    if (selected) await showHistory(selected, true);
                    setNotice('Catalogue refreshed.');
                    setError(null);
                  })
                  .catch(() => setNotice("Saved, but the catalogue couldn't refresh."))
              }
            >
              Refresh
            </button>
          )}
        </p>
      )}
      {newPhysicalProductName && (
        <p role="status">
          {newPhysicalProductName} is ready for an opening balance.{' '}
          <Link to="/owner/stock?view=products">Set its opening stock</Link>.
        </p>
      )}
      {owner && !capabilities.canAccessOwnerOnlineRoutes && (
        <p role="status">Reconnect and verify Owner access to edit products.</p>
      )}
      <div className="catalogue-controls" aria-label="Catalogue filters">
        <label>
          Search products
          <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
        <label>
          Product type
          <select
            value={kindFilter}
            onChange={(event) => setKindFilter(event.target.value as typeof kindFilter)}
          >
            <option value="all">All types</option>
            <option value="physical">Physical</option>
            <option value="digital_service">Digital service</option>
          </select>
        </label>
        {owner && (
          <label>
            Status
            <select
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)}
            >
              <option value="all">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </label>
        )}
      </div>
      {owner && canWrite && (
        <details className="catalogue-create">
          <summary>Add product or service</summary>
          <form className="catalogue-form" onSubmit={(event) => void createProduct(event)}>
            <h2>Add a product</h2>
            <label>
              Name
              <input
                required
                maxLength={120}
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
              />
            </label>
            <label>
              Kind
              <select
                value={form.kind}
                onChange={(event) =>
                  setForm({
                    ...form,
                    kind: event.target.value as typeof form.kind,
                    unit_code: 'each',
                    pricing_mode: event.target.value === 'physical' ? 'fixed' : form.pricing_mode,
                  })
                }
              >
                <option value="physical">Physical</option>
                <option value="digital_service">Digital service</option>
              </select>
            </label>
            {form.kind === 'physical' && (
              <label>
                Unit
                <select
                  value={form.unit_code}
                  onChange={(event) => setForm({ ...form, unit_code: event.target.value })}
                >
                  <option value="each">Each</option>
                  <option value="litre">Litre</option>
                  <option value="pack">Pack</option>
                  <option value="tray">Tray</option>
                  <option value="bag">Bag</option>
                </select>
              </label>
            )}
            {form.kind === 'digital_service' && (
              <label>
                Pricing
                <select
                  value={form.pricing_mode}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      pricing_mode: event.target.value as typeof form.pricing_mode,
                    })
                  }
                >
                  <option value="fixed">Fixed</option>
                  <option value="entered_at_sale">Entered at sale</option>
                </select>
              </label>
            )}
            {form.pricing_mode === 'fixed' && (
              <label>
                Price (rand)
                <input
                  inputMode="decimal"
                  placeholder="14.50"
                  required
                  value={form.price}
                  onChange={(event) => setForm({ ...form, price: event.target.value })}
                />
              </label>
            )}
            <button disabled={busy || !online}>Add product</button>
          </form>
        </details>
      )}
      {loading && rows.length === 0 ? (
        <p role="status">Loading catalogue…</p>
      ) : (
        <div className="catalogue-list">
          {visibleRows.map((row) => (
            <article className="catalogue-item" key={row.id}>
              <div>
                <h2>{row.name}</h2>
                <p>
                  {row.kind === 'physical' ? 'Physical' : 'Digital service'} · {row.unitCode} ·{' '}
                  {row.pricingMode === 'fixed' ? 'Fixed price' : 'Price entered at sale'}
                </p>
                {row.pricingMode === 'fixed' ? (
                  <strong>
                    {row.priceCents === null ? 'Price unavailable' : formatCents(row.priceCents)}
                  </strong>
                ) : (
                  <strong>Variable price</strong>
                )}
                {owner && <p>{row.isActive ? 'Active' : 'Inactive'}</p>}
              </div>
              {canWrite && (
                <details className="catalogue-product-actions">
                  <summary>Manage {row.name}</summary>
                  <div className="catalogue-actions">
                    <label className="sr-only" htmlFor={`rename-${row.id}`}>
                      Rename {row.name}
                    </label>
                    <input
                      id={`rename-${row.id}`}
                      value={rename[row.id] ?? row.name}
                      onChange={(event) => setRename({ ...rename, [row.id]: event.target.value })}
                    />
                    <button
                      disabled={busy || !online}
                      onClick={() =>
                        void mutate(
                          () =>
                            runRpc('rename_product', {
                              p_product_id: row.id,
                              p_name: rename[row.id] ?? row.name,
                            }),
                          ['attention', 'sales'],
                        )
                      }
                    >
                      Rename
                    </button>
                    {row.pricingMode === 'fixed' && (
                      <>
                        <label className="sr-only" htmlFor={`price-${row.id}`}>
                          New price for {row.name}
                        </label>
                        <input
                          id={`price-${row.id}`}
                          inputMode="decimal"
                          placeholder="New price"
                          onChange={(event) =>
                            setRename({ ...rename, [`price:${row.id}`]: event.target.value })
                          }
                        />
                        <button
                          disabled={busy || !online}
                          onClick={() =>
                            void mutate(
                              async () =>
                                runRpc('set_product_price', {
                                  p_product_id: row.id,
                                  p_price_id: crypto.randomUUID(),
                                  p_price_cents: parseRandsToCents(
                                    rename[`price:${row.id}`] ?? '',
                                  ).toString(),
                                }),
                              [],
                              row.id,
                            )
                          }
                        >
                          Set price
                        </button>
                      </>
                    )}
                    <button
                      disabled={busy || !online}
                      onClick={() =>
                        void mutate(
                          () =>
                            runRpc('set_product_active', {
                              p_product_id: row.id,
                              p_is_active: !row.isActive,
                            }),
                          ['stock', 'attention', 'home'],
                        )
                      }
                    >
                      {row.isActive ? 'Deactivate' : 'Reactivate'}
                    </button>
                    <button onClick={() => void showHistory(row.id)}>Price history</button>
                  </div>
                </details>
              )}
              {selected === row.id && (
                <ol aria-label={`Price history for ${row.name}`}>
                  {history.map((price) => (
                    <li key={price.id}>
                      {formatCents(price.price_cents)} ·{' '}
                      {new Date(price.effective_from).toLocaleString()}
                      {price.superseded_at ? ' · superseded' : ' · current'}
                    </li>
                  ))}
                </ol>
              )}
            </article>
          ))}
        </div>
      )}
      {!loading && rows.length === 0 && <p>No catalogue products are available yet.</p>}
      {!loading && rows.length > 0 && visibleRows.length === 0 && (
        <p>No products match these filters. Change the search or filters.</p>
      )}
    </section>
  );
}
