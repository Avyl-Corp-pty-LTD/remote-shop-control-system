import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { InventoryRecoveryPanel } from './InventoryRecoveryPanel';
import { OwnerStockReconciliation } from './OwnerStockReconciliation';
import { ActivateCostingCard } from './ActivateCostingCard';
import { OwnerCostingWorkspace, type CostingValuationRead } from './OwnerCostingWorkspace';
import { ResolveUnknownCostPanel } from './ResolveUnknownCostPanel';
import { useCostingSetupState } from './ownerCostingSetupState';
import {
  EMPTY_OPENING_COST_DRAFT,
  OPENING_EVIDENCE_MAX_LENGTH,
  resolveOpeningCost,
  type OpeningCostChoice,
  type OpeningCostDraft,
} from './opening-stock-cost';
import { logReaderFailure, readerDiagnostic } from './ownerCostingCopy';
import { OwnerProcurementPanel } from './OwnerProcurementPanel';
import { createPhysicalProduct } from './add-product-client';
import {
  ReceiveStockPanel,
  type StockReceiveOutcome,
  type StockReceiveSubmission,
} from './ReceiveStockPanel';
import {
  AddProductPanel,
  type StartingStockInput,
  type StartingStockOutcome,
} from './AddProductPanel';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import { getSupabaseClient } from '../../data/remote/client';
import { createSupabaseInventoryRpcPort } from '../../data/remote/inventory-rpc-port';
import { invalidateOwnerModules } from '../../data/remote/owner-dashboard';
import { useOwnerOnlineGuard } from '../../features/owner/assert-owner-online';
import { useShopSession } from '../../features/sessions/useShopSession';
import {
  ensureSetupSession,
  setupSessionAvailability,
} from '../../features/sessions/ensure-setup-session';
import { listOpenInventoryAttemptRecovery } from '../../data/local/inventory-attempts';
import {
  loadEmergencyCostAttention,
  loadUnknownCostStock,
  loadReceivingLines,
  loadStockProducts,
  listPendingStockReceiveAttempts,
  setLowStockThreshold,
  createRecordContext,
  submitOpeningStock,
  submitStockReceive,
  replayPendingStockReceive,
  replayPendingUnknownCostResolution,
  submitUnknownCostResolution,
  type InventorySubmitResult,
  type StockProductRow,
} from '../../features/inventory/inventory-client';
import {
  EXPECTED_STOCK_CAPTION,
  formatThousandths,
  parseQuantityThousandths,
  STOCK_STATE_LABEL,
  stockStateFor,
} from '../../features/inventory/inventory-domain';
import '../../styles/luna-financial-performance.css';
import '../../styles/luna-owner-workspaces.css';
import '../../styles/luna-owner-stock.css';
import '../../styles/luna-owner-stock-flows.css';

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

/** True when the typed quantity is exactly zero (a product with none on hand has no cost to state). */
function isZeroQuantity(text: string, decimals: number): boolean {
  return parseQuantityThousandths(text, decimals) === '0';
}

/**
 * Explains why an opening quantity cannot be used. Returns null exactly when the payload parser
 * accepts the text, so the message can never disagree with what would be sent.
 */
function openingQuantityProblem(text: string, decimals: number): string | null {
  if (parseQuantityThousandths(text, decimals) !== null) return null;
  const value = text.trim();
  const example =
    decimals === 0 ? 'such as 0 or 12' : `such as 0, 12 or ${decimals === 1 ? '2.5' : '2.25'}`;
  if (/^[+\-−]/u.test(value)) return `Enter the quantity without a + or − sign, ${example}.`;
  if (!/^[\d.]+$/u.test(value)) return `Use digits only, ${example}.`;
  if (value.split('.').length > 2) return `Use one decimal point at most, ${example}.`;
  if (value.startsWith('.') || value.endsWith('.'))
    return `Write the number in full, ${decimals === 0 ? 'such as 0 or 5' : 'such as 0.5 or 5'}.`;
  const fraction = value.split('.')[1] ?? '';
  if (decimals === 0 && fraction) return 'Enter a whole number, such as 0 or 12.';
  if (fraction.length > decimals)
    return `Use at most ${decimals} decimal place${decimals === 1 ? '' : 's'}, ${example}.`;
  return 'That quantity is too large. The most LUNA can record is 9 999 999 999.';
}

