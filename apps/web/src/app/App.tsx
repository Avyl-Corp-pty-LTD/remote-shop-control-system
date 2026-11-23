import { Suspense, lazy, type ComponentType } from 'react';
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { AccessProvider } from '../auth/AccessProvider';
import { useAccess } from '../auth/useAccess';
import { WorkerAccountAccess } from '../routes/worker/WorkerAccountAccess';
import { WorkerStartupPage } from '../routes/worker/WorkerStartupPage';
import { UpdatePrompt } from './UpdatePrompt';

import {
  AccessDeniedScreen,
  AuthLoadingScreen,
  ErrorScreen,
  NotFoundScreen,
  OfflineScreen,
  PageLoadingScreen,
  RecoveryScreen,
  SystemButton,
  SystemLink,
} from './system/SystemScreen';
import { RoutedErrorBoundary } from './system/AppErrorBoundary';

const SignInPage = lazy(() => import('../routes/auth/SignInPage'));
const FirstRunEntry = lazy(() =>
  import('../routes/setup/FirstRunPages').then((module) => ({ default: module.FirstRunEntry })),
);
const FirstShopSetupPage = lazy(() =>
  import('../routes/setup/FirstRunPages').then((module) => ({
    default: module.FirstShopSetupPage,
  })),
);
const AuthCallbackPage = lazy(() =>
  import('../routes/setup/FirstRunPages').then((module) => ({ default: module.AuthCallbackPage })),
);
const WorkerInvitationPage = lazy(() =>
  import('../routes/setup/FirstRunPages').then((module) => ({
    default: module.WorkerInvitationPage,
  })),
);
const OwnerWorkersPage = lazy(() => import('../routes/owner/OwnerWorkersPage'));
const OwnerSettingsPage = lazy(() => import('../routes/owner/OwnerSettingsPage'));
const ShopNameSettings = lazy(() =>
  import('../routes/owner/OwnerSettingsPage').then((module) => ({
    default: module.ShopNameSettings,
  })),
);
const WorkerHomePage = lazy(() => import('../routes/worker/WorkerHomePage'));
const WorkerSalePage = lazy(() => import('../routes/worker/WorkerSalePage'));
const WorkerCustomerRegistrationPage = lazy(
  () => import('../routes/worker/WorkerCustomerRegistrationPage'),
);
const WorkerExpensePage = lazy(() => import('../routes/worker/WorkerExpensePage'));
const WorkerCreditRepaymentPage = lazy(() => import('../routes/worker/WorkerCreditRepaymentPage'));
const WorkerRefundPage = lazy(() => import('../routes/worker/WorkerRefundPage'));
const WorkerStockPage = lazy(() => import('../routes/worker/WorkerStockPage'));
const WorkerStockCountPage = lazy(() => import('../routes/worker/WorkerStockCountPage'));
const WorkerCashCountPage = lazy(() => import('../routes/worker/WorkerCashCountPage'));
const WorkerCashDepositPage = lazy(() => import('../routes/worker/WorkerCashDepositPage'));
const WorkerReceivePage = lazy(() => import('../routes/worker/WorkerReceivePage'));
const WorkerReceiveStockPage = lazy(() => import('../routes/worker/WorkerReceiveStockPage'));
const WorkerEmergencyPage = lazy(() => import('../routes/worker/WorkerEmergencyPage'));
const WorkerSavedItemPage = lazy(() => import('../routes/worker/WorkerSavedItemPage'));
const WorkerCustomersPage = lazy(() => import('../routes/worker/WorkerCustomersPage'));
const WorkerOperationsPage = lazy(() => import('../routes/worker/WorkerOperationsPage'));
const WorkerSavedWorkPage = lazy(() => import('../routes/worker/WorkerSavedWorkPage'));
const WorkerPastSalesPage = lazy(() => import('../routes/worker/WorkerPastSalesPage'));
const OwnerShell = lazy(() =>
  import('../routes/owner/OwnerShell').then((module) => ({ default: module.OwnerShell })),
);
const OwnerHomePage = lazy(() => import('../routes/owner/OwnerPages'));
const OwnerAttentionPage = lazy(() =>
  import('../routes/owner/OwnerPages').then((module) => ({ default: module.OwnerAttentionPage })),
);
const OwnerSalesPage = lazy(() =>
  import('../routes/owner/OwnerPages').then((module) => ({ default: module.OwnerSalesPage })),
);
const OwnerSaleDetailPage = lazy(() =>
  import('../routes/owner/OwnerPages').then((module) => ({ default: module.OwnerSaleDetailPage })),
);
const OwnerRefundPage = lazy(() => import('../routes/owner/OwnerRefundPage'));
const OwnerFinancialPositionPage = lazy(() => import('../routes/owner/OwnerFinancialPositionPage'));
const OwnerReportsPage = lazy(() =>
  import('../routes/owner/OwnerPages').then((module) => ({ default: module.OwnerReportsPage })),
);
const OwnerCashPage = lazy(() => import('../routes/owner/OwnerCashWorkspace'));
const CashOverviewSection = lazy(() =>
  import('../routes/owner/OwnerCashWorkspace').then((module) => ({
    default: module.CashOverviewSection,
  })),
);
const CashMovementsSection = lazy(() =>
  import('../routes/owner/OwnerCashWorkspace').then((module) => ({
    default: module.CashMovementsSection,
  })),
);
const CashReconciliationSection = lazy(() =>
  import('../routes/owner/OwnerCashWorkspace').then((module) => ({
    default: module.CashReconciliationSection,
  })),
);
const CashHistorySection = lazy(() =>
  import('../routes/owner/OwnerCashWorkspace').then((module) => ({
    default: module.CashHistorySection,
  })),
);
const OwnerStockDashboardPage = lazy(() =>
  import('../routes/owner/OwnerPages').then((module) => ({ default: module.OwnerStockRoutePage })),
);
const OwnerCreditCustomersPage = lazy(() => import('../routes/owner/OwnerCreditCustomersPage'));
const CreditOverviewSection = lazy(() =>
  import('../routes/owner/OwnerCreditCustomersPage').then((module) => ({
    default: module.CreditOverviewSection,
  })),
);
const CreditPortfolioSection = lazy(() =>
  import('../routes/owner/OwnerCreditCustomersPage').then((module) => ({
    default: module.CreditPortfolioSection,
  })),
);
const OwnerCustomersSection = lazy(() =>
  import('../routes/owner/OwnerPages').then((module) => ({
    default: module.OwnerCustomersSection,
  })),
);
const OwnerActivityPage = lazy(() =>
  import('../routes/owner/OwnerActivityWorkspace').then((module) => ({
    default: module.OwnerActivityV2Page,
  })),
);
const OwnerCataloguePage = lazy(() =>
  import('../routes/owner/OwnerPages').then((module) => ({ default: module.OwnerCataloguePage })),
);

