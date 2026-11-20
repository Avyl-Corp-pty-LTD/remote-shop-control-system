import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatCents, parseRandsToCents, validateProductName } from '@avyl/domain';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import { localDatabase, type CatalogueProductProjection } from '../../data/local/database';
import { useQueryClient } from '@tanstack/react-query';
import { invalidateOwnerModules } from '../../data/remote/owner-dashboard';
import { useOwnerOnlineGuard } from '../owner/assert-owner-online';
import { Link } from 'react-router-dom';
import { BookOpen } from 'lucide-react';

type Props = { owner: boolean; showTitle?: boolean };
const timeFormat = new Intl.DateTimeFormat('en-ZA', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Africa/Johannesburg',
});
function formatTime(iso: string | null | undefined) {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isFinite(date.valueOf()) ? timeFormat.format(date) : null;
}
/** Plain wording for the catalogue writers' known refusal codes; anything else is shown as sent. */
const refusalCopy: Record<string, string> = {
  product_conflict: 'A product with this name already exists in your catalogue.',
  catalogue_scope_frozen: 'Physical products can’t be added while the shop is closing.',
  invalid_price: 'Enter a selling price above zero.',
};
function catalogueRefusal(message: string) {
  if (message.includes('owner_offline')) return 'Connect to make this change.';
  const code = Object.keys(refusalCopy).find((key) => message.includes(key));
  return code ? refusalCopy[code]! : message;
}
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
  // Where a failure is shown: beside the form for a new product, otherwise at the top of the page.
  const [createError, setCreateError] = useState<string | null>(null);
  // Facts about the catalogue read itself, kept apart from changes the Owner makes.
  // A confirmed read belongs to one shop; it never vouches for another shop's catalogue.
  const [lastRead, setLastRead] = useState<{ shopId: string; at: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const createPanel = useRef<HTMLDetailsElement>(null);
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
        // An unreadable device copy is a failure, never an empty catalogue.
        setLoadError('The catalogue saved on this device couldn’t be read.');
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
        setLastRead({ shopId, at: fetchedAt });
        setLoadError(null);
      } catch (cause) {
        setRows(cachedRows);
        setLoadError(cause instanceof Error ? cause.message : 'Catalogue refresh failed.');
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
  // The device copy's age comes from the rows themselves; a successful read is recorded separately.
  const savedAt = formatTime(rows[0]?.fetchedAt);
  const loadedAt = lastRead && lastRead.shopId === shopId ? lastRead.at : null;
  const loadedAtText = formatTime(loadedAt);
  const filtersActive = search.trim() !== '' || kindFilter !== 'all' || statusFilter !== 'all';
  function clearFilters() {
    setSearch('');
    setKindFilter('all');
    setStatusFilter('all');
  }
  function openCreatePanel() {
    const panel = createPanel.current;
    if (!panel) return;
    panel.open = true;
    panel.querySelector<HTMLInputElement>('input')?.focus();
  }
  const freshness = !online
    ? `Offline · showing last known catalogue${savedAt ? ` from ${savedAt}` : ''}.`
    : loading
      ? 'Connected · loading the catalogue…'
      : loadError
        ? savedAt
          ? `Couldn’t refresh · showing the copy saved on this device from ${savedAt}.`
          : 'Couldn’t load the catalogue.'
        : loadedAtText
          ? `Up to date · loaded ${loadedAtText}.`
          : savedAt
            ? `Connected · last fetched ${savedAt}.`
            : 'Connected · catalogue not loaded yet.';

  async function mutate(
    action: () => Promise<void>,
    modules: readonly string[],
    historyProductId?: string,
    errorPlace: 'page' | 'create' = 'page',
  ) {
    setBusy(true);
    setError(null);
    setCreateError(null);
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
      const shown = catalogueRefusal(message);
      if (errorPlace === 'create') setCreateError(shown);
      else setError(shown);
    } finally {
      setBusy(false);
    }
  }
  async function createProduct(event: React.FormEvent) {
    event.preventDefault();
    await mutate(
      async () => {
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
      },
      ['stock', 'home'],
      undefined,
      'create',
    );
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
      <header className="catalogue-header">
        {owner && (
          <Link className="catalogue-back-link" to="/owner/stock?view=products">
            ← Back to Stock
          </Link>
        )}
        <p className="eyebrow">{owner ? 'OWNER CATALOGUE' : 'SHOP CATALOGUE'}</p>
        {showTitle && <h1>{owner ? 'Products and prices' : 'Catalogue'}</h1>}
        {owner && (
          <p className="catalogue-intro">
            The products and services your shop sells, with their units and selling prices.
          </p>
        )}
        <p
          role="status"
          className="catalogue-freshness"
          data-state={!online ? 'offline' : loadError ? 'failed' : loading ? 'loading' : 'ok'}
        >
          {freshness}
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
          {newPhysicalProductName} is ready for an opening balance. If you already have some on
          hand, record it with what it cost so your profit stays accurate.{' '}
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
        <details className="catalogue-create" ref={createPanel}>
          <summary>Add product or service</summary>
          <form className="catalogue-form" onSubmit={(event) => void createProduct(event)}>
            <div className="catalogue-form-head">
              <h2>Add a product or service</h2>
              <p>
                Physical products need a unit and a fixed price. Digital services can be priced at
                the time of sale.
              </p>
            </div>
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
              <div className="catalogue-field">
                <label>
                  Price (rand)
                  <input
                    inputMode="decimal"
                    placeholder="14.50"
                    required
                    aria-describedby="catalogue-price-hint"
                    value={form.price}
                    onChange={(event) => setForm({ ...form, price: event.target.value })}
                  />
                </label>
                <span id="catalogue-price-hint" className="catalogue-hint">
                  Selling price in rand, for example 14.50.
                </span>
              </div>
            )}
            {createError && (
              <p role="alert" className="catalogue-form-error">
                {createError}
              </p>
            )}
            <div className="catalogue-form-actions">
              <button disabled={busy || !online}>{busy ? 'Adding…' : 'Add product'}</button>
              {!online && <span className="catalogue-hint">Connect to add products.</span>}
            </div>
          </form>
        </details>
      )}
      {loading && rows.length === 0 ? (
        <p role="status">Loading catalogue…</p>
      ) : (
        <div className="catalogue-list">
          {visibleRows.map((row) => (
            <article className="catalogue-item" key={row.id} data-active={row.isActive}>
              <div className="catalogue-item-summary">
                <div className="catalogue-item-head">
                  <h2>{row.name}</h2>
                  {owner && (
                    <span className="catalogue-status" data-active={row.isActive}>
                      {row.isActive ? 'Active' : 'Inactive'}
                    </span>
                  )}
                </div>
                <p className="catalogue-item-meta">
                  {row.kind === 'physical' ? 'Physical' : 'Digital service'} · {row.unitCode} ·{' '}
                  {row.pricingMode === 'fixed' ? 'Fixed price' : 'Price entered at sale'}
                </p>
                {row.pricingMode === 'fixed' ? (
                  <strong className="catalogue-item-price">
                    {row.priceCents === null ? 'Price unavailable' : formatCents(row.priceCents)}
                  </strong>
                ) : (
                  <strong className="catalogue-item-price">Variable price</strong>
                )}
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
                <ol className="catalogue-history" aria-label={`Price history for ${row.name}`}>
                  {history.map((price) => (
                    <li key={price.id}>
                      {formatCents(price.price_cents)} ·{' '}
                      {formatTime(price.effective_from) ?? 'Time not recorded'}
                      {price.superseded_at ? ' · superseded' : ' · current'}
                    </li>
                  ))}
                </ol>
              )}
            </article>
          ))}
        </div>
      )}
      {!loading && rows.length === 0 && loadError && (
        <div className="catalogue-state" data-kind="failure" role="alert">
          <h2>The catalogue couldn’t be loaded</h2>
          <p>LUNA couldn’t load your products. This does not mean the catalogue is empty.</p>
          <button type="button" onClick={() => void refresh().catch(() => undefined)}>
            Try again
          </button>
        </div>
      )}
      {!loading && rows.length === 0 && !loadError && !online && (
        <div className="catalogue-state" data-kind="offline">
          <h2>No catalogue saved on this device</h2>
          <p>Connect to the internet to load your products and services.</p>
        </div>
      )}
      {!loading && rows.length === 0 && !loadError && online && !loadedAt && (
        <div className="catalogue-state" data-kind="unconfirmed" role="status">
          <h2>The catalogue hasn’t loaded</h2>
          <p>LUNA hasn’t confirmed your products yet. This does not mean the catalogue is empty.</p>
          <button type="button" onClick={() => void refresh().catch(() => undefined)}>
            Try again
          </button>
        </div>
      )}
      {!loading && rows.length === 0 && !loadError && online && loadedAt && (
        <div className="catalogue-state" data-kind="empty">
          <BookOpen aria-hidden="true" className="catalogue-state-icon" />
          <h2>No products or services yet</h2>
          <p>
            No catalogue products are available yet. Add your first product or service to start
            building your shop catalogue.
          </p>
          {owner && canWrite && (
            <button type="button" onClick={openCreatePanel}>
              Add your first product
            </button>
          )}
        </div>
      )}
      {!loading && rows.length > 0 && visibleRows.length === 0 && (
        <div className="catalogue-state" data-kind="filtered">
          <h2>No matching products</h2>
          <p>No products match these filters. Change the search or filters.</p>
          {filtersActive && (
            <button type="button" onClick={clearFilters}>
              Clear filters
            </button>
          )}
        </div>
      )}
    </section>
  );
}
