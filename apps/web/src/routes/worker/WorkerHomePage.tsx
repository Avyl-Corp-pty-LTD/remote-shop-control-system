import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Banknote,
  Check,
  ChevronRight,
  HandCoins,
  CloudUpload,
  LoaderCircle,
  Package,
  Store,
  WifiOff,
} from 'lucide-react';
import { formatCents } from '@avyl/domain';
import { Link } from 'react-router-dom';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import { useShopSession } from '../../features/sessions/useShopSession';
import { isSyncPassInFlight } from '../../offline/sync-coordinator';
import { workerExpenseAvailability } from '../../features/expenses/expense-availability';
import { mayRenderWorkerExpected } from '../../features/inventory/worker-stock-visibility';
import { useWorkerStockVisibility } from '../../features/inventory/useWorkerStockVisibility';
import { WorkerShell, type WorkerConnectionState } from './WorkerShell';
import { readWorkerHomeData, type WorkerHomeData } from './worker-home-data';
import { additionalAttentionCount } from './saved-item-data';
import { SavedItemChip } from './SavedItemChip';
import { workerHeadlineCopy } from '../../features/resolution/worker-presentation';
import { SessionStartActions } from '../../features/sessions/SessionStartActions';
import { getSupabaseClient } from '../../data/remote/client';
import {
  readWorkerRecordedDigitalSales,
  type WorkerRecordedDigitalSale,
} from './worker-recorded-sales';

