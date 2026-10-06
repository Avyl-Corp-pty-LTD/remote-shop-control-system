import { useShopSession } from '../../features/sessions/useShopSession';
import { CatalogueWorkspace } from '../../features/catalogue/CatalogueWorkspace';

export default function OwnerHomePage() {
  const session = useShopSession();
  return (
    <section className="placeholder">
      <p>OWNER SURFACE</p>
      <h1>Owner home</h1>
      <h2>Current shop session</h2>
      {!session.isOnline && (
        <p role="status">Offline. Showing last known session state; reconnect to verify.</p>
      )}
      {session.session ? (
        <>
          <p>
            State: <strong>{session.session.state}</strong>
          </p>
          <p>Business date: {session.session.businessDate}</p>
        </>
      ) : (
        <p>{session.loading ? 'Loading session…' : 'No open session.'}</p>
      )}
      <h2>Session history</h2>
      <ol>
        {session.history.map((row) => (
          <li key={row.id}>
            {row.from_state ?? 'New'} → {row.to_state} · {new Date(row.changed_at).toLocaleString()}
          </li>
        ))}
      </ol>
      <CatalogueWorkspace owner />
    </section>
  );
}
