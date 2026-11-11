import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';
import type { ShopLocalDatabase } from '../../data/local/database';
import { parseQuantityThousandths } from '../../features/inventory/inventory-domain';
import { formatOwnerQuantity } from './owner-formatters';
import { Money } from './OwnerMoney';
import {
  createRecordContext,
  submitOwnerPurchaseOrder,
  type StockProductRow,
} from '../../features/inventory/inventory-client';

type Props = {
  readonly shopId: string;
  readonly actorId: string;
  readonly deviceId: string;
  readonly membershipId: string;
  readonly shopSessionId: string | null;
  readonly sessionActive: boolean;
  readonly canSync: boolean;
  readonly client: SupabaseClient<Database>;
  readonly db: ShopLocalDatabase;
  readonly products: readonly StockProductRow[];
  readonly onValuationChange?: () => Promise<void>;
};
type Supplier = { id: string; name: string; is_active: boolean };
type PurchaseLine = {
  readonly purchase_line_id: string;
  readonly purchase_id: string;
  readonly product_id: string;
  readonly product_name: string;
  readonly unit_code: string;
  readonly quantity_thousandths: string;
  readonly line_cost_cents: string | null;
  readonly derived_unit_cost_micros: string | null;
  readonly outstanding_thousandths: string;
  readonly received_thousandths: string;
};
type PurchaseHistory = {
  readonly purchase_id: string;
  readonly supplier_name: string;
  readonly purchase_date: string;
  readonly recorded_at: string;
  readonly status: string;
  readonly lines: readonly PurchaseLine[];
  readonly receipts: readonly {
    readonly id: string;
    readonly recorded_at: string;
    readonly lines: readonly string[];
  }[];
};
const PURCHASE_HISTORY_PAGE_SIZE = 20;

function formatRecordedUnitCost(value: string): string {
  if (!/^\d+(?:\.\d{1,3})?$/u.test(value)) return value;
  const [whole = '0', fraction = ''] = value.split('.');
  const milliCents = BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, '0'));
  const cents = milliCents / 1_000_000n;
  const fractionalCents = (milliCents % 1_000_000n).toString().padStart(6, '0').replace(/0+$/u, '');
  return fractionalCents ? `${cents}.${fractionalCents}` : cents.toString();
}