function connectionState(startupState: string): WorkerConnectionState {
  if (startupState === 'ONLINE_READY') return 'online';
  if (startupState === 'OFFLINE_READY') return 'offline';
  return 'checking';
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

function stockSummary(data: WorkerHomeData | null) {
  return data?.stock ?? { available: false, outOfStock: 0, tracked: 0 };
}

function cashAmount(
  data: WorkerHomeData | null,
  session: ReturnType<typeof useShopSession>['session'],
) {
  if (!data || !session || session.state !== 'active') return null;
  if (data.cash.sessionId !== session.id) return null;
  return data.cash.projectedCurrentCashCents;
}

function WorkerHomeContent({
  shopId,
  shopName,
  roleLabel,
}: {
  readonly shopId: string;
  readonly shopName: string;
  readonly roleLabel: string;
}) {
  const { startupState, capabilities, account, inspectSignOutWork, retry, signOutError } =
    useAccess();
  const session = useShopSession({ includeClosed: true });
  const [homeData, setHomeData] = useState<WorkerHomeData | null>(null);
  const [dataLoading, setDataLoading] = useState(true);
  const [dataUnavailable, setDataUnavailable] = useState(false);
  const [syncing, setSyncing] = useState(isSyncPassInFlight());
  const [recordedDigitalSales, setRecordedDigitalSales] = useState<
    readonly WorkerRecordedDigitalSale[]
  >([]);
  const [recordedSalesUnavailable, setRecordedSalesUnavailable] = useState(false);
  const connection = connectionState(startupState);
  const actorId = account?.userId;

  const refreshRecordedSales = useCallback(async () => {
    if (!actorId || startupState !== 'ONLINE_READY') return;
    const state = getSupabaseClient();
    if (state.kind !== 'ready') return;
    try {
      setRecordedDigitalSales(await readWorkerRecordedDigitalSales(state.client, shopId, actorId));
      setRecordedSalesUnavailable(false);
    } catch {
      setRecordedSalesUnavailable(true);
    }
  }, [actorId, shopId, startupState]);

  const refreshHomeData = useCallback(async () => {
    try {
      const next = await readWorkerHomeData(localDatabase, shopId, inspectSignOutWork, actorId);
      setHomeData(next);
      setDataUnavailable(!next.projectionAvailable);
    } catch {
      setHomeData(null);
      setDataUnavailable(true);
    } finally {
      setDataLoading(false);
    }
  }, [actorId, inspectSignOutWork, shopId]);

  useEffect(() => {
    const initialLoad = window.setTimeout(() => void refreshHomeData(), 0);
    const initialSalesLoad = window.setTimeout(() => void refreshRecordedSales(), 0);
    const onProjectionChanged = () => void refreshHomeData();
    const onSyncActivityChanged = () => {
      setSyncing(isSyncPassInFlight());
      void refreshHomeData();
    };
    const onReturnOnline = () => void refreshRecordedSales();
    window.addEventListener('online', onReturnOnline);
    window.addEventListener('focus', onReturnOnline);
    window.addEventListener('avyl:projection-changed', onProjectionChanged);
    window.addEventListener('avyl:operation-enqueued', onProjectionChanged);
    window.addEventListener('avyl:sync-activity-changed', onSyncActivityChanged);
    return () => {
      window.clearTimeout(initialLoad);
      window.clearTimeout(initialSalesLoad);
      window.removeEventListener('online', onReturnOnline);
      window.removeEventListener('focus', onReturnOnline);
      window.removeEventListener('avyl:projection-changed', onProjectionChanged);
      window.removeEventListener('avyl:operation-enqueued', onProjectionChanged);
      window.removeEventListener('avyl:sync-activity-changed', onSyncActivityChanged);
    };
  }, [refreshHomeData, refreshRecordedSales]);

  const sessionCheckFailed = session.stale && !session.session && !session.loading;
  const label =
    session.loading && !session.session
      ? 'Getting shop ready…'
      : sessionCheckFailed
        ? 'Shop status unavailable'
        : sessionLabel(session.session?.state);
  const stockVisibility = useWorkerStockVisibility();
  const stock = mayRenderWorkerExpected(stockVisibility.state)
    ? stockSummary(homeData)
    : { available: false, outOfStock: 0, tracked: 0 };
  const expectedCash = cashAmount(homeData, session.session);
  const safeCash = expectedCash === null ? null : formatCents(expectedCash);
  const work = homeData?.work;
  const statuses = homeData?.savedItemStatuses ?? [];
  const recordedOperationIds = new Set(recordedDigitalSales.map((sale) => sale.operationId));
  const localStatuses = statuses.filter((item) => !recordedOperationIds.has(item.operationId));
  // design §6.4: the existing count plus persistent faults and claim conflicts it does not count.
  const attentionCount =
    work?.recoveryOrAttentionCount === null || work?.recoveryOrAttentionCount === undefined
      ? work?.recoveryOrAttentionCount
      : work.recoveryOrAttentionCount + additionalAttentionCount(statuses);
  const firstAttentionItem = statuses.find(
    (item) =>
      item.countedAsAttention ||
      item.fault !== null ||
      item.claimConflict ||
      item.journalFault ||
      item.headline === 'claim_unconfirmed',
  );
  const pendingCount = work?.pendingSyncCount;
  const saleAvailable =
    account?.role === 'worker' &&
    capabilities.canCreateOfflineOperation &&
    (startupState === 'ONLINE_READY' || startupState === 'OFFLINE_READY') &&
    session.session?.state === 'active' &&
    !(startupState === 'ONLINE_READY' && session.stale) &&
    !dataLoading &&
    !dataUnavailable &&
    homeData?.projectionAvailable === true;
  const expense = workerExpenseAvailability({
    account,
    capabilities,
    startupState,
    session: session.session ? { state: session.session.state, stale: session.stale } : null,
    sessionCheckFailed,
  });
  const expenseAvailable = expense.enabled && !dataLoading && !dataUnavailable;
  const repaymentAvailable =
    account?.role === 'worker' &&
    capabilities.canCreateOfflineOperation &&
    startupState === 'ONLINE_READY' &&
    !session.loading &&
    !session.stale &&
    session.session?.state === 'active';
  const repaymentHelp =
    startupState !== 'ONLINE_READY'
      ? 'Credit repayments need an internet connection. Nothing is saved offline.'
      : sessionCheckFailed || session.stale
        ? 'Check the shop status before recording a repayment.'
        : session.session?.state !== 'active'
          ? 'The shop must be actively trading before a repayment can be recorded.'
          : 'Record cash received toward a customer’s outstanding credit debt.';
  const unfinishedDrafts = homeData?.unfinishedExpenseDrafts ?? 0;
  const historicalUnresolved = BigInt(homeData?.cash.historicalUnresolvedCashCents ?? '0');
  const currentUnresolved = BigInt(homeData?.cash.currentUnresolvedCashCents ?? '0');
  const saleHelp =
    sessionCheckFailed || (startupState === 'ONLINE_READY' && session.stale)
      ? 'Check the shop status before entering a sale.'
      : session.session?.state === 'closing'
        ? 'Sales are paused while the shop is closing.'
        : session.session?.state !== 'active'
          ? 'The shop must be open before a sale can be entered.'
          : dataLoading
            ? 'Getting saved products and shop status ready…'
            : dataUnavailable || !homeData?.projectionAvailable
              ? 'Saved products or shop information are not available.'
              : 'Choose products and record a cash or card sale.';
  const sessionStartState =
    session.loading || session.stale
      ? 'unavailable'
      : session.session?.state === 'open' ||
          session.session?.state === 'active' ||
          session.session?.state === 'closing'
        ? session.session.state
        : 'closed';
  const procurementAvailable =
    startupState === 'ONLINE_READY' &&
    !session.loading &&
    !session.stale &&
    session.session?.state === 'active';
  const procurementUnavailableReason =
    startupState !== 'ONLINE_READY'
      ? 'Connect to receive stock or record an emergency purchase.'
      : session.loading || session.stale
        ? 'Shop session status is unavailable. Check the shop status first.'
        : session.session?.state === 'closing'
          ? 'Receiving and local purchases are unavailable while the shop is closing.'
          : session.session?.state === 'open'
            ? 'Start trading before receiving stock or recording an emergency purchase.'
            : 'Open and start the shop session before using these actions.';

  async function openShopSession() {
    try {
      await session.runAsync('open');
    } catch {
      // The session hook exposes the canonical action error for this panel.
    }
  }

  async function startShopTrading() {
    if (!session.session) return;
    try {
      await session.runAsync('activate', session.session.id);
    } catch {
      // The session hook exposes the canonical action error for this panel.
    }
  }

  return (
    <WorkerShell
      connection={connection}
      roleLabel={roleLabel}
      expenseEnabled={expenseAvailable}
      expenseUnavailableReason={expense.reason}
      repaymentEnabled={repaymentAvailable}
      repaymentUnavailableReason={repaymentHelp}
      saleEnabled={saleAvailable}
      saleUnavailableReason={saleHelp}
      sessionLabel={label}
      shopName={shopName}
    >
      <div className="worker-home">
        <div className="worker-page-heading">
          <p className="worker-eyebrow">SHOP HOME</p>
          <h1>Today at {shopName}</h1>
        </div>

        <section aria-labelledby="worker-next-title" className="worker-hero">
          <div className="worker-hero-status">
            <div aria-hidden="true" className="worker-hero-icon">
              <Store size={25} />
            </div>
            <div>
              <p className="worker-eyebrow">SHOP STATUS</p>
              <h2>{label}</h2>
              {session.session?.businessDate && (
                <p className="worker-muted">Business day · {session.session.businessDate}</p>
              )}
              {session.stale && session.session && (
                <p className="worker-muted">Showing the last saved shop status.</p>
              )}
              {sessionCheckFailed && (
                <p className="worker-muted">
                  Session status is unavailable. Connect and try again.
                </p>
              )}
            </div>
          </div>
          <div className="worker-next-action">
            <div>
              <p className="worker-eyebrow">NEXT ACTION</p>
              <h2 id="worker-next-title">New sale</h2>
              <p id="worker-sale-help">{saleHelp}</p>
            </div>
            {saleAvailable ? (
              <Link
                aria-describedby="worker-sale-help"
                className="worker-button worker-button-primary worker-sale-button"
                to="/worker/sale"
              >
                New sale
              </Link>
            ) : (
              <button
                aria-describedby="worker-sale-help"
                className="worker-button worker-button-primary worker-sale-button"
                disabled
                type="button"
              >
                New sale
              </button>
            )}
          </div>
        </section>

        {account?.role === 'worker' && (
          <SessionStartActions
            state={sessionStartState}
            online={session.isOnline}
            busy={session.busy || session.loading}
            error={session.error}
            onOpen={() => void openShopSession()}
            onActivate={() => void startShopTrading()}
          />
        )}

        {account?.role === 'worker' ? (
          <section
            className="worker-procurement-actions"
            aria-labelledby="worker-procurement-title"
          >
            <div>
              <p className="worker-eyebrow">STOCK TASKS</p>
              <h2 id="worker-procurement-title">Deliveries and local purchases</h2>
              {!procurementAvailable ? <p role="status">{procurementUnavailableReason}</p> : null}
            </div>
            <div className="worker-procurement-actions-list">
              {procurementAvailable ? (
                <>
                  <Link className="worker-button worker-button-secondary" to="/worker/receive">
                    Receive delivery
                  </Link>
                  <Link className="worker-button worker-button-secondary" to="/worker/emergency">
                    Record emergency purchase
                  </Link>
                </>
              ) : (
                <>
                  <button className="worker-button worker-button-secondary" disabled type="button">
                    Receive delivery
                  </button>
                  <button className="worker-button worker-button-secondary" disabled type="button">
                    Record emergency purchase
                  </button>
                </>
              )}
            </div>
          </section>
        ) : null}

        {session.session?.state === 'closing' &&
        !session.stale &&
        startupState === 'ONLINE_READY' ? (
          <>
            <section
              className="worker-expense-secondary-action"
              aria-labelledby="worker-count-title"
            >
              <div>
                <h2 id="worker-count-title">Count physical stock</h2>
                <p>Expected stock and stock warnings stay hidden until your count is confirmed.</p>
              </div>
              <Link className="worker-button worker-button-secondary" to="/worker/stock-count">
                Start stock count
              </Link>
            </section>
            <section
              className="worker-expense-secondary-action"
              aria-labelledby="worker-cash-title"
            >
              <div>
                <h2 id="worker-cash-title">Count cash</h2>
                <p>
                  Count the cash physically in the shop. Expected cash stays hidden until you
                  submit.
                </p>
              </div>
              <Link className="worker-button worker-button-secondary" to="/worker/cash-count">
                Count cash
              </Link>
            </section>
            <section
              className="worker-expense-secondary-action"
              aria-labelledby="worker-deposit-title"
            >
              <div>
                <h2 id="worker-deposit-title">Bank deposit custody</h2>
                <p>
                  Request Owner approval and record cash only when it is physically handed over.
                </p>
              </div>
              <Link className="worker-button worker-button-secondary" to="/worker/cash-deposits">
                Manage deposit custody
              </Link>
            </section>
          </>
        ) : null}

        {session.session?.state === 'active' &&
        !session.stale &&
        startupState === 'ONLINE_READY' ? (
          <section
            className="worker-expense-secondary-action"
            aria-labelledby="worker-close-mode-title"
          >
            <div>
              <h2 id="worker-close-mode-title">Closing Mode</h2>
              <p>Pause shop activity and count stock and cash before closing.</p>
            </div>
            <button
              className="worker-button worker-button-secondary"
              disabled={session.busy}
              onClick={() => session.run('begin_closing')}
              type="button"
            >
              Start closing
            </button>
          </section>
        ) : null}

        <section aria-labelledby="worker-expense-title" className="worker-expense-secondary-action">
          <div>
            <h2 id="worker-expense-title">Record expense</h2>
            <p id="worker-expense-help">
              {unfinishedDrafts > 0
                ? `You have ${unfinishedDrafts} unfinished expense${unfinishedDrafts === 1 ? '' : 's'}. Not saved yet — do not take cash for ${unfinishedDrafts === 1 ? 'it' : 'them'}.`
                : expense.reason}
            </p>
          </div>
          {expenseAvailable ? (
            <Link
              aria-describedby="worker-expense-help"
              className="worker-button worker-button-secondary"
              to="/worker/expense"
            >
              <HandCoins aria-hidden="true" size={19} />
              {unfinishedDrafts > 0 ? 'Review expense' : 'Record expense'}
            </Link>
          ) : (
            <button
              aria-describedby="worker-expense-help"
              className="worker-button worker-button-secondary"
              disabled
              type="button"
            >
              <HandCoins aria-hidden="true" size={19} />
              Record expense
            </button>
          )}
        </section>

        <section
          aria-labelledby="worker-repayment-title"
          className="worker-expense-secondary-action"
        >
          <div>
            <h2 id="worker-repayment-title">Record Credit Repayment</h2>
            <p id="worker-repayment-help">{repaymentHelp}</p>
          </div>
          {repaymentAvailable ? (
            <Link
              aria-describedby="worker-repayment-help"
              className="worker-button worker-button-secondary"
              to="/worker/repayment"
            >
              <HandCoins aria-hidden="true" size={19} />
              Record Credit Repayment
            </Link>
          ) : (
            <button
              aria-describedby="worker-repayment-help"
              className="worker-button worker-button-secondary"
              disabled
              type="button"
            >
              <HandCoins aria-hidden="true" size={19} />
              Record Credit Repayment
            </button>
          )}
        </section>

        <section aria-label="Connection and saved work" className="worker-work-status">
          <div className={`worker-status-line worker-status-${connection}`}>
            {connection === 'offline' ? (
              <WifiOff aria-hidden="true" size={19} />
            ) : connection === 'checking' ? (
              <LoaderCircle aria-hidden="true" size={19} />
            ) : (
              <Check aria-hidden="true" size={19} />
            )}
            <div>
              <strong>
                {connection === 'offline'
                  ? 'Offline ready'
                  : connection === 'checking'
                    ? 'Connecting…'
                    : 'Online'}
              </strong>
              <span>
                {connection === 'offline'
                  ? 'Saved work will sync when the internet returns.'
                  : connection === 'checking'
                    ? 'Checking the shop connection.'
                    : 'Internet is available.'}
              </span>
            </div>
          </div>
          <div className="worker-status-line">
            {syncing ? (
              <LoaderCircle aria-hidden="true" className="worker-spin" size={19} />
            ) : (
              <CloudUpload aria-hidden="true" size={19} />
            )}
            <div aria-live="polite">
              <strong>{syncing ? 'Syncing saved work' : 'Saved work'}</strong>
              <span>
                {dataLoading
                  ? 'Checking this tablet…'
                  : work?.inspectionAvailable
                    ? pendingCount
                      ? `${pendingCount} item${pendingCount === 1 ? '' : 's'} waiting to sync.`
                      : 'No items waiting to sync.'
                    : 'Saved work status could not be checked.'}
              </span>
            </div>
          </div>
        </section>

        <section aria-labelledby="worker-saved-items-title" className="worker-saved-items">
          <h2 id="worker-saved-items-title">Your saved items</h2>
          {dataLoading ? (
            <p>Checking saved items…</p>
          ) : localStatuses.length ? (
            <ul>
              {localStatuses.map((item) => (
                <li key={item.operationId}>
                  <Link
                    aria-label={`${item.typeLabel}, ${workerHeadlineCopy[item.headline].label}`}
                    className="worker-saved-link"
                    to={`/worker/saved/${item.operationId}`}
                  >
                    <div>
                      <strong>{item.typeLabel}</strong>
                      <span>{new Date(item.createdAt).toLocaleString()}</span>
                    </div>
                    <div>
                      {item.totalCents !== null && <strong>{formatCents(item.totalCents)}</strong>}
                      <SavedItemChip headline={item.headline} />
                      <span>{workerHeadlineCopy[item.headline].copy}</span>
                    </div>
                    <ChevronRight aria-hidden="true" size={18} />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p>No saved items yet.</p>
          )}
          <h3>Recorded digital sales</h3>
          {recordedSalesUnavailable ? (
            <p role="status">
              Recorded sales could not be refreshed. Saved work status is shown separately.
            </p>
          ) : recordedDigitalSales.length ? (
            <ul>
              {recordedDigitalSales.map((sale) => (
                <li key={sale.operationId}>
                  <div>
                    <strong>{sale.productNames.join(', ')}</strong>
                    <span>{new Date(sale.recordedAt).toLocaleString()}</span>
                  </div>
                  <div>
                    <strong>{formatCents(sale.totalCents)}</strong>
                    <span>{sale.paymentMethod}</span>
                    <span>Recorded · Sale {sale.saleId.slice(0, 8)}</span>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p>No recorded digital sales found for this Worker.</p>
          )}
        </section>

        <section aria-label="Operational summaries" className="worker-summary-grid">
          <article className="worker-summary">
            <div className="worker-summary-heading">
              <Banknote aria-hidden="true" size={20} />
              <h2>Cash in till</h2>
            </div>
            {dataLoading || session.loading ? (
              <p className="worker-summary-value worker-value-muted">Checking…</p>
            ) : safeCash !== null ? (
              <p className="worker-summary-value">{safeCash}</p>
            ) : (
              <p className="worker-summary-unavailable">
                {session.session?.state === 'closing'
                  ? 'Hidden while closing'
                  : sessionCheckFailed
                    ? 'Shop status must be checked first.'
                    : session.session?.state === 'active'
                      ? 'Cash total is not available yet.'
                      : 'Available while the shop is trading.'}
              </p>
            )}
            {session.session?.state === 'closing' ? (
              <p className="worker-muted">Expected cash stays hidden while the shop is closing.</p>
            ) : session.session?.state === 'active' ? (
              <p className="worker-muted">Expected cash for the current session</p>
            ) : null}
          </article>

          <article className="worker-summary">
            <div className="worker-summary-heading">
              <Package aria-hidden="true" size={20} />
              <h2>Stock</h2>
            </div>
            {dataLoading ? (
              <p className="worker-summary-value worker-value-muted">Checking…</p>
            ) : stock.available ? (
              <>
                <p className="worker-summary-value">{stock.outOfStock}</p>
                <p className="worker-summary-label">out of stock</p>
              </>
            ) : (
              <p className="worker-summary-unavailable">
                {dataUnavailable
                  ? 'Stock information is unavailable.'
                  : 'Stock information is not ready yet.'}
              </p>
            )}
            <p className="worker-muted">
              {stock.available && stock.tracked === 0
                ? 'No active physical products.'
                : stock.available
                  ? `${stock.tracked} active stock product${stock.tracked === 1 ? '' : 's'}`
                  : 'Based on saved shop stock'}
            </p>
          </article>
        </section>

        {(historicalUnresolved !== 0n || currentUnresolved !== 0n) && (
          <section aria-labelledby="worker-cash-review-title" className="worker-cash-review">
            <AlertCircle aria-hidden="true" size={21} />
            <div>
              <h2 id="worker-cash-review-title">Cash needs Owner review</h2>
              {historicalUnresolved !== 0n && (
                <p>
                  <strong>Previous cash still needs Owner review.</strong>{' '}
                  {formatCents(
                    historicalUnresolved < 0n ? -historicalUnresolved : historicalUnresolved,
                  )}{' '}
                  from an earlier shop day is still unresolved.
                </p>
              )}
              {currentUnresolved !== 0n && (
                <p>
                  Some cash from today needs Owner review. Expected cash includes{' '}
                  {formatCents(currentUnresolved < 0n ? -currentUnresolved : currentUnresolved)}.
                </p>
              )}
            </div>
          </section>
        )}

        <section
          aria-labelledby="worker-attention-title"
          className={`worker-attention${attentionCount ? ' worker-attention-needed' : ''}`}
        >
          <div aria-hidden="true" className="worker-attention-icon">
            <AlertCircle size={21} />
          </div>
          <div>
            <h2 id="worker-attention-title">
              {!work?.inspectionAvailable
                ? 'Saved work status'
                : attentionCount
                  ? 'Needs Owner review'
                  : 'All clear'}
            </h2>
            <p>
              {dataLoading
                ? 'Checking saved work…'
                : work?.inspectionAvailable
                  ? attentionCount
                    ? `${attentionCount} item${attentionCount === 1 ? '' : 's'} ${attentionCount === 1 ? 'needs' : 'need'} review. Do not enter them again.`
                    : 'No items need review.'
                  : 'Saved work status is unavailable. Ask the Owner if you are unsure.'}
            </p>
            {attentionCount && firstAttentionItem ? (
              <Link
                className="worker-text-button"
                to={`/worker/saved/${firstAttentionItem.operationId}`}
              >
                View items
              </Link>
            ) : null}
          </div>
        </section>

        {dataUnavailable && (
          <div className="worker-data-error" role="status">
            <p>Some shop information could not be loaded.</p>
            <button className="worker-text-button" onClick={retry} type="button">
              Try again
            </button>
          </div>
        )}
        {signOutError && (
          <p className="worker-data-error" role="alert">
            AVYL could not finish signing out. Try again.
          </p>
        )}
      </div>
    </WorkerShell>
  );
}

export default function WorkerHomePage() {
  const { account, startupState } = useAccess();
  if (!account?.shopId) {
    return (
      <section aria-live="polite" className="worker-startup-screen" role="status">
        <LoaderCircle aria-hidden="true" className="worker-spin" size={24} />
        <h1>
          {startupState === 'MEMBERSHIP_LOADING' ? 'Getting the shop ready…' : 'Loading shop…'}
        </h1>
      </section>
    );
  }
  return (
    <WorkerHomeContent
      key={`${account.shopId}:${account.userId}`}
      shopId={account.shopId}
      shopName={account.shopName || 'Your shop'}
      roleLabel={account.role === 'owner' ? 'Owner · offline' : 'Worker'}
    />
  );
}
