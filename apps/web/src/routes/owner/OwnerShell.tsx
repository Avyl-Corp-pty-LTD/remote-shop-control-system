import { Suspense, useEffect, useRef, useState, type RefObject } from 'react';
import { PageLoading } from '../../app/system/SystemScreen';
import { Link, NavLink, Outlet, useLocation, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Bell, ChevronsLeft, ChevronsRight, Menu, RefreshCw, X } from 'lucide-react';
import { useAccess } from '../../auth/useAccess';
import { useOwnerRead } from './use-owner-read';
import { ownerDashboardReads } from '../../data/remote/owner-dashboard';
import { getSupabaseClient } from '../../data/remote/client';
import { ownerDashboardViewFor, ownerDashboardViews, ownerDestinations } from './owner-navigation';
import { OwnerSearch } from './OwnerSearch';
import { OwnerAccountActions, OwnerAccountMenu } from './OwnerAccountMenu';
import { OwnerTitleSlot } from './owner-title-slot';
import '../../styles/luna-owner.css';

const lunaFullLogo = '/brand/luna/luna-full-logo.png';
const lunaSymbol = '/brand/luna/luna-symbol.png';
const sidebarPreferenceKey = 'luna.owner.sidebar';

function readAttention(shopId: string) {
  const client = getSupabaseClient();
  if (client.kind !== 'ready') throw new Error('Attention is unavailable.');
  return ownerDashboardReads.attention(client.client, shopId, 5);
}

function actionCountCopy(count: number) {
  return `${count} attention ${count === 1 ? 'item' : 'items'}`;
}

type AttentionBadgeRead = {
  data?: { totals: { actionable: number } } | undefined;
  isError: boolean;
};

/** Canonical actionable count; a failed read shows "?" and never a false zero. */
function AttentionBadge({
  attention,
  hideZero = false,
}: {
  attention: AttentionBadgeRead;
  hideZero?: boolean;
}) {
  if (attention.isError)
    return (
      <span className="owner-nav-badge owner-nav-badge-unknown">
        <span aria-hidden="true">?</span>
        <span className="sr-only">Attention count unavailable</span>
      </span>
    );
  if (!attention.data) return null;
  const count = attention.data.totals.actionable;
  return (
    <span className={`owner-nav-badge${hideZero && count === 0 ? ' luna-badge-quiet' : ''}`}>
      <span aria-hidden="true">{count}</span>
      <span className="sr-only">{actionCountCopy(count)}</span>
    </span>
  );
}

function readSidebarPreference(): boolean {
  try {
    return window.localStorage.getItem(sidebarPreferenceKey) === 'expanded';
  } catch {
    return false;
  }
}

/**
 * True when the route rows, already shrunk to their minimum height, still do not fit the rail.
 * The list then scrolls inside the capsule. Measured rather than guessed from the window height,
 * so it stays right whatever the number of destinations.
 */
function useRailOverflow(list: RefObject<HTMLUListElement | null>) {
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const element = list.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const measure = () => setOverflow(element.scrollHeight > element.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [list]);
  return overflow;
}

