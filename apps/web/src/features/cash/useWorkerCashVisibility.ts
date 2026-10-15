import { useEffect, useState } from 'react';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import { useShopSession } from '../sessions/useShopSession';
import {
  currentCashVisibilityLease,
  loadCashVisibility,
  type CashVisibilityLease,
} from './cash-count-client';

export function useWorkerCashVisibility() {
  const { account, startupState } = useAccess();
  const session = useShopSession({ includeClosed: true });
  const [lease, setLease] = useState<CashVisibilityLease | null>(null);
  const [monotonicNow, setMonotonicNow] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  const online = startupState === 'ONLINE_READY' && !session.stale;
  const sessionId = session.session?.id;
  const eligible = online && account?.role === 'worker' && Boolean(sessionId);

  useEffect(() => {
    if (!eligible || account?.role !== 'worker' || !account.shopId || !sessionId) return;
    const supabase = getSupabaseClient();
    if (supabase.kind !== 'ready') return;
    let live = true;
    void loadCashVisibility(supabase.client, account.shopId, sessionId)
      .then((value) => {
        if (live) {
          const verifiedAtMonotonic = performance.now();
          setMonotonicNow(verifiedAtMonotonic);
          setLease({ shopId: account.shopId, sessionId, value, verifiedAtMonotonic });
        }
      })
      .catch(() => {
        if (live) setLease(null);
      });
    return () => {
      live = false;
    };
  }, [account, eligible, sessionId, refreshKey]);

  useEffect(() => {
    if (!lease) return;
    const remaining = Math.max(
      0,
      lease.value.leaseSeconds * 1000 - (performance.now() - lease.verifiedAtMonotonic),
    );
    const timer = window.setTimeout(() => setLease(null), remaining);
    const refresh = () => setRefreshKey((value) => value + 1);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    const poll = window.setInterval(refresh, 10_000);
    window.addEventListener('avyl:projection-changed', refresh);
    window.addEventListener('storage', refresh);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearTimeout(timer);
      window.clearInterval(poll);
      window.removeEventListener('avyl:projection-changed', refresh);
      window.removeEventListener('storage', refresh);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [lease]);

  const state = currentCashVisibilityLease(lease, account?.shopId, sessionId, monotonicNow);

  return {
    state,
    authorized: Boolean(eligible && state),
    refresh: () => setRefreshKey((value) => value + 1),
  };
}