function AccessMessage() {
  const { access, retry, startupState } = useAccess();
  const location = useLocation();
  const tryAgain = <SystemButton onClick={retry}>Try again</SystemButton>;
  if (access.kind === 'loading') return <AuthLoadingScreen />;
  if (access.kind === 'configuration_error') {
    return (
      <ErrorScreen
        message="Contact the shop Owner or support for help."
        title="LUNA is not ready"
      />
    );
  }
  if (access.kind === 'revoked' || access.kind === 'no_active_membership') {
    return (
      <AccessDeniedScreen
        actions={<WorkerAccountAccess label="Return to sign in" />}
        message="Shop access has been removed. Contact the Owner if this is unexpected."
        title="Shop access ended"
      />
    );
  }
  if (access.kind === 'ambiguous') {
    return (
      <AccessDeniedScreen
        actions={
          <>
            {tryAgain}
            <WorkerAccountAccess label="Return to sign in" />
          </>
        }
        message="Contact the Owner to restore access to this shop."
        title="Shop access needs attention"
      />
    );
  }
  if (access.kind === 'account_changed') {
    return (
      <RecoveryScreen
        actions={tryAgain}
        message="Wait while LUNA verifies access to this shop."
        title="Checking this account"
      />
    );
  }
  if (
    access.kind === 'needs_verification' &&
    typeof navigator !== 'undefined' &&
    navigator.onLine
  ) {
    return (
      <ErrorScreen
        actions={tryAgain}
        message="The shop information did not load. Try again. If it keeps happening, contact support."
        title="LUNA could not finish checking this tablet"
      />
    );
  }
  if (access.kind === 'needs_verification') {
    return (
      <OfflineScreen
        actions={tryAgain}
        message="Connect to the internet, then try again."
        title="Internet needed to verify this tablet"
      />
    );
  }
  if (access.kind === 'local_state_incompatible') {
    return (
      <ErrorScreen
        message="LUNA cannot safely use the saved shop information. Contact the Owner or support."
        title="This tablet needs attention"
      />
    );
  }
  if (access.kind === 'unsupported_browser') {
    return (
      <ErrorScreen
        message="Open LUNA in a supported version of Chrome to continue."
        title="LUNA needs Chrome on this tablet"
      />
    );
  }
  if (access.kind === 'app_update_required') {
    return (
      <RecoveryScreen
        message="Use the update button when it appears."
        title="Update LUNA before continuing"
      />
    );
  }
  if (access.kind === 'storage_unavailable') {
    return (
      <ErrorScreen
        message="Free space on this tablet or contact the Owner for help."
        title="LUNA cannot safely save work on this tablet"
      />
    );
  }
  if (access.kind === 'fatal_startup_error') {
    return (
      <ErrorScreen
        actions={
          <>
            {tryAgain}
            <WorkerAccountAccess label="Sign out" />
          </>
        }
        message="Try again. Your saved work remains on this tablet."
        title="Something went wrong starting LUNA"
      />
    );
  }
  if (access.kind === 'offline_unverified') {
    return (
      <OfflineScreen
        message="Connect to the internet before continuing with shop work."
        title="Internet needed to verify this tablet"
      />
    );
  }
  if (access.kind === 'offline_blocked') {
    return (
      <OfflineScreen
        message="A fresh sign-in needs an internet connection."
        title="Connect to sign in"
      />
    );
  }
  if (access.kind === 'auth_failure') {
    return (
      <AccessDeniedScreen
        actions={
          <SystemLink state={{ from: location }} to="/sign-in">
            Go to sign in
          </SystemLink>
        }
        message="Your saved work remains on this tablet."
        title="Please sign in again"
      />
    );
  }
  if (startupState === 'ACCOUNT_CHANGED') {
    return (
      <RecoveryScreen
        busy
        message="Wait while LUNA verifies this account."
        title="Checking this account…"
      />
    );
  }
  if (access.kind === 'retryable_error') {
    return (
      <ErrorScreen
        actions={tryAgain}
        message="Check the connection and try again."
        title="Could not check shop access"
      />
    );
  }
  return <Navigate to="/sign-in" replace />;
}