/** Header tabs for the Home dashboard views; links, so each view has a stable URL. */
function DashboardViewTabs() {
  const [search] = useSearchParams();
  const current = ownerDashboardViewFor(search);
  return (
    <nav className="luna-view-tabs" aria-label="Dashboard views">
      <ul>
        {ownerDashboardViews.map(({ id, label, path, icon: Icon }) => (
          <li key={id}>
            <Link
              to={path}
              className="luna-view-tab"
              aria-current={id === current.id ? 'page' : undefined}
            >
              <Icon className="luna-view-tab-icon" aria-hidden="true" />
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The supplied LUNA background artwork (docs/luna brand), fixed behind every panel. */
function LunaBackdrop() {
  return <div className="luna-backdrop" aria-hidden="true" />;
}

export function OwnerShell() {
  const { account, capabilities } = useAccess();
  const queryClient = useQueryClient();
  const location = useLocation();
  const attention = useOwnerRead('attention', { limit: 5 }, readAttention);
  const drawerTrigger = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [expanded, setExpanded] = useState(readSidebarPreference);
  const [titleSlot, setTitleSlot] = useState<HTMLDivElement | null>(null);
  const home = location.pathname === '/owner';
  const railList = useRef<HTMLUListElement>(null);
  const railOverflow = useRailOverflow(railList);

  useEffect(() => {
    // A scrolling route list keeps the current destination in view.
    if (!railOverflow) return;
    railList.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView?.({ block: 'nearest' });
  }, [railOverflow, location.pathname]);

  useEffect(() => {
    const shopId = account?.shopId;
    const generation = account?.authGeneration;
    if (!shopId || generation == null || account?.role !== 'owner' || !capabilities.canSync) return;
    const clientState = getSupabaseClient();
    if (clientState.kind !== 'ready') return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let subscribed = false;
    const invalidate = () => {
      if (!live || !subscribed) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        // Effect cleanup flips `live` before removing the channel when shop/auth identity changes.
        // Query keys are also scoped to the captured shop and generation.
        if (!live) return;
        void Promise.all(
          [
            'session',
            'home',
            'cash',
            'attention',
            'stock',
            'sales',
            'reports-sales-v1',
            'financial-performance',
            'financial-position',
            'shop-analytics',
            'credit',
            'activity',
          ].map((module) =>
            queryClient.invalidateQueries(
              { queryKey: ['owner', shopId, generation, module] },
              { cancelRefetch: false },
            ),
          ),
        );
      }, 300);
    };
    const channel = clientState.client
      .channel(`owner-session-signals:${shopId}:${generation}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'shop_session_visibility_signals',
          filter: `shop_id=eq.${shopId}`,
        },
        () => invalidate(),
      )
      .subscribe((status) => {
        if (!live) return;
        if (status === 'SUBSCRIBED') {
          if (!subscribed) {
            subscribed = true;
            invalidate();
          }
        } else subscribed = false;
      });
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
      void clientState.client.removeChannel(channel);
    };
  }, [account?.authGeneration, account?.role, account?.shopId, capabilities.canSync, queryClient]);

  useEffect(() => {
    try {
      window.localStorage.setItem(sidebarPreferenceKey, expanded ? 'expanded' : 'collapsed');
    } catch {
      // The preference is a convenience; the sidebar still works without storage.
    }
  }, [expanded]);

  useEffect(() => {
    const dialog = drawer.current;
    if (!dialog) return;
    if (drawerOpen && !dialog.open) dialog.showModal?.();
    else if (!drawerOpen && dialog.open) dialog.close();
  }, [drawerOpen]);
  useEffect(() => {
    // The drawer is phone/tablet navigation; a modal left open on a wide screen would make
    // the page inert behind it.
    const wide = drawerOpen ? window.matchMedia?.('(min-width: 900px)') : undefined;
    if (!wide) return;
    const onChange = () => {
      if (wide.matches) setDrawerOpen(false);
    };
    wide.addEventListener('change', onChange);
    return () => wide.removeEventListener('change', onChange);
  }, [drawerOpen]);
  function closeDrawer() {
    setDrawerOpen(false);
    requestAnimationFrame(() => drawerTrigger.current?.focus());
  }

  const refresh = () =>
    void queryClient.invalidateQueries({
      queryKey: ['owner', account?.shopId, account?.authGeneration],
    });

  return (
    <div
      className="owner-shell"
      data-sidebar={expanded ? 'expanded' : 'collapsed'}
      data-route={home ? 'home' : 'page'}
    >
      <LunaBackdrop />
      <a className="luna-skip-link" href="#owner-main">
        Skip to content
      </a>
      <div className="luna-side">
        <Link to="/owner" className="luna-brand">
          <img src={lunaFullLogo} alt="LUNA home" width={400} height={519} />
        </Link>
        <nav
          className="owner-rail luna-rail"
          aria-label="Owner"
          data-overflow={railOverflow ? 'true' : undefined}
        >
          <button
            type="button"
            className="luna-rail-toggle"
            aria-expanded={expanded}
            aria-controls="luna-owner-nav-list"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? <ChevronsLeft aria-hidden="true" /> : <ChevronsRight aria-hidden="true" />}
            <span className="luna-nav-label">
              {expanded ? 'Collapse navigation' : 'Expand navigation'}
            </span>
          </button>
          <ul ref={railList} id="luna-owner-nav-list" className="luna-rail-list">
            {ownerDestinations.map(({ label, path, icon: Icon }) => (
              <li key={path}>
                <NavLink to={path} end={path === '/owner'} className="luna-rail-link">
                  <Icon className="luna-nav-icon" aria-hidden="true" />
                  <span className="luna-nav-label">{label}</span>
                  {label === 'Attention' && (
                    <>
                      {' '}
                      <AttentionBadge attention={attention} />
                    </>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <OwnerAccountMenu variant="side" />
      </div>
      <div className="luna-main">
        <header className="luna-header">
          <button
            ref={drawerTrigger}
            type="button"
            className="luna-icon-button luna-menu-button"
            aria-label="Menu"
            aria-haspopup="dialog"
            aria-expanded={drawerOpen}
            aria-controls="luna-owner-drawer"
            onClick={() => setDrawerOpen(true)}
          >
            <Menu aria-hidden="true" />
          </button>
          <Link to="/owner" className="luna-header-brand">
            <img src={lunaSymbol} alt="LUNA home" width={274} height={384} />
          </Link>
          {/* Home leads the row with its view tabs (title below); other pages with their title. */}
          {home ? <DashboardViewTabs /> : <div className="luna-header-title" ref={setTitleSlot} />}
          {/* Search and the utilities stay together as one right-hand group on desktop. */}
          <div className="luna-header-tools">
            <OwnerSearch className="luna-header-search" />
            <div className="luna-header-actions">
              <button
                type="button"
                className="luna-icon-button luna-refresh"
                aria-label="Refresh"
                onClick={refresh}
              >
                <RefreshCw aria-hidden="true" />
              </button>
              <Link to="/owner/attention" className="luna-icon-button luna-bell">
                <Bell aria-hidden="true" />
                <span className="sr-only">Notifications</span>{' '}
                <AttentionBadge attention={attention} hideZero />
              </Link>
              <OwnerAccountMenu variant="header" />
            </div>
          </div>
        </header>
        <div className="owner-content" id="owner-main" tabIndex={-1}>
          <OwnerTitleSlot.Provider value={home ? null : titleSlot}>
            {/* A page's code can still be loading: keep the Owner navigation on screen around it. */}
            <Suspense fallback={<PageLoading label="Loading this page…" />}>
              <Outlet />
            </Suspense>
          </OwnerTitleSlot.Provider>
        </div>
      </div>
      <dialog
        ref={drawer}
        id="luna-owner-drawer"
        className="luna-drawer"
        aria-label="Owner navigation"
        onCancel={(event) => {
          event.preventDefault();
          closeDrawer();
        }}
        onClose={() => {
          if (drawerOpen) closeDrawer();
        }}
        onClick={(event) => {
          // A click on the dialog box itself (outside the panel) is a backdrop click.
          if (event.target === event.currentTarget) closeDrawer();
        }}
      >
        <div className="luna-drawer-panel">
          <div className="luna-drawer-head">
            <img src={lunaFullLogo} alt="LUNA" width={400} height={519} />
            <button
              type="button"
              className="luna-icon-button"
              aria-label="Close menu"
              onClick={closeDrawer}
            >
              <X aria-hidden="true" />
            </button>
          </div>
          <nav aria-label="Owner">
            <ul className="luna-drawer-list">
              {ownerDestinations.map(({ label, path }) => (
                <li key={path}>
                  <NavLink to={path} end={path === '/owner'} onClick={closeDrawer}>
                    <span>{label}</span>
                    {label === 'Attention' && (
                      <>
                        {' '}
                        <AttentionBadge attention={attention} />
                      </>
                    )}
                  </NavLink>
                </li>
              ))}
            </ul>
          </nav>
          <div className="luna-drawer-account" role="group" aria-label="Account">
            <OwnerAccountActions onNavigate={closeDrawer} />
          </div>
        </div>
      </dialog>
    </div>
  );
}
