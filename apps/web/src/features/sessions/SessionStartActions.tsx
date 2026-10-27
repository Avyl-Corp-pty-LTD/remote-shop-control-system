type SessionStartState = 'closed' | 'open' | 'active' | 'closing' | 'unavailable';

type SessionStartActionsProps = {
  readonly state: SessionStartState;
  readonly online: boolean;
  readonly busy: boolean;
  readonly error?: string | null;
  readonly onOpen: () => void;
  readonly onActivate: () => void;
};

export function SessionStartActions({
  state,
  online,
  busy,
  error,
  onOpen,
  onActivate,
}: SessionStartActionsProps) {
  if (state === 'active' || state === 'closing') return null;

  const canAct = online && !busy && state !== 'unavailable';
  const isClosed = state === 'closed';

  return (
    <section aria-labelledby="session-start-title" className="worker-expense-secondary-action">
      <div>
        <h2 id="session-start-title">
          {state === 'unavailable' ? 'Shop session' : isClosed ? 'Open the shop' : 'Start trading'}
        </h2>
        <p>
          {state === 'unavailable'
            ? 'Shop status is unavailable. Refresh the shop status before starting a session.'
            : isClosed
              ? 'The previous session is closed. Open a new session, then start trading.'
              : 'This session is open. Start trading when the shop is ready.'}
        </p>
        {!online && state !== 'unavailable' && (
          <p className="worker-muted">Connect to open or start a shop session.</p>
        )}
        {error && (
          <p role="alert" className="worker-field-error">
            {error}
          </p>
        )}
      </div>
      {state === 'closed' && (
        <button
          className="worker-button worker-button-primary"
          disabled={!canAct}
          onClick={onOpen}
          type="button"
        >
          {busy ? 'Opening session…' : 'Open shop session'}
        </button>
      )}
      {state === 'open' && (
        <button
          className="worker-button worker-button-primary"
          disabled={!canAct}
          onClick={onActivate}
          type="button"
        >
          {busy ? 'Starting trading…' : 'Start trading'}
        </button>
      )}
    </section>
  );
}