export default function OwnerStockPage({
  showTitle = true,
  section = 'overview',
  costingValuation = null,
}: {
  readonly showTitle?: boolean;
  readonly section?:
    | 'overview'
    | 'products'
    | 'procurement'
    | 'receive'
    | 'reconciliation'
    | 'costing';
  readonly costingValuation?: CostingValuationRead | null;
} = {}) {
  const { account, capabilities } = useAccess();
  const assertOnline = useOwnerOnlineGuard();
  const shopSession = useShopSession();
  const queryClient = useQueryClient();
  const invalidateStockReads = useCallback(async () => {
    if (!account) return;
    await Promise.all([
      invalidateOwnerModules(queryClient, account.shopId, account.authGeneration, ['stock']),
      queryClient.invalidateQueries({
        queryKey: ['owner-unknown-cost-stock', account.shopId],
      }),
    ]);
  }, [account, queryClient]);
  const [stockRows, setStockRows] = useState<StockProductRow[] | null>(null);
  const [stockReaderState, setStockReaderState] = useState<ReaderLoadState>('loading');
  const [stockStateShopId, setStockStateShopId] = useState<string | null>(null);
  const [costs, setCosts] = useState<CostAttention | null>(null);
  const [costsReaderState, setCostsReaderState] = useState<ReaderLoadState>('loading');
  const [costsStateShopId, setCostsStateShopId] = useState<string | null>(null);
  const [costsDiagnostic, setCostsDiagnostic] = useState<string | null>(null);
  const [thresholds, setThresholds] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [openingQuantities, setOpeningQuantities] = useState<Record<string, string>>({});
  // Per-product problems found before anything is sent; keyed by product id.
  const [openingErrors, setOpeningErrors] = useState<Record<string, string>>({});
  const [openingFormMessage, setOpeningFormMessage] = useState<string | null>(null);
  const [openingBusy, setOpeningBusy] = useState(false);
  // Purchase orders created before the cutover that still expect stock: shown so they are never lost.
  const [legacyOrders, setLegacyOrders] = useState<{
    state: 'loading' | 'loaded' | 'failed';
    count: number;
  }>({
    state: 'loading',
    count: 0,
  });
  // Cost answers for products opened with stock. The same question is asked before and after costing activation.
  const [openingCosts, setOpeningCosts] = useState<Record<string, OpeningCostDraft>>({});
  const [openingCostErrors, setOpeningCostErrors] = useState<Record<string, string>>({});
  const [costUnresolved, setCostUnresolved] = useState(false);
  const [openingOutcomeUnknown, setOpeningOutcomeUnknown] = useState(false);
  const [productSearch, setProductSearch] = useState('');
  const [productFilter, setProductFilter] = useState<
    'all' | 'attention' | 'low' | 'out' | 'uninitialized' | 'active' | 'inactive'
  >('all');
  const [editingThreshold, setEditingThreshold] = useState<string | null>(null);
  const [thresholdBusy, setThresholdBusy] = useState<string | null>(null);
  const openingSubmitLock = useRef(false);
  // Async opening-stock continuations apply only to the same mounted page and shop they started for.
  const openingShopRef = useRef<string | null>(account?.shopId ?? null);
  useEffect(() => {
    openingShopRef.current = account?.shopId ?? null;
  }, [account?.shopId]);
  const openingMountedRef = useRef(true);
  useEffect(() => {
    openingMountedRef.current = true;
    return () => {
      openingMountedRef.current = false;
    };
  }, []);
  const stockLoadState = stockStateShopId === account?.shopId ? stockReaderState : 'loading';
  const rows =
    stockStateShopId === account?.shopId && stockReaderState === 'loaded' ? stockRows : null;
  const costsLoadState = costsStateShopId === account?.shopId ? costsReaderState : 'loading';
  const currentCosts = costsStateShopId === account?.shopId ? costs : null;
  const unknownCostQuery = useQuery({
    queryKey: ['owner-unknown-cost-stock', account?.shopId],
    queryFn: async () => {
      const state = getSupabaseClient();
      if (!account || state.kind !== 'ready') throw new Error('Unknown-cost stock is unavailable.');
      return loadUnknownCostStock(state.client, account.shopId);
    },
    enabled: section === 'costing' && account?.role === 'owner' && Boolean(account.shopId),
    refetchOnWindowFocus: false,
  });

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

  /**
   * Re-reads the on-hand quantities in place. Unlike reloadProducts it never blanks the rows, so a card that is
   * showing an outcome or holds what the Owner typed stays mounted while the figures catch up.
   */
  async function refreshStockQuietly() {
    const state = getSupabaseClient();
    if (!account || state.kind !== 'ready') throw new Error('Stock is unavailable.');
    const shopId = account.shopId;
    const stock = await loadStockProducts(state.client, shopId);
    setStockStateShopId(shopId);
    setStockRows(stock);
    setStockReaderState('loaded');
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
        setCostsStateShopId(account?.shopId ?? null);
        setCosts(null);
        setCostsReaderState('failed');
      });
      return () => {
        current = false;
      };
    }

    if (section !== 'reconciliation') {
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
    }

    if (section === 'costing') {
      void Promise.resolve().then(() => {
        if (!current) return;
        setCostsStateShopId(account.shopId);
        setCostsReaderState('loading');
      });
      void loadEmergencyCostAttention(state.client, account.shopId)
        .then((cost) => {
          if (!current) return;
          setCosts(cost);
          setCostsDiagnostic(null);
          setCostsReaderState('loaded');
        })
        .catch((error: unknown) => {
          if (!current) return;
          const diagnostic = readerDiagnostic(error);
          logReaderFailure('list_emergency_cost_attention', diagnostic);
          setCosts(null);
          setCostsDiagnostic(diagnostic);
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

  useEffect(() => {
    if (section !== 'receive' || account?.role !== 'owner') return;
    const state = getSupabaseClient();
    if (state.kind !== 'ready') return;
    let live = true;
    loadReceivingLines(state.client, account.shopId)
      .then((lines) => {
        if (!live) return;
        const waiting = new Set(
          lines
            .filter((line) => BigInt(line.remainingThousandths) > 0n)
            .map((line) => line.purchaseId),
        );
        setLegacyOrders({ state: 'loaded', count: waiting.size });
      })
      .catch(() => live && setLegacyOrders({ state: 'failed', count: 0 }));
    return () => {
      live = false;
    };
  }, [section, account?.role, account?.shopId]);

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
      setCostsDiagnostic(null);
      setCostsReaderState('loaded');
    } catch (error) {
      const diagnostic = readerDiagnostic(error);
      logReaderFailure('list_emergency_cost_attention', diagnostic);
      setCosts(null);
      setCostsDiagnostic(diagnostic);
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
    if (thresholdBusy === row.productId) return;
    const state = getSupabaseClient();
    if (!account || state.kind !== 'ready') return;
    const text = clear ? null : (thresholds[row.productId] ?? '');
    if (!clear && (text === null || text.trim() === '')) {
      setNotice('Enter a low-stock alert quantity or cancel.');
      return;
    }
    setThresholdBusy(row.productId);
    try {
      assertOnline();
      const outcome = await setLowStockThreshold(state.client, account.shopId, row.productId, text);
      if (outcome.code === 'unchanged') {
        setNotice('No change was needed.');
        return;
      }
      setNotice(`${row.name}: threshold saved.`);
      setEditingThreshold(null);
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
    } finally {
      setThresholdBusy(null);
    }
  }

  async function saveOpeningStock() {
    if (openingSubmitLock.current || openingOutcomeUnknown) return;
    const state = getSupabaseClient();
    // A typed quantity is what includes a product. Blank stays out (it is never zero), and only
    // active products still without an opening record are eligible, re-read from the latest rows.
    const selected = (rows ?? []).filter(
      (row) =>
        !row.isInitialized &&
        row.isActive &&
        (openingQuantities[row.productId] ?? '').trim() !== '',
    );
    setOpeningFormMessage(null);
    if (!account || account.role !== 'owner') {
      setNotice('Opening stock is set from the Owner account.');
      return;
    }
    if (!selected.length) {
      setOpeningErrors({});
      setOpeningFormMessage(
        'Enter a quantity for at least one product. Enter 0 for a product you have none of.',
      );
      return;
    }
    const problems: Record<string, string> = {};
    for (const row of selected) {
      const problem = openingQuantityProblem(
        openingQuantities[row.productId] ?? '',
        row.unitMaxDecimals,
      );
      if (problem) problems[row.productId] = problem;
    }
    setOpeningErrors(problems);
    const firstProblem = selected.find((row) => problems[row.productId]);
    if (firstProblem) {
      setOpeningFormMessage('Check the highlighted quantities. Nothing was recorded.');
      document.getElementById(`opening-qty-${firstProblem.productId}`)?.focus();
      return;
    }
    if (state.kind !== 'ready' || !capabilities.canSync) {
      setNotice('Connect to set opening stock. Nothing was recorded.');
      return;
    }
    // Every stocked product states its cost, in both costing regimes: the server records it as the
    // revisioned declaration before activation and as the cost fact after it.
    const costAware = true;
    const lineCosts = new Map<string, ReturnType<typeof resolveOpeningCost>>();
    if (costAware) {
      const costProblems: Record<string, string> = {};
      for (const row of selected) {
        if (isZeroQuantity(openingQuantities[row.productId] ?? '', row.unitMaxDecimals)) continue;
        const resolved = resolveOpeningCost(openingCosts[row.productId], row.name);
        lineCosts.set(row.productId, resolved);
        if (!resolved.ok) costProblems[row.productId] = resolved.message;
      }
      setOpeningCostErrors(costProblems);
      const firstCostProblem = selected.find((row) => costProblems[row.productId]);
      if (firstCostProblem) {
        setOpeningFormMessage('Say what each product cost. Nothing was recorded.');
        document.getElementById(`opening-cost-choice-${firstCostProblem.productId}`)?.focus();
        return;
      }
    }
    const startedForShop = account.shopId;
    const stillCurrent = () =>
      openingMountedRef.current && openingShopRef.current === startedForShop;
    const attemptId = crypto.randomUUID();
    openingSubmitLock.current = true;
    setOpeningBusy(true);
    setNotice(null);
    try {
      // Re-read eligibility from the server right before sending: a product initialized or
      // deactivated since this list loaded must never be sent. Leave it out and let the Owner check.
      let fresh: StockProductRow[];
      try {
        fresh = await loadStockProducts(state.client, account.shopId);
        if (!stillCurrent()) return;
      } catch {
        if (!stillCurrent()) return;
        setOpeningFormMessage(
          'Stock could not be checked just now. Nothing was recorded. Try again.',
        );
        return;
      }
      setStockRows(fresh);
      const freshById = new Map(fresh.map((row) => [row.productId, row]));
      const stillEligible = selected
        .map((row) => freshById.get(row.productId))
        .filter(
          (row): row is StockProductRow => row !== undefined && row.isActive && !row.isInitialized,
        );
      if (stillEligible.length !== selected.length) {
        const kept = new Set(stillEligible.map((row) => row.productId));
        const dropped = selected.filter((row) => !kept.has(row.productId));
        const next = { ...openingQuantities };
        for (const row of dropped) delete next[row.productId];
        setOpeningQuantities(next);
        setOpeningFormMessage(
          `${dropped.map((row) => row.name).join(', ')} ${dropped.length === 1 ? 'already has' : 'already have'} opening stock or ${dropped.length === 1 ? 'is' : 'are'} no longer active, so ${dropped.length === 1 ? 'it was' : 'they were'} left out. Nothing was recorded. Check the list, then record again.`,
        );
        return;
      }
      // Opening stock needs a session record but not trading: open one quietly if there is none.
      const setupSession = await ensureSetupSession(shopSession);
      if (!stillCurrent()) return;
      if (!setupSession.ok) {
        setNotice(setupSession.message);
        return;
      }
      const unresolvedOpening = (
        await listOpenInventoryAttemptRecovery(localDatabase, account.shopId)
      ).some((entry) => entry.operationType === 'inventory.opening_balance');
      if (!stillCurrent()) return;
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
            shopSessionId: setupSession.sessionId,
          }),
          sessionAvailable: async () => {
            const { data } = await state.client.auth.getSession();
            return data.session !== null;
          },
        },
        {
          attemptId,
          openingId: crypto.randomUUID(),
          costAware,
          lines: stillEligible.map((row) => {
            const resolved = lineCosts.get(row.productId);
            return {
              productId: row.productId,
              productName: row.name,
              unitCode: row.unitCode,
              unitMaxDecimals: row.unitMaxDecimals,
              quantityText: openingQuantities[row.productId] ?? '',
              ...(resolved?.ok ? { cost: resolved.cost } : {}),
            };
          }),
        },
      );
      // The operation may already have reached the server; its attempt stays in this device's
      // recovery list either way. Only the page and shop that sent it show the outcome.
      if (!stillCurrent()) return;
      if (outcome.kind === 'recorded') {
        setNotice('Opening stock recorded. Stock values are refreshing.');
        void invalidateStockReads().catch(() => undefined);
        setOpeningQuantities({});
        setOpeningErrors({});
        setOpeningCosts({});
        setOpeningCostErrors({});
        // Quiet refresh: keep the page in place and apply the result only to the page that sent it.
        try {
          const latest = await loadStockProducts(state.client, account.shopId);
          if (stillCurrent()) setStockRows(latest);
        } catch {
          if (stillCurrent())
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
        // Refresh quietly so a product that already has opening stock drops off the list and cannot be
        // sent again; quantities typed for products that are still eligible are kept.
        void loadStockProducts(state.client, account.shopId)
          .then((latest) => {
            if (!stillCurrent()) return;
            setStockRows(latest);
            const eligible = new Set(
              latest
                .filter((row) => row.isActive && !row.isInitialized)
                .map((row) => row.productId),
            );
            setOpeningQuantities((current) =>
              Object.fromEntries(Object.entries(current).filter(([id]) => eligible.has(id))),
            );
          })
          .catch(() => undefined);
      } else if (outcome.kind === 'not_sent') {
        setNotice(outcome.message);
      } else {
        setNotice(`Opening stock was not recorded (${outcome.code}).`);
      }
    } catch (error) {
      if (stillCurrent())
        setNotice(error instanceof Error ? error.message : 'Opening stock was not recorded.');
    } finally {
      openingSubmitLock.current = false;
      setOpeningBusy(false);
    }
  }

  const ownerCostClient = getSupabaseClient();
  async function createProductForAdd(input: {
    readonly productId: string;
    readonly priceId: string;
    readonly name: string;
    readonly unitCode: string;
    readonly priceCents: string;
  }) {
    const state = getSupabaseClient();
    if (!account || account.role !== 'owner')
      return { ok: false as const, message: 'Products are added from the Owner account.' };
    if (state.kind !== 'ready' || !capabilities.canSync)
      return { ok: false as const, message: 'LUNA could not reach the server.' };
    return createPhysicalProduct(state.client, account.shopId, input);
  }

  /** Records a new product's starting stock and cost as one operation, in whichever costing regime applies. */
  async function recordStartingStockForAdd(
    input: StartingStockInput,
  ): Promise<StartingStockOutcome> {
    const state = getSupabaseClient();
    if (!account || account.role !== 'owner')
      return { kind: 'refused', message: 'Starting stock is set from the Owner account.' };
    if (state.kind !== 'ready' || !capabilities.canSync)
      return { kind: 'not_sent', message: 'Connect to the internet, then try again.' };
    const setupSession = await ensureSetupSession(shopSession);
    if (!setupSession.ok) return { kind: 'not_sent', message: setupSession.message };
    const unresolved = (await listOpenInventoryAttemptRecovery(localDatabase, account.shopId)).some(
      (entry) => entry.operationType === 'inventory.opening_balance',
    );
    if (unresolved) return { kind: 'unresolved' };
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
          shopSessionId: setupSession.sessionId,
        }),
        sessionAvailable: async () => {
          const { data } = await state.client.auth.getSession();
          return data.session !== null;
        },
      },
      {
        attemptId: input.attemptId,
        openingId: input.openingId,
        costAware: true,
        lines: [
          {
            productId: input.productId,
            productName: input.productName,
            unitCode: input.unitCode,
            unitMaxDecimals: input.unitMaxDecimals,
            quantityText: input.quantityText,
            lineId: input.lineId,
            ...(input.cost ? { cost: input.cost } : {}),
          },
        ],
      },
    );
    if (outcome.kind === 'recorded') {
      void invalidateStockReads().catch(() => undefined);
      return { kind: 'recorded' };
    }
    if (outcome.kind === 'unresolved') return { kind: 'unresolved' };
    if (outcome.kind === 'not_sent') return { kind: 'not_sent', message: outcome.message };
    return {
      kind: 'refused',
      message: `LUNA did not accept it (${outcome.code}). Check the Stock list, then try again.`,
    };
  }

  /** Receives stock for the Owner: same session handling as opening stock, no trading required. */
  async function receiveStockForOwner(input: StockReceiveSubmission): Promise<StockReceiveOutcome> {
    const state = getSupabaseClient();
    if (!account || account.role !== 'owner') return { kind: 'refused', code: 'not_authorized' };
    if (state.kind !== 'ready' || !capabilities.canSync)
      return { kind: 'not_sent', message: 'Connect to the internet, then try again.' };
    const setupSession = await ensureSetupSession(shopSession);
    if (!setupSession.ok) return { kind: 'not_sent', message: setupSession.message };
    assertOnline();
    const outcome = await submitStockReceive(
      {
        ...createRecordContext({
          db: localDatabase,
          client: state.client,
          shopId: account.shopId,
          actorId: account.userId,
          deviceId: account.deviceId,
          membershipId: account.membershipId,
          shopSessionId: setupSession.sessionId,
        }),
        sessionAvailable: async () => {
          const { data } = await state.client.auth.getSession();
          return data.session !== null;
        },
      },
      {
        attemptId: input.attemptId,
        receiptId: input.receiptId,
        role: 'owner',
        lines: input.lines,
      },
    );
    if (outcome.kind === 'recorded') {
      void invalidateStockReads().catch(() => undefined);
      return { kind: 'recorded' };
    }
    if (outcome.kind === 'unresolved') return { kind: 'unresolved' };
    if (outcome.kind === 'not_sent') return { kind: 'not_sent', message: outcome.message };
    return { kind: 'refused', code: outcome.code };
  }

  const restorePendingStockReceipts = useCallback(() => {
    if (!account || account.role !== 'owner') return Promise.resolve([] as string[]);
    return listPendingStockReceiveAttempts({
      db: localDatabase,
      shopId: account.shopId,
      actorId: account.userId,
    });
  }, [account]);

  const recoverStockReceipt = useCallback(
    async (attemptId: string): Promise<StockReceiveOutcome> => {
      const state = getSupabaseClient();
      if (!account || account.role !== 'owner' || state.kind !== 'ready')
        return { kind: 'not_sent', message: 'Connect to the internet and sign in again.' };
      const result = await replayPendingStockReceive(
        {
          db: localDatabase,
          shopId: account.shopId,
          actorId: account.userId,
          port: createSupabaseInventoryRpcPort(state.client),
        },
        attemptId,
      );
      if (result.kind === 'recorded') return { kind: 'recorded' };
      if (result.kind === 'unresolved') return { kind: 'unresolved' };
      if (result.kind === 'not_sent') return { kind: 'not_sent', message: result.message };
      return { kind: 'refused', code: result.code };
    },
    [account],
  );

  const recoverCostResolution = useCallback(
    async (attemptId: string): Promise<InventorySubmitResult> => {
      const state = getSupabaseClient();
      if (!account || account.role !== 'owner' || state.kind !== 'ready')
        return { kind: 'not_sent', message: 'Connect to the internet and sign in again.' };
      return replayPendingUnknownCostResolution(
        {
          db: localDatabase,
          shopId: account.shopId,
          actorId: account.userId,
          port: createSupabaseInventoryRpcPort(state.client),
        },
        attemptId,
      );
    },
    [account],
  );

  const costingSetup = useCostingSetupState(
    section === 'costing' && account?.role === 'owner' && ownerCostClient.kind === 'ready'
      ? ownerCostClient.client
      : null,
    account?.shopId ?? null,
  );
  const latestReceiptAt =
    rows
      ?.map((row) => row.lastReceiptAt)
      .filter((value): value is string => value !== null)
      .sort((a, b) => b.localeCompare(a))[0] ?? null;
  return (
    <main className="inventory-page" aria-labelledby="owner-stock-title">
      {showTitle && <h1 id="owner-stock-title">Stock</h1>}
      {section === 'overview' || section === 'products' ? (
        <p className="inventory-caption">{EXPECTED_STOCK_CAPTION}</p>
      ) : null}
      {section !== 'reconciliation' && stockLoadState === 'loading' && rows === null ? (
        <p role="status">Loading stock products…</p>
      ) : null}
      {section !== 'reconciliation' && stockLoadState === 'failed' ? (
        <p role="alert" className="inventory-alert">
          Stock could not be loaded. We can’t confirm opening stock status.{' '}
          <button type="button" onClick={() => void reloadProducts().catch(() => undefined)}>
            Retry stock loading
          </button>
        </p>
      ) : null}
      {section === 'products' && notice ? (
        <p role={openingNoticeRole(notice)}>
          {notice}
          {openingOutcomeUnknown && (
            <>
              {' '}
              Do not submit it again.{' '}
              <Link to="/owner/stock?view=reconciliation">Check saved operation status</Link>.
            </>
          )}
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
        <section
          className="owner-card luna-panel luna-fp-panel luna-stock-attention"
          aria-labelledby="owner-stock-attention"
        >
          <h2 id="owner-stock-attention">Products needing attention</h2>
          <p className="luna-fp-panel-description">
            Up to six active products that are out of stock, low, below zero or waiting for opening
            stock. Quantities are expected stock, not a count.
          </p>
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
                  <li className="inventory-item luna-stock-attention-row" key={row.productId}>
                    <strong>{row.name}</strong>
                    <span
                      className="luna-ws-status"
                      data-tone={
                        state === 'low_stock' || state === 'not_initialized' ? 'warn' : 'bad'
                      }
                    >
                      {label}
                    </span>
                    <span className="luna-fp-value">
                      {row.isInitialized
                        ? `${formatThousandths(row.expectedQuantityThousandths, row.unitMaxDecimals)} ${row.unitCode}`
                        : 'Opening quantity needed'}
                    </span>
                  </li>
                );
              })}
          </ul>
          <div className="luna-fp-actions">
            <Link className="luna-ws-button" to="/owner/stock?view=products">
              View all products and thresholds
            </Link>
          </div>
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

      {section === 'receive' && account?.role === 'owner' ? (
        <ReceiveStockPanel
          onReceived={() => void reloadProducts()}
          onRetryProducts={() => void reloadProducts()}
          online={capabilities.canSync}
          products={rows ?? null}
          productsState={
            stockLoadState === 'loaded'
              ? 'loaded'
              : stockLoadState === 'failed'
                ? 'failed'
                : 'loading'
          }
          role="owner"
          restorePending={restorePendingStockReceipts}
          recover={recoverStockReceipt}
          submit={receiveStockForOwner}
        />
      ) : null}
      {section === 'receive' && account?.role === 'owner' ? (
        <p className="luna-fp-muted luna-receive-legacy" role="status">
          {legacyOrders.state === 'loaded' && legacyOrders.count > 0
            ? `${legacyOrders.count} earlier purchase ${legacyOrders.count === 1 ? 'order still expects' : 'orders still expect'} stock. `
            : ''}
          <Link to="/owner/stock?view=procurement">Earlier purchase orders and history</Link>
        </p>
      ) : null}

      {section === 'procurement' &&
      account?.role === 'owner' &&
      rows !== null &&
      rows !== undefined &&
      ownerCostClient.kind === 'ready' ? (
        <OwnerProcurementPanel
          legacyOnly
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

      {section === 'products' && stockLoadState === 'loaded' && rows !== null ? (
        <>
          <header className="inventory-products-header">
            <div>
              <h2>Products &amp; Inventory</h2>
              <p>Manage stock levels, opening quantities and low-stock alerts.</p>
            </div>
            {account?.role === 'owner' && (
              <Link
                className="inventory-action-link inventory-action-primary"
                to="/owner/catalogue"
              >
                Manage Product Catalogue
              </Link>
            )}
          </header>
          <div className="owner-stock-summary-grid" aria-label="Inventory summary">
            <p>
              <strong>{rows.length}</strong>
              <span>Tracked physical products</span>
            </p>
            <p>
              <strong>{rows.filter((row) => row.isActive && !row.isInitialized).length}</strong>
              <span>Opening stock needed</span>
            </p>
            <p>
              <strong>
                {rows.filter((row) => row.isActive && stockStateFor(row) === 'low_stock').length}
              </strong>
              <span>Low stock</span>
            </p>
            <p>
              <strong>
                {rows.filter((row) => row.isActive && stockStateFor(row) === 'out_of_stock').length}
              </strong>
              <span>Out of stock</span>
            </p>
          </div>

          {account?.role === 'owner' ? (
            <AddProductPanel
              createProduct={createProductForAdd}
              onChanged={async () => {
                const state = getSupabaseClient();
                if (state.kind !== 'ready' || !account) return;
                setStockRows(await loadStockProducts(state.client, account.shopId));
              }}
              online={capabilities.canSync}
              recordStock={recordStartingStockForAdd}
            />
          ) : null}

          <section aria-labelledby="owner-opening-stock" className="inventory-opening-panel">
            {rows.length === 0 ? (
              <>
                <h2 id="owner-opening-stock">No physical products yet.</h2>
                <p>Add a physical product in the catalogue to begin tracking expected stock.</p>
                {account?.role === 'owner' && (
                  <Link className="inventory-action-link" to="/owner/catalogue">
                    Open Product Catalogue
                  </Link>
                )}
              </>
            ) : rows.filter((row) => row.isActive && !row.isInitialized).length === 0 ? (
              <div className="inventory-opening-complete">
                <span aria-hidden="true">✓</span>
                <div>
                  <h2 id="owner-opening-stock">Opening stock complete</h2>
                  <p>
                    All active physical products have an opening stock record. Future quantity
                    changes use normal stock movements.
                  </p>
                </div>
              </div>
            ) : (
              <>
                <div className="inventory-opening-heading">
                  <div>
                    <h2 id="owner-opening-stock">Set opening stock</h2>
                    <p>
                      {rows.filter((row) => row.isActive && row.isInitialized).length} of{' '}
                      {rows.filter((row) => row.isActive).length} products initialized. This is a
                      one-time starting record; zero is valid.
                    </p>
                  </div>
                  <span className="inventory-status-badge">
                    {rows.filter((row) => row.isActive && !row.isInitialized).length} remaining
                  </span>
                </div>
                <form
                  aria-describedby="opening-stock-help"
                  className="luna-opening-form"
                  noValidate
                  onSubmit={(event) => {
                    event.preventDefault();
                    void saveOpeningStock();
                  }}
                >
                  <p className="luna-opening-help" id="opening-stock-help">
                    Type what you have on hand now. Enter 0 if you have none. Products left blank
                    are not recorded and stay here for later. For each product you stock, say what
                    it cost: this is how LUNA works out your profit.
                  </p>
                  <table className="luna-opening-table">
                    <caption className="sr-only">Opening quantities</caption>
                    <thead>
                      <tr>
                        <th scope="col">Product</th>
                        <th scope="col">Unit</th>
                        <th scope="col">Opening quantity</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows
                        .filter((row) => !row.isInitialized && row.isActive)
                        .map((row) => {
                          const error = openingErrors[row.productId];
                          const inputId = `opening-qty-${row.productId}`;
                          const needsCost =
                            (openingQuantities[row.productId] ?? '').trim() !== '' &&
                            parseQuantityThousandths(
                              openingQuantities[row.productId] ?? '',
                              row.unitMaxDecimals,
                            ) !== null &&
                            !isZeroQuantity(
                              openingQuantities[row.productId] ?? '',
                              row.unitMaxDecimals,
                            );
                          const draft = openingCosts[row.productId] ?? EMPTY_OPENING_COST_DRAFT;
                          const costError = openingCostErrors[row.productId];
                          const costId = `opening-cost-${row.productId}`;
                          const setDraft = (patch: Partial<OpeningCostDraft>) => {
                            setOpeningCosts({
                              ...openingCosts,
                              [row.productId]: { ...draft, ...patch },
                            });
                            if (costError) {
                              const next = { ...openingCostErrors };
                              delete next[row.productId];
                              setOpeningCostErrors(next);
                            }
                          };
                          return (
                            <Fragment key={row.productId}>
                              <tr data-invalid={error ? 'true' : undefined}>
                                <th scope="row">
                                  <label htmlFor={inputId}>{row.name}</label>
                                </th>
                                <td className="luna-opening-unit">
                                  <span>{row.unitCode}</span>
                                  <small id={`${inputId}-rule`}>
                                    {row.unitMaxDecimals === 0
                                      ? 'Whole numbers'
                                      : `Up to ${row.unitMaxDecimals} decimal${row.unitMaxDecimals === 1 ? '' : 's'}`}
                                  </small>
                                </td>
                                <td className="luna-opening-entry">
                                  <input
                                    aria-describedby={[
                                      'opening-stock-help',
                                      `${inputId}-rule`,
                                      ...(error ? [`${inputId}-error`] : []),
                                    ].join(' ')}
                                    aria-invalid={error ? true : undefined}
                                    aria-label={`Opening quantity for ${row.name}`}
                                    autoComplete="off"
                                    disabled={openingBusy || openingOutcomeUnknown}
                                    id={inputId}
                                    inputMode={row.unitMaxDecimals === 0 ? 'numeric' : 'decimal'}
                                    onChange={(event) => {
                                      setOpeningQuantities({
                                        ...openingQuantities,
                                        [row.productId]: event.target.value,
                                      });
                                      if (error) {
                                        const next = { ...openingErrors };
                                        delete next[row.productId];
                                        setOpeningErrors(next);
                                      }
                                    }}
                                    placeholder="Leave blank to skip"
                                    value={openingQuantities[row.productId] ?? ''}
                                  />
                                  {error ? (
                                    <span className="luna-opening-error" id={`${inputId}-error`}>
                                      {error}
                                    </span>
                                  ) : null}
                                </td>
                              </tr>
                              {needsCost ? (
                                <tr
                                  className="luna-opening-cost-row"
                                  data-invalid={costError ? 'true' : undefined}
                                >
                                  <td colSpan={3}>
                                    <fieldset
                                      className="luna-opening-cost"
                                      disabled={openingBusy || openingOutcomeUnknown}
                                    >
                                      <legend>What did {row.name} cost?</legend>
                                      <label htmlFor={`opening-cost-choice-${row.productId}`}>
                                        Cost of these units
                                      </label>
                                      <select
                                        aria-describedby={costError ? `${costId}-error` : undefined}
                                        aria-invalid={costError ? true : undefined}
                                        id={`opening-cost-choice-${row.productId}`}
                                        onChange={(event) =>
                                          setDraft({
                                            choice: event.target.value as OpeningCostChoice,
                                          })
                                        }
                                        value={draft.choice}
                                      >
                                        <option value="">Choose…</option>
                                        <option value="known">I know the total I paid</option>
                                        <option value="free">It was free (R0.00)</option>
                                        <option value="unknown">Cost unknown</option>
                                      </select>
                                      {draft.choice === 'known' ? (
                                        <>
                                          <label htmlFor={`${costId}-amount`}>
                                            Total paid for all{' '}
                                            {openingQuantities[row.productId]?.trim()}{' '}
                                            {row.unitCode} (R)
                                          </label>
                                          <input
                                            autoComplete="off"
                                            id={`${costId}-amount`}
                                            inputMode="decimal"
                                            onChange={(event) =>
                                              setDraft({ amount: event.target.value })
                                            }
                                            placeholder="e.g. 250.00"
                                            value={draft.amount}
                                          />
                                        </>
                                      ) : null}
                                      {draft.choice === 'known' || draft.choice === 'free' ? (
                                        <>
                                          <label htmlFor={`${costId}-evidence`}>
                                            {draft.choice === 'free'
                                              ? 'Why was it free?'
                                              : 'Where does this cost come from?'}
                                          </label>
                                          <input
                                            autoComplete="off"
                                            id={`${costId}-evidence`}
                                            maxLength={OPENING_EVIDENCE_MAX_LENGTH}
                                            onChange={(event) =>
                                              setDraft({ evidence: event.target.value })
                                            }
                                            placeholder={
                                              draft.choice === 'free'
                                                ? 'e.g. free sample from the supplier'
                                                : 'e.g. supplier invoice 1042'
                                            }
                                            value={draft.evidence}
                                          />
                                        </>
                                      ) : null}
                                      {draft.choice === 'unknown' ? (
                                        <small>
                                          Profit for these units stays unavailable until their cost
                                          is known.
                                        </small>
                                      ) : null}
                                      {costError ? (
                                        <span
                                          className="luna-opening-error"
                                          id={`${costId}-error`}
                                          role="alert"
                                        >
                                          {costError}
                                        </span>
                                      ) : null}
                                    </fieldset>
                                  </td>
                                </tr>
                              ) : null}
                            </Fragment>
                          );
                        })}
                    </tbody>
                  </table>
                  <div className="luna-opening-footer">
                    <p aria-live="polite" className="luna-opening-count">
                      {(() => {
                        const entered = rows
                          .filter((row) => !row.isInitialized && row.isActive)
                          .filter(
                            (row) => (openingQuantities[row.productId] ?? '').trim() !== '',
                          ).length;
                        const total = rows.filter(
                          (row) => !row.isInitialized && row.isActive,
                        ).length;
                        return entered === 0
                          ? `${total} product${total === 1 ? '' : 's'} to set`
                          : `${entered} of ${total} entered`;
                      })()}
                    </p>
                    <button
                      className="inventory-touch inventory-primary luna-opening-submit"
                      disabled={
                        openingBusy ||
                        openingOutcomeUnknown ||
                        !capabilities.canSync ||
                        account?.role !== 'owner'
                      }
                      type="submit"
                    >
                      {openingBusy ? 'Recording opening stock…' : 'Record opening stock'}
                    </button>
                  </div>
                  {openingFormMessage ? (
                    <p className="luna-opening-message" role="alert">
                      {openingFormMessage}
                    </p>
                  ) : null}
                  {openingOutcomeUnknown && (
                    <p role="alert">
                      This opening request is still being checked. Do not make another opening entry
                      until its status is confirmed below.
                    </p>
                  )}
                </form>
              </>
            )}
          </section>

          <section aria-labelledby="owner-products">
            <div className="inventory-section-heading">
              <div>
                <h2 id="owner-products">Product inventory</h2>
                <p className="inventory-caption">
                  Expected stock is calculated from recorded movements; it is not a physical count.
                </p>
              </div>
              {latestReceiptAt && (
                <p className="inventory-caption">
                  Latest receipt{' '}
                  {new Intl.DateTimeFormat('en-ZA', {
                    dateStyle: 'medium',
                    timeZone: 'Africa/Johannesburg',
                  }).format(new Date(latestReceiptAt))}
                </p>
              )}
            </div>
            <div className="stock-product-controls">
              <label>
                Search products
                <input
                  type="search"
                  value={productSearch}
                  onChange={(event) => setProductSearch(event.target.value)}
                />
              </label>
              <label>
                Filter products
                <select
                  value={productFilter}
                  onChange={(event) => setProductFilter(event.target.value as typeof productFilter)}
                >
                  <option value="all">All stock</option>
                  <option value="attention">Stock needs attention</option>
                  <option value="active">Active products</option>
                  <option value="inactive">Inactive products</option>
                  <option value="low">Low stock</option>
                  <option value="out">Out of stock</option>
                  <option value="uninitialized">Opening stock needed</option>
                </select>
              </label>
            </div>
            {rows.length === 0 && <p>No physical products are available in the catalogue.</p>}
            {rows.length > 0 &&
              rows
                .filter((row) =>
                  row.name.toLocaleLowerCase().includes(productSearch.trim().toLocaleLowerCase()),
                )
                .filter((row) => {
                  const state = stockStateFor(row);
                  return (
                    productFilter === 'all' ||
                    (productFilter === 'attention' && row.isActive && state !== 'in_stock') ||
                    (productFilter === 'active' && row.isActive) ||
                    (productFilter === 'inactive' && !row.isActive) ||
                    (productFilter === 'low' && row.isActive && state === 'low_stock') ||
                    (productFilter === 'out' && row.isActive && state === 'out_of_stock') ||
                    (productFilter === 'uninitialized' && row.isActive && !row.isInitialized)
                  );
                }).length === 0 && (
                <p>No products match these filters. Change the search or filter.</p>
              )}
            <ul className="inventory-list inventory-product-list">
              {rows
                .filter((row) =>
                  row.name.toLocaleLowerCase().includes(productSearch.trim().toLocaleLowerCase()),
                )
                .filter((row) => {
                  const state = stockStateFor(row);
                  return (
                    productFilter === 'all' ||
                    (productFilter === 'attention' && row.isActive && state !== 'in_stock') ||
                    (productFilter === 'active' && row.isActive) ||
                    (productFilter === 'inactive' && !row.isActive) ||
                    (productFilter === 'low' && row.isActive && state === 'low_stock') ||
                    (productFilter === 'out' && row.isActive && state === 'out_of_stock') ||
                    (productFilter === 'uninitialized' && row.isActive && !row.isInitialized)
                  );
                })
                .map((row) => {
                  const state = stockStateFor(row);
                  return (
                    <li
                      key={row.productId}
                      className={`inventory-product-card inventory-item-${state}`}
                    >
                      <div className="inventory-product-main">
                        <div className="inventory-product-title">
                          <h3>{row.name}</h3>
                          <span
                            className={`inventory-status-badge ${row.isActive ? 'inventory-status-ok' : 'inventory-status-muted'}`}
                          >
                            {row.isActive ? 'Active' : 'Inactive'}
                          </span>
                        </div>
                        <div className="inventory-expected-quantity">
                          <span>Expected stock</span>
                          <strong>
                            {row.isInitialized
                              ? `${formatThousandths(row.expectedQuantityThousandths, row.unitMaxDecimals)} ${row.unitCode}`
                              : 'Opening stock needed'}
                          </strong>
                          <span className="inventory-stock-state">{STOCK_STATE_LABEL[state]}</span>
                        </div>
                        <div className="inventory-threshold-summary">
                          <span>Low-stock alert</span>
                          <strong>
                            {row.lowStockThresholdThousandths !== null
                              ? `${formatThousandths(row.lowStockThresholdThousandths, row.unitMaxDecimals)} ${row.unitCode}`
                              : 'No threshold configured'}
                          </strong>
                        </div>
                        {row.lastReceiptAt && (
                          <p className="inventory-caption">
                            Last recorded receipt{' '}
                            {new Intl.DateTimeFormat('en-ZA', {
                              dateStyle: 'medium',
                              timeZone: 'Africa/Johannesburg',
                            }).format(new Date(row.lastReceiptAt))}
                          </p>
                        )}
                      </div>
                      {account?.role === 'owner' && (
                        <div className="inventory-threshold-actions">
                          {editingThreshold === row.productId ? (
                            <div className="inventory-threshold-editor">
                              <label className="inventory-field">
                                Low-stock alert quantity ({row.unitCode})
                                <input
                                  inputMode="decimal"
                                  value={
                                    thresholds[row.productId] ??
                                    (row.lowStockThresholdThousandths === null
                                      ? ''
                                      : formatThousandths(
                                          row.lowStockThresholdThousandths,
                                          row.unitMaxDecimals,
                                        ))
                                  }
                                  onChange={(event) =>
                                    setThresholds({
                                      ...thresholds,
                                      [row.productId]: event.target.value,
                                    })
                                  }
                                />
                              </label>
                              <div className="inventory-button-row">
                                <button
                                  type="button"
                                  className="inventory-touch inventory-button-primary"
                                  disabled={
                                    !capabilities.canSync || thresholdBusy === row.productId
                                  }
                                  onClick={() => void saveThreshold(row, false)}
                                >
                                  {thresholdBusy === row.productId ? 'Saving…' : 'Save alert'}
                                </button>
                                {row.lowStockThresholdThousandths !== null && (
                                  <button
                                    type="button"
                                    className="inventory-touch"
                                    disabled={
                                      !capabilities.canSync || thresholdBusy === row.productId
                                    }
                                    onClick={() => void saveThreshold(row, true)}
                                  >
                                    Clear alert
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="inventory-touch"
                                  onClick={() => {
                                    setEditingThreshold(null);
                                    setNotice(null);
                                  }}
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="inventory-touch"
                              disabled={!capabilities.canSync}
                              onClick={() => {
                                setThresholds({
                                  ...thresholds,
                                  [row.productId]:
                                    row.lowStockThresholdThousandths === null
                                      ? ''
                                      : formatThousandths(
                                          row.lowStockThresholdThousandths,
                                          row.unitMaxDecimals,
                                        ),
                                });
                                setEditingThreshold(row.productId);
                              }}
                            >
                              Edit low-stock alert
                            </button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
            </ul>
          </section>
        </>
      ) : null}

      {section === 'reconciliation' && (
        <>
          <InventoryRecoveryPanel replayCostResolution={recoverCostResolution} />
          {account?.role === 'owner' ? <OwnerStockReconciliation /> : null}
        </>
      )}

      {section === 'costing' && account?.role === 'owner' && (
        <>
          <OwnerCostingWorkspace
            valuation={costingValuation}
            setup={costingSetup}
            retrySetup={() =>
              costingSetup
                .reload()
                .then(() => setCostUnresolved(false))
                .catch(() => undefined)
            }
            rows={rows}
            costWriter={
              rows !== null && rows !== undefined && ownerCostClient.kind === 'ready'
                ? {
                    shopId: account.shopId,
                    actorId: account.userId,
                    deviceId: account.deviceId,
                    membershipId: account.membershipId,
                    shopSessionId: shopSession.session?.id ?? null,
                    ensureSession: () => ensureSetupSession(shopSession),
                    canSync: capabilities.canSync,
                    client: ownerCostClient.client,
                    db: localDatabase,
                    rows,
                    setup: costingSetup,
                    onValuationChange: invalidateStockReads,
                    unresolved: costUnresolved,
                    onUnresolvedChange: setCostUnresolved,
                  }
                : null
            }
            emergency={{
              state: costsLoadState,
              items: currentCosts,
              diagnostic: costsLoadState === 'failed' ? costsDiagnostic : null,
              retry: reloadEmergencyCostAttention,
            }}
          >
            {rows !== null && rows !== undefined && ownerCostClient.kind === 'ready' ? (
              <ActivateCostingCard
                shopId={account.shopId}
                actorId={account.userId}
                deviceId={account.deviceId}
                membershipId={account.membershipId}
                shopSessionId={shopSession.session?.id ?? null}
                session={setupSessionAvailability(shopSession)}
                ensureSession={() => ensureSetupSession(shopSession)}
                canSync={capabilities.canSync}
                client={ownerCostClient.client}
                db={localDatabase}
                rows={rows}
                setup={costingSetup}
                onValuationChange={invalidateStockReads}
                onRefreshStock={refreshStockQuietly}
                unresolved={costUnresolved}
                onUnresolvedChange={setCostUnresolved}
              />
            ) : null}
          </OwnerCostingWorkspace>
          <ResolveUnknownCostPanel
            data={unknownCostQuery.data ?? null}
            state={
              unknownCostQuery.isPending
                ? 'loading'
                : unknownCostQuery.isError
                  ? 'failed'
                  : 'loaded'
            }
            online={capabilities.canSync}
            db={localDatabase}
            shopId={account.shopId}
            actorId={account.userId}
            onRetry={() => void unknownCostQuery.refetch()}
            onResolved={() => {
              void queryClient.invalidateQueries({
                queryKey: ['owner-unknown-cost-stock', account.shopId],
              });
              void invalidateStockReads();
              void refreshStockQuietly();
            }}
            submit={async (input) => {
              if (!account || ownerCostClient.kind !== 'ready' || !shopSession.session?.id) {
                return {
                  kind: 'not_sent',
                  message: 'Open the shop before resolving a stock cost.',
                };
              }
              try {
                await assertOnline();
              } catch {
                return {
                  kind: 'not_sent',
                  message: 'Connect before resolving a stock cost. Nothing was sent.',
                };
              }
              return submitUnknownCostResolution(
                createRecordContext({
                  client: ownerCostClient.client,
                  db: localDatabase,
                  shopId: account.shopId,
                  actorId: account.userId,
                  deviceId: account.deviceId,
                  membershipId: account.membershipId,
                  shopSessionId: shopSession.session.id,
                }),
                input,
              );
            }}
          />
        </>
      )}
    </main>
  );
}
