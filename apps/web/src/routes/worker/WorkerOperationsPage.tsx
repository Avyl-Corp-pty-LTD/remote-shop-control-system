import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Banknote,
  Boxes,
  ChevronRight,
  Landmark,
  PackagePlus,
  PackageSearch,
  ReceiptText,
  Truck,
} from 'lucide-react';
import { formatCents } from '@avyl/domain';
import { Link, useLocation } from 'react-router-dom';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import { workerExpenseAvailability } from '../../features/expenses/expense-availability';
import { mayRenderWorkerExpected } from '../../features/inventory/worker-stock-visibility';
import { useWorkerStockVisibility } from '../../features/inventory/useWorkerStockVisibility';
import { workerHeadlineCopy } from '../../features/resolution/worker-presentation';
import { useShopSession } from '../../features/sessions/useShopSession';
import { WorkerShell } from './WorkerShell';
import { WorkerSessionPanel } from './WorkerSessionPanel';
import { WorkerActionGroup, WorkerActionTile, WorkerPageHeader } from './WorkerWorkspace';
import { closingGate, procurementGate } from './worker-availability';
import { readWorkerHomeData, type WorkerHomeData } from './worker-home-data';
import { isWorkerActionable } from './worker-saved-work';

const EXCEPTION_ROWS = 5;

function plural(count: number, one: string, many: string) {
  return count === 1 ? one : many;
}

/**
 * Operations organises the Worker's existing session, stock and cash workflows. It is a launcher:
 * every action opens its existing focused route, and every gate is the one Home already used. It
 * offers nothing Owner-only (variance approval, incident handling, refund administration).
 */