/**
 * An unknown address. A signed-in person keeps the safe, inspected sign-out they had on every neutral
 * page; someone who is not signed in sees only the way home.
 */
function NotFoundRoute() {
  const { capabilities } = useAccess();
  return (
    <NotFoundScreen
      extraActions={
        capabilities.canViewOperationalProjection ? (
          <WorkerAccountAccess label="Sign out" />
        ) : undefined
      }
    />
  );
}

function HomeRedirect() {
  const { access, capabilities, account } = useAccess();
  if (capabilities.canAccessOwnerOnlineRoutes) {
    return <Navigate to="/owner" replace />;
  }
  if (
    capabilities.canUseCachedWorkerShell ||
    (capabilities.canViewOperationalProjection && account?.role === 'worker')
  ) {
    return <Navigate to="/worker" replace />;
  }
  if (access.kind === 'unauthenticated' || access.kind === 'configuration_error') {
    return <FirstRunEntry />;
  }
  if (access.kind === 'no_active_membership') return <FirstRunEntry />;
  return <AccessMessage />;
}

function OwnerRoute() {
  const { access, capabilities, account } = useAccess();
  if (capabilities.canAccessOwnerOnlineRoutes) return <Outlet />;
  if (capabilities.canUseCachedWorkerShell) return <Navigate to="/worker" replace />;
  if (capabilities.canViewOperationalProjection && account?.role === 'worker') {
    return <Navigate to="/worker" replace />;
  }
  if (access.kind === 'unauthenticated' || access.kind === 'offline_blocked')
    return <Navigate to="/sign-in" replace />;
  return <AccessMessage />;
}

function WorkerRoute() {
  const { access, capabilities, account } = useAccess();
  if (
    capabilities.canViewOperationalProjection &&
    (capabilities.canUseCachedWorkerShell || account?.role === 'worker')
  )
    return <WorkerHomePage />;
  if (capabilities.canAccessOwnerOnlineRoutes) {
    return <Navigate to="/owner" replace />;
  }
  if (access.kind === 'unauthenticated') return <Navigate to="/sign-in" replace />;
  return <WorkerStartupPage />;
}

function WorkerOnlineInventoryRoute({ page: Page }: { readonly page: ComponentType }) {
  const { access, capabilities, account } = useAccess();
  if (capabilities.canViewOperationalProjection && account?.role === 'worker') return <Page />;
  if (capabilities.canAccessOwnerOnlineRoutes) return <Navigate to="/owner" replace />;
  if (access.kind === 'unauthenticated') return <Navigate to="/sign-in" replace />;
  return <WorkerStartupPage />;
}

