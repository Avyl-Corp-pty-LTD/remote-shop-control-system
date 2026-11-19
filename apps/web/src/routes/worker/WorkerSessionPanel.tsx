import { Banknote, ClipboardCheck, Landmark, PackageSearch } from 'lucide-react';
import { Link } from 'react-router-dom';
import { SessionStartActions } from '../../features/sessions/SessionStartActions';
import type { useShopSession } from '../../features/sessions/useShopSession';

type ShopSession = ReturnType<typeof useShopSession>;

/**
 * The one session control for the Worker, shown on Home and in Operations. It only ever offers the
 * transition the authoritative session state allows: open, start trading, start closing (active,
 * online, freshly read) or resume the closing already in progress. Resuming is navigation only, so
 * it never starts a second closing attempt or resets a count, and it shows no expected amounts.
 */
export function WorkerSessionPanel({
  session,
  startupState,
  role,
  variant,
}: {
  readonly session: ShopSession;
  readonly startupState: string;
  readonly role: string | null | undefined;
  readonly variant: 'home' | 'operations';
}) {
  if (role !== 'worker') return null;
  const state = session.session?.state;
  const online = startupState === 'ONLINE_READY';
  const fresh = !session.stale && !session.loading;
  const startState =
    session.loading || session.stale
      ? 'unavailable'
      : state === 'open' || state === 'active' || state === 'closing'
        ? state
        : 'closed';

  async function openShopSession() {
    try {
      await session.runAsync('open');
    } catch {
      // The session hook exposes the canonical action error for this panel.
    }
  }

  async function startShopTrading() {
    if (!session.session) return;
    try {
      await session.runAsync('activate', session.session.id);
    } catch {
      // The session hook exposes the canonical action error for this panel.
    }
  }

  if (state === 'closing') {
    const canContinue = online && !session.stale;
    return (
      <section
        aria-labelledby={`worker-closing-${variant}-title`}
        className="worker-luna-session worker-luna-session-closing"
        id={variant === 'operations' ? 'closing' : undefined}
      >
        <div className="worker-luna-session-head">
          <span aria-hidden="true" className="worker-luna-session-icon">
            <ClipboardCheck size={24} />
          </span>
          <div>
            <p className="worker-eyebrow">CLOSING MODE</p>
            <h2 id={`worker-closing-${variant}-title`}>
              {variant === 'home' ? 'Resume closing' : 'Closing in progress'}
            </h2>
            <p>
              {canContinue
                ? 'Sales are paused. Count the stock, then count the cash and close. Your counts so far are kept. Expected amounts stay hidden until each count is confirmed.'
                : session.stale
                  ? 'Closing is in progress (last saved status). Connect and refresh the shop status to continue counting.'
                  : 'Closing is in progress. Connect to the internet to continue counting.'}
            </p>
          </div>
          {variant === 'home' && canContinue ? (
            <Link
              className="worker-button worker-button-primary worker-luna-session-cta"
              to="/worker/operations#closing"
            >
              Resume closing
            </Link>
          ) : null}
        </div>
        {canContinue ? (
          <ol className="worker-luna-closing-steps">
            <li>
              <Link className="worker-luna-closing-step" to="/worker/stock-count">
                <PackageSearch aria-hidden="true" size={20} />
                <span>
                  <strong>Count stock</strong>
                  <span>Count what you can see. Expected stock stays hidden.</span>
                </span>
              </Link>
            </li>
            <li>
              <Link className="worker-luna-closing-step" to="/worker/cash-count">
                <Banknote aria-hidden="true" size={20} />
                <span>
                  <strong>Count cash and close</strong>
                  <span>Count the cash in the shop. Expected cash stays hidden.</span>
                </span>
              </Link>
            </li>
            <li>
              <Link className="worker-luna-closing-step" to="/worker/cash-deposits">
                <Landmark aria-hidden="true" size={20} />
                <span>
                  <strong>Bank deposit custody</strong>
                  <span>Only when cash is physically handed over.</span>
                </span>
              </Link>
            </li>
          </ol>
        ) : null}
      </section>
    );
  }

  if (state === 'active' && fresh) {
    return (
      <section
        aria-labelledby={`worker-close-mode-${variant}-title`}
        className="worker-luna-session"
        id={variant === 'operations' ? 'closing' : undefined}
      >
        <div className="worker-luna-session-head">
          <span aria-hidden="true" className="worker-luna-session-icon">
            <ClipboardCheck size={24} />
          </span>
          <div>
            <p className="worker-eyebrow">SHOP SESSION</p>
            <h2 id={`worker-close-mode-${variant}-title`}>Closing Mode</h2>
            <p>
              {online
                ? 'Pause shop activity and count stock and cash before closing.'
                : 'Connect to the internet before starting to close.'}
            </p>
            {session.error ? (
              <p className="worker-field-error" role="alert">
                {session.error}
              </p>
            ) : null}
          </div>
          <button
            className="worker-button worker-button-secondary worker-luna-session-cta"
            disabled={session.busy || !online}
            onClick={() => session.run('begin_closing')}
            type="button"
          >
            Start closing
          </button>
        </div>
      </section>
    );
  }

  if (state === 'active') {
    // Active but stale: never offer a transition from a status that may be out of date.
    return (
      <section aria-labelledby={`worker-session-${variant}-title`} className="worker-luna-session">
        <div className="worker-luna-session-head">
          <div>
            <p className="worker-eyebrow">SHOP SESSION</p>
            <h2 id={`worker-session-${variant}-title`}>Shop open (last saved)</h2>
            <p>Connect and refresh the shop status before starting to close.</p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <div className="worker-luna-session-start">
      <SessionStartActions
        busy={session.busy || session.loading}
        error={session.error}
        onActivate={() => void startShopTrading()}
        onOpen={() => void openShopSession()}
        online={session.isOnline}
        state={startState}
      />
    </div>
  );
}