function WorkerOperationsContent({ shopId }: { readonly shopId: string }) {
  const { account, capabilities, startupState, inspectSignOutWork } = useAccess();
  const session = useShopSession({ includeClosed: true });
  const stockVisibility = useWorkerStockVisibility();
  const location = useLocation();
  const sessionGroup = useRef<HTMLElement>(null);
  const [data, setData] = useState<WorkerHomeData | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const actorId = account?.userId;

  const refresh = useCallback(async () => {
    try {
      const next = await readWorkerHomeData(localDatabase, shopId, inspectSignOutWork, actorId);
      setData(next);
      setUnavailable(!next.projectionAvailable);
    } catch {
      setData(null);
      setUnavailable(true);
    } finally {
      setLoading(false);
    }
  }, [actorId, inspectSignOutWork, shopId]);

  useEffect(() => {
    const initial = window.setTimeout(() => void refresh(), 0);
    const onChange = () => void refresh();
    window.addEventListener('avyl:projection-changed', onChange);
    window.addEventListener('avyl:operation-enqueued', onChange);
    window.addEventListener('avyl:sync-activity-changed', onChange);
    return () => {
      window.clearTimeout(initial);
      window.removeEventListener('avyl:projection-changed', onChange);
      window.removeEventListener('avyl:operation-enqueued', onChange);
      window.removeEventListener('avyl:sync-activity-changed', onChange);
    };
  }, [refresh]);

  useEffect(() => {
    // "Resume closing" links here with #closing; the router does not scroll to hashes itself.
    if (location.hash !== '#closing') return;
    const target = sessionGroup.current;
    target?.scrollIntoView?.({ block: 'start' });
    target?.focus({ preventScroll: true });
  }, [location.hash]);

  const state = session.session?.state;
  const sessionCheckFailed = session.stale && !session.session && !session.loading;
  const gateInput = {
    role: account?.role,
    canCreateOfflineOperation: capabilities.canCreateOfflineOperation,
    startupState,
    session,
  };
  const procurement = procurementGate(gateInput);
  const closing = closingGate(gateInput);
  const expense = workerExpenseAvailability({
    account,
    capabilities,
    startupState,
    session: session.session ? { state: session.session.state, stale: session.stale } : null,
    sessionCheckFailed,
  });
  const expenseAvailable = expense.enabled && !loading && !unavailable;
  const online = startupState === 'ONLINE_READY';
  const depositAvailable = account?.role === 'worker' && online;
  const unfinishedDrafts = data?.unfinishedExpenseDrafts ?? 0;

  // Stock summary: the same fail-closed visibility rule the Stock page uses.
  const stock =
    mayRenderWorkerExpected(stockVisibility.state) && data?.stock.available ? data.stock : null;
  // Expected cash only for the current active session, never while closing.
  const expectedCash =
    data && session.session?.state === 'active' && data.cash.sessionId === session.session.id
      ? data.cash.projectedCurrentCashCents
      : null;
  const stockCountConfirmed =
    state === 'closing' && stockVisibility.state === 'REVEALED_POST_WINDOW';

  const statuses = data?.savedItemStatuses ?? [];
  const actionable = statuses.filter(isWorkerActionable);
  const work = data?.work;
  const unrecordedCard = work?.unrecordedApprovedCardSaleCount ?? 0;
  const stockPending = work?.stockResultPendingCount ?? 0;
  const hasExceptions =
    actionable.length > 0 || unfinishedDrafts > 0 || unrecordedCard > 0 || stockPending > 0;

  return (
    <WorkerShell surface="branded">
      <div className="worker-luna-workspace">
        <WorkerPageHeader eyebrow="SHOP OPERATIONS" title="Operations" titleId="worker-ops-title">
          <p>Shop session, stock and cash tasks. Each one opens its own screen.</p>
        </WorkerPageHeader>

        <section
          aria-labelledby="worker-ops-session-title"
          className="worker-luna-group worker-luna-ops-session"
          id="closing"
          ref={sessionGroup}
          tabIndex={-1}
        >
          <div className="worker-luna-group-head">
            <h2 id="worker-ops-session-title">Shop session</h2>
          </div>
          <WorkerSessionPanel
            role={account?.role}
            session={session}
            startupState={startupState}
            variant="operations"
          />
          {state === 'closing' && closing.enabled ? (
            <dl aria-label="Closing progress" className="worker-luna-progress" role="group">
              <div>
                <dt>Stock count</dt>
                <dd>
                  {stockCountConfirmed
                    ? 'Confirmed by the server for this closing.'
                    : 'Not confirmed yet. Open Count stock to continue.'}
                </dd>
              </div>
              <div>
                <dt>Cash count and close</dt>
                <dd>The Count cash screen shows the cash count and closes the shop.</dd>
              </div>
            </dl>
          ) : null}
        </section>

        <WorkerActionGroup
          description={
            stock ? (
              <p>
                <strong>{stock.outOfStock}</strong> out of stock ·{' '}
                {stock.tracked === 0
                  ? 'No active physical products.'
                  : `${stock.tracked} active stock ${plural(stock.tracked, 'product', 'products')}`}
              </p>
            ) : state === 'closing' ? (
              <p>Expected stock stays hidden until your count is confirmed.</p>
            ) : (
              <p>Stock figures appear here when the shop status is confirmed.</p>
            )
          }
          id="worker-ops-stock"
          title="Stock operations"
        >
          <WorkerActionTile
            available={account?.role === 'worker'}
            description="Products and expected quantities."
            icon={Boxes}
            id="worker-ops-view-stock"
            title="View stock"
            to="/worker/stock"
            unavailableReason="Stock is viewed from a Worker account."
          />
          <WorkerActionTile
            available={procurement.enabled}
            description="Record stock that has arrived. The Owner adds the cost."
            icon={PackagePlus}
            id="worker-ops-receive-stock"
            title="Receive stock"
            to="/worker/receive-stock"
            unavailableReason={procurement.reason}
          />
          <WorkerActionTile
            available={procurement.enabled}
            description="Confirm an expected delivery line by line."
            icon={Truck}
            id="worker-ops-receive"
            title="Receive delivery"
            to="/worker/receive"
            unavailableReason={procurement.reason}
          />
          <WorkerActionTile
            available={procurement.enabled}
            description="Stock bought locally with no expected delivery."
            icon={PackagePlus}
            id="worker-ops-emergency"
            title="Record emergency purchase"
            to="/worker/emergency"
            unavailableReason={procurement.reason}
          />
          <WorkerActionTile
            available={closing.enabled}
            description="Count what you can see. Expected stock stays hidden."
            icon={PackageSearch}
            id="worker-ops-stock-count"
            title="Count stock"
            to="/worker/stock-count"
            unavailableReason={closing.reason}
          />
        </WorkerActionGroup>

        <WorkerActionGroup
          description={
            expectedCash !== null ? (
              <p>
                Expected cash in till: <strong>{formatCents(expectedCash)}</strong> · current
                session
              </p>
            ) : state === 'closing' ? (
              <p>Expected cash stays hidden while the shop is closing.</p>
            ) : state === 'active' ? (
              <p>Cash total is not available yet.</p>
            ) : (
              <p>Expected cash is shown while the shop is trading.</p>
            )
          }
          id="worker-ops-cash"
          title="Cash operations"
        >
          <WorkerActionTile
            available={expenseAvailable}
            description={
              unfinishedDrafts > 0
                ? `You have ${unfinishedDrafts} unfinished ${plural(unfinishedDrafts, 'expense', 'expenses')}. Not saved yet — do not take cash for ${plural(unfinishedDrafts, 'it', 'them')}.`
                : expense.reason
            }
            icon={ReceiptText}
            id="worker-ops-expense"
            title={unfinishedDrafts > 0 && expenseAvailable ? 'Review expense' : 'Record expense'}
            to="/worker/expense"
            unavailableReason={expense.reason}
          />
          <WorkerActionTile
            available={closing.enabled}
            description="Count the cash in the shop, then close. Expected cash stays hidden."
            icon={Banknote}
            id="worker-ops-cash-count"
            title="Count cash"
            to="/worker/cash-count"
            unavailableReason={closing.reason}
          />
          <WorkerActionTile
            available={depositAvailable}
            description="Request Owner approval and record cash only when it is handed over."
            icon={Landmark}
            id="worker-ops-deposit"
            title="Cash deposit custody"
            to="/worker/cash-deposits"
            unavailableReason="Cash custody needs an internet connection."
          />
        </WorkerActionGroup>

        <section aria-labelledby="worker-ops-exceptions-title" className="worker-luna-group">
          <div className="worker-luna-group-head">
            <h2 id="worker-ops-exceptions-title">Needs your action</h2>
          </div>
          {loading ? (
            <p className="worker-luna-group-intro">Checking this tablet…</p>
          ) : !work?.inspectionAvailable ? (
            <p className="worker-luna-group-intro">
              Saved work could not be checked on this tablet. Ask the Owner if you are unsure.
            </p>
          ) : !hasExceptions ? (
            <p className="worker-luna-group-intro">Nothing on this tablet needs your action.</p>
          ) : (
            <ul className="worker-luna-exceptions">
              {unrecordedCard > 0 ? (
                <li>
                  <Link className="worker-luna-exception" to="/worker/sale">
                    <AlertCircle aria-hidden="true" size={20} />
                    <span>
                      <strong>
                        {unrecordedCard} approved card{' '}
                        {plural(unrecordedCard, 'sale is', 'sales are')} not confirmed as recorded
                      </strong>
                      <span>Open New sale to continue it. Do not process the card again.</span>
                    </span>
                    <ChevronRight aria-hidden="true" size={18} />
                  </Link>
                </li>
              ) : null}
              {unfinishedDrafts > 0 ? (
                <li>
                  <Link className="worker-luna-exception" to="/worker/expense">
                    <AlertCircle aria-hidden="true" size={20} />
                    <span>
                      <strong>
                        {unfinishedDrafts} unfinished{' '}
                        {plural(unfinishedDrafts, 'expense', 'expenses')}
                      </strong>
                      <span>Not saved yet. Do not take cash for it.</span>
                    </span>
                    <ChevronRight aria-hidden="true" size={18} />
                  </Link>
                </li>
              ) : null}
              {stockPending > 0 ? (
                <li className="worker-luna-exception">
                  <AlertCircle aria-hidden="true" size={20} />
                  <span>
                    <strong>A stock action is still being confirmed</strong>
                    <span>It stays on this tablet and will not be sent again.</span>
                  </span>
                </li>
              ) : null}
              {actionable.slice(0, EXCEPTION_ROWS).map((item) => (
                <li key={item.operationId}>
                  <Link className="worker-luna-exception" to={`/worker/saved/${item.operationId}`}>
                    <AlertCircle aria-hidden="true" size={20} />
                    <span>
                      <strong>
                        {item.typeLabel} · {workerHeadlineCopy[item.headline].label}
                      </strong>
                      <span>{workerHeadlineCopy[item.headline].copy}</span>
                    </span>
                    <ChevronRight aria-hidden="true" size={18} />
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Link className="worker-text-button" to="/worker/saved">
            {actionable.length > EXCEPTION_ROWS
              ? `See all ${actionable.length} in Saved work & sync`
              : 'Open Saved work & sync'}
          </Link>
        </section>
      </div>
    </WorkerShell>
  );
}

export default function WorkerOperationsPage() {
  const { account } = useAccess();
  if (!account?.shopId) return null;
  return (
    <WorkerOperationsContent key={`${account.shopId}:${account.userId}`} shopId={account.shopId} />
  );
}
