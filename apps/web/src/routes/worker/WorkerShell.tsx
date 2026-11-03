import type { ReactNode } from 'react';
import { HandCoins, House, RotateCcw, ShoppingCart, UserRound, Wifi, WifiOff } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { WorkerAccountAccess } from './WorkerAccountAccess';

export type WorkerConnectionState = 'online' | 'offline' | 'checking';

export function WorkerShell({
  children,
  shopName,
  sessionLabel,
  connection,
  saleEnabled = false,
  saleUnavailableReason = 'Sale entry is not available right now.',
  expenseEnabled = false,
  expenseUnavailableReason = 'Expense entry is not available right now.',
  repaymentEnabled = false,
  repaymentUnavailableReason = 'Credit repayment is not available right now.',
  roleLabel = 'Worker',
}: {
  readonly children: ReactNode;
  readonly shopName: string;
  readonly sessionLabel: string;
  readonly connection: WorkerConnectionState;
  readonly saleEnabled?: boolean;
  readonly saleUnavailableReason?: string;
  readonly expenseEnabled?: boolean;
  readonly expenseUnavailableReason?: string;
  readonly repaymentEnabled?: boolean;
  readonly repaymentUnavailableReason?: string;
  readonly roleLabel?: string;
}) {
  const location = useLocation();
  const saleActive = location.pathname === '/worker/sale';
  const expenseActive = location.pathname === '/worker/expense';
  const repaymentActive = location.pathname === '/worker/repayment';
  const refundsActive = location.pathname === '/worker/refunds';
  const customerRegistrationActive = location.pathname === '/worker/register-customer';
  const ConnectionIcon = connection === 'offline' ? WifiOff : Wifi;
  const connectionLabel =
    connection === 'online' ? 'Online' : connection === 'offline' ? 'Offline ready' : 'Connecting';

  return (
    <div className="worker-app">
      <header className="worker-header">
        <Link aria-label="AVYL home" className="worker-brand" to="/worker">
          AVYL
        </Link>
        <div className="worker-shop-heading">
          <span className="worker-shop-name">{shopName}</span>
          <span className="worker-role-label">{roleLabel}</span>
        </div>
        <div
          aria-label={`Shop status: ${sessionLabel}`}
          className="worker-header-status"
          role="status"
        >
          <span className="worker-session-dot" />
          <span>{sessionLabel}</span>
        </div>
        <div
          aria-label={`Connection: ${connectionLabel}`}
          className={`worker-connection worker-connection-${connection}`}
          role="status"
        >
          <ConnectionIcon aria-hidden="true" size={18} />
          <span>{connectionLabel}</span>
        </div>
      </header>

      <div className="worker-layout">
        <nav aria-label="Worker navigation" className="worker-navigation">
          <Link
            aria-current={saleActive || expenseActive ? undefined : 'page'}
            className="worker-nav-link"
            to="/worker"
          >
            <House aria-hidden="true" size={20} />
            <span>Home</span>
          </Link>
          {saleEnabled ? (
            <Link
              aria-current={saleActive ? 'page' : undefined}
              className="worker-nav-link"
              to="/worker/sale"
            >
              <ShoppingCart aria-hidden="true" size={20} />
              <span>New sale</span>
            </Link>
          ) : (
            <button
              aria-describedby="worker-sale-nav-help"
              className="worker-nav-link worker-nav-disabled"
              disabled
              title={saleUnavailableReason}
              type="button"
            >
              <ShoppingCart aria-hidden="true" size={20} />
              <span>New sale</span>
            </button>
          )}
          {!saleEnabled && (
            <span className="sr-only" id="worker-sale-nav-help">
              {saleUnavailableReason}
            </span>
          )}
          {expenseEnabled ? (
            <Link
              aria-current={expenseActive ? 'page' : undefined}
              className="worker-nav-link"
              to="/worker/expense"
            >
              <HandCoins aria-hidden="true" size={20} />
              <span>Record expense</span>
            </Link>
          ) : (
            <button
              aria-describedby="worker-expense-nav-help"
              className="worker-nav-link worker-nav-disabled"
              disabled
              title={expenseUnavailableReason}
              type="button"
            >
              <HandCoins aria-hidden="true" size={20} />
              <span>Record expense</span>
            </button>
          )}
          {!expenseEnabled && (
            <span className="sr-only" id="worker-expense-nav-help">
              {expenseUnavailableReason}
            </span>
          )}
          {repaymentEnabled ? (
            <Link
              aria-current={repaymentActive ? 'page' : undefined}
              className="worker-nav-link"
              to="/worker/repayment"
            >
              <HandCoins aria-hidden="true" size={20} />
              <span>Record credit repayment</span>
            </Link>
          ) : (
            <button
              aria-describedby="worker-repayment-nav-help"
              className="worker-nav-link worker-nav-disabled"
              disabled
              title={repaymentUnavailableReason}
              type="button"
            >
              <HandCoins aria-hidden="true" size={20} />
              <span>Record credit repayment</span>
            </button>
          )}
          {!repaymentEnabled && (
            <span className="sr-only" id="worker-repayment-nav-help">
              {repaymentUnavailableReason}
            </span>
          )}
          <Link
            aria-current={refundsActive ? 'page' : undefined}
            className="worker-nav-link"
            to="/worker/refunds"
          >
            <RotateCcw aria-hidden="true" size={20} />
            <span>Authorized refunds</span>
          </Link>
          <Link
            aria-current={customerRegistrationActive ? 'page' : undefined}
            className="worker-nav-link"
            to="/worker/register-customer"
          >
            <UserRound aria-hidden="true" size={20} />
            <span>Register Customer</span>
          </Link>
          <WorkerAccountAccess label="Account" />
        </nav>
        <main className="worker-main">{children}</main>
      </div>
    </div>
  );
}
