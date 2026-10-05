import { useAccess } from '../../auth/useAccess';

export default function OwnerHomePage() {
  const { access } = useAccess();
  return (
    <section className="placeholder">
      <p>OWNER SURFACE</p>
      <h1>Owner home</h1>
      <p>
        {access.kind === 'offline_unverified'
          ? 'Offline shell from your last verified owner access. Reconnect to verify membership.'
          : 'The Owner Dashboard is not yet implemented.'}
      </p>
    </section>
  );
}
