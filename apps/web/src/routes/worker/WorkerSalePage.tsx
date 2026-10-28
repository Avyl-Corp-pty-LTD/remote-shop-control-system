import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Banknote,
  CircleDollarSign,
  CheckCircle2,
  CreditCard,
  Minus,
  Package,
  Plus,
  Search,
  Trash2,
  WifiOff,
} from 'lucide-react';
import { formatCents, parseRandsToCents, SALE_MAX_LINES, UNITS } from '@avyl/domain';
import { canonicalJsonText } from '@avyl/sync-contracts';
import { Link } from 'react-router-dom';
import { WorkerDigitalSalePanel } from './WorkerDigitalSalePanel';
import { useAccess } from '../../auth/useAccess';
import { localDatabase, type CatalogueProductProjection } from '../../data/local/database';
import { getSupabaseClient } from '../../data/remote/client';
import { getActorOperation } from '../../data/local/outbox-repository';
import { createSupabaseWorkerPullSource } from '../../data/remote/sync-pull';
import { useShopSession } from '../../features/sessions/useShopSession';
import { mayRenderWorkerExpected } from '../../features/inventory/worker-stock-visibility';
import { useWorkerStockVisibility } from '../../features/inventory/useWorkerStockVisibility';
import {
  loadWorkerOperationalProjection,
  refreshAndRebase,
  type RefreshRebaseResult,
} from '../../offline/projection-coordinator';
import { workerExpenseAvailability } from '../../features/expenses/expense-availability';
import { WorkerShell, type WorkerConnectionState } from './WorkerShell';
import {
  calculateCashChange,
  changeLineByOneUnit,
  createSaleSubmission,
  hasFixedSalePrice,
  isPhysicalCatalogueProduct,
  makeSaleCartLine,
  replaceLineQuantity,
  saleLineTotalCents,
  saleQuantityLabel,
  saleTotalCents,
  type CashCardPaymentMethod,
  type SaleCartLine,
  type SalePaymentMethod,
  type SaleSubmission,
} from '../../features/sales/sale-domain';
import {
  createCreditSaleSubmission,
  type PreparedCreditSaleSubmission,
} from '../../features/sales/credit-domain';
import {
  CreditPreparationConflictError,
  CreditRecoveryClaimConflictError,
  CreditPreparationResolutionError,
  prepareWorkerCreditSale,
  readPendingCreditSale,
  processPendingCreditFences,
  readWorkerCreditPosition,
  readWorkerCreditSaleStatus,
  resolveWorkerCreditSale,
  recordWorkerCreditSale,
  searchWorkerCreditCustomers,
  type CreditRecoveryPointer,
  type WorkerCreditCustomer,
  type WorkerCreditPosition,
} from '../../features/sales/credit-client';
import {
  readWorkerSaleStatus,
  readWorkerSaleRecovery,
  recordWorkerSale,
  type SaleRecordResult,
} from '../../features/sales/sale-client';
import { createCoordinationChannel } from '../../offline/browser-coordination';
import {
  clearSaleDraft,
  readSaleDraft,
  saleDraftKey,
  writeSaleDraft,
  writePreparedSaleSubmission,
  readWorkerSaleRecovery as readPersistedWorkerSaleRecovery,
  saveWorkerSaleRecovery,
  clearWorkerSaleRecovery,
  markWorkerCardRecoveryExternallyResolved,
  type SalePageDraft,
} from '../../features/sales/sale-draft-store';

function connectionState(startupState: string): WorkerConnectionState {
  if (startupState === 'ONLINE_READY') return 'online';
  if (startupState === 'OFFLINE_READY') return 'offline';
  return 'checking';
}

function formatCartTotal(cents: bigint | null): string {
  return cents === null ? '—' : formatCents(cents);
}

function sessionLabel(state: string | undefined): string {
  switch (state) {
    case 'active':
      return 'Shop open';
    case 'closing':
      return 'Closing in progress';
    case 'open':
      return 'Shop preparing to open';
    default:
      return 'Shop closed';
  }
}

function productSupportsSale(product: CatalogueProductProjection): boolean {
  return isPhysicalCatalogueProduct(product) && hasFixedSalePrice(product);
}

function resultHeading(
  result: SaleRecordResult | null,
  paymentMethod: SalePaymentMethod | null,
): string {
  if (!result) return 'Sale status';
  if (result.kind === 'not_saved' && result.cardApproved) return 'Card approved, sale not recorded';
  switch (result.kind) {
    case 'accepted':
      return paymentMethod === 'credit' ? 'Credit sale recorded' : 'Sale recorded';
    case 'saved_locally':
      return 'Sale saved on this tablet';
    case 'needs_owner_review':
      return 'Needs Owner review';
    case 'not_saved':
      return 'Sale could not be saved';
    case 'credit_not_recorded':
      return 'Credit sale not recorded';
    case 'credit_recovery_unavailable':
      return 'Credit sale needs checking';
    case 'credit_status_unknown':
      return paymentMethod === 'card' ? 'Checking card sale status' : 'Checking credit sale status';
    case 'account_changed':
      return 'Account changed before this credit sale could be confirmed';
  }
}

function resultMessage(
  result: SaleRecordResult | null,
  paymentMethod: SalePaymentMethod | null,
): string {
  if (!result) return '';
  switch (result.kind) {
    case 'accepted':
      return paymentMethod === 'credit'
        ? 'The credit sale was recorded.'
        : 'The sale was recorded.';
    case 'saved_locally':
      return 'AVYL will sync automatically when the connection is ready.';
    case 'needs_owner_review':
      return result.message ?? 'Do not enter this sale again. Ask the Owner to review it.';
    case 'not_saved':
      return result.message;
    case 'credit_not_recorded':
    case 'credit_recovery_unavailable':
      return result.message;
    case 'credit_status_unknown':
      return paymentMethod === 'card'
        ? 'AVYL could not confirm whether the card sale was recorded. Do not process the card payment again. Check the saved sale status before continuing.'
        : result.message;
    case 'account_changed':
      return (
        result.message ?? 'Return to the original account to check this sale before continuing.'
      );
  }
}

function centsInput(cents: bigint): string {
  return `${cents / 100n}.${(cents % 100n).toString().padStart(2, '0')}`;
}

function creditReasonCopy(position: WorkerCreditPosition): string {
  switch (position.eligibilityReason) {
    case 'credit_ban_active':
      return 'Credit is temporarily unavailable for this customer.';
    case 'credit_overdue_outstanding':
      return 'Credit is unavailable while an overdue balance remains.';
    case 'credit_limit_exceeded':
      return 'There is no available credit for this customer.';
    case 'credit_policy_unconfigured':
      return 'Credit is not set up for this shop.';
    default:
      return position.eligible ? '' : 'Credit is not available for this customer right now.';
  }
}

function formatCanonicalDate(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(date);
  if (!match) return date;
  const [, year, month, day] = match;
  return new Intl.DateTimeFormat('en-ZA', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(Number(year), Number(month) - 1, Number(day))));
}

function refreshAcceptedCreditSale(account: NonNullable<ReturnType<typeof useAccess>['account']>) {
  try {
    const clientState = getSupabaseClient();
    if (clientState.kind !== 'ready') return;
    void refreshAndRebase(
      localDatabase,
      createSupabaseWorkerPullSource(clientState.client),
      account.shopId,
      new Date().toISOString(),
      { userId: account.userId, generation: account.authGeneration },
    ).catch((error: unknown) => {
      console.error('Could not refresh the saved shop projection after a credit sale.', error);
    });
  } catch (error) {
    console.error('Could not refresh the saved shop projection after a credit sale.', error);
  }
}

function productAvailabilityReason(product: CatalogueProductProjection): string {
  if (!product.isActive) return 'Unavailable';
  if (product.kind !== 'physical') return 'Digital service';
  if (product.pricingMode !== 'fixed') return 'Unavailable for sale';
  if (!hasFixedSalePrice(product)) return 'Price unavailable';
  if (!isPhysicalCatalogueProduct(product)) return 'Unit unavailable';
  return '';
}

async function hasMatchingDurableSale(
  account: NonNullable<ReturnType<typeof useAccess>['account']>,
  submission: SaleSubmission,
): Promise<boolean> {
  const operation = await getActorOperation(
    localDatabase,
    account.shopId,
    account.userId,
    submission.operationId,
  );
  return Boolean(
    operation &&
    operation.operationId === submission.operationId &&
    operation.shopId === account.shopId &&
    operation.actorId === account.userId &&
    operation.operationType === 'sale.create' &&
    operation.payloadVersion === 2 &&
    canonicalJsonText(operation.payload) === canonicalJsonText(submission.payload),
  );
}

interface WorkerCreditContextState {
  readonly scopeKey: string;
  readonly search: string;
  readonly customers: readonly WorkerCreditCustomer[];
  readonly searchLoading: boolean;
  readonly searchError: boolean;
  readonly selectedCustomer: WorkerCreditCustomer | null;
  readonly position: WorkerCreditPosition | null;
  readonly positionLoading: boolean;
  readonly positionError: boolean;
  readonly amountText: string;
  readonly cashTenderText: string;
  readonly flowMessage: string | null;
  readonly pendingOperationId: CreditRecoveryPointer | null;
  readonly recoveryLoading: boolean;
}

function emptyWorkerCreditContext(scopeKey: string): WorkerCreditContextState {
  return {
    scopeKey,
    search: '',
    customers: [],
    searchLoading: false,
    searchError: false,
    selectedCustomer: null,
    position: null,
    positionLoading: false,
    positionError: false,
    amountText: '',
    cashTenderText: '',
    flowMessage: null,
    pendingOperationId: null,
    recoveryLoading: false,
  };
}

