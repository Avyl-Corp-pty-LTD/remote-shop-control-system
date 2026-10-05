import { useAccess } from '../../auth/useAccess';

export default function WorkerHomePage() {
  const { access } = useAccess();
  return (
    <section className="placeholder">
      <p>WORKER SURFACE</p>
      <h1>Worker home</h1>
      <p>
        {access.kind === 'offline_unverified'
          ? 'Offline shell from your last verified worker access. Reconnect to verify membership.'
          : 'The Worker App is not yet implemented.'}
      </p>
    </section>
  );
}
