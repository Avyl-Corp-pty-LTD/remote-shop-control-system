import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { UpdatePrompt } from './UpdatePrompt';

const SignInPage = lazy(() => import('../routes/auth/SignInPage'));
const OwnerHomePage = lazy(() => import('../routes/owner/OwnerHomePage'));
const WorkerHomePage = lazy(() => import('../routes/worker/WorkerHomePage'));

function LoadingPage() {
  return <p role="status">Loading page…</p>;
}

export function App() {
  return (
    <>
      <main className="app-shell">
        <header className="site-header">
          <a href="/sign-in" className="brand">
            AVYL Digital Labs
          </a>
          <span>Remote Shop Control</span>
        </header>
        <Suspense fallback={<LoadingPage />}>
          <Routes>
            <Route path="/sign-in" element={<SignInPage />} />
            <Route path="/owner/*" element={<OwnerHomePage />} />
            <Route path="/worker/*" element={<WorkerHomePage />} />
            <Route path="*" element={<Navigate to="/sign-in" replace />} />
          </Routes>
        </Suspense>
      </main>
      <UpdatePrompt />
    </>
  );
}