export default function WorkerSalePage() {
  const { account, startupState, capabilities } = useAccess();
  const sessionState = useShopSession({ includeClosed: true });
  const workerShopId = account?.role === 'worker' ? account.shopId : null;
  const workerDataScope =
    account?.role === 'worker'
      ? [account.shopId, account.userId, account.membershipId, account.authGeneration].join(':')
      : null;
  const [catalogue, setCatalogue] = useState<CatalogueProductProjection[] | null>(null);
  const [projection, setProjection] = useState<RefreshRebaseResult | null>(null);
  const [catalogueLoading, setCatalogueLoading] = useState(true);
  const [catalogueError, setCatalogueError] = useState(false);
  const [projectionRefreshError, setProjectionRefreshError] = useState(false);
  const [loadedDataScope, setLoadedDataScope] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [saleMode, setSaleMode] = useState<'physical' | 'digital'>('physical');
  const [quantityDrafts, setQuantityDrafts] = useState<Record<string, string>>({});
  const [quantityErrors, setQuantityErrors] = useState<Record<string, string>>({});
  const [tenderText, setTenderText] = useState('');
  const [tenderError, setTenderError] = useState<string | null>(null);
  const [cardApprovedAcknowledged, setCardApprovedAcknowledged] = useState(false);
  const [cardCancellationConfirming, setCardCancellationConfirming] = useState(false);
  const [cardCancellationAcknowledged, setCardCancellationAcknowledged] = useState(false);
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(null);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [durableDraftVerified, setDurableDraftVerified] = useState(false);
  const [cardCancelConfirm, setCardCancelConfirm] = useState(false);
  const [cardDeclined, setCardDeclined] = useState(false);
  const [cardCancelled, setCardCancelled] = useState(false);
  const [cartFull, setCartFull] = useState(false);
  const submitLock = useRef(false);
  const cashCardRecoveryPreflightLock = useRef(false);
  const creditPositionRequest = useRef(0);
  const mounted = useRef(false);
  const loadId = useRef(0);
  const dataScope = useRef<string | null>(null);
  const catalogueCache = useRef<CatalogueProductProjection[] | null>(null);
  const projectionCache = useRef<RefreshRebaseResult | null>(null);
  const catalogueSuccessLoadId = useRef(0);
  const projectionSuccessLoadId = useRef(0);
  const pageTitle = useRef<HTMLHeadingElement | null>(null);
  const stepHeading = useRef<HTMLHeadingElement | null>(null);

  const actorId = account?.userId ?? 'unavailable';
  const shopId = account?.shopId ?? 'unavailable';
  const workerAccount = useMemo(
    () =>
      account?.role === 'worker'
        ? {
            userId: account.userId,
            shopId: account.shopId,
            membershipId: account.membershipId,
            role: 'worker' as const,
            deviceId: account.deviceId,
            shopName: account.shopName,
            verifiedAt: account.verifiedAt,
            authGeneration: account.authGeneration,
          }
        : null,
    [account],
  );
  const creditScopeKey = [
    account?.role ?? 'unknown',
    actorId,
    shopId,
    account?.membershipId ?? 'none',
    account?.deviceId ?? 'none',
    account?.authGeneration ?? 'none',
    sessionState.session?.id ?? 'no-session',
    sessionState.session?.state ?? 'no-state',
    sessionState.stale ? 'stale' : 'current',
    startupState,
  ].join(':');
  const [creditContextState, setCreditContextState] = useState(() =>
    emptyWorkerCreditContext(creditScopeKey),
  );
  const creditScopeRef = useRef(creditScopeKey);
  useLayoutEffect(() => {
    creditScopeRef.current = creditScopeKey;
  }, [creditScopeKey]);
  const creditContext =
    creditContextState.scopeKey === creditScopeKey
      ? creditContextState
      : emptyWorkerCreditContext(creditScopeKey);
  const {
    search: creditSearch,
    customers: creditCustomers,
    searchLoading: creditSearchLoading,
    searchError: creditSearchError,
    selectedCustomer: selectedCreditCustomer,
    position: creditPosition,
    positionLoading: creditPositionLoading,
    positionError: creditPositionError,
    amountText: creditAmountText,
    cashTenderText: creditCashTenderText,
    flowMessage: creditFlowMessage,
    pendingOperationId: pendingCreditOperationId,
    recoveryLoading: creditRecoveryLoading,
  } = creditContext;
  const updateCreditContext = useCallback(
    (update: (current: WorkerCreditContextState) => WorkerCreditContextState) => {
      setCreditContextState((current) => {
        const scoped =
          current.scopeKey === creditScopeKey ? current : emptyWorkerCreditContext(creditScopeKey);
        return { ...update(scoped), scopeKey: creditScopeKey };
      });
    },
    [creditScopeKey],
  );
  const setCreditSearch = useCallback(
    (value: string) =>
      updateCreditContext((current) => ({
        ...current,
        search: value,
        customers: [],
        searchLoading: false,
        searchError: false,
      })),
    [updateCreditContext],
  );
  const setCreditCustomers = useCallback(
    (value: readonly WorkerCreditCustomer[]) =>
      updateCreditContext((current) => ({ ...current, customers: value })),
    [updateCreditContext],
  );
  const setCreditSearchLoading = useCallback(
    (value: boolean) => updateCreditContext((current) => ({ ...current, searchLoading: value })),
    [updateCreditContext],
  );
  const setCreditSearchError = useCallback(
    (value: boolean) => updateCreditContext((current) => ({ ...current, searchError: value })),
    [updateCreditContext],
  );
  const setSelectedCreditCustomer = useCallback(
    (value: WorkerCreditCustomer | null) =>
      updateCreditContext((current) => ({ ...current, selectedCustomer: value })),
    [updateCreditContext],
  );
  const setCreditPosition = useCallback(
    (value: WorkerCreditPosition | null) =>
      updateCreditContext((current) => ({ ...current, position: value })),
    [updateCreditContext],
  );
  const setCreditPositionLoading = useCallback(
    (value: boolean) => updateCreditContext((current) => ({ ...current, positionLoading: value })),
    [updateCreditContext],
  );
  const setCreditPositionError = useCallback(
    (value: boolean) => updateCreditContext((current) => ({ ...current, positionError: value })),
    [updateCreditContext],
  );
  const setCreditAmountText = useCallback(
    (value: string) => updateCreditContext((current) => ({ ...current, amountText: value })),
    [updateCreditContext],
  );
  const setCreditCashTenderText = useCallback(
    (value: string) => updateCreditContext((current) => ({ ...current, cashTenderText: value })),
    [updateCreditContext],
  );
  const setCreditFlowMessage = useCallback(
    (value: string | null) =>
      updateCreditContext((current) => ({ ...current, flowMessage: value })),
    [updateCreditContext],
  );
  const setPendingCreditOperationId = useCallback(
    (value: CreditRecoveryPointer | null) =>
      updateCreditContext((current) => ({ ...current, pendingOperationId: value })),
    [updateCreditContext],
  );
  const setCreditRecoveryLoading = useCallback(
    (value: boolean) => updateCreditContext((current) => ({ ...current, recoveryLoading: value })),
    [updateCreditContext],
  );
  const draftKey = saleDraftKey(shopId, actorId);
  const [draftEntry, setDraftState] = useState(() => ({
    key: draftKey,
    value: readSaleDraft(draftKey),
  }));
  const recoveryClaimScopeKey = workerAccount
    ? `${workerAccount.shopId}:${workerAccount.userId}`
    : 'no-worker';
  const [recoveryClaimState, setRecoveryClaimState] = useState<{
    readonly scopeKey: string;
    readonly loaded: boolean;
    readonly pointer: CreditRecoveryPointer | null;
  }>({ scopeKey: '', loaded: false, pointer: null });
  const releaseCreditRecoveryClaimView = useCallback(() => {
    setRecoveryClaimState({ scopeKey: recoveryClaimScopeKey, loaded: true, pointer: null });
    updateCreditContext((current) => ({ ...current, pendingOperationId: null }));
  }, [recoveryClaimScopeKey, updateCreditContext]);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      if (!workerAccount) return;
      try {
        if (startupState === 'ONLINE_READY') {
          try {
            await processPendingCreditFences(workerAccount);
          } catch {
            // The primary recovery claim remains readable if background cleanup is unavailable.
          }
        }
        const pointer = await readPendingCreditSale(workerAccount.shopId, workerAccount.userId);
        if (active)
          setRecoveryClaimState({ scopeKey: recoveryClaimScopeKey, loaded: true, pointer });
      } catch {
        if (active)
          setRecoveryClaimState({ scopeKey: recoveryClaimScopeKey, loaded: false, pointer: null });
      }
    };
    void refresh();
    const channel = createCoordinationChannel((message) => {
      if (message.event === 'CREDIT_RECOVERY_CHANGED' && message.shopId === workerAccount?.shopId)
        void refresh();
    });
    const onFocus = () => void refresh();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      channel.close();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [recoveryClaimScopeKey, startupState, workerAccount]);
  const recoveryClaimLoaded =
    recoveryClaimState.scopeKey === recoveryClaimScopeKey && recoveryClaimState.loaded;
  const persistedCreditPointer =
    recoveryClaimState.scopeKey === recoveryClaimScopeKey ? recoveryClaimState.pointer : null;
  const unresolvedCreditOperationId = pendingCreditOperationId ?? persistedCreditPointer;
  const storedDraft = draftEntry.key === draftKey ? draftEntry.value : readSaleDraft(draftKey);
  const preparedStoredCreditId =
    storedDraft.submission?.paymentMethod === 'credit' ? storedDraft.submission.operationId : null;
  const pointerMatchesPrepared =
    persistedCreditPointer?.kind === 'operation' &&
    preparedStoredCreditId === persistedCreditPointer.id;
  const hasCreditRecoveryDraft =
    storedDraft.paymentMethod === 'credit' &&
    storedDraft.step === 'credit_checking' &&
    storedDraft.recordResult?.kind === 'credit_status_unknown';
  const draft =
    persistedCreditPointer && !pointerMatchesPrepared && !hasCreditRecoveryDraft
      ? {
          ...storedDraft,
          step: 'credit_checking' as const,
          submission: null,
          paymentMethod: 'credit' as const,
          recordResult: {
            kind: 'credit_status_unknown' as const,
            message: 'AVYL is checking the status of a credit sale. Do not enter it again.',
            retrySameSale: false,
          },
        }
      : storedDraft;

  useEffect(() => {
    creditPositionRequest.current += 1;
    const scope = creditScopeKey;
    queueMicrotask(() => {
      if (creditScopeRef.current !== scope) return;
      setCreditContextState((current) =>
        current.scopeKey === scope ? current : emptyWorkerCreditContext(scope),
      );
    });
  }, [creditScopeKey]);
  const previousStep = useRef(draft.step);

  const setDraft = useCallback(
    (next: SalePageDraft | ((current: SalePageDraft) => SalePageDraft)) => {
      setDraftState((current) => {
        const currentValue = current.key === draftKey ? current.value : readSaleDraft(draftKey);
        const updated = typeof next === 'function' ? next(currentValue) : next;
        writeSaleDraft(draftKey, updated);
        return { key: draftKey, value: updated };
      });
    },
    [draftKey],
  );

  const refreshSaleData = useCallback(async () => {
    if (!workerShopId || !workerDataScope) return;
    if (dataScope.current !== workerDataScope) {
      dataScope.current = workerDataScope;
      setLoadedDataScope(workerDataScope);
      catalogueCache.current = null;
      projectionCache.current = null;
      catalogueSuccessLoadId.current = 0;
      projectionSuccessLoadId.current = 0;
      setCatalogue(null);
      setProjection(null);
      setCatalogueError(false);
      setProjectionRefreshError(false);
      setCatalogueLoading(true);
    }
    const thisLoad = ++loadId.current;
    if (catalogueCache.current === null) setCatalogueLoading(true);
    const belongsToCurrentShop = () => mounted.current && dataScope.current === workerDataScope;
    const catalogueRead = Promise.resolve()
      .then(() => localDatabase.catalogueProducts.where('shopId').equals(workerShopId).toArray())
      .then((products) => {
        if (!belongsToCurrentShop() || thisLoad <= catalogueSuccessLoadId.current) return;
        const nextCatalogue = products.filter((product) => product.shopId === workerShopId);
        catalogueSuccessLoadId.current = thisLoad;
        catalogueCache.current = nextCatalogue;
        setCatalogue(nextCatalogue);
        setCatalogueError(false);
      })
      .catch(() => {
        if (!belongsToCurrentShop()) return;
        if (catalogueCache.current === null && thisLoad === loadId.current) setCatalogueError(true);
      })
      .finally(() => {
        if (belongsToCurrentShop()) setCatalogueLoading(false);
      });
    const projectionRead = Promise.resolve()
      .then(() => loadWorkerOperationalProjection(localDatabase, workerShopId))
      .then((nextProjection) => {
        if (!belongsToCurrentShop()) return;
        if (nextProjection !== null && thisLoad > projectionSuccessLoadId.current) {
          projectionSuccessLoadId.current = thisLoad;
          projectionCache.current = nextProjection;
          setProjection(nextProjection);
          setProjectionRefreshError(false);
        } else if (nextProjection === null && thisLoad === loadId.current) {
          setProjectionRefreshError(true);
        }
      })
      .catch(() => {
        if (belongsToCurrentShop() && thisLoad === loadId.current) setProjectionRefreshError(true);
      });
    await Promise.all([catalogueRead, projectionRead]);
  }, [workerDataScope, workerShopId]);

  useEffect(() => {
    mounted.current = true;
    const initial = window.setTimeout(() => void refreshSaleData(), 0);
    const onChanged = () => void refreshSaleData();
    window.addEventListener('avyl:projection-changed', onChanged);
    window.addEventListener('avyl:operation-enqueued', onChanged);
    return () => {
      mounted.current = false;
      window.clearTimeout(initial);
      window.removeEventListener('avyl:projection-changed', onChanged);
      window.removeEventListener('avyl:operation-enqueued', onChanged);
    };
  }, [refreshSaleData]);

  useEffect(() => {
    const salePaymentMethod =
      draft.step === 'result' && draft.recordResult?.kind === 'saved_locally'
        ? draft.submission?.paymentMethod
        : undefined;
    const operationId = salePaymentMethod ? draft.submission?.operationId : undefined;
    if (!account || !operationId || !salePaymentMethod) return;
    let active = true;
    const refreshResult = () => {
      void readWorkerSaleStatus(account, operationId, salePaymentMethod)
        .then((result) => {
          if (
            !active ||
            (result.kind !== 'accepted' &&
              result.kind !== 'needs_owner_review' &&
              result.kind !== 'account_changed')
          )
            return;
          setDraft((current) =>
            current.step === 'result' &&
            current.submission?.operationId === operationId &&
            current.recordResult?.kind === 'saved_locally'
              ? { ...current, recordResult: result }
              : current,
          );
        })
        .catch((error: unknown) => {
          console.error('Could not refresh the saved sale status.', error);
        });
    };
    const onSyncActivity = () => refreshResult();
    const channel = createCoordinationChannel((message) => {
      if (
        message.event === 'SYNC_COMPLETED' &&
        message.shopId === account.shopId &&
        message.deviceId === account.deviceId
      )
        refreshResult();
    });
    refreshResult();
    window.addEventListener('avyl:sync-activity-changed', onSyncActivity);
    return () => {
      active = false;
      window.removeEventListener('avyl:sync-activity-changed', onSyncActivity);
      channel.close();
    };
  }, [
    account,
    draft.recordResult?.kind,
    draft.step,
    draft.submission?.operationId,
    draft.submission?.paymentMethod,
    setDraft,
  ]);

  useEffect(() => {
    const searchTerm = creditSearch.trim();
    if (
      draft.step !== 'credit' ||
      !workerShopId ||
      startupState !== 'ONLINE_READY' ||
      sessionState.session?.state !== 'active' ||
      sessionState.stale ||
      searchTerm.length < 2
    )
      return;
    let active = true;
    const scope = creditScopeKey;
    const timer = window.setTimeout(() => {
      setCreditSearchLoading(true);
      setCreditSearchError(false);
      void searchWorkerCreditCustomers(workerShopId, searchTerm)
        .then((results) => {
          if (active && creditScopeRef.current === scope) setCreditCustomers(results);
        })
        .catch(() => {
          if (active && creditScopeRef.current === scope) {
            setCreditCustomers([]);
            setCreditSearchError(true);
          }
        })
        .finally(() => {
          if (active && creditScopeRef.current === scope) setCreditSearchLoading(false);
        });
    }, 220);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    creditSearch,
    draft.step,
    creditScopeKey,
    setCreditCustomers,
    setCreditSearchError,
    setCreditSearchLoading,
    sessionState.session?.state,
    sessionState.stale,
    startupState,
    workerShopId,
  ]);

  useEffect(() => {
    if (!workerAccount || !recoveryClaimLoaded || !persistedCreditPointer) return;
    const recoveryPointer = persistedCreditPointer;
    if (!recoveryPointer) return;
    const preparedId =
      storedDraft.submission?.paymentMethod === 'credit'
        ? storedDraft.submission.operationId
        : null;
    let active = true;
    void readWorkerCreditSaleStatus(workerAccount, recoveryPointer)
      .then((result) => {
        if (!active) return;
        if (result?.kind === 'accepted' || result?.kind === 'credit_not_recorded') {
          setRecoveryClaimState({
            scopeKey: recoveryClaimScopeKey,
            loaded: true,
            pointer: null,
          });
          updateCreditContext((current) => ({ ...current, pendingOperationId: null }));
          setDraft((current) => ({
            ...current,
            step: 'result',
            paymentMethod: 'credit',
            recordResult: result,
          }));
        } else if (result?.kind === 'needs_owner_review' || result?.kind === 'account_changed') {
          if (result.kind === 'needs_owner_review') {
            setRecoveryClaimState({
              scopeKey: recoveryClaimScopeKey,
              loaded: true,
              pointer: null,
            });
            updateCreditContext((current) => ({ ...current, pendingOperationId: null }));
          }
          setDraft((current) => ({
            ...current,
            step: 'review',
            paymentMethod: result.kind === 'needs_owner_review' ? 'credit' : current.paymentMethod,
            recordResult: result,
          }));
        } else if (result?.kind === 'credit_recovery_unavailable') {
          setRecoveryClaimState({
            scopeKey: recoveryClaimScopeKey,
            loaded: true,
            pointer: null,
          });
          updateCreditContext((current) => ({ ...current, pendingOperationId: null }));
          setDraft((current) => ({
            ...current,
            step: 'result',
            submission: null,
            paymentMethod: 'credit',
            recordResult: result,
          }));
        } else {
          setDraft((current) =>
            current.recordResult &&
            'message' in current.recordResult &&
            current.recordResult.message ===
              'Another credit sale is already being checked on this account.'
              ? { ...current, step: 'credit_checking', paymentMethod: 'credit' }
              : {
                  ...current,
                  step: 'credit_checking',
                  paymentMethod: 'credit',
                  recordResult: {
                    kind: 'credit_status_unknown',
                    message:
                      "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
                    retrySameSale:
                      recoveryPointer.kind === 'operation' && preparedId === recoveryPointer.id,
                  },
                },
          );
        }
      })
      .catch(() => {
        if (active)
          setDraft((current) => ({
            ...current,
            step: 'credit_checking',
            paymentMethod: 'credit',
            recordResult: {
              kind: 'credit_status_unknown',
              message:
                "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
              retrySameSale:
                recoveryPointer.kind === 'operation' && preparedId === recoveryPointer.id,
            },
          }));
      });
    return () => {
      active = false;
    };
  }, [
    draftKey,
    persistedCreditPointer,
    recoveryClaimLoaded,
    recoveryClaimScopeKey,
    storedDraft.submission?.operationId,
    storedDraft.submission?.paymentMethod,
    unresolvedCreditOperationId,
    setDraft,
    updateCreditContext,
    workerAccount,
  ]);

  const connection = connectionState(startupState);
  const currentSession = sessionState.session;
  const workerAuthorityReady =
    account?.role === 'worker' &&
    (startupState === 'ONLINE_READY' || startupState === 'OFFLINE_READY') &&
    capabilities.canCreateOfflineOperation;
  const sessionReady =
    currentSession?.state === 'active' && !(startupState === 'ONLINE_READY' && sessionState.stale);
  const saleReady =
    workerAuthorityReady &&
    loadedDataScope === workerDataScope &&
    sessionReady &&
    !catalogueLoading &&
    !catalogueError &&
    catalogue !== null &&
    projection !== null;
  const products = useMemo(
    () =>
      (catalogue ?? [])
        .filter(
          (product) => product.shopId === shopId && product.isActive && product.kind === 'physical',
        )
        .sort((left, right) => left.name.localeCompare(right.name)),
    [catalogue, shopId],
  );
  const visibleProducts = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    return term
      ? products.filter((product) => product.name.toLocaleLowerCase().includes(term))
      : products;
  }, [products, search]);
  let cartTotal: bigint | null;
  try {
    cartTotal = draft.cart.length ? saleTotalCents(draft.cart) : 0n;
  } catch {
    cartTotal = null;
  }
  const cartCount = draft.cart.length;
  const boundSessionChanged = draft.sessionId !== null && currentSession?.id !== draft.sessionId;
  let creditAmountCents: bigint | null = null;
  let creditTenderedCents: bigint | null = null;
  try {
    if (creditAmountText.trim()) creditAmountCents = parseRandsToCents(creditAmountText);
  } catch {
    creditAmountCents = null;
  }
  try {
    if (creditCashTenderText.trim()) creditTenderedCents = parseRandsToCents(creditCashTenderText);
  } catch {
    creditTenderedCents = null;
  }
  const availableCreditCents = (() => {
    const value = creditPosition?.availableHeadroomCents;
    if (value === undefined || value === null || !/^(0|[1-9]\d*)$/u.test(value)) return null;
    try {
      return BigInt(value);
    } catch {
      return null;
    }
  })();
  const creditCashDueCents =
    cartTotal !== null && creditAmountCents !== null && creditAmountCents > 0n
      ? cartTotal - creditAmountCents
      : null;
  const creditCashChange =
    creditCashDueCents !== null && creditCashDueCents > 0n && creditTenderedCents !== null
      ? calculateCashChange(creditCashDueCents, creditTenderedCents)
      : null;
  const creditTenderInvalid =
    creditCashDueCents !== null &&
    creditCashDueCents > 0n &&
    creditCashTenderText.trim().length > 0 &&
    creditTenderedCents === null;
  const creditTenderInsufficient =
    creditCashDueCents !== null &&
    creditCashDueCents > 0n &&
    creditTenderedCents !== null &&
    creditCashChange === null;
  const creditAmountInvalid =
    cartTotal === null ||
    creditAmountCents === null ||
    creditAmountCents <= 0n ||
    creditAmountCents > cartTotal ||
    availableCreditCents === null ||
    creditAmountCents > availableCreditCents;
  const creditAuthorityReady =
    saleReady &&
    startupState === 'ONLINE_READY' &&
    !sessionState.stale &&
    currentSession?.state === 'active' &&
    !boundSessionChanged;
  const creditOnlineReady =
    creditAuthorityReady && recoveryClaimLoaded && !unresolvedCreditOperationId;
  const canReviewCredit =
    creditOnlineReady &&
    selectedCreditCustomer !== null &&
    creditPosition?.eligible === true &&
    !creditPositionLoading &&
    !creditPositionError &&
    !creditAmountInvalid &&
    !creditTenderInvalid &&
    !creditTenderInsufficient &&
    Object.keys(quantityErrors).length === 0;
  const cardApprovalCannotContinue =
    draft.step === 'card_approval' &&
    (!workerAuthorityReady ||
      currentSession?.state !== 'active' ||
      currentSession.id !== draft.sessionId ||
      (startupState === 'ONLINE_READY' && sessionState.stale));

  useEffect(() => {
    pageTitle.current?.focus();
  }, []);

  useEffect(() => {
    const stepChanged = previousStep.current !== draft.step;
    previousStep.current = draft.step;
    if (stepChanged || cardApprovalCannotContinue) stepHeading.current?.focus();
  }, [cardApprovalCannotContinue, draft.step]);

  useEffect(() => {
    if (!workerAccount) return;
    let active = true;
    void readPersistedWorkerSaleRecovery(workerAccount.shopId, workerAccount.userId)
      .then(async (recovery) => {
        if (!active || !recovery) return;
        if (recovery.externalTerminalResolutionAt) return;
        let durableMatch = false;
        try {
          durableMatch = await hasMatchingDurableSale(workerAccount, recovery.submission);
        } catch {
          // Keep the recovery visible when the local journal cannot be checked.
        }
        if (!active) return;
        if (durableMatch) {
          await clearWorkerSaleRecovery(
            workerAccount.shopId,
            workerAccount.userId,
            recovery.submission.operationId,
          );
          setRecoveryNotice(
            'This sale is preserved in Saved work. Check its status there; it will not be entered again automatically.',
          );
          return;
        }
        const result = await readWorkerSaleRecovery(workerAccount, recovery.submission);
        if (!active) return;
        if (result.kind === 'accepted')
          await clearWorkerSaleRecovery(
            workerAccount.shopId,
            workerAccount.userId,
            recovery.submission.operationId,
          );
        const step =
          result.kind === 'not_saved'
            ? 'not_saved'
            : result.kind === 'needs_owner_review' || result.kind === 'account_changed'
              ? 'review'
              : 'result';
        setDraftState({
          key: draftKey,
          value: {
            cart: recovery.cart,
            sessionId: recovery.sessionId,
            step,
            submission: recovery.submission,
            recordResult: result,
            paymentMethod: recovery.submission.paymentMethod,
          },
        });
      })
      .catch(() => {
        if (!active) return;
        setDraftState({
          key: draftKey,
          value: {
            cart: [],
            sessionId: null,
            step: 'review',
            submission: null,
            recordResult: {
              kind: 'needs_owner_review',
              message:
                'A saved sale recovery could not be read. Do not enter this sale again. Ask the Owner to check the sale status before continuing.',
            },
            paymentMethod: null,
          },
        });
      });
    return () => {
      active = false;
    };
  }, [draftKey, workerAccount]);

  useEffect(() => {
    const submission = storedDraft.submission;
    const resultKind = storedDraft.recordResult?.kind;
    if (
      !workerAccount ||
      !submission ||
      submission.paymentMethod === 'credit' ||
      durableDraftVerified ||
      submitLock.current ||
      (storedDraft.step !== 'submitting' &&
        !['accepted', 'saved_locally', 'needs_owner_review', 'account_changed'].includes(
          resultKind ?? '',
        ))
    )
      return;
    let active = true;
    void hasMatchingDurableSale(workerAccount, submission)
      .then(async (matches) => {
        if (!active || !matches) return;
        await clearWorkerSaleRecovery(
          workerAccount.shopId,
          workerAccount.userId,
          submission.operationId,
        );
        if (!active) return;
        const latest = readSaleDraft(draftKey);
        if (
          latest.submission?.operationId !== submission.operationId ||
          canonicalJsonText(latest.submission.payload) !== canonicalJsonText(submission.payload)
        )
          return;
        clearSaleDraft(draftKey);
        setDraftState({ key: draftKey, value: readSaleDraft(draftKey) });
        setQuantityDrafts({});
        setQuantityErrors({});
        setTenderText('');
        setTenderError(null);
        setCardApprovedAcknowledged(false);
        setDurableDraftVerified(false);
        setRecoveryNotice(
          'The previous sale is preserved in Saved work. Its original operation will not be entered again automatically.',
        );
      })
      .catch(() => {
        // A failed or uncertain journal read must leave the draft and recovery evidence intact.
      });
    return () => {
      active = false;
    };
  }, [
    draftKey,
    durableDraftVerified,
    storedDraft.recordResult?.kind,
    storedDraft.step,
    storedDraft.submission,
    workerAccount,
  ]);

  useEffect(() => {
    if (draft.cart.length === 0 || draft.step === 'result' || draft.step === 'review') return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [draft.cart.length, draft.step]);

  function updateCart(update: (current: readonly SaleCartLine[]) => readonly SaleCartLine[]) {
    setDraft((current) => {
      const cart = update(current.cart);
      return {
        ...current,
        cart,
        sessionId: cart.length === 0 ? null : (current.sessionId ?? currentSession?.id ?? null),
        step: current.step === 'not_saved' ? 'cart' : current.step,
        submission: current.step === 'not_saved' ? null : current.submission,
        recordResult: current.step === 'not_saved' ? null : current.recordResult,
        paymentMethod: current.step === 'not_saved' ? null : current.paymentMethod,
      };
    });
  }

  function addProduct(product: CatalogueProductProjection) {
    if (!saleReady || boundSessionChanged || !productSupportsSale(product)) return;
    const isNewLine = !draft.cart.some((item) => item.productId === product.id);
    if (isNewLine && draft.cart.length >= SALE_MAX_LINES) {
      setCartFull(true);
      return;
    }
    try {
      const line = makeSaleCartLine(product);
      updateCart((cart) => {
        const existing = cart.find((item) => item.productId === product.id);
        if (!existing) return [...cart, line];
        const changed = changeLineByOneUnit(existing, 1);
        if (!changed) throw new RangeError('Quantity is outside the supported range.');
        return cart.map((item) => (item.productId === product.id ? changed : item));
      });
      setCartFull(false);
      setCardDeclined(false);
    } catch {
      // The catalogue cache or the canonical unit bound is not safe to sell from.
    }
  }

  function adjustQuantity(productId: string, direction: 1 | -1) {
    updateCart((cart) => {
      const line = cart.find((item) => item.productId === productId);
      if (!line) return cart;
      const changed = changeLineByOneUnit(line, direction);
      return changed
        ? cart.map((item) => (item.productId === productId ? changed : item))
        : cart.filter((item) => item.productId !== productId);
    });
    if (direction === -1) {
      setQuantityDrafts((current) => {
        const next = { ...current };
        delete next[productId];
        return next;
      });
      setQuantityErrors((current) => {
        const next = { ...current };
        delete next[productId];
        return next;
      });
    }
  }

  function changeQuantity(productId: string, value: string) {
    setQuantityDrafts((current) => ({ ...current, [productId]: value }));
    const line = draft.cart.find((item) => item.productId === productId);
    if (!line) return;
    try {
      const changed = replaceLineQuantity(line, value);
      updateCart((cart) => cart.map((item) => (item.productId === productId ? changed : item)));
      setQuantityErrors((current) => {
        const next = { ...current };
        delete next[productId];
        return next;
      });
    } catch {
      setQuantityErrors((current) => ({
        ...current,
        [productId]: `Enter a positive quantity using up to ${line.unitMaxDecimals} decimal places.`,
      }));
    }
  }

  function removeLine(productId: string) {
    updateCart((cart) => cart.filter((item) => item.productId !== productId));
    setQuantityDrafts((current) => {
      const next = { ...current };
      delete next[productId];
      return next;
    });
    setQuantityErrors((current) => {
      const next = { ...current };
      delete next[productId];
      return next;
    });
    setCartFull(false);
  }

  function showExistingCreditRecovery(pointer: CreditRecoveryPointer) {
    setRecoveryClaimState({
      scopeKey: recoveryClaimScopeKey,
      loaded: true,
      pointer,
    });
    setPendingCreditOperationId(pointer);
    setDraft((current) => ({
      ...current,
      step: 'credit_checking',
      submission: null,
      paymentMethod: 'credit',
      recordResult: {
        kind: 'credit_status_unknown',
        message: 'Another credit sale is already being checked on this account.',
        retrySameSale: false,
      },
    }));
  }

  async function hasNoActiveCreditRecovery(): Promise<boolean> {
    if (!account) return false;
    try {
      const pointer = await readPendingCreditSale(account.shopId, account.userId);
      setRecoveryClaimState({
        scopeKey: recoveryClaimScopeKey,
        loaded: true,
        pointer,
      });
      if (pointer) {
        showExistingCreditRecovery(pointer);
        return false;
      }
      releaseCreditRecoveryClaimView();
      return true;
    } catch {
      setRecoveryClaimState({ scopeKey: recoveryClaimScopeKey, loaded: false, pointer: null });
      setCreditFlowMessage(
        'A recent credit sale could not be checked. Check its status before starting another sale.',
      );
      return false;
    }
  }

  async function selectPayment(method: SalePaymentMethod) {
    if (
      !saleReady ||
      boundSessionChanged ||
      !draft.cart.length ||
      Object.keys(quantityErrors).length ||
      (method === 'credit' && !creditOnlineReady)
    )
      return;
    if (!(await hasNoActiveCreditRecovery())) return;
    setTenderText('');
    setTenderError(null);
    setCardApprovedAcknowledged(false);
    setCardCancelConfirm(false);
    setCardDeclined(false);
    setCardCancelled(false);
    setSelectedCreditCustomer(null);
    setCreditPosition(null);
    setCreditSearch('');
    setCreditAmountText('');
    setCreditCashTenderText('');
    setCreditPositionError(false);
    setCreditFlowMessage(null);
    setDraft((current) => ({
      ...current,
      step: method,
      submission: null,
      recordResult: null,
      paymentMethod: method,
    }));
  }

  function backToCart() {
    setDraft((current) => ({
      ...current,
      step: 'cart',
      paymentMethod: null,
      submission: null,
      recordResult: null,
    }));
    setCardApprovedAcknowledged(false);
    setCardCancelConfirm(false);
    setTenderText('');
    setTenderError(null);
    setSelectedCreditCustomer(null);
    setCreditPosition(null);
    setCreditSearch('');
    setCreditAmountText('');
    setCreditCashTenderText('');
    setCreditPositionError(false);
    setCreditFlowMessage(null);
  }

  async function chooseCreditCustomer(customer: WorkerCreditCustomer) {
    if (!account || !creditOnlineReady || !canShowPayment) return;
    const requestScope = creditScopeKey;
    const requestId = ++creditPositionRequest.current;
    setSelectedCreditCustomer(customer);
    setCreditPosition(null);
    setCreditPositionLoading(true);
    setCreditPositionError(false);
    setCreditFlowMessage(null);
    setCreditAmountText('');
    setCreditCashTenderText('');
    try {
      const position = await readWorkerCreditPosition(account.shopId, customer.customerId);
      if (requestId !== creditPositionRequest.current || creditScopeRef.current !== requestScope)
        return;
      setCreditPosition(position);
      if (position.eligible && position.availableHeadroomCents !== null && cartTotal !== null) {
        const available = BigInt(position.availableHeadroomCents);
        setCreditAmountText(centsInput(available < cartTotal ? available : cartTotal));
      }
    } catch {
      if (requestId === creditPositionRequest.current && creditScopeRef.current === requestScope) {
        setCreditPositionError(true);
        setCreditFlowMessage(
          'Credit could not be checked. Try again when the connection is stable.',
        );
      }
    } finally {
      if (requestId === creditPositionRequest.current && creditScopeRef.current === requestScope)
        setCreditPositionLoading(false);
    }
  }

  async function checkCreditSaleStatus() {
    if (!account) return;
    const submission = draft.submission;
    const pointer =
      submission?.paymentMethod === 'credit'
        ? ({ kind: 'operation', id: submission.operationId } as const)
        : (pendingCreditOperationId ?? unresolvedCreditOperationId);
    if (!pointer) return;
    try {
      const result = await readWorkerCreditSaleStatus(account, pointer);
      if (result?.kind === 'accepted' || result?.kind === 'credit_not_recorded') {
        releaseCreditRecoveryClaimView();
        setDraft((current) => ({
          ...current,
          step: 'result',
          paymentMethod: 'credit',
          recordResult: result,
        }));
      } else if (result?.kind === 'needs_owner_review') {
        releaseCreditRecoveryClaimView();
        setDraft((current) => ({
          ...current,
          step: 'review',
          paymentMethod: result.kind === 'needs_owner_review' ? 'credit' : current.paymentMethod,
          recordResult: result,
        }));
      } else if (result?.kind === 'credit_recovery_unavailable') {
        releaseCreditRecoveryClaimView();
        setDraft((current) => ({
          ...current,
          step: 'result',
          submission: null,
          paymentMethod: 'credit',
          recordResult: result,
        }));
      } else if (result?.kind === 'account_changed') {
        setDraft((current) => ({
          ...current,
          step: 'credit_checking',
          paymentMethod: 'credit',
          recordResult: result,
        }));
      } else if (result?.kind === 'credit_status_unknown') {
        setDraft((current) => ({
          ...current,
          step: 'credit_checking',
          paymentMethod: 'credit',
          recordResult: result,
        }));
      } else {
        setDraft((current) => ({
          ...current,
          step: 'credit_checking',
          paymentMethod: 'credit',
          recordResult: {
            kind: 'credit_status_unknown',
            message:
              "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
            retrySameSale: submission?.paymentMethod === 'credit',
          },
        }));
      }
    } catch {
      setCreditFlowMessage(
        "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
      );
    }
  }

  async function resolveCreditSale() {
    if (!account || creditRecoveryLoading) return;
    const submission = draft.submission;
    const pointer =
      submission?.paymentMethod === 'credit'
        ? ({ kind: 'operation', id: submission.operationId } as const)
        : (pendingCreditOperationId ?? unresolvedCreditOperationId);
    if (!pointer) return;
    setCreditRecoveryLoading(true);
    try {
      const result = await resolveWorkerCreditSale(account, pointer);
      if (result?.kind === 'accepted') {
        releaseCreditRecoveryClaimView();
        setDraft((current) => ({ ...current, step: 'result', recordResult: result }));
        void refreshAcceptedCreditSale(account);
      } else if (result?.kind === 'credit_not_recorded') {
        releaseCreditRecoveryClaimView();
        setDraft((current) => ({ ...current, step: 'result', recordResult: result }));
      } else if (result?.kind === 'needs_owner_review') {
        releaseCreditRecoveryClaimView();
        setDraft((current) => ({
          ...current,
          step: 'review',
          paymentMethod: 'credit',
          recordResult: result,
        }));
      } else if (result?.kind === 'credit_recovery_unavailable') {
        releaseCreditRecoveryClaimView();
        setDraft((current) => ({
          ...current,
          step: 'result',
          submission: null,
          paymentMethod: 'credit',
          recordResult: result,
        }));
      } else if (result?.kind === 'account_changed') {
        setDraft((current) => ({ ...current, step: 'credit_checking', recordResult: result }));
      } else if (result?.kind === 'credit_status_unknown') {
        setDraft((current) => ({
          ...current,
          step: 'credit_checking',
          paymentMethod: 'credit',
          recordResult: result,
        }));
      } else {
        setDraft((current) => ({
          ...current,
          step: 'credit_checking',
          paymentMethod: 'credit',
          recordResult: {
            kind: 'credit_status_unknown',
            message:
              "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
            retrySameSale: false,
          },
        }));
      }
    } catch {
      setDraft((current) => ({
        ...current,
        step: 'credit_checking',
        paymentMethod: 'credit',
        recordResult: {
          kind: 'credit_status_unknown',
          message:
            "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
          retrySameSale: false,
        },
      }));
    } finally {
      setCreditRecoveryLoading(false);
    }
  }

  async function recordCreditSale(retry = false) {
    if (submitLock.current || !account || !currentSession) return;
    const selectedCustomer = selectedCreditCustomer;
    const requestedCreditAmountCents = creditAmountCents;
    if (!(retry ? creditAuthorityReady : creditOnlineReady)) {
      setCreditFlowMessage(
        'Credit needs an internet connection and an open shop. This sale was not recorded.',
      );
      return;
    }
    const retryingSameSale = retry && draft.step === 'credit_checking';
    let prepared: PreparedCreditSaleSubmission | null = null;
    let preparingPointer: CreditRecoveryPointer | null = null;
    if (retryingSameSale) {
      if (draft.submission?.paymentMethod !== 'credit' || !('envelope' in draft.submission)) {
        setDraft((current) => ({
          ...current,
          step: 'review',
          recordResult: {
            kind: 'needs_owner_review',
            message:
              'AVYL could not find the prepared credit sale. Do not enter it again. Ask the Owner for help.',
          },
        }));
        return;
      }
      prepared = draft.submission;
    } else if (
      draft.step !== 'credit_review' ||
      !canReviewCredit ||
      !selectedCustomer ||
      requestedCreditAmountCents === null
    ) {
      return;
    }

    submitLock.current = true;
    try {
      if (!prepared) {
        if (!selectedCustomer || requestedCreditAmountCents === null) return;
        let currentPosition: WorkerCreditPosition;
        try {
          currentPosition = await readWorkerCreditPosition(
            account.shopId,
            selectedCustomer.customerId,
          );
        } catch {
          setCreditPositionError(true);
          setCreditFlowMessage(
            'Credit could not be checked. Try again when the connection is stable.',
          );
          setDraft((current) => ({ ...current, step: 'credit' }));
          return;
        }
        const currentAvailable =
          currentPosition.availableHeadroomCents === null
            ? null
            : BigInt(currentPosition.availableHeadroomCents);
        if (
          !currentPosition.eligible ||
          currentAvailable === null ||
          requestedCreditAmountCents > currentAvailable
        ) {
          setCreditPosition(currentPosition);
          setCreditFlowMessage('Available credit changed. Review the amount before continuing.');
          setDraft((current) => ({ ...current, step: 'credit' }));
          return;
        }
        const sale = createCreditSaleSubmission(
          draft.cart,
          selectedCustomer.customerId,
          requestedCreditAmountCents,
        );
        preparingPointer = {
          kind: 'reservation_request',
          id: sale.reservationRequestId,
        };
        setPendingCreditOperationId(preparingPointer);
        prepared = await prepareWorkerCreditSale({
          account,
          startupState,
          capabilities,
          session: {
            id: currentSession.id,
            state: currentSession.state,
            stale: sessionState.stale,
          },
          submission: sale,
        });
        const preparedDraft = writePreparedSaleSubmission(draftKey, draft, prepared);
        setDraftState({ key: draftKey, value: preparedDraft });
        setPendingCreditOperationId({ kind: 'operation', id: prepared.operationId });
      }

      const result = await recordWorkerCreditSale({
        account,
        startupState,
        capabilities,
        session: {
          id: currentSession.id,
          state: currentSession.state,
          stale: sessionState.stale,
        },
        submission: prepared,
      });
      if (result.kind === 'accepted') {
        releaseCreditRecoveryClaimView();
        setDraft((current) => ({ ...current, step: 'result', recordResult: result }));
        void refreshAcceptedCreditSale(account);
      } else if (result.kind === 'credit_not_recorded') {
        releaseCreditRecoveryClaimView();
        setCreditFlowMessage(result.message);
        setCreditPositionError(false);
        setDraft((current) => ({
          ...current,
          step: 'credit',
          submission: null,
          recordResult: null,
          paymentMethod: 'credit',
        }));
      } else if (result.kind === 'credit_status_unknown') {
        setPendingCreditOperationId({ kind: 'operation', id: prepared.operationId });
        setDraft((current) => ({
          ...current,
          step: 'credit_checking',
          paymentMethod: 'credit',
          recordResult: result,
        }));
      } else if (result.kind === 'needs_owner_review') {
        releaseCreditRecoveryClaimView();
        setDraft((current) => ({
          ...current,
          step: 'review',
          paymentMethod: 'credit',
          recordResult: result,
        }));
      } else if (result.kind === 'account_changed') {
        setPendingCreditOperationId({ kind: 'operation', id: prepared.operationId });
        setDraft((current) => ({
          ...current,
          step: 'credit_checking',
          paymentMethod: 'credit',
          recordResult: result,
        }));
      } else if (result.kind === 'not_saved') {
        // Preparation has already reserved this canonical operation. Keep its pointer
        // visible and require explicit recovery; returning to editable payment hides Resolve.
        setPendingCreditOperationId({ kind: 'operation', id: prepared.operationId });
        setDraft((current) => ({
          ...current,
          step: 'credit_checking',
          paymentMethod: 'credit',
          recordResult: result,
        }));
      } else {
        setPendingCreditOperationId({ kind: 'operation', id: prepared.operationId });
        setDraft((current) => ({
          ...current,
          step: 'credit_checking',
          paymentMethod: 'credit',
          recordResult: {
            kind: 'credit_status_unknown',
            message:
              "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
            retrySameSale: true,
          },
        }));
      }
    } catch (error) {
      const conflictCandidate =
        error !== null && typeof error === 'object' && 'activePointer' in error
          ? error.activePointer
          : null;
      if (
        error instanceof CreditRecoveryClaimConflictError ||
        (error !== null &&
          typeof error === 'object' &&
          'name' in error &&
          error.name === 'CreditRecoveryClaimConflictError') ||
        (conflictCandidate !== null &&
          typeof conflictCandidate === 'object' &&
          'id' in conflictCandidate &&
          'kind' in conflictCandidate)
      ) {
        const activePointer = (error as CreditRecoveryClaimConflictError).activePointer;
        if (!activePointer) {
          releaseCreditRecoveryClaimView();
          setDraft((current) => ({
            ...current,
            step: 'result',
            submission: null,
            paymentMethod: 'credit',
            recordResult: {
              kind: 'credit_recovery_unavailable',
              message:
                'This credit sale can no longer be recovered from this screen. Return to the active credit sale or ask the Owner to check it.',
            },
          }));
          return;
        }
        setRecoveryClaimState({
          scopeKey: recoveryClaimScopeKey,
          loaded: true,
          pointer: activePointer,
        });
        setPendingCreditOperationId(activePointer);
        setDraft((current) => ({
          ...current,
          step: 'credit_checking',
          submission: null,
          paymentMethod: 'credit',
          recordResult: {
            kind: 'credit_status_unknown',
            message: 'Another credit sale is already being checked on this account.',
            retrySameSale: false,
          },
        }));
        return;
      }
      if (
        error instanceof CreditPreparationResolutionError ||
        error instanceof CreditPreparationConflictError
      ) {
        const result = error.result;
        if (result.kind === 'accepted') {
          releaseCreditRecoveryClaimView();
          setDraft((current) => ({ ...current, step: 'result', recordResult: result }));
          void refreshAcceptedCreditSale(account);
        } else if (result.kind === 'credit_not_recorded') {
          releaseCreditRecoveryClaimView();
          setCreditFlowMessage(result.message);
          setDraft((current) => ({
            ...current,
            step: 'credit',
            submission: null,
            recordResult: null,
          }));
        } else if (result.kind === 'needs_owner_review') {
          releaseCreditRecoveryClaimView();
          setDraft((current) => ({
            ...current,
            step: 'review',
            paymentMethod: 'credit',
            recordResult: result,
          }));
        } else if (result.kind === 'credit_recovery_unavailable') {
          releaseCreditRecoveryClaimView();
          setDraft((current) => ({
            ...current,
            step: 'result',
            submission: null,
            paymentMethod: 'credit',
            recordResult: result,
          }));
        } else {
          const activePointer = await readPendingCreditSale(account.shopId, account.userId);
          if (activePointer) {
            setRecoveryClaimState({
              scopeKey: recoveryClaimScopeKey,
              loaded: true,
              pointer: activePointer,
            });
            setPendingCreditOperationId(activePointer);
            setDraft((current) => ({
              ...current,
              step: 'credit_checking',
              paymentMethod: 'credit',
              recordResult: {
                kind: 'credit_status_unknown',
                message:
                  "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
                retrySameSale: false,
              },
            }));
          } else {
            releaseCreditRecoveryClaimView();
            setDraft((current) => ({
              ...current,
              step: 'result',
              submission: null,
              paymentMethod: 'credit',
              recordResult: {
                kind: 'credit_recovery_unavailable',
                message:
                  'This credit sale can no longer be recovered from this screen. Return to the active credit sale or ask the Owner to check it.',
              },
            }));
          }
        }
        return;
      }
      if (prepared) {
        setPendingCreditOperationId({ kind: 'operation', id: prepared.operationId });
        setDraft((current) => ({
          ...current,
          step: 'credit_checking',
          paymentMethod: 'credit',
          recordResult: {
            kind: 'credit_status_unknown',
            message:
              "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
            retrySameSale: true,
          },
        }));
      } else if (preparingPointer) {
        const activePointer = await readPendingCreditSale(account.shopId, account.userId);
        if (activePointer) {
          setRecoveryClaimState({
            scopeKey: recoveryClaimScopeKey,
            loaded: true,
            pointer: activePointer,
          });
          setPendingCreditOperationId(activePointer);
          setDraft((current) => ({
            ...current,
            step: 'credit_checking',
            paymentMethod: 'credit',
            recordResult: {
              kind: 'credit_status_unknown',
              message:
                "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
              retrySameSale: false,
            },
          }));
        } else {
          setPendingCreditOperationId(null);
          setCreditFlowMessage(
            'Credit could not be checked. This sale was not recorded. Try again when the connection is stable.',
          );
          setDraft((current) => ({ ...current, step: 'credit' }));
        }
      } else {
        setPendingCreditOperationId(null);
        setCreditFlowMessage(
          'Credit could not be checked. This sale was not recorded. Try again when the connection is stable.',
        );
        setDraft((current) => ({ ...current, step: 'credit' }));
      }
    } finally {
      submitLock.current = false;
    }
  }

  async function recordSale(method: CashCardPaymentMethod, retry = false) {
    if (submitLock.current || cashCardRecoveryPreflightLock.current || !account || !currentSession)
      return;
    cashCardRecoveryPreflightLock.current = true;
    let clearCreditRecovery: boolean;
    try {
      clearCreditRecovery = await hasNoActiveCreditRecovery();
    } finally {
      cashCardRecoveryPreflightLock.current = false;
    }
    if (!clearCreditRecovery) return;
    if (!saleReady || boundSessionChanged || Object.keys(quantityErrors).length) return;
    const retryingSameSale = retry && draft.step === 'not_saved';
    if (
      method === 'card' &&
      !retryingSameSale &&
      (draft.step !== 'card_approval' || !cardApprovedAcknowledged)
    )
      return;
    if (method === 'cash' && draft.step !== 'cash' && !retryingSameSale) return;

    let submission =
      retry && draft.submission?.paymentMethod !== 'credit' ? draft.submission : null;
    if (retry && !submission) {
      const cardWasApproved = draft.paymentMethod === 'card';
      setDraft((current) => ({
        ...current,
        step: 'review',
        recordResult: {
          kind: 'needs_owner_review',
          message: cardWasApproved
            ? 'AVYL could not confirm this prepared card sale. Do not enter it again. Do not process the card payment again. Ask the Owner for help.'
            : 'AVYL could not confirm this prepared sale. Do not enter it again. Ask the Owner to review it.',
        },
      }));
      return;
    }
    if (!retry) {
      try {
        submission = createSaleSubmission(
          draft.cart,
          method,
          method === 'card' ? { cardTerminalApproved: true } : {},
        );
      } catch {
        setDraft((current) => ({
          ...current,
          step: 'not_saved',
          recordResult: {
            kind: 'not_saved',
            message: 'Review the quantities and total before recording this sale.',
            retrySameSale: false,
          },
        }));
        return;
      }
    }
    if (!submission) {
      setDraft((current) => ({
        ...current,
        step: 'review',
        recordResult: {
          kind: 'needs_owner_review',
          message:
            method === 'card'
              ? 'AVYL could not safely confirm this card sale. Do not process the card payment again. Ask the Owner for help.'
              : 'AVYL could not confirm this prepared sale. Do not enter it again. Ask the Owner to review it.',
        },
      }));
      return;
    }

    submitLock.current = true;
    const preparedDraft = writePreparedSaleSubmission(draftKey, draft, submission);
    try {
      await saveWorkerSaleRecovery({
        shopId: account.shopId,
        actorId: account.userId,
        cart: draft.cart,
        sessionId: currentSession.id,
        submission,
      });
    } catch {
      setDraftState({
        key: draftKey,
        value: {
          ...preparedDraft,
          step: 'not_saved',
          recordResult: {
            kind: 'not_saved',
            ...(method === 'card' ? { cardApproved: true } : { discardable: true }),
            reason: 'connection_unavailable',
            message:
              method === 'card'
                ? 'Card approved on the terminal. Sale not recorded because recovery could not be saved on this tablet. Do not process the card again. Keep the card receipt and try again when tablet storage is available.'
                : 'Sale not recorded because recovery could not be saved on this tablet. Retry after storage is available, or discard this unsaved sale.',
            retrySameSale: true,
          },
        },
      });
      submitLock.current = false;
      return;
    }
    setDraftState({ key: draftKey, value: preparedDraft });
    try {
      const result = await recordWorkerSale({
        account,
        startupState,
        capabilities,
        session: { id: currentSession.id, state: currentSession.state, stale: sessionState.stale },
        sale: submission,
      });
      if (result.kind === 'accepted' || result.kind === 'saved_locally') {
        try {
          setDurableDraftVerified(await hasMatchingDurableSale(account, submission));
        } catch {
          setDurableDraftVerified(false);
        }
        setDraft((current) => ({ ...current, step: 'result', recordResult: result }));
        if (result.kind === 'accepted')
          void clearWorkerSaleRecovery(
            account.shopId,
            account.userId,
            submission.operationId,
          ).catch(() => undefined);
      } else if (result.kind === 'needs_owner_review' || result.kind === 'account_changed') {
        try {
          setDurableDraftVerified(await hasMatchingDurableSale(account, submission));
        } catch {
          setDurableDraftVerified(false);
        }
        setDraft((current) => ({ ...current, step: 'review', recordResult: result }));
      } else if (result.kind === 'not_saved') {
        setDurableDraftVerified(false);
        setDraft((current) => ({
          ...current,
          step: result.retrySameSale ? 'not_saved' : 'review',
          recordResult: result,
        }));
      } else {
        setDraft((current) => ({
          ...current,
          step: 'review',
          recordResult: {
            kind: 'needs_owner_review',
            message:
              'AVYL could not safely confirm this sale. Do not enter it again. Ask the Owner for help.',
          },
        }));
      }
    } catch {
      setDraft((current) => ({
        ...current,
        step: 'review',
        recordResult: {
          kind: 'needs_owner_review',
          message:
            method === 'card'
              ? 'AVYL could not safely confirm this card sale. Do not process the card payment again. Ask the Owner for help.'
              : 'AVYL could not confirm whether this sale was saved. Do not enter it again. Ask the Owner to review it.',
        },
      }));
    } finally {
      submitLock.current = false;
    }
  }

  async function startNewSale() {
    if (!account) return;
    if (!(await hasNoActiveCreditRecovery())) return;
    const submission = draft.submission;
    if (
      submission &&
      draft.paymentMethod !== 'credit' &&
      (draft.recordResult?.kind === 'accepted' ||
        draft.recordResult?.kind === 'saved_locally' ||
        draft.recordResult?.kind === 'needs_owner_review' ||
        draft.recordResult?.kind === 'account_changed')
    ) {
      try {
        const durable = await hasMatchingDurableSale(account, submission as SaleSubmission);
        if (!durable) {
          setRecoveryError(
            'The saved operation could not be confirmed in this tablet journal. Keep this screen open and ask the Owner to check Saved work.',
          );
          return;
        }
      } catch {
        setRecoveryError(
          'The saved operation could not be confirmed in this tablet journal. Keep this screen open and ask the Owner to check Saved work.',
        );
        return;
      }
      try {
        await clearWorkerSaleRecovery(account.shopId, account.userId, submission.operationId);
      } catch {
        setRecoveryError(
          'The sale is safely stored, but its draft notice could not be cleared. Open Saved work before continuing.',
        );
        return;
      }
      if (draft.recordResult?.kind !== 'accepted')
        setRecoveryNotice(
          'The previous sale remains in Saved work. Its original operation will keep syncing or awaiting review.',
        );
    } else if (draft.step === 'not_saved' && draft.recordResult?.kind === 'not_saved') {
      if (
        draft.recordResult.cardApproved ||
        draft.recordResult.discardable !== true ||
        !submission
      ) {
        setRecoveryError(
          'This sale cannot be discarded safely. Continue the same sale or resolve it.',
        );
        return;
      }
      let existing;
      try {
        existing = await getActorOperation(
          localDatabase,
          account.shopId,
          account.userId,
          submission.operationId,
        );
      } catch {
        setRecoveryError('This sale status could not be checked. Keep it open and ask the Owner.');
        return;
      }
      if (existing) {
        setRecoveryError(
          'This sale is already stored. Open Saved work to check it; do not discard it.',
        );
        return;
      }
      try {
        await clearWorkerSaleRecovery(account.shopId, account.userId, submission.operationId);
      } catch {
        setRecoveryError(
          'The unsaved sale could not be cleared from this tablet. Keep this screen open.',
        );
        return;
      }
    }
    clearSaleDraft(draftKey);
    setDraftState({ key: draftKey, value: readSaleDraft(draftKey) });
    setQuantityDrafts({});
    setQuantityErrors({});
    setTenderText('');
    setTenderError(null);
    setCardApprovedAcknowledged(false);
    setCartFull(false);
    setSelectedCreditCustomer(null);
    setCreditPosition(null);
    setCreditSearch('');
    setCreditAmountText('');
    setCreditCashTenderText('');
    setCreditPositionError(false);
    setCreditFlowMessage(null);
    setPendingCreditOperationId(null);
    setDurableDraftVerified(false);
    setCardCancellationConfirming(false);
    setCardCancellationAcknowledged(false);
    setRecoveryError(null);
    void refreshSaleData();
  }

  async function beginCardTerminalCancellation() {
    if (!account || !draft.submission || draft.submission.paymentMethod !== 'card') return;
    setRecoveryError(null);
    try {
      const operation = await getActorOperation(
        localDatabase,
        account.shopId,
        account.userId,
        draft.submission.operationId,
      );
      if (operation) {
        setRecoveryError(
          'This sale is already stored. Do not cancel it from this screen; check Saved work or ask the Owner to resolve it.',
        );
        return;
      }
      setCardCancellationConfirming(true);
    } catch {
      setRecoveryError(
        'The saved-operation status could not be checked. Cancellation is unavailable.',
      );
    }
  }

  async function confirmCardTerminalCancellation() {
    if (
      !account ||
      !draft.submission ||
      draft.submission.paymentMethod !== 'card' ||
      !cardCancellationAcknowledged
    )
      return;
    try {
      const operation = await getActorOperation(
        localDatabase,
        account.shopId,
        account.userId,
        draft.submission.operationId,
      );
      if (operation) {
        setRecoveryError(
          'A sale operation is stored. This card recovery cannot be cancelled here.',
        );
        return;
      }
      await markWorkerCardRecoveryExternallyResolved(
        account.shopId,
        account.userId,
        draft.submission.operationId,
      );
      setRecoveryNotice(
        'You confirmed that the terminal showed cancellation or reversal. RCSS did not independently verify it and cannot reverse or refund the card payment.',
      );
      clearSaleDraft(draftKey);
      setDraftState({ key: draftKey, value: readSaleDraft(draftKey) });
      setCardCancellationConfirming(false);
      setCardCancellationAcknowledged(false);
      setDurableDraftVerified(false);
    } catch {
      setRecoveryError(
        'The cancellation confirmation could not be saved. Keep this sale open and ask the Owner for help.',
      );
    }
  }

  const canStartNewSale =
    (draft.step === 'result' &&
      draft.recordResult?.kind !== 'credit_recovery_unavailable' &&
      (draft.recordResult?.kind !== 'saved_locally' || durableDraftVerified)) ||
    (draft.step === 'review' &&
      ((draft.paymentMethod === 'credit' && draft.recordResult?.kind === 'needs_owner_review') ||
        (draft.paymentMethod !== 'credit' && durableDraftVerified))) ||
    (draft.step === 'not_saved' &&
      draft.recordResult?.kind === 'not_saved' &&
      draft.recordResult.discardable === true &&
      !draft.recordResult.cardApproved);

  const projectedQuantities = projection?.inventory.quantitiesThousandths;
  const stockVisibility = useWorkerStockVisibility();
  const lowStockLines = mayRenderWorkerExpected(stockVisibility.state)
    ? draft.cart.filter((line) => {
        const quantity = projectedQuantities?.[line.productId];
        return quantity !== undefined && BigInt(quantity) <= BigInt(line.quantityThousandths);
      })
    : [];

  let tenderedCents: bigint | null = null;
  if (tenderText.trim()) {
    try {
      tenderedCents = parseRandsToCents(tenderText);
    } catch {
      tenderedCents = null;
    }
  }
  const cashChange =
    tenderedCents === null || cartTotal === null
      ? null
      : calculateCashChange(cartTotal, tenderedCents);
  const invalidTender = Boolean(tenderText.trim()) && tenderedCents === null;
  const insufficientTender = tenderedCents !== null && cashChange === null;
  const canRecordCash =
    cartTotal !== null &&
    !invalidTender &&
    !insufficientTender &&
    Object.keys(quantityErrors).length === 0;

  let saleUnavailableReason =
    'Sale entry is unavailable until shop access and saved shop information are ready.';
  if (!workerAuthorityReady) saleUnavailableReason = 'Verify this tablet before entering a sale.';
  else if (sessionState.loading && !currentSession)
    saleUnavailableReason = 'Getting the shop status ready…';
  else if (startupState === 'ONLINE_READY' && sessionState.stale)
    saleUnavailableReason =
      'Shop status could not be confirmed. Check the connection and try again.';
  else if (currentSession?.state === 'closing')
    saleUnavailableReason = 'Sales are paused while the shop is closing.';
  else if (currentSession?.state !== 'active')
    saleUnavailableReason = 'The shop must be open before a sale can be entered.';
  else if (catalogueLoading) saleUnavailableReason = 'Getting products ready…';
  else if (catalogueError || catalogue === null)
    saleUnavailableReason = 'The saved product list could not be read. Retry to load products.';
  else if (projection === null)
    saleUnavailableReason =
      'Stock readiness could not be confirmed from this tablet. Retry the saved stock read before recording a sale.';

  const sessionBoundCart = draft.cart.length > 0 && draft.sessionId === currentSession?.id;
  const canShowPayment =
    saleReady &&
    recoveryClaimLoaded &&
    sessionBoundCart &&
    !boundSessionChanged &&
    cartTotal !== null &&
    !cartFull &&
    !unresolvedCreditOperationId;

  const expenseNav = workerExpenseAvailability({
    account,
    capabilities,
    startupState,
    session: currentSession ? { state: currentSession.state, stale: sessionState.stale } : null,
  });

  return (
    <WorkerShell
      connection={connection}
      expenseEnabled={expenseNav.enabled}
      expenseUnavailableReason={expenseNav.reason}
      roleLabel="Worker"
      saleEnabled={saleReady}
      saleUnavailableReason={saleUnavailableReason}
      sessionLabel={
        sessionState.loading && !currentSession
          ? 'Getting shop ready…'
          : sessionLabel(currentSession?.state)
      }
      shopName={account?.shopName ?? 'Shop'}
    >
      <div className="worker-sale-page">
        <header className="worker-sale-heading">
          <Link className="worker-sale-back" to="/worker">
            <ArrowLeft aria-hidden="true" size={19} />
            <span>Home</span>
          </Link>
          <div>
            <p className="worker-eyebrow">SHOP SALES</p>
            <h1 ref={pageTitle} tabIndex={-1}>
              New sale
            </h1>
          </div>
          {startupState === 'OFFLINE_READY' && (
            <div className="worker-sale-offline-note" role="status">
              <WifiOff aria-hidden="true" size={18} />
              <span>Using saved products and prices</span>
            </div>
          )}
        </header>

        <div className="worker-sale-mode-row" aria-label="Sale type">
          <button
            className={`worker-button ${saleMode === 'physical' ? '' : 'worker-button-secondary'}`}
            aria-current={saleMode === 'physical' ? 'page' : undefined}
            onClick={() => setSaleMode('physical')}
            type="button"
          >
            Physical products
          </button>
          <button
            className={`worker-button ${saleMode === 'digital' ? '' : 'worker-button-secondary'}`}
            aria-current={saleMode === 'digital' ? 'page' : undefined}
            onClick={() => setSaleMode('digital')}
            type="button"
          >
            Digital services
          </button>
        </div>

        {saleMode === 'digital' ? (
          <WorkerDigitalSalePanel
            key={`${account?.userId ?? 'none'}:${account?.shopId ?? 'none'}`}
            products={catalogue ?? []}
            session={currentSession ? { id: currentSession.id, state: currentSession.state } : null}
            sessionStale={sessionState.stale}
          />
        ) : (
          <>
            {recoveryNotice && (
              <p role="status">
                {recoveryNotice} <Link to="/worker">Open Saved work</Link>.
              </p>
            )}
            {recoveryError && <p role="alert">{recoveryError}</p>}

            {draft.step === 'result' ||
            draft.step === 'review' ||
            draft.step === 'not_saved' ||
            draft.step === 'credit_checking' ||
            cardApprovalCannotContinue ? (
              <section
                aria-labelledby="worker-sale-result-title"
                className={`worker-sale-result ${draft.step === 'review' || cardApprovalCannotContinue ? 'worker-sale-result-review' : ''}`}
                role={
                  draft.step === 'review' ||
                  draft.step === 'credit_checking' ||
                  cardApprovalCannotContinue
                    ? 'alert'
                    : 'status'
                }
              >
                <div aria-hidden="true" className="worker-sale-result-icon">
                  {draft.step === 'result' && !cardApprovalCannotContinue ? (
                    <CheckCircle2 size={27} />
                  ) : (
                    <AlertTriangle size={27} />
                  )}
                </div>
                <h2 id="worker-sale-result-title" ref={stepHeading} tabIndex={-1}>
                  {cardApprovalCannotContinue
                    ? 'Card approved, sale not recorded'
                    : resultHeading(draft.recordResult, draft.paymentMethod)}
                </h2>
                <p>
                  {cardApprovalCannotContinue
                    ? currentSession?.state !== 'active'
                      ? 'The card machine showed Approved, but the shop is not open for sales. This sale was not recorded. Do not process the card payment again. Keep this sale here and continue it after the Owner opens the shop.'
                      : sessionState.stale
                        ? 'The card machine showed Approved, but the current shop status could not be confirmed. This sale was not recorded. Do not process the card payment again. Reconnect and confirm the shop is open before continuing this same sale.'
                        : 'The card machine showed Approved, but shop access is not ready. This sale was not recorded. Do not process the card payment again. Keep this sale here and ask the Owner to restore access.'
                    : resultMessage(draft.recordResult, draft.paymentMethod)}
                </p>
                {(draft.submission || cardApprovalCannotContinue) && (
                  <dl className="worker-sale-result-summary">
                    <div>
                      <dt>Total</dt>
                      <dd>
                        {draft.submission
                          ? formatCents(draft.submission.totalCents)
                          : formatCartTotal(cartTotal)}
                      </dd>
                    </div>
                    <div>
                      <dt>Payment</dt>
                      <dd>
                        {draft.submission?.paymentMethod === 'credit'
                          ? draft.submission.payload.payments.some(
                              (payment) => payment.method === 'cash',
                            )
                            ? 'Cash + credit'
                            : 'Credit'
                          : draft.submission?.paymentMethod === 'cash'
                            ? 'Cash'
                            : 'Card'}
                      </dd>
                    </div>
                  </dl>
                )}
                {draft.recordResult?.kind === 'saved_locally' && (
                  <p className="worker-sale-result-sync">Waiting to sync</p>
                )}
                <div className="worker-sale-result-actions">
                  {canStartNewSale && (
                    <button
                      className="worker-button worker-button-primary"
                      onClick={startNewSale}
                      type="button"
                    >
                      {draft.step === 'not_saved'
                        ? 'Discard unsaved sale and start another'
                        : 'New sale'}
                    </button>
                  )}
                  {draft.step === 'not_saved' &&
                    draft.recordResult?.kind === 'not_saved' &&
                    draft.recordResult.retrySameSale && (
                      <button
                        className="worker-button worker-button-primary"
                        disabled={!account || !currentSession || !saleReady}
                        onClick={() =>
                          draft.submission?.paymentMethod === 'credit'
                            ? void recordCreditSale(true)
                            : void recordSale(
                                draft.submission?.paymentMethod === 'card' ? 'card' : 'cash',
                                true,
                              )
                        }
                        type="button"
                      >
                        {draft.recordResult.cardApproved
                          ? 'Continue this same approved card sale'
                          : 'Retry this same sale'}
                      </button>
                    )}
                  {draft.step === 'not_saved' &&
                    draft.recordResult?.kind === 'not_saved' &&
                    draft.recordResult.cardApproved &&
                    draft.submission?.paymentMethod === 'card' &&
                    !cardCancellationConfirming && (
                      <button
                        className="worker-button worker-button-secondary"
                        onClick={() => void beginCardTerminalCancellation()}
                        type="button"
                      >
                        Card was cancelled or reversed at the terminal
                      </button>
                    )}
                  {cardCancellationConfirming && (
                    <section aria-label="Confirm external card cancellation">
                      <p>
                        RCSS cannot reverse or refund this card payment. Continue only after you
                        confirm the terminal showed cancellation or reversal. RCSS does not verify
                        the terminal outcome; keep the terminal receipt.
                      </p>
                      <label>
                        <input
                          type="checkbox"
                          checked={cardCancellationAcknowledged}
                          onChange={(event) =>
                            setCardCancellationAcknowledged(event.target.checked)
                          }
                        />{' '}
                        I confirmed the cancellation or refund on the external terminal.
                      </label>
                      <button
                        className="worker-button worker-button-primary"
                        disabled={!cardCancellationAcknowledged}
                        onClick={() => void confirmCardTerminalCancellation()}
                        type="button"
                      >
                        Confirm terminal cancellation or refund
                      </button>
                      <button
                        className="worker-button worker-button-secondary"
                        onClick={() => {
                          setCardCancellationConfirming(false);
                          setCardCancellationAcknowledged(false);
                        }}
                        type="button"
                      >
                        Keep this approved sale
                      </button>
                    </section>
                  )}
                  {draft.step === 'credit_checking' && (
                    <>
                      <button
                        className="worker-button worker-button-secondary"
                        onClick={() => void checkCreditSaleStatus()}
                        type="button"
                      >
                        Check sale status
                      </button>
                      {unresolvedCreditOperationId && (
                        <button
                          className="worker-button worker-button-primary"
                          disabled={creditRecoveryLoading}
                          onClick={() => void resolveCreditSale()}
                          type="button"
                        >
                          {creditRecoveryLoading ? 'Checking sale…' : 'Resolve sale'}
                        </button>
                      )}
                      {draft.recordResult?.kind === 'credit_status_unknown' &&
                        draft.recordResult.retrySameSale &&
                        draft.submission?.paymentMethod === 'credit' &&
                        'envelope' in draft.submission && (
                          <button
                            className="worker-button worker-button-primary"
                            disabled={!creditAuthorityReady}
                            onClick={() => void recordCreditSale(true)}
                            type="button"
                          >
                            Retry this same credit sale
                          </button>
                        )}
                    </>
                  )}
                  <Link className="worker-button worker-button-secondary" to="/worker">
                    Home
                  </Link>
                </div>
              </section>
            ) : draft.step === 'submitting' ? (
              <section aria-live="polite" className="worker-sale-result" role="status">
                <div className="worker-sale-result-icon worker-sale-loading-mark" />
                <h2 ref={stepHeading} tabIndex={-1}>
                  {draft.submission?.paymentMethod === 'credit'
                    ? 'Recording credit sale'
                    : 'Saving sale'}
                </h2>
                <p>
                  {draft.submission?.paymentMethod === 'credit'
                    ? 'Checking this sale with the shop before recording the credit.'
                    : 'Keep AVYL open while this sale is saved on the tablet.'}
                </p>
              </section>
            ) : draft.step === 'card_approval' ? (
              <section aria-labelledby="worker-card-confirm-title" className="worker-payment-panel">
                <Link className="worker-sale-back" to="/worker">
                  <ArrowLeft aria-hidden="true" size={19} />
                  <span>Home</span>
                </Link>
                <p className="worker-eyebrow">CARD PAYMENT</p>
                <h2 id="worker-card-confirm-title" ref={stepHeading} tabIndex={-1}>
                  Confirm the card machine showed Approved
                </h2>
                <p>
                  Continue only if the separate card machine clearly showed an approved payment for{' '}
                  <strong>{formatCartTotal(cartTotal)}</strong>.
                </p>
                <label className="worker-card-approval-check">
                  <input
                    checked={cardApprovedAcknowledged}
                    onChange={(event) => setCardApprovedAcknowledged(event.currentTarget.checked)}
                    type="checkbox"
                  />
                  <span>I saw Approved on the card machine for this amount.</span>
                </label>
                <button
                  className="worker-button worker-button-primary worker-payment-primary"
                  disabled={!cardApprovedAcknowledged || !canShowPayment}
                  onClick={() => void recordSale('card')}
                  type="button"
                >
                  Record card sale
                </button>
              </section>
            ) : draft.step === 'credit' || draft.step === 'credit_review' ? (
              <section
                aria-labelledby="worker-credit-title"
                className="worker-payment-panel worker-credit-panel"
              >
                <button className="worker-sale-back" onClick={backToCart} type="button">
                  <ArrowLeft aria-hidden="true" size={19} />
                  <span>Back to cart</span>
                </button>
                <p className="worker-eyebrow">CREDIT PAYMENT</p>
                <h2 id="worker-credit-title" ref={stepHeading} tabIndex={-1}>
                  {draft.step === 'credit_review' ? 'Review credit sale' : 'Choose a customer'}
                </h2>
                <div className="worker-payment-total">
                  <span>Sale total</span>
                  <strong>{formatCartTotal(cartTotal)}</strong>
                </div>
                {lowStockLines.length > 0 && (
                  <p className="worker-sale-warning" role="status">
                    <AlertTriangle aria-hidden="true" size={18} />
                    <span>Expected stock is low. You can still continue.</span>
                  </p>
                )}
                {startupState !== 'ONLINE_READY' ? (
                  <p className="worker-sale-warning" role="status">
                    <WifiOff aria-hidden="true" size={18} />
                    <span>Credit needs an internet connection. Your cart is still here.</span>
                  </p>
                ) : currentSession?.state !== 'active' ||
                  sessionState.stale ||
                  boundSessionChanged ? (
                  <p className="worker-sale-warning" role="alert">
                    <AlertTriangle aria-hidden="true" size={18} />
                    <span>
                      Credit needs a confirmed open shop session. This sale has not been recorded.
                    </span>
                  </p>
                ) : null}
                {creditFlowMessage && (
                  <p className="worker-field-error" role="alert">
                    {creditFlowMessage}
                  </p>
                )}
                {draft.step === 'credit' ? (
                  <>
                    {!selectedCreditCustomer ? (
                      <div className="worker-credit-customer-picker">
                        <label className="worker-sale-search" htmlFor="worker-credit-search">
                          <Search aria-hidden="true" size={18} />
                          <span className="sr-only">Search customers by name or phone</span>
                          <input
                            autoComplete="off"
                            disabled={!creditOnlineReady}
                            id="worker-credit-search"
                            onChange={(event) => setCreditSearch(event.currentTarget.value)}
                            placeholder="Search name or phone"
                            type="search"
                            value={creditSearch}
                          />
                        </label>
                        <p className="worker-muted">
                          Choose an existing customer. Credit is checked online.
                        </p>
                        {creditSearchLoading && (
                          <p className="worker-sale-loading" role="status">
                            Finding customers…
                          </p>
                        )}
                        {creditSearchError && (
                          <p className="worker-field-error" role="alert">
                            Customers could not be found. Check the connection and try again.
                          </p>
                        )}
                        {!creditSearchLoading &&
                          !creditSearchError &&
                          creditSearch.trim().length >= 2 &&
                          creditCustomers.length === 0 && (
                            <p className="worker-sale-loading" role="status">
                              No matching customer. Ask the Owner to add this customer.
                            </p>
                          )}
                        {creditCustomers.length > 0 && (
                          <ul
                            className="worker-credit-customer-list"
                            aria-label="Customer search results"
                          >
                            {creditCustomers.map((customer) => (
                              <li key={customer.customerId}>
                                <button
                                  aria-label={`Select ${customer.name} ${customer.surname}${customer.phone ? `, ${customer.phone}` : ''}`}
                                  className="worker-credit-customer-choice"
                                  disabled={!creditOnlineReady}
                                  onClick={() => void chooseCreditCustomer(customer)}
                                  type="button"
                                >
                                  <span
                                    className="worker-credit-customer-avatar"
                                    aria-hidden="true"
                                  >
                                    {customer.name.slice(0, 1).toLocaleUpperCase()}
                                    {customer.surname.slice(0, 1).toLocaleUpperCase()}
                                  </span>
                                  <span className="worker-credit-customer-name">
                                    <strong>
                                      {customer.name} {customer.surname}
                                    </strong>
                                    {customer.phone && <small>{customer.phone}</small>}
                                  </span>
                                  <span className="worker-credit-customer-action">Select</span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                        {creditSearch.trim().length < 2 && (
                          <p className="worker-credit-empty-hint">
                            Enter at least two letters or phone digits to search.
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="worker-credit-selected">
                        <div className="worker-credit-selected-heading">
                          <div>
                            <p className="worker-eyebrow">CUSTOMER</p>
                            <strong>
                              {selectedCreditCustomer.name} {selectedCreditCustomer.surname}
                            </strong>
                            {selectedCreditCustomer.phone && (
                              <span>{selectedCreditCustomer.phone}</span>
                            )}
                          </div>
                          <button
                            className="worker-button worker-button-secondary"
                            disabled={!creditOnlineReady || creditPositionLoading}
                            onClick={() => {
                              creditPositionRequest.current += 1;
                              setSelectedCreditCustomer(null);
                              setCreditPosition(null);
                              setCreditAmountText('');
                              setCreditCashTenderText('');
                              setCreditFlowMessage(null);
                            }}
                            type="button"
                          >
                            Change customer
                          </button>
                        </div>
                        {creditPositionLoading ? (
                          <p className="worker-sale-loading" role="status">
                            Checking credit…
                          </p>
                        ) : creditPositionError || !creditPosition ? (
                          <div className="worker-credit-check-error" role="alert">
                            <p>Credit could not be checked.</p>
                            <p className="worker-muted">Try again when the connection is stable.</p>
                            <button
                              className="worker-button worker-button-secondary"
                              disabled={!creditOnlineReady}
                              onClick={() => void chooseCreditCustomer(selectedCreditCustomer)}
                              type="button"
                            >
                              Check again
                            </button>
                          </div>
                        ) : (
                          <>
                            <dl className="worker-credit-position">
                              <div>
                                <dt>Available credit</dt>
                                <dd>
                                  {creditPosition.availableHeadroomCents === null
                                    ? 'Unavailable'
                                    : formatCents(BigInt(creditPosition.availableHeadroomCents))}
                                </dd>
                              </div>
                              <div>
                                <dt>Current balance</dt>
                                <dd>{formatCents(BigInt(creditPosition.outstandingCents))}</dd>
                              </div>
                            </dl>
                            {!creditPosition.eligible && (
                              <div className="worker-credit-ineligible" role="status">
                                <AlertTriangle aria-hidden="true" size={18} />
                                <span>
                                  {creditReasonCopy(creditPosition)}
                                  {creditPosition.banActive && creditPosition.banUntilExclusive && (
                                    <>
                                      {' '}
                                      Credit may be available again from{' '}
                                      {formatCanonicalDate(creditPosition.banUntilExclusive)}.
                                    </>
                                  )}
                                </span>
                              </div>
                            )}
                            {creditPosition.eligible && (
                              <>
                                <div className="worker-credit-split">
                                  <label htmlFor="worker-credit-amount">Use credit</label>
                                  <div className="worker-cash-input-row">
                                    <span aria-hidden="true">R</span>
                                    <input
                                      autoComplete="off"
                                      disabled={!creditOnlineReady}
                                      id="worker-credit-amount"
                                      inputMode="decimal"
                                      maxLength={20}
                                      onChange={(event) => {
                                        const value = event.currentTarget.value;
                                        setCreditAmountText(value);
                                        try {
                                          if (
                                            cartTotal !== null &&
                                            parseRandsToCents(value) === cartTotal
                                          )
                                            setCreditCashTenderText('');
                                        } catch {
                                          // An incomplete amount remains editable and is validated below.
                                        }
                                      }}
                                      pattern="[0-9]+([.][0-9]{1,2})?"
                                      type="text"
                                      value={creditAmountText}
                                    />
                                  </div>
                                  {creditAmountInvalid && (
                                    <p className="worker-field-error" role="alert">
                                      {!creditAmountText.trim() || creditAmountCents === null
                                        ? 'Enter a rand amount with up to two decimal places.'
                                        : creditAmountCents > (cartTotal ?? 0n)
                                          ? 'Credit cannot be more than the sale total.'
                                          : creditAmountCents > (availableCreditCents ?? 0n)
                                            ? 'Credit cannot be more than the available amount.'
                                            : 'Enter an amount greater than zero.'}
                                    </p>
                                  )}
                                </div>
                                {creditCashDueCents !== null && creditCashDueCents > 0n && (
                                  <>
                                    <div className="worker-credit-split-summary">
                                      <span>Cash due</span>
                                      <strong>{formatCents(creditCashDueCents)}</strong>
                                    </div>
                                    <div className="worker-cash-entry">
                                      <label htmlFor="worker-credit-cash-tender">
                                        Customer gives for cash
                                      </label>
                                      <div className="worker-cash-input-row">
                                        <span aria-hidden="true">R</span>
                                        <input
                                          autoComplete="off"
                                          disabled={!creditOnlineReady}
                                          id="worker-credit-cash-tender"
                                          inputMode="decimal"
                                          maxLength={20}
                                          onChange={(event) =>
                                            setCreditCashTenderText(event.currentTarget.value)
                                          }
                                          pattern="[0-9]+([.][0-9]{1,2})?"
                                          type="text"
                                          value={creditCashTenderText}
                                        />
                                        {creditCashTenderText && (
                                          <button
                                            className="worker-cash-exact"
                                            onClick={() => setCreditCashTenderText('')}
                                            type="button"
                                          >
                                            Exact amount
                                          </button>
                                        )}
                                      </div>
                                      <p className="worker-muted">
                                        Leave blank if the customer gives the exact cash amount.
                                      </p>
                                      {creditTenderInvalid && (
                                        <p className="worker-field-error" role="alert">
                                          Enter a rand amount with up to two decimal places.
                                        </p>
                                      )}
                                      {creditTenderInsufficient && (
                                        <p className="worker-field-error" role="alert">
                                          The amount given is less than the cash due.
                                        </p>
                                      )}
                                      <div className="worker-cash-change" aria-live="polite">
                                        <span>Change on cash</span>
                                        <strong>
                                          {creditTenderedCents === null || creditCashChange === null
                                            ? '—'
                                            : formatCents(creditCashChange)}
                                        </strong>
                                      </div>
                                    </div>
                                  </>
                                )}
                                <div className="worker-credit-split-summary">
                                  <span>Available after sale</span>
                                  <strong>
                                    {availableCreditCents === null ||
                                    creditAmountCents === null ||
                                    creditAmountInvalid
                                      ? '—'
                                      : formatCents(availableCreditCents - creditAmountCents)}
                                  </strong>
                                </div>
                                <button
                                  className="worker-button worker-button-primary worker-payment-primary"
                                  disabled={!canReviewCredit}
                                  onClick={() => {
                                    setCreditFlowMessage(null);
                                    setDraft((current) => ({ ...current, step: 'credit_review' }));
                                  }}
                                  type="button"
                                >
                                  Review credit sale
                                </button>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="worker-credit-review">
                    <dl className="worker-credit-review-summary">
                      <div>
                        <dt>Customer</dt>
                        <dd>
                          {selectedCreditCustomer?.name} {selectedCreditCustomer?.surname}
                        </dd>
                      </div>
                      <div>
                        <dt>Sale total</dt>
                        <dd>{formatCartTotal(cartTotal)}</dd>
                      </div>
                      <div>
                        <dt>Credit</dt>
                        <dd>{creditAmountCents === null ? '—' : formatCents(creditAmountCents)}</dd>
                      </div>
                      <div>
                        <dt>Cash</dt>
                        <dd>
                          {creditCashDueCents === null ? '—' : formatCents(creditCashDueCents)}
                        </dd>
                      </div>
                      {creditCashDueCents !== null &&
                        creditCashDueCents > 0n &&
                        creditTenderedCents !== null &&
                        creditCashChange !== null && (
                          <div>
                            <dt>Change</dt>
                            <dd>{formatCents(creditCashChange)}</dd>
                          </div>
                        )}
                      <div>
                        <dt>Available before sale</dt>
                        <dd>
                          {availableCreditCents === null ? '—' : formatCents(availableCreditCents)}
                        </dd>
                      </div>
                      <div>
                        <dt>Available after sale</dt>
                        <dd>
                          {availableCreditCents === null || creditAmountCents === null
                            ? '—'
                            : formatCents(availableCreditCents - creditAmountCents)}
                        </dd>
                      </div>
                    </dl>
                    <p className="worker-muted">
                      Credit is checked again with the shop before it is recorded.
                    </p>
                    <button
                      className="worker-button worker-button-primary worker-payment-primary"
                      disabled={!canReviewCredit}
                      onClick={() => void recordCreditSale()}
                      type="button"
                    >
                      Record{' '}
                      {creditAmountCents === null ? 'credit sale' : formatCents(creditAmountCents)}{' '}
                      on {selectedCreditCustomer?.name ?? 'customer'}'s credit
                    </button>
                  </div>
                )}
              </section>
            ) : draft.step === 'cash' || draft.step === 'card' ? (
              <section aria-labelledby="worker-payment-title" className="worker-payment-panel">
                <button className="worker-sale-back" onClick={backToCart} type="button">
                  <ArrowLeft aria-hidden="true" size={19} />
                  <span>Back to cart</span>
                </button>
                <p className="worker-eyebrow">PAYMENT</p>
                <h2 id="worker-payment-title" ref={stepHeading} tabIndex={-1}>
                  {draft.step === 'cash' ? 'Cash' : 'Card'}
                </h2>
                <div className="worker-payment-total">
                  <span>Amount due</span>
                  <strong>{formatCartTotal(cartTotal)}</strong>
                </div>
                <div className="worker-payment-lines" aria-label="Sale summary">
                  {draft.cart.map((line) => (
                    <div key={line.productId}>
                      <span>
                        {line.name} · {saleQuantityLabel(line)}{' '}
                        {UNITS[line.unitCode].name.toLowerCase()}
                      </span>
                      <strong>{formatCents(saleLineTotalCents(line))}</strong>
                    </div>
                  ))}
                  <div className="worker-payment-lines-total">
                    <span>Total</span>
                    <strong>{formatCartTotal(cartTotal)}</strong>
                  </div>
                </div>
                {lowStockLines.length > 0 && (
                  <p className="worker-sale-warning" role="status">
                    <AlertTriangle aria-hidden="true" size={18} />
                    <span>Expected stock is low. You can still continue.</span>
                  </p>
                )}

                {draft.step === 'cash' ? (
                  <div className="worker-cash-entry">
                    <label htmlFor="worker-cash-tendered">Customer gives (optional)</label>
                    <div className="worker-cash-input-row">
                      <span aria-hidden="true">R</span>
                      <input
                        autoComplete="off"
                        inputMode="decimal"
                        maxLength={20}
                        onChange={(event) => {
                          setTenderText(event.currentTarget.value);
                          setTenderError(null);
                        }}
                        pattern="[0-9]+([.][0-9]{1,2})?"
                        value={tenderText}
                        id="worker-cash-tendered"
                        type="text"
                      />
                      {tenderText && (
                        <button
                          className="worker-cash-exact"
                          onClick={() => setTenderText('')}
                          type="button"
                        >
                          Exact amount
                        </button>
                      )}
                    </div>
                    <p className="worker-muted">
                      Leave blank if the customer gives the exact amount.
                    </p>
                    {invalidTender && (
                      <p className="worker-field-error" role="alert">
                        Enter a rand amount with up to two decimal places.
                      </p>
                    )}
                    {insufficientTender && (
                      <p className="worker-field-error" role="alert">
                        The amount given is less than the total.
                      </p>
                    )}
                    {tenderError && (
                      <p className="worker-field-error" role="alert">
                        {tenderError}
                      </p>
                    )}
                    <div className="worker-cash-change" aria-live="polite">
                      <span>Change</span>
                      <strong>
                        {tenderedCents === null || cashChange === null
                          ? '—'
                          : formatCents(cashChange)}
                      </strong>
                    </div>
                    <button
                      className="worker-button worker-button-primary worker-payment-primary"
                      disabled={!canRecordCash || !canShowPayment}
                      onClick={() => void recordSale('cash')}
                      type="button"
                    >
                      Record cash sale
                    </button>
                  </div>
                ) : (
                  <div className="worker-card-entry">
                    <p className="worker-card-instruction">
                      Process {formatCartTotal(cartTotal)} on the separate card machine. AVYL does
                      not contact the card machine.
                    </p>
                    {startupState === 'OFFLINE_READY' && (
                      <p className="worker-muted">
                        The terminal connection is separate. After it approves, AVYL can save this
                        sale on the tablet until internet returns.
                      </p>
                    )}
                    <p className="worker-muted">
                      Keep this screen open until AVYL confirms the sale. If interrupted after
                      approval, do not process the card again; ask the Owner for help.
                    </p>
                    {!cardCancelConfirm ? (
                      <div className="worker-card-actions">
                        <button
                          className="worker-button worker-button-primary worker-payment-primary"
                          onClick={() =>
                            setDraft((current) => ({ ...current, step: 'card_approval' }))
                          }
                          type="button"
                        >
                          Payment approved
                        </button>
                        <button
                          className="worker-button worker-button-secondary"
                          onClick={() => {
                            setCardDeclined(true);
                            backToCart();
                          }}
                          type="button"
                        >
                          Payment declined
                        </button>
                        <button
                          className="worker-button worker-button-quiet"
                          onClick={() => setCardCancelConfirm(true)}
                          type="button"
                        >
                          Cancel sale
                        </button>
                      </div>
                    ) : (
                      <div
                        className="worker-card-cancel-check"
                        role="group"
                        aria-label="Confirm card cancellation"
                      >
                        <p>Only cancel if the card machine did not show Approved.</p>
                        <button
                          className="worker-button worker-button-secondary"
                          onClick={() => setCardCancelConfirm(false)}
                          type="button"
                        >
                          Keep card sale
                        </button>
                        <button
                          className="worker-button worker-button-quiet"
                          onClick={() => {
                            setCardCancelConfirm(false);
                            setCardCancelled(true);
                            backToCart();
                          }}
                          type="button"
                        >
                          Confirm cancel sale
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </section>
            ) : (
              <>
                {projectionRefreshError && projection !== null && (
                  <p className="worker-muted" role="status">
                    Showing saved stock information. Current local sale checks still apply when a
                    sale is recorded.
                  </p>
                )}
                {!saleReady && (
                  <div
                    className="worker-sale-gate"
                    role={currentSession?.state === 'closing' ? 'status' : 'alert'}
                  >
                    {catalogueLoading ? (
                      <span role="status">Getting products ready…</span>
                    ) : (
                      saleUnavailableReason
                    )}
                  </div>
                )}
                {catalogueError && (
                  <button
                    className="worker-button worker-button-secondary"
                    onClick={() => void refreshSaleData()}
                    type="button"
                  >
                    Try again
                  </button>
                )}
                {boundSessionChanged && (
                  <div className="worker-sale-warning" role="alert">
                    <AlertTriangle aria-hidden="true" size={18} />
                    <span>
                      This cart belongs to a different shop session. This sale has not been
                      recorded. Clear the cart before starting a new sale.
                    </span>
                    {draft.step === 'cart' && (
                      <button
                        className="worker-button worker-button-secondary"
                        onClick={startNewSale}
                        type="button"
                      >
                        Clear unsaved cart
                      </button>
                    )}
                  </div>
                )}
                {cardDeclined && (
                  <p className="worker-sale-notice" role="status">
                    The card machine declined the payment. No sale was recorded. Your cart is ready
                    for another payment method.
                  </p>
                )}
                {cardCancelled && (
                  <p className="worker-sale-notice" role="status">
                    Card payment cancelled. No sale was recorded. Your cart is still here.
                  </p>
                )}
                {catalogue !== null && saleReady && products.length === 0 ? (
                  <section className="worker-sale-empty">
                    <Package aria-hidden="true" size={30} />
                    <h2>No physical products are available</h2>
                    <p>Check with the Owner if you expected products to appear here.</p>
                  </section>
                ) : (
                  <div className="worker-sale-layout">
                    <section
                      aria-labelledby="worker-products-heading"
                      className="worker-product-browser"
                    >
                      <div className="worker-product-browser-heading">
                        <div>
                          <h2 id="worker-products-heading" ref={stepHeading} tabIndex={-1}>
                            Products
                          </h2>
                          {catalogue !== null && <span>{products.length} products</span>}
                        </div>
                        <label className="worker-sale-search">
                          <Search aria-hidden="true" size={18} />
                          <span className="sr-only">Find a product</span>
                          <input
                            autoComplete="off"
                            onChange={(event) => setSearch(event.currentTarget.value)}
                            placeholder="Find a product"
                            type="search"
                            value={search}
                          />
                        </label>
                      </div>
                      {catalogueLoading ? (
                        <p className="worker-sale-loading" role="status">
                          Getting products ready…
                        </p>
                      ) : catalogueError || catalogue === null ? (
                        <p className="worker-sale-loading" role="alert">
                          Saved products are not available right now.
                        </p>
                      ) : visibleProducts.length === 0 ? (
                        <p className="worker-sale-loading" role="status">
                          No matching products.
                        </p>
                      ) : (
                        <div className="worker-product-grid">
                          {visibleProducts.map((product) => {
                            const available = productSupportsSale(product);
                            const unit =
                              product.unitCode in UNITS
                                ? UNITS[product.unitCode as keyof typeof UNITS]
                                : null;
                            return (
                              <button
                                aria-label={
                                  available && hasFixedSalePrice(product)
                                    ? `Add ${product.name}, ${formatCents(product.priceCents!)} per ${unit?.name.toLowerCase()}`
                                    : `${product.name}, ${productAvailabilityReason(product)}`
                                }
                                className="worker-product-tile"
                                disabled={!saleReady || !available || boundSessionChanged}
                                key={product.id}
                                onClick={() => addProduct(product)}
                                type="button"
                              >
                                <span aria-hidden="true" className="worker-product-icon">
                                  <Package size={22} />
                                </span>
                                <span className="worker-product-name">{product.name}</span>
                                {available && hasFixedSalePrice(product) ? (
                                  <span className="worker-product-price">
                                    {formatCents(product.priceCents!)}
                                    <small>per {unit?.name.toLowerCase()}</small>
                                  </span>
                                ) : (
                                  <span className="worker-product-unavailable">
                                    {productAvailabilityReason(product)}
                                  </span>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </section>

                    <section
                      aria-labelledby="worker-cart-heading"
                      className="worker-sale-cart"
                      id="worker-sale-cart"
                    >
                      <div className="worker-cart-heading">
                        <div>
                          <p className="worker-eyebrow">CURRENT SALE</p>
                          <h2 id="worker-cart-heading">Cart</h2>
                        </div>
                        {cartCount > 0 && (
                          <span className="worker-cart-count">
                            {cartCount} {cartCount === 1 ? 'item' : 'items'}
                          </span>
                        )}
                      </div>
                      {(cartFull || draft.cart.length > SALE_MAX_LINES) && (
                        <p className="worker-sale-warning" role="alert">
                          Cart is full. Remove a product before continuing.
                        </p>
                      )}
                      {draft.cart.length === 0 ? (
                        <p className="worker-cart-empty">Choose a product to start.</p>
                      ) : (
                        <>
                          <ul className="worker-cart-lines">
                            {draft.cart.map((line) => {
                              const quantityText =
                                quantityDrafts[line.productId] ?? saleQuantityLabel(line);
                              const unit = UNITS[line.unitCode];
                              return (
                                <li className="worker-cart-line" key={line.productId}>
                                  <div className="worker-cart-line-heading">
                                    <div>
                                      <strong>{line.name}</strong>
                                      <span>
                                        {formatCents(line.unitPriceCents)} per{' '}
                                        {unit.name.toLowerCase()}
                                      </span>
                                    </div>
                                    <strong className="worker-cart-line-total">
                                      {formatCents(saleLineTotalCents(line))}
                                    </strong>
                                  </div>
                                  <div className="worker-cart-line-controls">
                                    <div
                                      className="worker-quantity-control"
                                      aria-label={`Quantity controls for ${line.name}`}
                                    >
                                      <button
                                        aria-label={`Decrease ${line.name} quantity`}
                                        onClick={() => adjustQuantity(line.productId, -1)}
                                        type="button"
                                      >
                                        <Minus aria-hidden="true" size={18} />
                                      </button>
                                      <label className="worker-quantity-entry">
                                        <span className="sr-only">
                                          Quantity of {line.name} in {unit.name.toLowerCase()}
                                        </span>
                                        <input
                                          autoComplete="off"
                                          inputMode={line.unitMaxDecimals ? 'decimal' : 'numeric'}
                                          maxLength={18}
                                          onChange={(event) =>
                                            changeQuantity(
                                              line.productId,
                                              event.currentTarget.value,
                                            )
                                          }
                                          pattern={
                                            line.unitMaxDecimals
                                              ? '[0-9]+([.][0-9]{1,3})?'
                                              : '[0-9]+'
                                          }
                                          value={quantityText}
                                          type="text"
                                        />
                                      </label>
                                      <button
                                        aria-label={`Increase ${line.name} quantity`}
                                        onClick={() => adjustQuantity(line.productId, 1)}
                                        type="button"
                                      >
                                        <Plus aria-hidden="true" size={18} />
                                      </button>
                                    </div>
                                    <span className="worker-cart-unit">
                                      {unit.name.toLowerCase()}
                                    </span>
                                    <button
                                      aria-label={`Remove ${line.name} from cart`}
                                      className="worker-cart-remove"
                                      onClick={() => removeLine(line.productId)}
                                      type="button"
                                    >
                                      <Trash2 aria-hidden="true" size={18} />
                                      <span>Remove</span>
                                    </button>
                                  </div>
                                  {quantityErrors[line.productId] && (
                                    <p className="worker-field-error" role="alert">
                                      {quantityErrors[line.productId]}
                                    </p>
                                  )}
                                </li>
                              );
                            })}
                          </ul>
                          {lowStockLines.length > 0 && (
                            <p className="worker-sale-warning" role="status">
                              <AlertTriangle aria-hidden="true" size={18} />
                              <span>Expected stock is low. You can still continue.</span>
                            </p>
                          )}
                          <div className="worker-cart-total">
                            <span>Total</span>
                            <strong>{formatCartTotal(cartTotal)}</strong>
                          </div>
                          <div
                            className="worker-payment-methods"
                            role="group"
                            aria-label="Choose payment method"
                          >
                            <button
                              className="worker-button worker-button-secondary"
                              disabled={!canShowPayment || Object.keys(quantityErrors).length > 0}
                              onClick={() => selectPayment('cash')}
                              type="button"
                            >
                              <Banknote aria-hidden="true" size={20} />
                              Cash
                            </button>
                            <button
                              className="worker-button worker-button-secondary"
                              disabled={!canShowPayment || Object.keys(quantityErrors).length > 0}
                              onClick={() => selectPayment('card')}
                              type="button"
                            >
                              <CreditCard aria-hidden="true" size={20} />
                              Card
                            </button>
                            <button
                              className="worker-button worker-button-secondary"
                              disabled={
                                !canShowPayment ||
                                Object.keys(quantityErrors).length > 0 ||
                                !creditOnlineReady
                              }
                              onClick={() => selectPayment('credit')}
                              type="button"
                            >
                              <CircleDollarSign aria-hidden="true" size={20} />
                              Credit
                            </button>
                          </div>
                          {startupState === 'OFFLINE_READY' && (
                            <p className="worker-sale-cart-help" role="status">
                              Credit needs an internet connection. Cash and card are still
                              available.
                            </p>
                          )}
                          {pendingCreditOperationId && (
                            <p className="worker-sale-cart-help" role="status">
                              Checking the status of a previous credit sale before another sale can
                              start.
                            </p>
                          )}
                        </>
                      )}
                      {draft.cart.length > 0 && !canShowPayment && !boundSessionChanged && (
                        <p className="worker-sale-cart-help">{saleUnavailableReason}</p>
                      )}
                    </section>
                  </div>
                )}
                {draft.cart.length > 0 && draft.step === 'cart' && (
                  <div className="worker-sale-mobile-total">
                    <span>
                      {formatCartTotal(cartTotal)} · {cartCount}{' '}
                      {cartCount === 1 ? 'item' : 'items'}
                    </span>
                    <a href="#worker-sale-cart">Review cart</a>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </WorkerShell>
  );
}