function WorkerSaleRoute() {
  const { access, capabilities, account } = useAccess();
  if (capabilities.canViewOperationalProjection && account?.role === 'worker')
    return <WorkerSalePage />;
  if (capabilities.canAccessOwnerOnlineRoutes) return <Navigate to="/owner" replace />;
  if (access.kind === 'unauthenticated') return <Navigate to="/sign-in" replace />;
  return <WorkerStartupPage />;
}

function WorkerCustomerRegistrationRoute() {
  const { access, capabilities, account } = useAccess();
  if (capabilities.canViewOperationalProjection && account?.role === 'worker')
    return <WorkerCustomerRegistrationPage />;
  if (capabilities.canAccessOwnerOnlineRoutes) return <Navigate to="/owner" replace />;
  if (access.kind === 'unauthenticated') return <Navigate to="/sign-in" replace />;
  return <WorkerStartupPage />;
}

function WorkerExpenseRoute() {
  const { access, capabilities, account } = useAccess();
  if (capabilities.canViewOperationalProjection && account?.role === 'worker')
    return <WorkerExpensePage />;
  if (capabilities.canAccessOwnerOnlineRoutes) return <Navigate to="/owner" replace />;
  if (access.kind === 'unauthenticated') return <Navigate to="/sign-in" replace />;
  return <WorkerStartupPage />;
}

function WorkerCreditRepaymentRoute() {
  const { access, capabilities, account } = useAccess();
  if (capabilities.canViewOperationalProjection && account?.role === 'worker')
    return <WorkerCreditRepaymentPage />;
  if (capabilities.canAccessOwnerOnlineRoutes) return <Navigate to="/owner" replace />;
  if (access.kind === 'unauthenticated') return <Navigate to="/sign-in" replace />;
  return <WorkerStartupPage />;
}

