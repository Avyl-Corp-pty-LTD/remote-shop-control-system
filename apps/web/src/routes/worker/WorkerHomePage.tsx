import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ChevronRight,
  CloudUpload,
  HandCoins,
  LoaderCircle,
  ReceiptText,
  ShoppingCart,
  Truck,
  UserRoundPlus,
} from 'lucide-react';
import { formatCents } from '@avyl/domain';
import { Link } from 'react-router-dom';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import { useShopSession } from '../../features/sessions/useShopSession';
import { isSyncPassInFlight } from '../../offline/sync-coordinator';
import { workerExpenseAvailability } from '../../features/expenses/expense-availability';
import { WorkerShell } from './WorkerShell';
import { readWorkerHomeData, type WorkerHomeData } from './worker-home-data';
import { additionalAttentionCount } from './saved-item-data';
import { WorkerActionGroup, WorkerActionTile } from './WorkerWorkspace';
import { WorkerSessionPanel } from './WorkerSessionPanel';
import { procurementGate, registrationGate, repaymentGate } from './worker-availability';
import { workerSessionLabel } from './useWorkerShellStatus';

function plural(count: number, one: string, many: string) {
  return count === 1 ? one : many;
}

/**
 * Worker Home is action-first: the shop's state, the next sale, four everyday tasks, anything the
 * Worker must act on, and the one valid session step. Saved-work rows live in Saved work & sync;
 * stock and cash summaries live in Operations.
 */
