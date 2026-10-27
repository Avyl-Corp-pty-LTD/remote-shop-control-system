import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { useAccess } from '../../auth/useAccess';
import { useOwnerRead } from './use-owner-read';
import { ownerDashboardReads } from '../../data/remote/owner-dashboard';
import { getSupabaseClient } from '../../data/remote/client';

function readAttention(shopId: string) {
  const client = getSupabaseClient();
  if (client.kind !== 'ready') throw new Error('Attention is unavailable.');
  return ownerDashboardReads.attention(client.client, shopId, 5);
}

function actionCountCopy(count: number) {
  return `${count} attention ${count === 1 ? 'item' : 'items'}`;
}

function AttentionLabel({
  attention,
}: {
  attention: { data?: { totals: { actionable: number } } | undefined; isError: boolean };
}) {
  return (
    <>
      Attention
      {attention.isError ? (
        <span className="owner-nav-badge owner-nav-badge-unknown">
          <span aria-hidden="true">?</span>
          <span className="sr-only">Attention count unavailable</span>
        </span>
      ) : attention.data ? (
        <span className="owner-nav-badge">
          <span aria-hidden="true">{attention.data.totals.actionable}</span>
          <span className="sr-only">{actionCountCopy(attention.data.totals.actionable)}</span>
        </span>
      ) : null}
    </>
  );
}

const primary = [
  ['Home', '/owner'],
  ['Attention', '/owner/attention'],
  ['Sales', '/owner/sales'],
  ['Reports', '/owner/reports'],
  ['Cash', '/owner/cash'],
  ['Stock', '/owner/stock'],
  ['Credit', '/owner/credit'],
  ['Customers', '/owner/customers'],
  ['Activity', '/owner/activity'],
  ['Catalogue', '/owner/catalogue'],
] as const;
const phonePrimary = [
  ['Home', '/owner'],
  ['Attention', '/owner/attention'],
  ['Cash', '/owner/cash'],
  ['Stock', '/owner/stock'],
] as const;

export function OwnerShell() {
  const { account, capabilities } = useAccess();
  const queryClient = useQueryClient();
  const attention = useOwnerRead('attention', { limit: 5 }, readAttention);
  const trigger = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDialogElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);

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
    if (moreOpen) sheet.current?.showModal();
    else if (sheet.current?.open) sheet.current.close();
  }, [moreOpen]);
  function closeMore() {
    setMoreOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  return (
    <div className="owner-shell">
      <header className="owner-header">
        <div>
          <p className="owner-kicker">OWNER</p>
          <p className="owner-shop-title">{account?.shopName ?? 'Shop'}</p>
        </div>
        <button
          className="owner-refresh"
          type="button"
          onClick={() =>
            void queryClient.invalidateQueries({
              queryKey: ['owner', account?.shopId, account?.authGeneration],
            })
          }
        >
          Refresh
        </button>
      </header>
      <nav className="owner-rail" aria-label="Owner">
        {primary.map(([label, to]) => (
          <NavLink
            key={to}
            to={to}
            end={to === '/owner'}
            onClick={() => {
              if (moreOpen) closeMore();
            }}
          >
            {label === 'Attention' ? <AttentionLabel attention={attention} /> : label}
          </NavLink>
        ))}
      </nav>
      <div className="owner-content">
        <Outlet />
      </div>
      <nav className="owner-bottom-nav" aria-label="Owner">
        {phonePrimary.map(([label, to]) => (
          <NavLink
            key={to}
            to={to}
            end={to === '/owner'}
            onClick={() => {
              if (moreOpen) closeMore();
            }}
          >
            {label === 'Attention' ? <AttentionLabel attention={attention} /> : label}
          </NavLink>
        ))}
        <button
          ref={trigger}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen(true)}
        >
          More
        </button>
      </nav>
      <dialog
        ref={sheet}
        className="owner-more-sheet"
        aria-labelledby="owner-more-title"
        onCancel={(event) => {
          event.preventDefault();
          closeMore();
        }}
        onClose={() => {
          if (moreOpen) closeMore();
        }}
      >
        <div className="owner-sheet-head">
          <h2 id="owner-more-title">More Owner pages</h2>
          <button type="button" onClick={closeMore}>
            Close
          </button>
        </div>
        <nav aria-label="More Owner pages">
          {primary
            .filter(([label]) =>
              ['Reports', 'Sales', 'Credit', 'Activity', 'Catalogue'].includes(label),
            )
            .map(([label, to]) => (
              <NavLink key={to} to={to} onClick={closeMore}>
                {label}
              </NavLink>
            ))}
        </nav>
        <Link to="/owner#system" onClick={closeMore}>
          System status
        </Link>
      </dialog>
    </div>
  );
}
