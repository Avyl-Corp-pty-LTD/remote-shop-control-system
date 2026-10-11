import { Suspense, lazy } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AccessProvider } from '../auth/AccessProvider';
import { useAccess } from '../auth/useAccess';
import { UpdatePrompt } from './UpdatePrompt';

const SignInPage = lazy(() => import('../routes/auth/SignInPage'));
const OwnerHomePage = lazy(() => import('../routes/owner/OwnerHomePage'));
const WorkerHomePage = lazy(() => import('../routes/worker/WorkerHomePage'));

function LoadingPage() {
  return <p role="status">Checking your sign-in and shop access…</p>;
}

function AccessMessage() {
  const { access, retry, signOut, signOutError, startupState } = useAccess();
  const location = useLocation();
  if (access.kind === 'loading') return <LoadingPage />;
  if (access.kind === 'configuration_error') {
    return (
      <section className="placeholder">
        <h1>Configuration needed</h1>
        <p role="alert">{access.message}</p>
      </section>
    );
  }
  if (access.kind === 'revoked' || access.kind === 'no_active_membership') {
    return (
      <section className="placeholder">
        <h1>Shop access ended</h1>
        <p>Your account does not have an active shop membership.</p>
        <button onClick={() => void signOut()}>Return to sign in</button>
        {signOutError && <p role="alert">{signOutError}</p>}
      </section>
    );
  }
  if (access.kind === 'ambiguous') {
    return (
      <section className="placeholder">
        <h1>Shop access needs attention</h1>
        <p role="alert">
          More than one active membership was found. Access is paused until an administrator
          resolves it.
        </p>
        <button onClick={retry}>Try again</button>
        <button onClick={() => void signOut()}>Return to sign in</button>
        {signOutError && <p role="alert">{signOutError}</p>}
      </section>
    );
  }
  if (access.kind === 'account_changed') {
    return (
      <section className="placeholder">
        <h1>Verify this account online</h1>
        <p>Operational data stays hidden until this account's shop membership is verified.</p>
        <button onClick={retry}>Try again</button>
      </section>
    );
  }
  if (access.kind === 'needs_verification') {
    return (
      <section className="placeholder">
        <h1>Reconnect to verify shop access</h1>
        <p role="status">The offline authorization lease is unavailable or needs renewal.</p>
        <button onClick={retry}>Try again</button>
      </section>
    );
  }
  if (access.kind === 'local_state_incompatible') {
    return (
      <section className="placeholder">
        <h1>Local data needs recovery</h1>
        <p role="alert">This device's saved operation history cannot be used safely.</p>
      </section>
    );
  }
  if (access.kind === 'unsupported_browser') {
    return (
      <section className="placeholder">
        <h1>Use a supported browser</h1>
        <p role="alert">
          Worker operations require a current version of Chrome or Edge with browser coordination
          support. This browser is not enabled for offline work (
          {access.diagnostic ?? 'unsupported_browser'}).
        </p>
      </section>
    );
  }
  if (access.kind === 'app_update_required') {
    return (
      <section className="placeholder">
        <h1>Refresh this tab</h1>
        <p role="alert">AVYL was updated. Refresh this tab before continuing.</p>
      </section>
    );
  }
  if (access.kind === 'storage_unavailable') {
    return (
      <section className="placeholder">
        <h1>Local storage is unavailable</h1>
        <p role="alert">
          AVYL could not save durable shop data on this device. Reconnect or free storage, then try
          again.
        </p>
      </section>
    );
  }
  if (access.kind === 'fatal_startup_error') {
    return (
      <section className="placeholder">
        <h1>Startup could not complete</h1>
        <p role="alert">Shop access is paused. Try again or sign out.</p>
        <button onClick={retry}>Try again</button>
        <button onClick={() => void signOut()}>Sign out</button>
      </section>
    );
  }
  if (access.kind === 'offline_unverified') {
    return (
      <section className="placeholder">
        <h1>Offline access</h1>
        <p>
          You are viewing the last verified {access.role} shell for shop {access.shopId}. Reconnect
          to verify current access. Data actions remain unavailable.
        </p>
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
        <h1>Sign-in needs attention</h1>
        <p role="alert">Authentication could not be restored. Sign in again when connected.</p>
        <Link to="/sign-in" state={{ from: location }}>
          Go to sign in
        </Link>
      </section>
    );
  }
  if (startupState === 'ACCOUNT_CHANGED') {
    return <p role="status">Verifying the changed account…</p>;
  }
  if (access.kind === 'retryable_error') {
    return (
      <section className="placeholder">
        <h1>Could not verify access</h1>
        <p role="alert">{access.message}</p>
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
  if (capabilities.canAccessOwnerOnlineRoutes) return <OwnerHomePage />;
  if (capabilities.canUseCachedWorkerShell) return <Navigate to="/worker" replace />;
  if (
    capabilities.canUseCachedWorkerShell ||
    (capabilities.canViewOperationalProjection && account?.role === 'worker')
  ) {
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
  return <AccessMessage />;
}

function AppRoutes() {
  const { capabilities, signOut, signOutError } = useAccess();
  const protectedAccess = capabilities.canViewOperationalProjection;
  return (
    <>
      <main className="app-shell">
        <header className="site-header">
          <Link to="/" className="brand">
            AVYL Digital Labs
          </Link>
          <span>Remote Shop Control</span>
          {protectedAccess && (
            <button className="quiet-button" onClick={() => void signOut()}>
              Sign out
            </button>
          )}
        </header>
        {signOutError && <p role="alert">{signOutError}</p>}
        <Suspense fallback={<LoadingPage />}>
          <Routes>
            {import.meta.env.VITE_AVYL_E2E === 'true' && (
              <Route path="/e2e-update/*" element={<div data-testid="e2e-update-shell" />} />
            )}
            <Route path="/" element={<HomeRedirect />} />
            <Route path="/sign-in" element={<SignInPage />} />
            <Route path="/owner/*" element={<OwnerRoute />} />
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
