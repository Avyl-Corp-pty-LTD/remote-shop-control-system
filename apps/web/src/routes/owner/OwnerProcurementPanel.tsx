import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';
import type { InventoryAttemptRecoveryRecord, ShopLocalDatabase } from '../../data/local/database';
import { ownerDashboardReads } from '../../data/remote/owner-dashboard';
import type { OwnerProcurementReportV1 } from '@avyl/sync-contracts';
import { OwnerEmergencyPurchasePanel } from './OwnerEmergencyPurchasePanel';
import { parseQuantityThousandths } from '../../features/inventory/inventory-domain';
import { formatOwnerQuantity, formatOwnerTime } from './owner-formatters';
import { Money } from './OwnerMoney';
import {
  createRecordContext,
  loadExcessAttention,
  loadReceivingLines,
  submitOwnerPurchaseOrder,
  type ExcessAttentionPage,
  type ReceivingLine,
  type StockProductRow,
} from '../../features/inventory/inventory-client';
import {
  getInventoryAttempt,
  listOpenInventoryAttemptRecovery,
} from '../../data/local/inventory-attempts';

type Props = {
  /**
   * Procurement is retired for new work: this view only finishes and shows purchase orders created before the
   * cutover (deliveries, history, exceptions). No order composer, no suppliers, no standalone emergency purchase.
   */
  readonly legacyOnly?: boolean;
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
  readonly origin: 'owner_procurement' | 'emergency_local';
  readonly lines: readonly PurchaseLine[];
  readonly receipts: readonly {
    readonly id: string;
    readonly recorded_at: string;
    readonly lines: readonly string[];
  }[];
};
const PURCHASE_HISTORY_PAGE_SIZE = 20;
type EmergencyCostAttention = {
  readonly purchaseId: string;
  readonly purchaseLineId: string;
  readonly supplierName: string;
  readonly productName: string;
  readonly purchaseDate: string;
};
const PROCUREMENT_SECTIONS = [
  'overview',
  'orders',
  'deliveries',
  'emergency',
  'suppliers',
] as const;
type PurchaseDraft = {
  readonly key: string;
  readonly attemptId: string;
  readonly purchaseId: string;
  readonly purchaseDate: string;
  readonly lines: readonly {
    readonly lineId: string;
    readonly productId: string;
    readonly quantityThousandths: string;
    readonly lineCostCents: string | null;
  }[];
};