function AppRoutes() {
  const { capabilities, account, signOutError } = useAccess();
  const location = useLocation();
  const workerRoute = location.pathname.startsWith('/worker');
  const workerExperience =
    workerRoute || account?.role === 'worker' || capabilities.canUseCachedWorkerShell;
  return (
    <>
      {/* The Worker shell supplies the page's own <main>; a wrapper main would nest two. */}
      <div
        className={workerExperience ? 'app-shell app-shell-worker' : 'app-shell'}
        role={workerExperience ? undefined : 'main'}
      >
        {!workerExperience && signOutError && (
          <p className="luna-system-inline-alert" role="alert">
            {signOutError}
          </p>
        )}
        <Suspense fallback={<PageLoadingScreen />}>
          <Routes>
            {import.meta.env.VITE_AVYL_E2E === 'true' && (
              <Route path="/e2e-update/*" element={<div data-testid="e2e-update-shell" />} />
            )}
            <Route path="/" element={<HomeRedirect />} />
            <Route path="/sign-in" element={<SignInPage />} />
            <Route path="/auth/callback" element={<AuthCallbackPage />} />
            <Route path="/first-run/shop" element={<FirstShopSetupPage />} />
            <Route path="/worker/invitations" element={<WorkerInvitationPage />} />
            <Route path="/owner" element={<OwnerRoute />}>
              <Route
                path="financial-performance"
                element={<Navigate to="/owner?view=performance" replace />}
              />
              <Route path="analytics" element={<Navigate to="/owner?view=analytics" replace />} />
              <Route element={<OwnerShell />}>
                <Route index element={<OwnerHomePage />} />
                <Route path="attention" element={<OwnerAttentionPage />} />
                <Route path="sales" element={<OwnerSalesPage />} />
                <Route path="reports/sale/:saleId" element={<OwnerSaleDetailPage />} />
                <Route path="refunds" element={<OwnerRefundPage />} />
                <Route path="reports" element={<OwnerReportsPage />} />
                <Route path="financial-position" element={<OwnerFinancialPositionPage />} />
                <Route path="cash" element={<OwnerCashPage />}>
                  <Route index element={<Navigate to="overview" replace />} />
                  <Route path="overview" element={<CashOverviewSection />} />
                  <Route path="movements" element={<CashMovementsSection />} />
                  <Route path="reconciliation" element={<CashReconciliationSection />} />
                  <Route path="history" element={<CashHistorySection />} />
                  <Route path="*" element={<Navigate to="/owner/cash/overview" replace />} />
                </Route>
                <Route path="stock" element={<OwnerStockDashboardPage />} />
                <Route path="credit-customers" element={<OwnerCreditCustomersPage />}>
                  <Route index element={<Navigate to="overview" replace />} />
                  <Route path="overview" element={<CreditOverviewSection />} />
                  <Route path="customers" element={<OwnerCustomersSection />} />
                  <Route path="credit" element={<CreditPortfolioSection />} />
                </Route>
                {/* Customers and Credit became Credit Customers; old links keep their section. */}
                <Route
                  path="customers"
                  element={<Navigate to="/owner/credit-customers/customers" replace />}
                />
                <Route
                  path="credit"
                  element={<Navigate to="/owner/credit-customers/credit" replace />}
                />
                <Route path="activity" element={<OwnerActivityPage />} />
                <Route path="catalogue" element={<OwnerCataloguePage />} />
                <Route path="settings" element={<OwnerSettingsPage />}>
                  <Route index element={<Navigate to="shop" replace />} />
                  <Route path="shop" element={<ShopNameSettings />} />
                  <Route path="workers" element={<OwnerWorkersPage />} />
                </Route>
                {/* Worker management moved to Account → Settings; keep old bookmarks working. */}
                <Route path="workers" element={<Navigate to="/owner/settings/workers" replace />} />
              </Route>
            </Route>
            <Route path="/worker/sale" element={<WorkerSaleRoute />} />
            <Route
              path="/worker/past-sales"
              element={<WorkerOnlineInventoryRoute page={WorkerPastSalesPage} />}
            />
            <Route
              path="/worker/operations"
              element={<WorkerOnlineInventoryRoute page={WorkerOperationsPage} />}
            />
            <Route
              path="/worker/customers"
              element={<WorkerOnlineInventoryRoute page={WorkerCustomersPage} />}
            />
            <Route path="/worker/register-customer" element={<WorkerCustomerRegistrationRoute />} />
            <Route path="/worker/expense" element={<WorkerExpenseRoute />} />
            <Route path="/worker/repayment" element={<WorkerCreditRepaymentRoute />} />
            <Route
              path="/worker/refunds"
              element={<WorkerOnlineInventoryRoute page={WorkerRefundPage} />}
            />
            <Route
              path="/worker/stock"
              element={<WorkerOnlineInventoryRoute page={WorkerStockPage} />}
            />
            <Route
              path="/worker/stock-count"
              element={<WorkerOnlineInventoryRoute page={WorkerStockCountPage} />}
            />
            <Route
              path="/worker/cash-count"
              element={<WorkerOnlineInventoryRoute page={WorkerCashCountPage} />}
            />
            <Route
              path="/worker/cash-deposits"
              element={<WorkerOnlineInventoryRoute page={WorkerCashDepositPage} />}
            />
            <Route
              path="/worker/receive"
              element={<WorkerOnlineInventoryRoute page={WorkerReceiveStockPage} />}
            />
            {/* Earlier purchase orders can still be completed; no new orders exist. */}
            <Route
              path="/worker/receive-orders"
              element={<WorkerOnlineInventoryRoute page={WorkerReceivePage} />}
            />
            {/* Retired entries now lead to the one Receive stock screen. */}
            <Route
              path="/worker/receive-stock"
              element={<Navigate to="/worker/receive" replace />}
            />
            {/* Kept temporarily because this legacy writer records real cash/non-cash payments. */}
            <Route
              path="/worker/emergency"
              element={<WorkerOnlineInventoryRoute page={WorkerEmergencyPage} />}
            />
            <Route
              path="/worker/saved"
              element={<WorkerOnlineInventoryRoute page={WorkerSavedWorkPage} />}
            />
            <Route
              path="/worker/saved/:operationId"
              element={<WorkerOnlineInventoryRoute page={WorkerSavedItemPage} />}
            />
            <Route path="/worker/*" element={<WorkerRoute />} />
            {import.meta.env.VITE_AVYL_E2E === 'true' && (
              <Route path="/e2e-crash" element={<E2eCrash />} />
            )}
            <Route path="*" element={<NotFoundRoute />} />
          </Routes>
        </Suspense>
      </div>
      <UpdatePrompt />
    </>
  );
}

/** Browser-test only (VITE_AVYL_E2E): proves the error boundary shows the LUNA recovery screen. */
function E2eCrash(): never {
  throw new Error('e2e deliberate render failure');
}

export function App() {
  return (
    <RoutedErrorBoundary>
      <AccessProvider>
        <AppRoutes />
      </AccessProvider>
    </RoutedErrorBoundary>
  );
}
