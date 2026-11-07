import { Suspense, lazy, type ComponentType } from 'react';
import { Link, Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom';
import { AccessProvider } from '../auth/AccessProvider';
import { useAccess } from '../auth/useAccess';
import { WorkerAccountAccess } from '../routes/worker/WorkerAccountAccess';
import { WorkerStartupPage } from '../routes/worker/WorkerStartupPage';
import { UpdatePrompt } from './UpdatePrompt';
import { signOutAfterInspection } from './sign-out';

const SignInPage = lazy(() => import('../routes/auth/SignInPage'));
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
const WorkerEmergencyPage = lazy(() => import('../routes/worker/WorkerEmergencyPage'));
const WorkerSavedItemPage = lazy(() => import('../routes/worker/WorkerSavedItemPage'));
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
const OwnerFinancialPerformancePage = lazy(
  () => import('../routes/owner/OwnerFinancialPerformancePage'),
);
const OwnerFinancialPositionPage = lazy(() => import('../routes/owner/OwnerFinancialPositionPage'));
const OwnerShopAnalyticsPage = lazy(() => import('../routes/owner/OwnerShopAnalyticsPage'));
const OwnerReportsPage = lazy(() =>
  import('../routes/owner/OwnerPages').then((module) => ({ default: module.OwnerReportsPage })),
);
const OwnerCashPage = lazy(() =>
  import('../routes/owner/OwnerPages').then((module) => ({ default: module.OwnerCashPage })),
);
const OwnerStockDashboardPage = lazy(() =>
  import('../routes/owner/OwnerPages').then((module) => ({ default: module.OwnerStockRoutePage })),
);
const OwnerCreditPage = lazy(() =>
  import('../routes/owner/OwnerPages').then((module) => ({ default: module.OwnerCreditPage })),
);
const OwnerCustomersPage = lazy(() =>
  import('../routes/owner/OwnerPages').then((module) => ({ default: module.OwnerCustomersPage })),
);
const OwnerActivityPage = lazy(() =>
  import('../routes/owner/OwnerPages').then((module) => ({ default: module.OwnerActivityV2Page })),
);
const OwnerCataloguePage = lazy(() =>
  import('../routes/owner/OwnerPages').then((module) => ({ default: module.OwnerCataloguePage })),
);

function LoadingPage() {
  return <p role="status">Checking your sign-in and shop access…</p>;
}

function AccessMessage() {
  const { access, retry, startupState } = useAccess();
  const location = useLocation();
  if (access.kind === 'loading') return <LoadingPage />;
  if (access.kind === 'configuration_error') {
    return (
      <section className="placeholder">
        <h1>AVYL is not ready</h1>
        <p role="alert">Contact the shop Owner or support for help.</p>
      </section>
    );
  }
  if (access.kind === 'revoked' || access.kind === 'no_active_membership') {
    return (
      <section className="placeholder">
        <h1>Shop access ended</h1>
        <p>Shop access has been removed. Contact the Owner if this is unexpected.</p>
        <WorkerAccountAccess label="Return to sign in" />
      </section>
    );
  }
  if (access.kind === 'ambiguous') {
    return (
      <section className="placeholder">
        <h1>Shop access needs attention</h1>
        <p role="alert">Contact the Owner to restore access to this shop.</p>
        <button onClick={retry}>Try again</button>
        <WorkerAccountAccess label="Return to sign in" />
      </section>
    );
  }
  if (access.kind === 'account_changed') {
    return (
      <section className="placeholder">
        <h1>Checking this account</h1>
        <p>Wait while AVYL verifies access to this shop.</p>
        <button onClick={retry}>Try again</button>
      </section>
    );
  }
  if (access.kind === 'needs_verification') {
    return (
      <section className="placeholder">
        <h1>Internet needed to verify this tablet</h1>
        <p role="status">Connect to the internet, then try again.</p>
        <button onClick={retry}>Try again</button>
      </section>
    );
  }
  if (access.kind === 'local_state_incompatible') {
    return (
      <section className="placeholder">
        <h1>This tablet needs attention</h1>
        <p role="alert">
          AVYL cannot safely use the saved shop information. Contact the Owner or support.
        </p>
      </section>
    );
  }
  if (access.kind === 'unsupported_browser') {
    return (
      <section className="placeholder">
        <h1>AVYL needs Chrome on this tablet</h1>
        <p role="alert">Open AVYL in a supported version of Chrome to continue.</p>
      </section>
    );
  }
  if (access.kind === 'app_update_required') {
    return (
      <section className="placeholder">
        <h1>Update AVYL before continuing</h1>
        <p role="alert">Use the update button when it appears.</p>
      </section>
    );
  }
  if (access.kind === 'storage_unavailable') {
    return (
      <section className="placeholder">
        <h1>AVYL cannot safely save work on this tablet</h1>
        <p role="alert">Free space on this tablet or contact the Owner for help.</p>
      </section>
    );
  }
  if (access.kind === 'fatal_startup_error') {
    return (
      <section className="placeholder">
        <h1>Something went wrong starting AVYL</h1>
        <p role="alert">Try again. Your saved work remains on this tablet.</p>
        <button onClick={retry}>Try again</button>
        <WorkerAccountAccess label="Sign out" />
      </section>
    );
  }
  if (access.kind === 'offline_unverified') {
    return (
      <section className="placeholder">
        <h1>Internet needed to verify this tablet</h1>
        <p>Connect to the internet before continuing with shop work.</p>
      </section>
    );
  }
  if (access.kind === 'offline_blocked') {
    return (
      <section className="placeholder">
        <h1>Connect to sign in</h1>
        <p>A fresh sign-in needs an internet connection.</p>
      </section>
    );
  }
  if (access.kind === 'auth_failure') {
    return (
      <section className="placeholder">
        <h1>Please sign in again</h1>
        <p role="alert">Your saved work remains on this tablet.</p>
        <Link to="/sign-in" state={{ from: location }}>
          Go to sign in
        </Link>
      </section>
    );
  }
  if (startupState === 'ACCOUNT_CHANGED') {
    return <p role="status">Checking this account…</p>;
  }
  if (access.kind === 'retryable_error') {
    return (
      <section className="placeholder">
        <h1>Could not check shop access</h1>
        <p role="alert">Check the connection and try again.</p>
        <button onClick={retry}>Try again</button>
      </section>
    );
  }
  return <Navigate to="/sign-in" replace />;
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
    return <Navigate to="/sign-in" replace />;
  }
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
  const { capabilities, account, signOut, inspectSignOutWork, signOutError } = useAccess();
  const location = useLocation();
  const workerRoute = location.pathname.startsWith('/worker');
  const workerExperience =
    workerRoute || account?.role === 'worker' || capabilities.canUseCachedWorkerShell;
  const protectedAccess = capabilities.canViewOperationalProjection;
  // The LUNA Owner shell carries its own brand, account menu and sign-out.
  const ownerShellExperience =
    location.pathname.startsWith('/owner') && capabilities.canAccessOwnerOnlineRoutes;
  return (
    <>
      <main className={workerExperience ? 'app-shell app-shell-worker' : 'app-shell'}>
        {!workerExperience && (
          <>
            {!ownerShellExperience && (
              <header className="site-header">
                <Link to="/" className="brand">
                  AVYL Digital Labs
                </Link>
                <span>Remote Shop Control</span>
                {protectedAccess && (
                  <button
                    className="quiet-button"
                    onClick={() => void signOutAfterInspection(inspectSignOutWork, signOut)}
                  >
                    Sign out
                  </button>
                )}
              </header>
            )}
            {signOutError && <p role="alert">{signOutError}</p>}
          </>
        )}
        <Suspense fallback={<LoadingPage />}>
          <Routes>
            {import.meta.env.VITE_AVYL_E2E === 'true' && (
              <Route path="/e2e-update/*" element={<div data-testid="e2e-update-shell" />} />
            )}
            <Route path="/" element={<HomeRedirect />} />
            <Route path="/sign-in" element={<SignInPage />} />
            <Route path="/owner" element={<OwnerRoute />}>
              <Route element={<OwnerShell />}>
                <Route index element={<OwnerHomePage />} />
                <Route path="attention" element={<OwnerAttentionPage />} />
                <Route path="sales" element={<OwnerSalesPage />} />
                <Route path="reports/sale/:saleId" element={<OwnerSaleDetailPage />} />
                <Route path="refunds" element={<OwnerRefundPage />} />
                <Route path="reports" element={<OwnerReportsPage />} />
                <Route path="financial-performance" element={<OwnerFinancialPerformancePage />} />
                <Route path="financial-position" element={<OwnerFinancialPositionPage />} />
                <Route path="analytics" element={<OwnerShopAnalyticsPage />} />
                <Route path="cash" element={<OwnerCashPage />} />
                <Route path="stock" element={<OwnerStockDashboardPage />} />
                <Route path="credit" element={<OwnerCreditPage />} />
                <Route path="customers" element={<OwnerCustomersPage />} />
                <Route path="activity" element={<OwnerActivityPage />} />
                <Route path="catalogue" element={<OwnerCataloguePage />} />
              </Route>
            </Route>
            <Route path="/worker/sale" element={<WorkerSaleRoute />} />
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
              element={<WorkerOnlineInventoryRoute page={WorkerReceivePage} />}
            />
            <Route
              path="/worker/emergency"
              element={<WorkerOnlineInventoryRoute page={WorkerEmergencyPage} />}
            />
            <Route
              path="/worker/saved/:operationId"
              element={<WorkerOnlineInventoryRoute page={WorkerSavedItemPage} />}
            />
            <Route path="/worker/*" element={<WorkerRoute />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </main>
      <UpdatePrompt />
    </>
  );
}

export function App() {
  return (
    <AccessProvider>
      <AppRoutes />
    </AccessProvider>
  );
}