export function OwnerProcurementPanel(props: Props) {
  const [searchParams] = useSearchParams();
  const requestedSection = searchParams.get('procurement');
  const visibleSections: readonly (typeof PROCUREMENT_SECTIONS)[number][] = props.legacyOnly
    ? ['overview', 'orders', 'deliveries', 'emergency']
    : PROCUREMENT_SECTIONS;
  const section = visibleSections.find((item) => item === requestedSection) ?? 'overview';
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [history, setHistory] = useState<PurchaseHistory[]>([]);
  const [supplierState, setSupplierState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [receivingLines, setReceivingLines] = useState<ReceivingLine[] | null>(null);
  const [receivingState, setReceivingState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [excessPage, setExcessPage] = useState<ExcessAttentionPage | null>(null);
  const [excessState, setExcessState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [unknownCostItems, setUnknownCostItems] = useState<EmergencyCostAttention[] | null>(null);
  const [procurementReport, setProcurementReport] = useState<OwnerProcurementReportV1 | null>(null);
  const [unknownCostState, setUnknownCostState] = useState<'loading' | 'loaded' | 'failed'>(
    'loading',
  );
  const [supplierName, setSupplierName] = useState('');
  const [selectedSupplier, setSelectedSupplier] = useState('');
  const [renaming, setRenaming] = useState<Record<string, string>>({});
  const [editingSupplierId, setEditingSupplierId] = useState<string | null>(null);
  const [supplierFilter, setSupplierFilter] = useState<'active' | 'inactive' | 'all'>('active');
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [costs, setCosts] = useState<Record<string, string>>({});
  const [knownCost, setKnownCost] = useState<Record<string, boolean>>({});
  const [selectedProductIds, setSelectedProductIds] = useState<string[]>([]);
  const [productSearch, setProductSearch] = useState('');
  const [orderSearch, setOrderSearch] = useState('');
  const [orderStatusFilter, setOrderStatusFilter] = useState('all');
  const [composerOpen, setComposerOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [orderUnresolved, setOrderUnresolved] = useState(false);
  const [pendingOrderRecovery, setPendingOrderRecovery] =
    useState<InventoryAttemptRecoveryRecord | null>(null);
  const [purchaseRecoveryState, setPurchaseRecoveryState] = useState<
    'loading' | 'loaded' | 'failed'
  >('loading');
  const orderLocked =
    orderUnresolved || pendingOrderRecovery !== null || purchaseRecoveryState !== 'loaded';
  const [notice, setNotice] = useState<string | null>(null);
  const [historyState, setHistoryState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [historyPage, setHistoryPage] = useState(0);
  const [historyCount, setHistoryCount] = useState(0);
  const purchaseDraft = useRef<PurchaseDraft | null>(null);
  const products = useMemo(() => props.products.filter((row) => row.isActive), [props.products]);
  const purchaseOrigin = section === 'emergency' ? 'emergency_local' : 'owner_procurement';

  const businessDateToday = () => {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Johannesburg',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    const part = (type: 'year' | 'month' | 'day') =>
      parts.find((item) => item.type === type)?.value ?? '';
    return `${part('year')}-${part('month')}-${part('day')}`;
  };

  const reloadOperationalReaders = useCallback(async () => {
    setReceivingState('loading');
    setExcessState('loading');
    setUnknownCostState('loading');
    const [receivingResult, excessResult, procurementResult] = await Promise.allSettled([
      loadReceivingLines(props.client, props.shopId),
      loadExcessAttention(props.client, props.shopId),
      ownerDashboardReads.procurementReportV1(
        props.client,
        props.shopId,
        'MONTH',
        businessDateToday(),
      ),
    ]);
    if (receivingResult.status === 'fulfilled') {
      setReceivingLines(receivingResult.value);
      setReceivingState('loaded');
    } else {
      setReceivingLines(null);
      setReceivingState('failed');
    }
    if (excessResult.status === 'fulfilled') {
      setExcessPage(excessResult.value);
      setExcessState('loaded');
    } else {
      setExcessPage(null);
      setExcessState('failed');
    }
    if (procurementResult.status === 'fulfilled') {
      const report = procurementResult.value;
      setProcurementReport(report);
      setUnknownCostItems(
        (report.metrics?.purchases ?? [])
          .filter((purchase) => purchase.origin === 'emergency_local')
          .flatMap((purchase) =>
            purchase.lines
              .filter((line) => line.lineCostCents === null)
              .map((line) => ({
                purchaseId: purchase.purchaseId,
                purchaseLineId: line.lineId,
                supplierName: purchase.supplier,
                productName: line.productName,
                purchaseDate: purchase.purchaseDate,
              })),
          ),
      );
      setUnknownCostState('loaded');
    } else {
      setProcurementReport(null);
      setUnknownCostItems(null);
      setUnknownCostState('failed');
    }
  }, [props.client, props.shopId]);

  const refreshPurchaseRecovery = useCallback(async () => {
    setPurchaseRecoveryState('loading');
    try {
      const entries = await listOpenInventoryAttemptRecovery(props.db, props.shopId);
      setPendingOrderRecovery(
        entries.find((entry) => entry.operationType === 'purchase.record') ?? null,
      );
      setPurchaseRecoveryState('loaded');
    } catch {
      setPurchaseRecoveryState('failed');
    }
  }, [props.db, props.shopId]);

  const reload = useCallback(async () => {
    setHistoryState('loading');
    setSupplierState('loading');
    try {
      const [supplierResult, purchaseResult] = await Promise.all([
        props.client
          .from('suppliers')
          .select('id,name,is_active')
          .eq('shop_id', props.shopId)
          .order('name'),
        props.client
          .from('purchases')
          .select(
            'id,supplier_name,purchase_date,recorded_at,origin,shop_session_id,actor_user_id',
            { count: 'exact' },
          )
          .eq('shop_id', props.shopId)
          .eq('origin', purchaseOrigin)
          .order('recorded_at', { ascending: false })
          .order('id', { ascending: false })
          .range(
            historyPage * PURCHASE_HISTORY_PAGE_SIZE,
            (historyPage + 1) * PURCHASE_HISTORY_PAGE_SIZE - 1,
          ),
      ]);
      if (supplierResult.error) {
        setSupplierState('failed');
      } else {
        const suppliersData = (supplierResult.data ?? []) as Supplier[];
        setSuppliers(suppliersData);
        setSupplierState('loaded');
        setSelectedSupplier(
          (current) => current || suppliersData.find((item) => item.is_active)?.id || '',
        );
      }
      if (purchaseResult.error) throw purchaseResult.error;
      const purchases = purchaseResult.data ?? [];
      setHistoryCount(purchaseResult.count ?? 0);
      if (purchases.length === 0) {
        setHistory([]);
        setHistoryState('loaded');
        return;
      }
      const purchaseIds = purchases.map((purchase) => purchase.id);
      const [lineResult, fulfillmentResult, statusResult, receiptResult] = await Promise.all([
        props.client
          .from('purchase_line_cost_view')
          .select(
            'purchase_id,purchase_line_id,product_id,product_name,unit_code,quantity_thousandths,line_cost_cents,derived_unit_cost_micros',
          )
          .eq('shop_id', props.shopId)
          .in('purchase_id', purchaseIds),
        props.client
          .from('purchase_line_fulfilment_view')
          .select('purchase_id,purchase_line_id,received_thousandths,outstanding_thousandths')
          .eq('shop_id', props.shopId)
          .in('purchase_id', purchaseIds),
        props.client
          .from('purchase_fulfilment_view')
          .select('purchase_id,derived_state')
          .eq('shop_id', props.shopId)
          .in('purchase_id', purchaseIds),
        props.client
          .from('receipts')
          .select('id,purchase_id,recorded_at')
          .eq('shop_id', props.shopId)
          .in('purchase_id', purchaseIds)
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
        purchases.map((purchase) => ({
          purchase_id: purchase.id,
          supplier_name: purchase.supplier_name,
          purchase_date: purchase.purchase_date,
          recorded_at: purchase.recorded_at,
          status: states.get(purchase.id) ?? 'in_transit',
          origin: purchase.origin === 'emergency_local' ? 'emergency_local' : 'owner_procurement',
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
  }, [props.client, props.shopId, historyPage, purchaseOrigin]);

  useEffect(() => {
    // This only updates state after the procurement reads resolve asynchronously.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload().catch(() => undefined);
  }, [reload]);

  useEffect(() => {
    // Reader refresh sets explicit loading state before starting its asynchronous requests.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reloadOperationalReaders();
  }, [reloadOperationalReaders]);

  useEffect(() => {
    // Recovery lookup sets an explicit loading state while the local attempt index is read.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshPurchaseRecovery();
  }, [refreshPurchaseRecovery]);

  useEffect(() => {
    if (!pendingOrderRecovery) return;
    const checkResolved = async () => {
      try {
        const attempt = await getInventoryAttempt(props.db, {
          shopId: pendingOrderRecovery.shopId,
          actorId: pendingOrderRecovery.originActorId,
          attemptId: pendingOrderRecovery.attemptId,
        });
        if (!attempt || attempt.state !== 'TERMINAL') return;
        await refreshPurchaseRecovery();
        setOrderUnresolved(false);
        setPendingOrderRecovery(null);
        purchaseDraft.current = null;
        if (attempt.terminalOutcome === 'ACCEPTED') {
          setNotice('Purchase order recorded. The server confirmed it.');
          void reload().catch(() => undefined);
          void reloadOperationalReaders();
        } else {
          setNotice(
            'The server confirmed the order was not recorded. Review the details to try again.',
          );
        }
      } catch {
        setNotice('The order is still being checked. Do not create another order.');
      }
    };
    window.addEventListener('avyl:inventory-attempt-resolved', checkResolved);
    return () => window.removeEventListener('avyl:inventory-attempt-resolved', checkResolved);
  }, [pendingOrderRecovery, props.db, refreshPurchaseRecovery, reload, reloadOperationalReaders]);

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
      void reload().catch(() =>
        setNotice('Supplier change saved, but the latest procurement list could not be refreshed.'),
      );
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Supplier changes were not saved.');
    } finally {
      setBusy(false);
    }
  }

  async function createPurchase() {
    if (orderLocked) return;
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
      const lineInputs = selectedProductIds.map((productId) => {
        const row = products.find((product) => product.productId === productId);
        if (!row) throw new Error('A selected product is no longer available. Review the order.');
        const quantityText = (quantities[row.productId] ?? '').trim();
        const quantityThousandths = parseQuantityThousandths(quantityText, row.unitMaxDecimals);
        if (quantityThousandths === null || BigInt(quantityThousandths) <= 0n)
          throw new Error(`Enter a valid quantity for ${row.name}.`);
        const costValue = knownCost[row.productId] ? (costs[row.productId] ?? '').trim() : null;
        if (knownCost[row.productId] && (!costValue || !/^[1-9]\d*$/u.test(costValue)))
          throw new Error(
            `Enter a positive whole-cent line cost for ${row.name}, or mark it unknown.`,
          );
        return {
          productId: row.productId,
          quantityThousandths,
          lineCostCents: costValue,
        };
      });
      if (!lineInputs.length) throw new Error('Select at least one product.');
      if (lineInputs.length > 100) throw new Error('An order can contain at most 100 products.');
      const key = JSON.stringify({ supplierId: selectedSupplier, lines: lineInputs });
      if (!purchaseDraft.current || purchaseDraft.current.key !== key) {
        purchaseDraft.current = {
          key,
          attemptId: crypto.randomUUID(),
          purchaseId: crypto.randomUUID(),
          purchaseDate: new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' }),
          lines: lineInputs.map((line) => ({ ...line, lineId: crypto.randomUUID() })),
        };
      }
      const draft = purchaseDraft.current;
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
          attemptId: draft.attemptId,
          purchaseId: draft.purchaseId,
          supplierId: selectedSupplier,
          purchaseDate: draft.purchaseDate,
          lines: draft.lines,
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
        purchaseDraft.current = null;
        setOrderUnresolved(false);
        setComposerOpen(false);
        void props.onValuationChange?.().catch(() => undefined);
        setQuantities({});
        setCosts({});
        setKnownCost({});
        setSelectedProductIds([]);
      } else if (result.kind === 'unresolved') {
        setOrderUnresolved(true);
      } else if (
        result.kind === 'rejected' ||
        result.kind === 'needs_attention' ||
        result.kind === 'not_recorded'
      ) {
        purchaseDraft.current = null;
        setOrderUnresolved(false);
      }
      void refreshPurchaseRecovery();
      void reload().catch(() =>
        setNotice('Order result received, but purchase history could not be refreshed.'),
      );
      void reloadOperationalReaders();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Purchase order was not recorded.');
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!orderUnresolved || !purchaseDraft.current) return;
    const checkResolved = async () => {
      const current = purchaseDraft.current;
      if (!current) return;
      try {
        const attempt = await getInventoryAttempt(props.db, {
          shopId: props.shopId,
          actorId: props.actorId,
          attemptId: current.attemptId,
        });
        if (!attempt || attempt.state !== 'TERMINAL') return;
        setOrderUnresolved(false);
        purchaseDraft.current = null;
        if (attempt.terminalOutcome === 'ACCEPTED') {
          setNotice('Purchase order recorded. The server confirmed it.');
          setComposerOpen(false);
          setSelectedProductIds([]);
          setQuantities({});
          setCosts({});
          setKnownCost({});
          void reload().catch(() => undefined);
          void reloadOperationalReaders();
        } else {
          setNotice(
            'The server confirmed the order was not recorded. Review the details to try again.',
          );
        }
      } catch {
        setNotice('The order is still being checked. Keep this draft unchanged.');
      }
    };
    window.addEventListener('avyl:inventory-attempt-resolved', checkResolved);
    return () => window.removeEventListener('avyl:inventory-attempt-resolved', checkResolved);
  }, [orderUnresolved, props.db, props.shopId, props.actorId, reload, reloadOperationalReaders]);

  const supplierOptions = suppliers.filter((supplier) => supplier.is_active);
  const searchedProducts = products.filter((product) =>
    product.name.toLocaleLowerCase().includes(productSearch.trim().toLocaleLowerCase()),
  );
  const selectedProducts = selectedProductIds
    .map((id) => products.find((product) => product.productId === id))
    .filter((product): product is StockProductRow => product !== undefined);
  const filteredHistory = history.filter((purchase) => {
    const matchesText =
      `${purchase.supplier_name} ${purchase.lines.map((line) => line.product_name).join(' ')}`
        .toLocaleLowerCase()
        .includes(orderSearch.trim().toLocaleLowerCase());
    const matchesStatus = orderStatusFilter === 'all' || purchase.status === orderStatusFilter;
    return matchesText && matchesStatus;
  });
  const receivingGroups = useMemo(() => {
    const groups = new Map<
      string,
      { purchaseId: string; supplierName: string; purchaseDate: string; lines: ReceivingLine[] }
    >();
    for (const line of receivingLines ?? []) {
      const group = groups.get(line.purchaseId) ?? {
        purchaseId: line.purchaseId,
        supplierName: line.supplierName,
        purchaseDate: line.purchaseDate,
        lines: [],
      };
      group.lines.push(line);
      groups.set(line.purchaseId, group);
    }
    return [...groups.values()];
  }, [receivingLines]);
  const partialDeliveryCount = receivingGroups.filter((group) =>
    group.lines.some((line) => BigInt(line.receivedThousandths) > 0n),
  ).length;
  const openDeliveryLines = receivingLines ?? [];
  const refreshAll = async () => {
    await Promise.all([reload().catch(() => undefined), reloadOperationalReaders()]);
  };

  return (
    <section aria-labelledby="owner-procurement-title" className="owner-procurement">
      <h2 id="owner-procurement-title">
        {props.legacyOnly ? 'Earlier purchase orders' : 'Procurement'}
      </h2>
      <p>
        {props.legacyOnly
          ? 'Earlier orders remain here for delivery and history. Emergency purchase entry remains temporarily because it records real payment activity. Receive stock records quantity and cost only.'
          : 'Orders, received stock, and payments are recorded as separate events.'}
      </p>
      <nav className="procurement-sections" aria-label="Procurement sections">
        {visibleSections.map((item) => (
          <Link
            key={item}
            to={`/owner/stock?view=procurement&procurement=${item}`}
            preventScrollReset
            aria-current={section === item ? 'page' : undefined}
            className={section === item ? 'procurement-section-active' : ''}
          >
            {item[0]!.toUpperCase() + item.slice(1)}
          </Link>
        ))}
      </nav>

      {section === 'overview' ? (
        <div className="procurement-overview">
          <div className="owner-stock-summary-grid" aria-label="Procurement summary">
            <SummaryCard
              label="Orders awaiting delivery"
              state={receivingState}
              value={receivingState === 'loaded' ? receivingGroups.length : null}
              onRetry={refreshAll}
            />
            <SummaryCard
              label="Partially received orders"
              state={receivingState}
              value={receivingState === 'loaded' ? partialDeliveryCount : null}
              onRetry={refreshAll}
            />
            <SummaryCard
              label="Open delivery lines"
              state={receivingState}
              value={receivingState === 'loaded' ? openDeliveryLines.length : null}
              onRetry={refreshAll}
            />
            <SummaryCard
              label="Unconfirmed excess reports"
              state={excessState}
              value={excessState === 'loaded' ? Number(excessPage?.totalCount ?? 0) : null}
              onRetry={reloadOperationalReaders}
            />
            <SummaryCard
              label="Emergency lines with unknown cost this month"
              state={unknownCostState}
              value={unknownCostState === 'loaded' ? (unknownCostItems?.length ?? 0) : null}
              onRetry={reloadOperationalReaders}
            />
          </div>
          <section aria-labelledby="procurement-open-orders">
            <h3 id="procurement-open-orders">Orders awaiting delivery</h3>
            {receivingState === 'loaded' && receivingGroups.length === 0 ? (
              <p>No outstanding deliveries.</p>
            ) : null}
            {receivingState === 'loaded'
              ? receivingGroups.slice(0, 5).map((group) => (
                  <article className="inventory-item" key={group.purchaseId}>
                    <strong>{group.supplierName}</strong> · {group.purchaseDate}
                    <ul>
                      {group.lines.map((line) => (
                        <li key={line.purchaseLineId}>
                          {line.productName}:{' '}
                          {formatOwnerQuantity(line.remainingThousandths, line.unitCode)} still
                          expected
                        </li>
                      ))}
                    </ul>
                  </article>
                ))
              : null}
            <Link to="/owner/stock?view=procurement&procurement=deliveries">View deliveries</Link>
          </section>
          <section aria-labelledby="procurement-recent-issues">
            <h3 id="procurement-recent-issues">Needs attention</h3>
            {excessState === 'loaded' && Number(excessPage?.totalCount ?? 0) > 0 ? (
              <p>
                {excessPage?.totalCount} unconfirmed excess delivery report(s). Extra quantities
                have not been added to expected stock.
              </p>
            ) : null}
            {unknownCostState === 'loaded' && (unknownCostItems?.length ?? 0) > 0 ? (
              <p>
                {unknownCostItems?.length} emergency purchase line(s) have unknown recorded cost.
              </p>
            ) : null}
            {excessState === 'loaded' &&
            Number(excessPage?.totalCount ?? 0) === 0 &&
            unknownCostState === 'loaded' &&
            (unknownCostItems?.length ?? 0) === 0 ? (
              <p>No procurement attention items are recorded.</p>
            ) : null}
            <p className="procurement-overview-links">
              <Link to="/owner/stock?view=procurement&procurement=deliveries">
                Review delivery reports
              </Link>
              {' · '}
              <Link to="/owner/stock?view=costing#resolve-unknown-cost-title">
                Resolve unknown stock cost
              </Link>
            </p>
          </section>
        </div>
      ) : null}

      {section === 'orders' ? (
        <section aria-labelledby="procurement-orders-title">
          <header className="procurement-workspace-header">
            <div>
              <h3 id="procurement-orders-title">Purchase Orders</h3>
              <p>
                {props.legacyOnly
                  ? 'New purchase orders can no longer be created. Use Receive stock to add stock.'
                  : 'Recording an order does not add stock or record payment.'}
              </p>
            </div>
            {props.legacyOnly ? null : (
              <button
                type="button"
                className="inventory-touch inventory-primary"
                onClick={() => setComposerOpen((open) => !open)}
              >
                {composerOpen ? 'Close order composer' : 'Create purchase order'}
              </button>
            )}
          </header>
          {composerOpen ? (
            <section className="procurement-composer" aria-label="Create purchase order">
              {!props.sessionActive || !props.shopSessionId ? (
                <p role="alert">An open shop session is required to record an order.</p>
              ) : null}
              {!props.canSync ? <p role="alert">Connect to record a purchase order.</p> : null}
              {purchaseRecoveryState === 'loading' ? (
                <p role="status">Checking for an unfinished purchase order…</p>
              ) : null}
              {purchaseRecoveryState === 'failed' ? (
                <p role="alert">
                  Unfinished purchase attempts could not be checked. Order creation is paused to
                  prevent a duplicate.{' '}
                  <button type="button" onClick={() => void refreshPurchaseRecovery()}>
                    Retry recovery check
                  </button>
                </p>
              ) : null}
              {supplierState === 'failed' ? (
                <p role="alert">Suppliers could not be loaded. Retry before selecting one.</p>
              ) : null}
              {supplierState === 'loaded' && supplierOptions.length === 0 ? (
                <p>
                  No active suppliers.{' '}
                  <Link to="/owner/stock?view=procurement&procurement=suppliers">
                    Add a supplier
                  </Link>{' '}
                  before creating an order.
                </p>
              ) : null}
              {pendingOrderRecovery ? (
                <p role="alert">
                  An unfinished purchase-order attempt exists on this device. Do not start another
                  order. Resolve it first.{' '}
                  <Link to="/owner/stock?view=reconciliation">Open inventory recovery</Link>
                </p>
              ) : null}
              <fieldset
                disabled={
                  busy ||
                  !props.canSync ||
                  !props.sessionActive ||
                  orderLocked ||
                  supplierState !== 'loaded' ||
                  supplierOptions.length === 0
                }
              >
                <legend>Step 1 · Select supplier</legend>
                <label className="inventory-field">
                  Supplier
                  <select
                    value={selectedSupplier}
                    onChange={(event) => setSelectedSupplier(event.target.value)}
                  >
                    <option value="">Choose active supplier</option>
                    {supplierOptions.map((supplier) => (
                      <option value={supplier.id} key={supplier.id}>
                        {supplier.name}
                      </option>
                    ))}
                  </select>
                </label>
              </fieldset>
              <fieldset
                disabled={
                  busy || !props.canSync || !props.sessionActive || orderLocked || !selectedSupplier
                }
              >
                <legend>Step 2 · Select products</legend>
                <label className="inventory-field">
                  Search active physical products
                  <input
                    value={productSearch}
                    onChange={(event) => setProductSearch(event.target.value)}
                  />
                </label>
                <ul className="inventory-list procurement-product-picker">
                  {searchedProducts
                    .filter((product) => !selectedProductIds.includes(product.productId))
                    .map((product) => (
                      <li className="inventory-item" key={product.productId}>
                        <span>
                          {product.name} · {product.unitCode}
                        </span>
                        <button
                          type="button"
                          className="inventory-touch"
                          onClick={() =>
                            setSelectedProductIds([...selectedProductIds, product.productId])
                          }
                        >
                          Add
                        </button>
                      </li>
                    ))}
                  {searchedProducts.length === 0 ? (
                    <li>No active physical products match.</li>
                  ) : null}
                </ul>
              </fieldset>
              {selectedProducts.length > 0 ? (
                <fieldset disabled={busy || orderLocked}>
                  <legend>Step 3 · Quantities and costs</legend>
                  <ul className="inventory-list">
                    {selectedProducts.map((product) => (
                      <li className="inventory-item procurement-order-line" key={product.productId}>
                        <div>
                          <strong>{product.name}</strong>
                          <span>Unit · {product.unitCode}</span>
                        </div>
                        <label className="inventory-field">
                          Quantity ordered
                          <input
                            inputMode="decimal"
                            value={quantities[product.productId] ?? ''}
                            onChange={(event) =>
                              setQuantities({
                                ...quantities,
                                [product.productId]: event.target.value,
                              })
                            }
                          />
                        </label>
                        <label>
                          <input
                            type="checkbox"
                            checked={knownCost[product.productId] ?? false}
                            onChange={(event) =>
                              setKnownCost({
                                ...knownCost,
                                [product.productId]: event.target.checked,
                              })
                            }
                          />{' '}
                          Known line cost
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
                          <p>Unknown cost · no amount will be inferred.</p>
                        )}
                        <button
                          type="button"
                          className="inventory-touch"
                          onClick={() =>
                            setSelectedProductIds(
                              selectedProductIds.filter((id) => id !== product.productId),
                            )
                          }
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                  </ul>
                </fieldset>
              ) : null}
              <section className="inventory-review" aria-labelledby="procurement-review-title">
                <h4 id="procurement-review-title">Step 4 · Review and record</h4>
                <p>
                  Business date:{' '}
                  {new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' })}
                </p>
                <p>
                  {selectedSupplier
                    ? `Supplier: ${supplierOptions.find((supplier) => supplier.id === selectedSupplier)?.name ?? 'Selected supplier'}`
                    : 'Select a supplier.'}
                </p>
                {selectedProducts.map((product) => (
                  <p key={product.productId}>
                    {product.name}: {quantities[product.productId] || 'Quantity needed'}{' '}
                    {product.unitCode} ·{' '}
                    {knownCost[product.productId]
                      ? `known line total ${costs[product.productId] || 'needed'} cents`
                      : 'cost unknown'}
                  </p>
                ))}
                {orderLocked ? (
                  <p role="alert">
                    The result is uncertain. This order draft is locked; do not create another.
                    Resolve the existing attempt under Stock → Reconciliation.{' '}
                    <Link to="/owner/stock?view=reconciliation">Open inventory recovery</Link>
                  </p>
                ) : null}
                <button
                  type="button"
                  className="inventory-touch inventory-primary"
                  disabled={
                    busy ||
                    orderLocked ||
                    !props.canSync ||
                    !props.sessionActive ||
                    !selectedSupplier ||
                    selectedProducts.length === 0
                  }
                  onClick={() => void createPurchase()}
                >
                  {busy ? 'Recording…' : 'Record purchase order'}
                </button>
              </section>
            </section>
          ) : null}
          <div className="procurement-order-controls">
            <label className="inventory-field">
              Search this page
              <input
                value={orderSearch}
                onChange={(event) => {
                  setOrderSearch(event.target.value);
                  setHistoryPage(0);
                }}
              />
            </label>
            <label className="inventory-field">
              Status
              <select
                value={orderStatusFilter}
                onChange={(event) => setOrderStatusFilter(event.target.value)}
              >
                <option value="all">All statuses</option>
                <option value="in_transit">Awaiting delivery</option>
                <option value="partially_received">Partially received</option>
                <option value="received">Fully received</option>
              </select>
            </label>
          </div>
          {historyState === 'loading' ? <p role="status">Loading purchase orders…</p> : null}
          {historyState === 'failed' ? (
            <p role="alert">
              Purchase orders could not be loaded. The list is not confirmed.{' '}
              <button type="button" onClick={() => void reload().catch(() => undefined)}>
                Retry orders
              </button>
            </p>
          ) : null}
          {historyState === 'loaded' && filteredHistory.length === 0 ? (
            <p>
              {history.length === 0
                ? 'No purchase orders recorded yet.'
                : 'No purchase orders on this page match.'}
            </p>
          ) : null}
          {historyState === 'loaded' ? (
            <ul className="inventory-list">
              {filteredHistory.map((purchase) => (
                <li key={purchase.purchase_id} className="inventory-item">
                  <strong>{purchase.supplier_name}</strong> · {purchase.purchase_date} ·{' '}
                  <span className={`procurement-status procurement-status-${purchase.status}`}>
                    {purchase.status === 'in_transit'
                      ? 'Awaiting delivery'
                      : purchase.status === 'partially_received'
                        ? 'Partially received'
                        : purchase.status === 'received'
                          ? 'Fully received'
                          : 'Over received'}
                  </span>
                  <details>
                    <summary>Order details · {purchase.lines.length} line(s)</summary>
                    <ul>
                      {purchase.lines.map((line) => (
                        <li key={line.purchase_line_id}>
                          {line.product_name}: ordered{' '}
                          {formatOwnerQuantity(line.quantity_thousandths, line.unit_code)}, received{' '}
                          {formatOwnerQuantity(line.received_thousandths, line.unit_code)}, still
                          expected{' '}
                          {formatOwnerQuantity(line.outstanding_thousandths, line.unit_code)} ·{' '}
                          {line.line_cost_cents === null ? (
                            'cost unknown'
                          ) : (
                            <>
                              line cost <Money cents={line.line_cost_cents} />
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                    {purchase.receipts.length ? (
                      <ol>
                        {purchase.receipts.map((receipt) => (
                          <li key={receipt.id}>
                            Received{' '}
                            <time dateTime={receipt.recorded_at}>
                              {formatOwnerTime(receipt.recorded_at)}
                            </time>
                            : {receipt.lines.join(', ')}
                          </li>
                        ))}
                      </ol>
                    ) : (
                      <p>Nothing received yet.</p>
                    )}
                  </details>
                </li>
              ))}
            </ul>
          ) : null}
          {historyState === 'loaded' && historyCount > PURCHASE_HISTORY_PAGE_SIZE ? (
            <nav aria-label="Purchase order pages" className="procurement-pagination">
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
        </section>
      ) : null}

      {section === 'deliveries' ? (
        <section aria-labelledby="procurement-deliveries-title">
          <h3 id="procurement-deliveries-title">Deliveries</h3>
          <p>Ordered quantities become expected stock only when a receipt is confirmed.</p>
          {receivingState === 'loading' ? <p role="status">Loading expected deliveries…</p> : null}
          {receivingState === 'failed' ? (
            <p role="alert">
              Expected deliveries could not be loaded.{' '}
              <button type="button" onClick={reloadOperationalReaders}>
                Retry deliveries
              </button>
            </p>
          ) : null}
          {receivingState === 'loaded' && receivingGroups.length === 0 ? (
            <p>No expected quantities are outstanding.</p>
          ) : null}
          {receivingState === 'loaded' ? (
            <ul className="inventory-list">
              {receivingGroups.map((group) => (
                <li className="inventory-item" key={group.purchaseId}>
                  <strong>{group.supplierName}</strong> · {group.purchaseDate}
                  <ul>
                    {group.lines.map((line) => (
                      <li key={line.purchaseLineId}>
                        {line.productName}: ordered{' '}
                        {formatOwnerQuantity(line.orderedThousandths, line.unitCode)} · received{' '}
                        {formatOwnerQuantity(line.receivedThousandths, line.unitCode)} · still
                        expected {formatOwnerQuantity(line.remainingThousandths, line.unitCode)}
                      </li>
                    ))}
                  </ul>
                  <p>
                    Workers record receipts in the canonical receiving workflow.{' '}
                    <Link to="/owner/activity">View activity</Link>
                  </p>
                </li>
              ))}
            </ul>
          ) : null}
          <h4>Unconfirmed excess delivery reports</h4>
          <p>
            Extra quantity was reported but has not been added to expected inventory. LUNA does not
            currently support resolving these reports.
          </p>
          {excessState === 'loading' ? <p role="status">Loading delivery reports…</p> : null}
          {excessState === 'failed' ? (
            <p role="alert">
              Delivery reports could not be loaded.{' '}
              <button type="button" onClick={reloadOperationalReaders}>
                Retry reports
              </button>
            </p>
          ) : null}
          {excessState === 'loaded' && (excessPage?.items.length ?? 0) === 0 ? (
            <p>No unconfirmed excess reports.</p>
          ) : null}
          {excessPage?.items.map((item) => (
            <article
              className="inventory-item inventory-item-attention"
              key={`${item.operationId}:${item.purchaseLineId}`}
            >
              <strong>Unconfirmed excess delivery</strong>
              <p>
                {item.supplierName} · {item.productName}
              </p>
              <p>
                Submitted {item.submittedThousandths} · still expected {item.remainingThousandths}.
                Not recorded as stock.
              </p>
            </article>
          ))}
          {excessPage?.hasMore ? (
            <button
              type="button"
              className="inventory-touch"
              onClick={async () => {
                const last = excessPage.items.at(-1);
                if (!last) return;
                try {
                  const next = await loadExcessAttention(props.client, props.shopId, {
                    recordedAt: last.recordedAt,
                    operationId: last.operationId,
                    purchaseLineId: last.purchaseLineId,
                  });
                  setExcessPage({ ...next, items: [...excessPage.items, ...next.items] });
                } catch {
                  setExcessState('failed');
                }
              }}
            >
              Load more reports
            </button>
          ) : null}
          <h4>Recently completed orders</h4>
          {historyState === 'failed' ? (
            <p role="alert">
              Receipt history could not be loaded.{' '}
              <button type="button" onClick={() => void reload().catch(() => undefined)}>
                Retry history
              </button>
            </p>
          ) : null}
          {history
            .filter((purchase) => purchase.status === 'received')
            .map((purchase) => (
              <p key={purchase.purchase_id}>
                {purchase.supplier_name} · {purchase.purchase_date} · Fully received ·{' '}
                {purchase.receipts.length} receipt(s)
              </p>
            ))}
        </section>
      ) : null}

      {section === 'emergency' ? (
        <section aria-labelledby="procurement-emergency-title">
          <header className="procurement-workspace-header">
            <div>
              <h3 id="procurement-emergency-title">Emergency purchases</h3>
              <p>
                Local purchases are received immediately and recorded separately from planned
                orders.
              </p>
            </div>
          </header>
          <p>
            Emergency purchases are listed here. Payment records and sources are available in the
            Owner procurement report for the selected business period.
          </p>
          <p>
            <Link to={`/owner/reports?period=MONTH&date=${businessDateToday()}`}>
              Open this month’s Owner procurement report
            </Link>
          </p>
          {unknownCostState === 'loading' ? <p role="status">Loading cost attention…</p> : null}
          {unknownCostState === 'failed' ? (
            <p role="alert">
              Emergency cost attention could not be loaded.{' '}
              <button type="button" onClick={reloadOperationalReaders}>
                Retry cost attention
              </button>
            </p>
          ) : null}
          {unknownCostState === 'loaded' && (unknownCostItems?.length ?? 0) > 0 ? (
            <section>
              <h4>Lines with unknown cost this business month</h4>
              <p>Reporting period: Africa/Johannesburg business dates.</p>
              <ul>
                {unknownCostItems?.map((item) => (
                  <li key={item.purchaseLineId}>
                    {item.productName} · {item.supplierName} · {item.purchaseDate} · Cost unknown
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <details
            open={composerOpen}
            onToggle={(event) => setComposerOpen(event.currentTarget.open)}
          >
            <summary>Record emergency purchase</summary>
            <OwnerEmergencyPurchasePanel
              shopId={props.shopId}
              actorId={props.actorId}
              deviceId={props.deviceId}
              membershipId={props.membershipId}
              shopSessionId={props.shopSessionId}
              sessionActive={props.sessionActive}
              canSync={props.canSync}
              client={props.client}
              db={props.db}
              products={props.products}
              onValuationChange={async () => {
                await props.onValuationChange?.();
                await refreshAll();
              }}
            />
          </details>
          {historyState === 'loading' ? (
            <p role="status">Loading emergency purchase history…</p>
          ) : null}
          {historyState === 'failed' ? (
            <p role="alert">
              Emergency history could not be loaded.{' '}
              <button type="button" onClick={() => void reload().catch(() => undefined)}>
                Retry emergency history
              </button>
            </p>
          ) : null}
          {historyState === 'loaded' && history.length === 0 ? (
            <p>No emergency purchases recorded on this page.</p>
          ) : null}
          {history.map((purchase) => (
            <article className="inventory-item" key={purchase.purchase_id}>
              <strong>{purchase.supplier_name}</strong> · {purchase.purchase_date} · Emergency
              purchase ·{' '}
              {purchase.status === 'received' ? 'Received' : purchase.status.replaceAll('_', ' ')}
              <ul>
                {purchase.lines.map((line) => (
                  <li key={line.purchase_line_id}>
                    {line.product_name}:{' '}
                    {formatOwnerQuantity(line.quantity_thousandths, line.unit_code)} ·{' '}
                    {line.line_cost_cents === null ? (
                      'cost unknown'
                    ) : (
                      <>
                        known line cost <Money cents={line.line_cost_cents} />
                      </>
                    )}
                  </li>
                ))}
              </ul>
              {(procurementReport?.metrics?.purchases ?? [])
                .filter((reported) => reported.purchaseId === purchase.purchase_id)
                .map((reported) => (
                  <div key={`${purchase.purchase_id}:payment-report`}>
                    <p>Payment records in this business-month report:</p>
                    {reported.payments.length === 0 ? (
                      <p>No payment record is shown for this report period.</p>
                    ) : (
                      <ul>
                        {reported.payments.map((payment) => (
                          <li key={payment.expenseId}>
                            <Money cents={payment.amountCents} /> ·{' '}
                            {payment.paymentSource === 'till_cash' ? 'Till cash' : 'Non-till'} ·{' '}
                            {new Date(payment.recordedAt).toLocaleString('en-ZA', {
                              timeZone: 'Africa/Johannesburg',
                            })}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
            </article>
          ))}
        </section>
      ) : null}

      {section === 'suppliers' ? (
        <section aria-labelledby="procurement-suppliers-title">
          <header className="procurement-workspace-header">
            <div>
              <h3 id="procurement-suppliers-title">Suppliers</h3>
              <p>Deactivation prevents new orders but preserves purchase history.</p>
            </div>
          </header>
          <div className="procurement-order-controls">
            <label className="inventory-field">
              Show suppliers
              <select
                value={supplierFilter}
                onChange={(event) =>
                  setSupplierFilter(event.target.value as 'active' | 'inactive' | 'all')
                }
              >
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
                <option value="all">All</option>
              </select>
            </label>
          </div>
          {supplierState === 'loading' ? <p role="status">Loading suppliers…</p> : null}
          {supplierState === 'failed' ? (
            <p role="alert">
              Suppliers could not be loaded. The list is not confirmed.{' '}
              <button type="button" onClick={() => void reload().catch(() => undefined)}>
                Retry suppliers
              </button>
            </p>
          ) : null}
          {supplierState === 'loaded' &&
          suppliers.filter(
            (supplier) =>
              supplierFilter === 'all' || supplier.is_active === (supplierFilter === 'active'),
          ).length === 0 ? (
            <p>No {supplierFilter === 'all' ? '' : `${supplierFilter} `}suppliers recorded.</p>
          ) : null}
          <ul className="inventory-list">
            {suppliers
              .filter(
                (supplier) =>
                  supplierFilter === 'all' || supplier.is_active === (supplierFilter === 'active'),
              )
              .map((supplier) => (
                <li className="inventory-item procurement-supplier-row" key={supplier.id}>
                  <div>
                    <strong>{supplier.name}</strong>
                    <span
                      className={
                        supplier.is_active
                          ? 'procurement-status procurement-status-received'
                          : 'procurement-status'
                      }
                    >
                      {supplier.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </div>
                  {editingSupplierId === supplier.id ? (
                    <label className="inventory-field">
                      Supplier name
                      <input
                        value={renaming[supplier.id] ?? supplier.name}
                        onChange={(event) =>
                          setRenaming({ ...renaming, [supplier.id]: event.target.value })
                        }
                      />
                    </label>
                  ) : null}
                  <div className="procurement-actions">
                    {editingSupplierId === supplier.id ? (
                      <>
                        <button
                          type="button"
                          className="inventory-touch"
                          disabled={busy || !props.canSync || !props.sessionActive}
                          onClick={() => void manageSupplier('rename', supplier)}
                        >
                          Save name
                        </button>
                        <button
                          type="button"
                          className="inventory-touch"
                          onClick={() => setEditingSupplierId(null)}
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="inventory-touch"
                        onClick={() => {
                          setRenaming({ ...renaming, [supplier.id]: supplier.name });
                          setEditingSupplierId(supplier.id);
                        }}
                      >
                        Edit name
                      </button>
                    )}
                    <button
                      type="button"
                      className="inventory-touch"
                      disabled={busy || !props.canSync || !props.sessionActive}
                      onClick={() => void manageSupplier('toggle', supplier)}
                    >
                      {supplier.is_active ? 'Deactivate' : 'Activate'}
                    </button>
                  </div>
                </li>
              ))}
          </ul>
          <fieldset disabled={busy || !props.canSync || !props.sessionActive}>
            <legend>Add supplier</legend>
            <label className="inventory-field">
              Supplier name
              <input
                value={supplierName}
                maxLength={120}
                onChange={(event) => setSupplierName(event.target.value)}
              />
            </label>
            <button
              type="button"
              className="inventory-touch inventory-primary"
              disabled={!supplierName.trim()}
              onClick={() => void manageSupplier('create')}
            >
              Add supplier
            </button>
          </fieldset>
          {!props.sessionActive ? (
            <p role="alert">An open shop session is required to change supplier details.</p>
          ) : null}
          {!props.canSync ? <p role="alert">Connect to save supplier changes.</p> : null}
        </section>
      ) : null}

      {notice ? <p role="status">{notice}</p> : null}
      {section === 'overview' ? (
        <button
          type="button"
          className="inventory-touch"
          disabled={busy}
          onClick={() => void refreshAll()}
        >
          Refresh overview
        </button>
      ) : null}
    </section>
  );
}

function SummaryCard({
  label,
  state,
  value,
  onRetry,
}: {
  readonly label: string;
  readonly state: 'loading' | 'loaded' | 'failed';
  readonly value: number | null;
  readonly onRetry: () => void | Promise<void>;
}) {
  return (
    <article className="procurement-summary-card">
      <span>{label}</span>
      {state === 'loading' ? <strong role="status">Loading</strong> : null}
      {state === 'failed' ? (
        <>
          <strong>Unavailable</strong>
          <button type="button" onClick={() => void onRetry()}>
            Retry
          </button>
        </>
      ) : null}
      {state === 'loaded' ? <strong>{value ?? 0}</strong> : null}
    </article>
  );
}