export function OwnerProcurementPanel(props: Props) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [history, setHistory] = useState<PurchaseHistory[]>([]);
  const [supplierName, setSupplierName] = useState('');
  const [selectedSupplier, setSelectedSupplier] = useState('');
  const [renaming, setRenaming] = useState<Record<string, string>>({});
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [knownCost, setKnownCost] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [historyState, setHistoryState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [historyPage, setHistoryPage] = useState(0);
  const [historyCount, setHistoryCount] = useState(0);
  const products = useMemo(() => props.products.filter((row) => row.isActive), [props.products]);

  const reload = useCallback(async () => {
    setHistoryState('loading');
    try {
      const [supplierResult, purchaseResult] = await Promise.all([
        props.client
          .from('suppliers')
          .select('id,name,is_active')
          .eq('shop_id', props.shopId)
          .order('name'),
        props.client
          .from('purchases')
          .select('id,supplier_name,purchase_date,recorded_at', { count: 'exact' })
          .eq('shop_id', props.shopId)
          .order('recorded_at', { ascending: false })
          .order('id', { ascending: false })
          .range(
            historyPage * PURCHASE_HISTORY_PAGE_SIZE,
            (historyPage + 1) * PURCHASE_HISTORY_PAGE_SIZE - 1,
          ),
      ]);
      if (supplierResult.error) throw supplierResult.error;
      if (purchaseResult.error) throw purchaseResult.error;
      const purchaseIds = (purchaseResult.data ?? []).map((purchase) => purchase.id);
      const relevantIds = purchaseIds.length
        ? purchaseIds
        : ['00000000-0000-0000-0000-000000000000'];
      const [lineResult, fulfillmentResult, statusResult, receiptResult] = await Promise.all([
        props.client
          .from('purchase_line_cost_view')
          .select(
            'purchase_id,purchase_line_id,product_id,product_name,unit_code,quantity_thousandths,line_cost_cents,derived_unit_cost_micros',
          )
          .eq('shop_id', props.shopId)
          .in('purchase_id', relevantIds),
        props.client
          .from('purchase_line_fulfilment_view')
          .select('purchase_id,purchase_line_id,received_thousandths,outstanding_thousandths')
          .eq('shop_id', props.shopId)
          .in('purchase_id', relevantIds),
        props.client
          .from('purchase_fulfilment_view')
          .select('purchase_id,derived_state')
          .eq('shop_id', props.shopId)
          .in('purchase_id', relevantIds),
        props.client
          .from('receipts')
          .select('id,purchase_id,recorded_at')
          .eq('shop_id', props.shopId)
          .in('purchase_id', relevantIds)
          .order('recorded_at', { ascending: false }),
      ]);
      for (const result of [lineResult, fulfillmentResult, statusResult, receiptResult])
        if (result.error) throw result.error;
      const receiptIds = (receiptResult.data ?? []).map((receipt) => receipt.id);
      const receiptLineResult = receiptIds.length
        ? await props.client
            .from('receipt_lines')
            .select('receipt_id,purchase_line_id,quantity')
            .eq('shop_id', props.shopId)
            .in('receipt_id', receiptIds)
        : { data: [], error: null };
      if (receiptLineResult.error) throw receiptLineResult.error;
      const suppliersData = (supplierResult.data ?? []) as Supplier[];
      setSuppliers(suppliersData);
      setHistoryCount(purchaseResult.count ?? 0);
      if (!selectedSupplier && suppliersData.some((item) => item.is_active))
        setSelectedSupplier(suppliersData.find((item) => item.is_active)!.id);
      const costLines = lineResult.data ?? [];
      const fulfillment = new Map(
        (fulfillmentResult.data ?? []).map((row) => [row.purchase_line_id, row]),
      );
      const states = new Map(
        (statusResult.data ?? []).map((row) => [
          row.purchase_id,
          row.derived_state ?? 'in_transit',
        ]),
      );
      const receiptLines = new Map<string, string[]>();
      for (const row of receiptLineResult.data ?? [])
        receiptLines.set(row.receipt_id, [
          ...(receiptLines.get(row.receipt_id) ?? []),
          row.purchase_line_id,
        ]);
      const byPurchase = new Map<string, PurchaseLine[]>();
      for (const row of costLines) {
        const fill = fulfillment.get(row.purchase_line_id);
        const line: PurchaseLine = {
          purchase_id: row.purchase_id ?? '',
          purchase_line_id: row.purchase_line_id ?? '',
          product_id: row.product_id ?? '',
          product_name: row.product_name ?? 'Product',
          unit_code: row.unit_code ?? '',
          quantity_thousandths: row.quantity_thousandths ?? '0',
          line_cost_cents: row.line_cost_cents,
          derived_unit_cost_micros: row.derived_unit_cost_micros,
          outstanding_thousandths: fill?.outstanding_thousandths ?? '0',
          received_thousandths: fill?.received_thousandths ?? '0',
        };
        byPurchase.set(line.purchase_id, [...(byPurchase.get(line.purchase_id) ?? []), line]);
      }
      setHistory(
        (purchaseResult.data ?? []).map((purchase) => ({
          purchase_id: purchase.id,
          supplier_name: purchase.supplier_name,
          purchase_date: purchase.purchase_date,
          recorded_at: purchase.recorded_at,
          status: states.get(purchase.id) ?? 'in_transit',
          receipts: (receiptResult.data ?? [])
            .filter((receipt) => receipt.purchase_id === purchase.id)
            .map((receipt) => ({
              id: receipt.id,
              recorded_at: receipt.recorded_at,
              lines: (receiptLines.get(receipt.id) ?? []).map((lineId) => {
                const line = costLines.find((item) => item.purchase_line_id === lineId);
                const unit = line?.unit_code ?? '';
                const quantity =
                  (receiptLineResult.data ?? []).find(
                    (item) => item.receipt_id === receipt.id && item.purchase_line_id === lineId,
                  )?.quantity ?? 0;
                return `${line?.product_name ?? 'Product'} ${formatOwnerQuantity(String(quantity * 1000), unit) ?? 'quantity unavailable'}`;
              }),
            })),
          lines: (byPurchase.get(purchase.id) ?? []).map((line) => ({
            ...line,
            // Keep receipt timing visible while preserving the individual receipt quantities above.
            received_thousandths: line.received_thousandths,
          })),
        })),
      );
      setHistoryState('loaded');
    } catch (error) {
      setHistoryState('failed');
      throw error;
    }
  }, [props.client, props.shopId, selectedSupplier, historyPage]);

  useEffect(() => {
    // This only updates state after the procurement reads resolve asynchronously.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload().catch(() =>
      setNotice('Procurement history could not be loaded. Retry when connected.'),
    );
  }, [reload]);

  async function manageSupplier(action: 'create' | 'rename' | 'toggle', supplier?: Supplier) {
    setBusy(true);
    setNotice(null);
    try {
      let error: { message: string } | null = null;
      if (action === 'create') {
        const result = await props.client.rpc('create_supplier', {
          p_supplier_id: crypto.randomUUID(),
          p_shop_id: props.shopId,
          p_name: supplierName.trim(),
        });
        error = result.error;
      } else if (action === 'rename' && supplier) {
        const result = await props.client.rpc('rename_supplier', {
          p_supplier_id: supplier.id,
          p_name: (renaming[supplier.id] ?? supplier.name).trim(),
        });
        error = result.error;
      } else if (action === 'toggle' && supplier) {
        const result = await props.client.rpc('set_supplier_active', {
          p_supplier_id: supplier.id,
          p_is_active: !supplier.is_active,
        });
        error = result.error;
      }
      if (error) throw error;
      setSupplierName('');
      setNotice('Supplier details saved.');
      await reload();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Supplier changes were not saved.');
    } finally {
      setBusy(false);
    }
  }

  async function createPurchase() {
    if (!props.shopSessionId) {
      setNotice('Open a current shop session first.');
      return;
    }
    if (!selectedSupplier) {
      setNotice('Choose an active supplier.');
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const lines = products
        .filter((row) => (quantities[row.productId] ?? '').trim() !== '')
        .map((row) => {
          const quantityText = (quantities[row.productId] ?? '').trim();
          const quantityThousandths = parseQuantityThousandths(quantityText, row.unitMaxDecimals);
          if (quantityThousandths === null || BigInt(quantityThousandths) <= 0n)
            throw new Error(`Enter a valid quantity for ${row.name}.`);
          return {
            lineId: crypto.randomUUID(),
            productId: row.productId,
            quantityThousandths,
            lineCostCents: knownCost[row.productId] ? (costs[row.productId] ?? '').trim() : null,
          };
        });
      if (!lines.length) throw new Error('Add at least one product and quantity.');
      const result = await submitOwnerPurchaseOrder(
        createRecordContext({
          db: props.db,
          client: props.client,
          shopId: props.shopId,
          actorId: props.actorId,
          deviceId: props.deviceId,
          membershipId: props.membershipId,
          shopSessionId: props.shopSessionId,
        }),
        {
          attemptId: crypto.randomUUID(),
          purchaseId: crypto.randomUUID(),
          supplierId: selectedSupplier,
          purchaseDate: new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' }),
          lines,
        },
      );
      setNotice(
        result.kind === 'recorded'
          ? 'Purchase order recorded by the server.'
          : result.kind === 'unresolved'
            ? 'Purchase result is still being confirmed. Do not create it again.'
            : `Purchase order was not recorded (${result.kind === 'rejected' || result.kind === 'needs_attention' || result.kind === 'not_recorded' ? result.code : 'connection'}).`,
      );
      if (result.kind === 'recorded') {
        void props.onValuationChange?.().catch(() => undefined);
        setQuantities({});
        setCosts({});
        setKnownCost({});
      }
      await reload();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Purchase order was not recorded.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="owner-procurement-title" className="owner-procurement">
      <h2 id="owner-procurement-title">Procurement</h2>
      <p>
        Purchase line cost is the total acquisition cost for the ordered quantity, including direct
        freight if you choose. It is not the selling price. General transport stays an operating
        expense.
      </p>
      <details className="procurement-supplier-disclosure">
        <summary>Manage suppliers</summary>
        <fieldset disabled={busy || !props.canSync || !props.sessionActive}>
          <legend>Suppliers</legend>
          <ul className="inventory-list">
            {suppliers.map((supplier) => (
              <li key={supplier.id} className="inventory-item">
                <strong>{supplier.name}</strong> · {supplier.is_active ? 'active' : 'inactive'}
                <label className="inventory-field">
                  Supplier name
                  <input
                    value={renaming[supplier.id] ?? supplier.name}
                    onChange={(event) =>
                      setRenaming({ ...renaming, [supplier.id]: event.target.value })
                    }
                  />
                </label>
                <button
                  type="button"
                  className="inventory-touch"
                  onClick={() => void manageSupplier('rename', supplier)}
                >
                  Save name
                </button>
                <button
                  type="button"
                  className="inventory-touch"
                  onClick={() => void manageSupplier('toggle', supplier)}
                >
                  {supplier.is_active ? 'Deactivate supplier' : 'Reactivate supplier'}
                </button>
              </li>
            ))}
          </ul>
          <label className="inventory-field">
            New supplier
            <input value={supplierName} onChange={(event) => setSupplierName(event.target.value)} />
          </label>
          <button
            type="button"
            className="inventory-touch"
            disabled={!supplierName.trim()}
            onClick={() => void manageSupplier('create')}
          >
            Add supplier
          </button>
        </fieldset>
      </details>
      <details>
        <summary>Plan a new purchase order</summary>
        <fieldset disabled={busy || !props.canSync || !props.sessionActive}>
          <legend>New purchase order</legend>
          <label className="inventory-field">
            Supplier
            <select
              value={selectedSupplier}
              onChange={(event) => setSelectedSupplier(event.target.value)}
            >
              <option value="">Choose supplier</option>
              {suppliers
                .filter((item) => item.is_active)
                .map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.name}
                  </option>
                ))}
            </select>
          </label>
          <ul className="inventory-list">
            {products.map((product) => {
              const lastCost = history
                .flatMap((purchase) =>
                  purchase.lines.map((line) => ({ ...line, recorded_at: purchase.recorded_at })),
                )
                .filter(
                  (line) => line.product_id === product.productId && line.line_cost_cents !== null,
                )
                .sort((a, b) => b.recorded_at.localeCompare(a.recorded_at))[0];
              return (
                <li key={product.productId} className="inventory-item">
                  <strong>{product.name}</strong> · {product.unitCode}
                  {lastCost ? (
                    <p>
                      Last recorded purchase unit-cost reference:{' '}
                      {formatRecordedUnitCost(lastCost.derived_unit_cost_micros ?? '0')} cents per{' '}
                      {product.unitCode} ({lastCost.recorded_at}). This reference is not copied into
                      this purchase.
                    </p>
                  ) : null}
                  <label className="inventory-field">
                    Quantity ordered
                    <input
                      inputMode="decimal"
                      value={quantities[product.productId] ?? ''}
                      onChange={(event) =>
                        setQuantities({ ...quantities, [product.productId]: event.target.value })
                      }
                    />
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={knownCost[product.productId] ?? false}
                      onChange={(event) =>
                        setKnownCost({ ...knownCost, [product.productId]: event.target.checked })
                      }
                    />{' '}
                    Cost basis known
                  </label>
                  {knownCost[product.productId] ? (
                    <label className="inventory-field">
                      Total acquisition cost for this line (cents)
                      <input
                        inputMode="numeric"
                        value={costs[product.productId] ?? ''}
                        onChange={(event) =>
                          setCosts({ ...costs, [product.productId]: event.target.value })
                        }
                      />
                    </label>
                  ) : (
                    <p>Cost unknown. No amount will be inferred.</p>
                  )}
                  {knownCost[product.productId] &&
                  Number(quantities[product.productId]) > 0 &&
                  Number(costs[product.productId]) > 0 ? (
                    <p>
                      Calculated unit-cost reference:{' '}
                      {(
                        Number(costs[product.productId]) / Number(quantities[product.productId])
                      ).toFixed(2)}{' '}
                      cents per {product.unitCode}.
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
          <button
            type="button"
            className="inventory-touch"
            disabled={busy || !selectedSupplier}
            onClick={() => void createPurchase()}
          >
            Record purchase order
          </button>
        </fieldset>
      </details>
      <h3>Purchase history and outstanding receipts</h3>
      {historyState === 'loading' ? <p role="status">Loading purchase history…</p> : null}
      {historyState === 'failed' ? (
        <p role="alert">
          Purchase history could not be loaded. The list below is not confirmed. Retry to check
          again.
        </p>
      ) : null}
      {historyState === 'loaded' && history.length > 0 ? (
        <ul className="inventory-list">
          {history.map((purchase) => (
            <li key={purchase.purchase_id} className="inventory-item">
              <strong>{purchase.supplier_name}</strong> · {purchase.purchase_date} ·{' '}
              {purchase.status.replaceAll('_', ' ')} · recorded {purchase.recorded_at}
              <ul>
                {purchase.lines.map((line) => (
                  <li key={line.purchase_line_id}>
                    {line.product_name}: ordered{' '}
                    {formatOwnerQuantity(line.quantity_thousandths, line.unit_code)}, received{' '}
                    {formatOwnerQuantity(line.received_thousandths, line.unit_code)}, outstanding{' '}
                    {formatOwnerQuantity(line.outstanding_thousandths, line.unit_code)};{' '}
                    {line.line_cost_cents === null ? (
                      'unknown cost'
                    ) : (
                      <>
                        line total <Money cents={line.line_cost_cents} />
                      </>
                    )}
                  </li>
                ))}
              </ul>
              {purchase.receipts.length ? (
                <details>
                  <summary>Receipt history ({purchase.receipts.length})</summary>
                  <ol>
                    {purchase.receipts.map((receipt) => (
                      <li key={receipt.id}>
                        {receipt.recorded_at}: {receipt.lines.join(', ')}
                      </li>
                    ))}
                  </ol>
                </details>
              ) : (
                <p>No receipts recorded yet.</p>
              )}
            </li>
          ))}
        </ul>
      ) : historyState === 'loaded' ? (
        <p>No purchase orders yet.</p>
      ) : null}
      {historyState === 'loaded' && historyCount > PURCHASE_HISTORY_PAGE_SIZE ? (
        <nav aria-label="Purchase history pages" className="procurement-pagination">
          <button
            type="button"
            disabled={historyPage === 0}
            onClick={() => setHistoryPage((page) => Math.max(0, page - 1))}
          >
            Previous
          </button>
          <span>
            Page {historyPage + 1} of {Math.ceil(historyCount / PURCHASE_HISTORY_PAGE_SIZE)}
          </span>
          <button
            type="button"
            disabled={(historyPage + 1) * PURCHASE_HISTORY_PAGE_SIZE >= historyCount}
            onClick={() => setHistoryPage((page) => page + 1)}
          >
            Next
          </button>
        </nav>
      ) : null}
      {notice ? <p role="status">{notice}</p> : null}
      <button
        type="button"
        className="inventory-touch"
        disabled={busy}
        onClick={() =>
          void reload().catch(() => setNotice('Procurement history could not be refreshed.'))
        }
      >
        Refresh procurement
      </button>
    </section>
  );
}
