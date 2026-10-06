import { useShopSession, type SessionAction } from '../../features/sessions/useShopSession';
import { CatalogueWorkspace } from '../../features/catalogue/CatalogueWorkspace';

export default function WorkerHomePage() {
  const session = useShopSession();
  const action: SessionAction | null = !session.session
    ? 'open'
    : session.session.state === 'open'
      ? 'activate'
      : session.session.state === 'active'
        ? 'begin_closing'
        : session.session.state === 'closing'
          ? 'resume'
          : null;
  const label =
    action === 'open'
      ? 'Open shop'
      : action === 'activate'
        ? 'Start trading'
        : action === 'begin_closing'
          ? 'Begin closing'
          : action === 'resume'
            ? 'Resume trading'
            : null;
  return (
    <section className="placeholder">
      <p>WORKER SURFACE</p>
      <h1>Shop session</h1>
      {!session.isOnline && (
        <p role="status">Offline. Showing last known session state; actions are disabled.</p>
      )}
      {session.stale && session.isOnline && (
        <p role="status">Showing last known session state. Reconnect or refresh to verify.</p>
      )}
      {session.loading ? (
        <p role="status">Loading session…</p>
      ) : session.session ? (
        <>
          <p>
            State: <strong>{session.session.state}</strong>
          </p>
          <p>Business date: {session.session.businessDate}</p>
        </>
      ) : (
        <p>No open session.</p>
      )}
      {label && (
        <button
          disabled={session.loading || !session.isOnline || session.stale || session.busy}
          onClick={() => session.run(action!)}
        >
          {label}
        </button>
      )}
      {session.session?.state === 'closing' && (
        <button
          disabled={session.loading || !session.isOnline || session.stale || session.busy}
          onClick={() => session.run('close')}
        >
          Close shop
        </button>
      )}
      {session.error && <p role="alert">{session.error}</p>}
      <h2>Session history</h2>
      <ol>
        {session.history.map((row) => (
          <li key={row.id}>
            {row.from_state ?? 'New'} → {row.to_state}
          </li>
        ))}
      </ol>
      <CatalogueWorkspace owner={false} />
    </section>
  );
}
