import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  CircleAlert,
  CircleCheck,
  ClipboardCheck,
  CircleHelp,
  Clock,
  LoaderCircle,
  Menu,
  ShoppingCart,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { WorkerAccountAccess } from './WorkerAccountAccess';
import { workerDestinationFor, workerDestinations } from './worker-navigation';
import { useWorkerShellStatus, type WorkerSyncTone } from './useWorkerShellStatus';
import '../../styles/luna-worker.css';

export type { WorkerConnectionState } from './useWorkerShellStatus';

const lunaFullLogo = '/brand/luna/luna-full-logo.png';
const lunaSymbol = '/brand/luna/luna-symbol.png';

/**
 * `branded` pages (Home and the organising workspaces) sit on the LUNA ribbon artwork with
 * translucent panels. `task` pages (sales, counts, refunds, expenses, credit) keep a solid,
 * high-contrast surface so money and quantities stay easy to read.
 */
export type WorkerSurface = 'branded' | 'task';

const SYNC_ICON: Record<WorkerSyncTone, typeof Clock> = {
  clear: CircleCheck,
  pending: Clock,
  attention: CircleAlert,
  unknown: CircleHelp,
  checking: LoaderCircle,
};

function WorkerNavList({
  current,
  onNavigate,
}: {
  readonly current: string;
  readonly onNavigate?: () => void;
}) {
  return (
    <ul className="worker-nav-list">
      {workerDestinations.map(({ id, label, path, icon: Icon }) => (
        <li key={id}>
          <Link
            aria-current={current === id ? 'page' : undefined}
            className="worker-nav-link"
            onClick={onNavigate}
            to={path}
          >
            <Icon aria-hidden="true" className="worker-nav-icon" size={20} />
            <span>{label}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export function WorkerShell({
  children,
  surface = 'task',
}: {
  readonly children: ReactNode;
  readonly surface?: WorkerSurface;
}) {
  const location = useLocation();
  const status = useWorkerShellStatus();
  const current = workerDestinationFor(location.pathname);
  const drawer = useRef<HTMLDialogElement>(null);
  const drawerTrigger = useRef<HTMLButtonElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const ConnectionIcon = status.connection === 'offline' ? WifiOff : Wifi;
  const SyncIcon = status.sync.syncing ? LoaderCircle : SYNC_ICON[status.sync.tone];
  const closing = status.session.tone === 'closing';

  useEffect(() => {
    const dialog = drawer.current;
    if (!dialog) return;
    if (drawerOpen && !dialog.open) dialog.showModal?.();
    else if (!drawerOpen && dialog.open) dialog.close?.();
  }, [drawerOpen]);
  useEffect(() => {
    // The drawer is phone and portrait-tablet navigation; never leave it modal on a wide screen.
    const wide = drawerOpen ? window.matchMedia?.('(min-width: 900px)') : undefined;
    if (!wide) return;
    const onChange = () => {
      if (wide.matches) setDrawerOpen(false);
    };
    wide.addEventListener?.('change', onChange);
    return () => wide.removeEventListener?.('change', onChange);
  }, [drawerOpen]);

  function closeDrawer() {
    setDrawerOpen(false);
    requestAnimationFrame(() => drawerTrigger.current?.focus());
  }

  const sessionText = status.session.lastSaved
    ? `${status.session.label} (last saved)`
    : status.session.label;

  return (
    <div className="worker-app" data-surface={surface}>
      {surface === 'branded' ? <div aria-hidden="true" className="worker-backdrop" /> : null}
      <a className="worker-skip-link" href="#worker-main">
        Skip to content
      </a>
      <aside className="worker-sidebar">
        <Link className="worker-sidebar-brand" to="/worker">
          <img alt="LUNA home" height={519} src={lunaFullLogo} width={400} />
        </Link>
        <div className="worker-sidebar-identity">
          <span className="worker-shop-name" title={status.shopName}>
            {status.shopName}
          </span>
          <span className="worker-role-label">{status.roleLabel}</span>
        </div>
        <nav aria-label="Worker navigation" className="worker-navigation">
          <WorkerNavList current={current} />
        </nav>
        <div className="worker-sidebar-account">
          <WorkerAccountAccess label="Account" />
        </div>
      </aside>

      <div className="worker-frame">
        <header className="worker-header">
          <button
            aria-controls="worker-drawer"
            aria-expanded={drawerOpen}
            aria-haspopup="dialog"
            aria-label="Menu"
            className="worker-icon-button worker-menu-button"
            onClick={() => setDrawerOpen(true)}
            ref={drawerTrigger}
            type="button"
          >
            <Menu aria-hidden="true" size={22} />
          </button>
          <Link className="worker-header-brand" to="/worker">
            <img alt="LUNA home" height={384} src={lunaSymbol} width={274} />
          </Link>
          <div className="worker-header-identity">
            <span className="worker-shop-name" title={status.shopName}>
              {status.shopName}
            </span>
            <span className="worker-role-label">{status.roleLabel}</span>
          </div>
          <div className="worker-header-status">
            <span
              aria-label={`Shop status: ${sessionText}`}
              className={`worker-status-pill worker-session-${status.session.tone}`}
              role="status"
            >
              <span aria-hidden="true" className="worker-session-dot" />
              <span>{status.session.label}</span>
              {status.session.lastSaved ? (
                <span className="worker-status-note">last saved</span>
              ) : null}
            </span>
            <span
              aria-label={`Connection: ${status.connectionLabel}`}
              className={`worker-status-pill worker-connection worker-connection-${status.connection}`}
              role="status"
            >
              <ConnectionIcon aria-hidden="true" size={17} />
              <span>{status.connectionLabel}</span>
            </span>
            <Link
              aria-label={`Saved work on this tablet: ${status.sync.syncing ? 'syncing, ' : ''}${status.sync.label}. Open Saved work & sync.`}
              className={`worker-status-pill worker-sync worker-sync-${status.sync.tone}`}
              to="/worker/saved"
            >
              <SyncIcon
                aria-hidden="true"
                className={
                  status.sync.syncing || status.sync.tone === 'checking' ? 'worker-spin' : ''
                }
                size={17}
              />
              <span>{status.sync.syncing ? 'Syncing…' : status.sync.label}</span>
            </Link>
          </div>
          {closing ? (
            <Link className="worker-header-action" to="/worker/operations#closing">
              <ClipboardCheck aria-hidden="true" size={18} />
              <span>Resume closing</span>
            </Link>
          ) : current !== 'sale' ? (
            <Link className="worker-header-action" to="/worker/sale">
              <ShoppingCart aria-hidden="true" size={18} />
              <span>New Sale</span>
            </Link>
          ) : null}
        </header>
        <main className="worker-main" id="worker-main" tabIndex={-1}>
          {children}
        </main>
      </div>

      <dialog
        aria-label="Worker menu"
        className="worker-drawer"
        id="worker-drawer"
        onCancel={(event) => {
          event.preventDefault();
          closeDrawer();
        }}
        onClick={(event) => {
          // A click on the dialog box itself (outside the panel) is a backdrop click.
          if (event.target === event.currentTarget) closeDrawer();
        }}
        onClose={() => {
          if (drawerOpen) closeDrawer();
        }}
        ref={drawer}
      >
        {drawerOpen ? (
          <div className="worker-drawer-panel">
            <div className="worker-drawer-head">
              <img alt="LUNA" height={519} src={lunaFullLogo} width={400} />
              <button
                aria-label="Close menu"
                className="worker-icon-button"
                onClick={closeDrawer}
                type="button"
              >
                <X aria-hidden="true" size={22} />
              </button>
            </div>
            <div className="worker-drawer-identity">
              <span className="worker-shop-name">{status.shopName}</span>
              <span className="worker-role-label">
                {status.roleLabel} · {status.session.label}
              </span>
            </div>
            <nav aria-label="Worker menu navigation" className="worker-drawer-nav">
              <WorkerNavList current={current} onNavigate={closeDrawer} />
            </nav>
            <div className="worker-drawer-account">
              <WorkerAccountAccess label="Account" />
            </div>
          </div>
        ) : null}
      </dialog>
    </div>
  );
}
