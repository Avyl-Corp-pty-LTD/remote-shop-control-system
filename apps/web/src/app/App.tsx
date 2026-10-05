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
  const { access, retry, signOut, signOutError } = useAccess();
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
  const { access } = useAccess();
  if (
    access.kind === 'owner_ready' ||
    (access.kind === 'offline_unverified' && access.role === 'owner')
  ) {
    return <Navigate to="/owner" replace />;
  }
  if (
    access.kind === 'worker_ready' ||
    (access.kind === 'offline_unverified' && access.role === 'worker')
  ) {
    return <Navigate to="/worker" replace />;
  }
  if (
    access.kind === 'unauthenticated' ||
    access.kind === 'offline_blocked' ||
    access.kind === 'configuration_error'
  ) {
    return <Navigate to="/sign-in" replace />;
  }
  return <AccessMessage />;
}

function OwnerRoute() {
  const { access } = useAccess();
  if (access.kind === 'owner_ready') return <OwnerHomePage />;
  if (access.kind === 'offline_unverified' && access.role === 'owner') return <OwnerHomePage />;
  if (
    access.kind === 'worker_ready' ||
    (access.kind === 'offline_unverified' && access.role === 'worker')
  ) {
    return <Navigate to="/worker" replace />;
  }
  if (access.kind === 'unauthenticated' || access.kind === 'offline_blocked')
    return <Navigate to="/sign-in" replace />;
  return <AccessMessage />;
}

function WorkerRoute() {
  const { access } = useAccess();
  if (access.kind === 'worker_ready') return <WorkerHomePage />;
  if (access.kind === 'offline_unverified' && access.role === 'worker') return <WorkerHomePage />;
  if (
    access.kind === 'owner_ready' ||
    (access.kind === 'offline_unverified' && access.role === 'owner')
  ) {
    return <Navigate to="/owner" replace />;
  }
  if (access.kind === 'unauthenticated' || access.kind === 'offline_blocked')
    return <Navigate to="/sign-in" replace />;
  return <AccessMessage />;
}

function AppRoutes() {
  const { access, signOut, signOutError } = useAccess();
  const protectedAccess =
    access.kind === 'owner_ready' ||
    access.kind === 'worker_ready' ||
    access.kind === 'offline_unverified';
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
