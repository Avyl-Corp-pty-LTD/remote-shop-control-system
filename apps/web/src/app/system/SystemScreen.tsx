import { useId, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Compass, LifeBuoy, LoaderCircle, ShieldAlert, TriangleAlert, WifiOff } from 'lucide-react';
import '../../styles/luna-system.css';

/**
 * The one frame every LUNA system screen uses: the LUNA brand mark over the LUNA background, and a
 * rounded translucent grey panel with a title, a short message and safe actions.
 *
 * It is deliberately independent of authentication, shop data and any API read, so it can render before
 * access has been established and never exposes a shop name, a person or any operational data.
 *
 * Presets below cover the states the app can be in outside an ordinary Owner or Worker page.
 */

export type SystemTone = 'busy' | 'info' | 'warning' | 'error';

type SystemScreenProps = {
  readonly title: string;
  readonly message?: ReactNode;
  readonly tone?: SystemTone;
  readonly icon?: ReactNode;
  /** Buttons or links (SystemButton / SystemLink). */
  readonly actions?: ReactNode;
  /** Extra content inside the panel, such as a list of saved items. */
  readonly children?: ReactNode;
};

export function Spinner({ size = 26 }: { readonly size?: number }) {
  return <LoaderCircle aria-hidden="true" className="luna-system-spin" size={size} />;
}

export function SystemScreen({
  title,
  message,
  tone = 'info',
  icon,
  actions,
  children,
}: SystemScreenProps) {
  const titleId = useId();
  // Busy screens announce themselves politely; failures are announced as alerts. The role sits on the
  // message so a screen reader reads the reason, not the whole panel and its buttons.
  const messageRole = tone === 'error' ? 'alert' : tone === 'busy' ? 'status' : undefined;
  return (
    <div className="luna-system-page">
      <header className="luna-system-brand">
        <img src="/brand/luna/luna-symbol.png" alt="" />
        <span>LUNA</span>
      </header>
      <section
        aria-busy={tone === 'busy' ? true : undefined}
        aria-labelledby={titleId}
        className="luna-system-card"
        data-tone={tone}
      >
        {icon ? (
          <div aria-hidden="true" className="luna-system-icon">
            {icon}
          </div>
        ) : null}
        <h1 id={titleId}>{title}</h1>
        {message ? <p role={messageRole}>{message}</p> : null}
        {children ? <div className="luna-system-extra">{children}</div> : null}
        {actions ? <div className="luna-system-actions">{actions}</div> : null}
      </section>
    </div>
  );
}

export function SystemButton({
  children,
  onClick,
  quiet = false,
}: {
  readonly children: ReactNode;
  readonly onClick: () => void;
  readonly quiet?: boolean;
}) {
  return (
    <button
      className={quiet ? 'luna-system-button luna-system-button-quiet' : 'luna-system-button'}
      onClick={onClick}
      type="button"
    >
      {children}
    </button>
  );
}

export function SystemLink({
  children,
  to,
  quiet = false,
  state,
}: {
  readonly children: ReactNode;
  readonly to: string;
  readonly quiet?: boolean;
  readonly state?: unknown;
}) {
  return (
    <Link
      className={quiet ? 'luna-system-button luna-system-button-quiet' : 'luna-system-button'}
      state={state}
      to={to}
    >
      {children}
    </Link>
  );
}

// ---------------------------------------------------------------------------
// Presets

/** Genuine application start-up (the shop tablet or browser is getting LUNA ready). */
export function StartupScreen({
  title = 'Starting LUNA…',
  message = 'Getting things ready.',
}: {
  readonly title?: string;
  readonly message?: ReactNode;
}) {
  return <SystemScreen icon={<Spinner />} message={message} title={title} tone="busy" />;
}

/** Shown while the app checks the sign-in and the signed-in account's shop access. */
export function AuthLoadingScreen() {
  return (
    <SystemScreen
      icon={<Spinner />}
      message="Preparing your LUNA workspace."
      title="Checking your access…"
      tone="busy"
    />
  );
}

/** Full-screen while a route's code loads and no shell is on screen yet. */
export function PageLoadingScreen() {
  return (
    <SystemScreen icon={<Spinner />} message="One moment." title="Opening LUNA…" tone="busy" />
  );
}

/** Compact in-shell loading: the Owner or Worker navigation stays on screen around it. */
export function PageLoading({ label = 'Loading…' }: { readonly label?: string }) {
  return (
    <div className="luna-page-loading" role="status">
      <Spinner size={22} />
      <span>{label}</span>
    </div>
  );
}

/** A connection is needed for what the person is trying to do, or could not be confirmed. */
export function OfflineScreen({
  title,
  message,
  actions,
  children,
}: {
  readonly title: string;
  readonly message: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <SystemScreen
      actions={actions}
      icon={<WifiOff size={24} />}
      message={message}
      title={title}
      tone="warning"
    >
      {children}
    </SystemScreen>
  );
}

/** Something failed. Say what the person can safely do next. */
export function ErrorScreen({
  title,
  message,
  actions,
  children,
}: {
  readonly title: string;
  readonly message: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <SystemScreen
      actions={actions}
      icon={<TriangleAlert size={24} />}
      message={message}
      title={title}
      tone="error"
    >
      {children}
    </SystemScreen>
  );
}

/** Access has ended or is not allowed. Never names a shop, a person or any data. */
export function AccessDeniedScreen({
  title,
  message,
  actions,
  children,
}: {
  readonly title: string;
  readonly message: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <SystemScreen
      actions={actions}
      icon={<ShieldAlert size={24} />}
      message={message}
      title={title}
      tone="warning"
    >
      {children}
    </SystemScreen>
  );
}

/** A route that does not exist. */
export function NotFoundScreen({ extraActions }: { readonly extraActions?: ReactNode }) {
  return (
    <SystemScreen
      actions={
        <>
          <SystemLink to="/">Go to LUNA home</SystemLink>
          {extraActions}
        </>
      }
      icon={<Compass size={24} />}
      message="That page does not exist, or the link is out of date."
      title="Page not found"
    />
  );
}

/** LUNA cannot establish the current account, shop or device context yet. */
export function RecoveryScreen({
  title,
  message,
  actions,
  busy = false,
  children,
}: {
  readonly title: string;
  readonly message: ReactNode;
  readonly actions?: ReactNode;
  readonly busy?: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <SystemScreen
      actions={actions}
      icon={busy ? <Spinner /> : <LifeBuoy size={24} />}
      message={message}
      title={title}
      tone={busy ? 'busy' : 'warning'}
    >
      {children}
    </SystemScreen>
  );
}