function WorkerHomeContent({
  shopId,
  shopName,
}: {
  readonly shopId: string;
  readonly shopName: string;
}) {
  const { startupState, capabilities, account, inspectSignOutWork, retry, signOutError } =
    useAccess();
  const session = useShopSession({ includeClosed: true });
  const [homeData, setHomeData] = useState<WorkerHomeData | null>(null);
  const [dataLoading, setDataLoading] = useState(true);
  const [dataUnavailable, setDataUnavailable] = useState(false);
  const [syncing, setSyncing] = useState(isSyncPassInFlight());
  const actorId = account?.userId;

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
    const onProjectionChanged = () => void refreshHomeData();
    const onSyncActivityChanged = () => {
      setSyncing(isSyncPassInFlight());
      void refreshHomeData();
    };
    window.addEventListener('avyl:projection-changed', onProjectionChanged);
    window.addEventListener('avyl:operation-enqueued', onProjectionChanged);
    window.addEventListener('avyl:sync-activity-changed', onSyncActivityChanged);
    return () => {
      window.clearTimeout(initialLoad);
      window.removeEventListener('avyl:projection-changed', onProjectionChanged);
      window.removeEventListener('avyl:operation-enqueued', onProjectionChanged);
      window.removeEventListener('avyl:sync-activity-changed', onSyncActivityChanged);
    };
  }, [refreshHomeData]);

  const sessionCheckFailed = session.stale && !session.session && !session.loading;
  const label =
    session.loading && !session.session
      ? 'Getting shop ready…'
      : sessionCheckFailed
        ? 'Shop status unavailable'
        : workerSessionLabel(session.session?.state);
  const work = homeData?.work;
  const statuses = homeData?.savedItemStatuses ?? [];
  // design §6.4: the existing count plus persistent faults and claim conflicts it does not count.
  const attentionCount =
    work?.recoveryOrAttentionCount === null || work?.recoveryOrAttentionCount === undefined
      ? null
      : work.recoveryOrAttentionCount + additionalAttentionCount(statuses);
  const firstAttentionItem = statuses.find(
    (item) =>
      item.countedAsAttention ||
      item.fault !== null ||
      item.claimConflict ||
      item.journalFault ||
      item.headline === 'claim_unconfirmed',
  );
  const pendingCount = work?.pendingSyncCount ?? 0;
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
  const gateInput = {
    role: account?.role,
    canCreateOfflineOperation: capabilities.canCreateOfflineOperation,
    startupState,
    session,
  };
  const repayment = repaymentGate(gateInput);
  const registration = registrationGate(gateInput);
  const procurement = procurementGate(gateInput);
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
  const expenseHelp =
    unfinishedDrafts > 0
      ? `You have ${unfinishedDrafts} unfinished ${plural(unfinishedDrafts, 'expense', 'expenses')}. Not saved yet — do not take cash for ${plural(unfinishedDrafts, 'it', 'them')}.`
      : expense.reason;
  const savedWorkLine = dataLoading
    ? 'Checking this tablet…'
    : !work?.inspectionAvailable
      ? 'Saved work status could not be checked.'
      : pendingCount > 0
        ? `${pendingCount} ${plural(pendingCount, 'item', 'items')} waiting to sync.`
        : 'No items waiting to sync.';

  return (
    <WorkerShell surface="branded">
      <div className="worker-luna-workspace worker-luna-home">
        <header className="worker-luna-page-header">
          <p className="worker-eyebrow">SHOP HOME</p>
          <h1>Today at {shopName}</h1>
          <div className="worker-luna-page-intro">
            <p>
              <span className="worker-luna-home-state">{label}</span>
              {session.session?.businessDate ? (
                <> · Business day {session.session.businessDate}</>
              ) : null}
            </p>
            {session.stale && session.session ? <p>Showing the last saved shop status.</p> : null}
            {sessionCheckFailed ? (
              <p>Session status is unavailable. Connect and try again.</p>
            ) : null}
          </div>
        </header>

        <section aria-labelledby="worker-next-title" className="worker-luna-sale">
          <span aria-hidden="true" className="worker-luna-sale-icon">
            <ShoppingCart size={30} />
          </span>
          <div className="worker-luna-sale-text">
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
        </section>

        <WorkerActionGroup id="worker-quick-actions" title="Quick actions">
          <WorkerActionTile
            available={expenseAvailable}
            description={expenseHelp}
            emphasis={unfinishedDrafts > 0 ? 'attention' : 'normal'}
            icon={ReceiptText}
            id="worker-home-expense"
            title={unfinishedDrafts > 0 && expenseAvailable ? 'Review expense' : 'Record expense'}
            to="/worker/expense"
            unavailableReason={expenseHelp}
          />
          <WorkerActionTile
            available={repayment.enabled}
            description={repayment.reason}
            icon={HandCoins}
            id="worker-home-repayment"
            title="Credit repayment"
            to="/worker/repayment"
            unavailableReason={repayment.reason}
          />
          <WorkerActionTile
            available={registration.enabled}
            description="Check the customer’s ID, then register them for credit."
            icon={UserRoundPlus}
            id="worker-home-register"
            title="Register customer"
            to="/worker/register-customer"
            unavailableReason={registration.reason}
          />
          <WorkerActionTile
            available={procurement.enabled}
            description="Record stock that has arrived. The Owner adds the cost."
            icon={Truck}
            id="worker-home-receive"
            title="Receive stock"
            to="/worker/receive"
            unavailableReason={procurement.reason}
          />
        </WorkerActionGroup>

        {attentionCount ? (
          <section
            aria-labelledby="worker-attention-title"
            className="worker-luna-notice worker-luna-notice-alert"
          >
            <AlertCircle aria-hidden="true" size={22} />
            <div>
              <h2 id="worker-attention-title">Needs Owner review</h2>
              <p>
                {attentionCount} {plural(attentionCount, 'item needs', 'items need')} review. Do not
                enter them again.
              </p>
              <p className="worker-luna-notice-links">
                {firstAttentionItem ? (
                  <Link
                    className="worker-text-button"
                    to={`/worker/saved/${firstAttentionItem.operationId}`}
                  >
                    View items
                  </Link>
                ) : null}
                <Link className="worker-text-button" to="/worker/saved">
                  Open Saved work & sync
                </Link>
              </p>
            </div>
          </section>
        ) : null}

        {!dataLoading && work && !work.inspectionAvailable ? (
          <section
            aria-labelledby="worker-attention-title"
            className="worker-luna-notice worker-luna-notice-warn"
          >
            <AlertCircle aria-hidden="true" size={22} />
            <div>
              <h2 id="worker-attention-title">Saved work status</h2>
              <p>Saved work status is unavailable. Ask the Owner if you are unsure.</p>
            </div>
          </section>
        ) : null}

        {historicalUnresolved !== 0n || currentUnresolved !== 0n ? (
          <section
            aria-labelledby="worker-cash-review-title"
            className="worker-luna-notice worker-luna-notice-warn"
          >
            <AlertCircle aria-hidden="true" size={22} />
            <div>
              <h2 id="worker-cash-review-title">Cash needs Owner review</h2>
              {historicalUnresolved !== 0n ? (
                <p>
                  <strong>Previous cash still needs Owner review.</strong>{' '}
                  {formatCents(
                    historicalUnresolved < 0n ? -historicalUnresolved : historicalUnresolved,
                  )}{' '}
                  from an earlier shop day is still unresolved.
                </p>
              ) : null}
              {currentUnresolved !== 0n ? (
                <p>
                  Some cash from today needs Owner review. Expected cash includes{' '}
                  {formatCents(currentUnresolved < 0n ? -currentUnresolved : currentUnresolved)}.
                </p>
              ) : null}
            </div>
          </section>
        ) : null}

        {dataUnavailable ? (
          <div className="worker-luna-notice worker-luna-notice-warn" role="status">
            <AlertCircle aria-hidden="true" size={22} />
            <div>
              <p>Some shop information could not be loaded.</p>
              <button className="worker-text-button" onClick={retry} type="button">
                Try again
              </button>
            </div>
          </div>
        ) : null}
        {signOutError ? (
          <p className="worker-data-error" role="alert">
            AVYL could not finish signing out. Try again.
          </p>
        ) : null}

        <Link className="worker-luna-saved-link" to="/worker/saved">
          {syncing ? (
            <LoaderCircle aria-hidden="true" className="worker-spin" size={20} />
          ) : (
            <CloudUpload aria-hidden="true" size={20} />
          )}
          <span aria-live="polite">
            <strong>{syncing ? 'Syncing saved work' : 'Saved work & sync'}</strong>
            <span>{savedWorkLine}</span>
            {startupState === 'OFFLINE_READY' ? (
              <span>Saved work will sync when the internet returns.</span>
            ) : null}
          </span>
          <ChevronRight aria-hidden="true" size={18} />
        </Link>

        <WorkerSessionPanel
          role={account?.role}
          session={session}
          startupState={startupState}
          variant="home"
        />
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
    />
  );
}
