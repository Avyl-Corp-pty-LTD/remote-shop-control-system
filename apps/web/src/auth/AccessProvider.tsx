import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Session } from '@supabase/supabase-js';
import { resolveAccess, type MembershipRecord, type ShopRole } from '@avyl/domain';
import { getSupabaseClient } from '../data/remote/client';
import { AccessContext, type AccessState } from './access-context';
import { classifyMembershipError, classifySignInError } from './error-classification';

interface AccessSnapshot {
  readonly userId: string;
  readonly shopId: string;
  readonly role: ShopRole;
  readonly verifiedAt: string;
}

const SNAPSHOT_PREFIX = 'avyl:access-snapshot:v1:';
function readSnapshot(userId: string): AccessSnapshot | null {
  try {
    const raw = localStorage.getItem(`${SNAPSHOT_PREFIX}${userId}`);
    if (!raw) return null;
    const value = JSON.parse(raw) as AccessSnapshot;
    if (
      value.userId !== userId ||
      !value.shopId ||
      !value.verifiedAt ||
      (value.role !== 'owner' && value.role !== 'worker')
    ) {
      clearSnapshot(userId);
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

function saveSnapshot(userId: string, role: ShopRole, shopId: string): AccessSnapshot {
  const snapshot = { userId, role, shopId, verifiedAt: new Date().toISOString() };
  try {
    localStorage.setItem(`${SNAPSHOT_PREFIX}${userId}`, JSON.stringify(snapshot));
  } catch {
    // A snapshot is optional and never changes authorization.
  }
  return snapshot;
}

function clearSnapshot(userId: string) {
  try {
    localStorage.removeItem(`${SNAPSHOT_PREFIX}${userId}`);
  } catch {
    // Clearing browser storage can fail in restricted storage contexts.
  }
}

export function AccessProvider({ children }: { readonly children: ReactNode }) {
  const [clientState] = useState(getSupabaseClient);
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(clientState.kind === 'ready');
  const [authFailure, setAuthFailure] = useState(false);
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  useEffect(() => {
    if (clientState.kind !== 'ready') return;
    let alive = true;
    const { data: listener } = clientState.client.auth.onAuthStateChange((_event, nextSession) => {
      if (!alive) return;
      setSession(nextSession);
      setAuthFailure(false);
      setAuthLoading(false);
    });
    void clientState.client.auth.getSession().then(({ data, error }) => {
      if (!alive) return;
      if (error) setAuthFailure(true);
      else setSession(data.session);
      setAuthLoading(false);
    });
    return () => {
      alive = false;
      listener.subscription.unsubscribe();
    };
  }, [clientState]);

  const userId = session?.user.id;
  const membershipQuery = useQuery({
    queryKey: ['identity', 'memberships', userId],
    enabled: clientState.kind === 'ready' && Boolean(userId),
    queryFn: async (): Promise<MembershipRecord[]> => {
      if (clientState.kind !== 'ready' || !userId) throw new Error('Authentication is not ready.');
      const { data, error } = await clientState.client
        .from('shop_memberships')
        .select('id, shop_id, role, revoked_at, shops(name)')
        .eq('user_id', userId);
      if (error) throw error;
      return (data ?? []).map((row) => {
        return {
          id: row.id,
          shopId: row.shop_id,
          shopName: row.shops?.name ?? 'Shop access ended',
          role: row.role,
          revokedAt: row.revoked_at,
        };
      });
    },
    staleTime: 60_000,
    refetchInterval: 60_000,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    retry: 1,
  });
  const refetchMembership = membershipQuery.refetch;

  const access = useMemo<AccessState>(() => {
    if (clientState.kind === 'configuration_error') {
      return { kind: 'configuration_error', message: clientState.message };
    }
    if (authLoading) return { kind: 'loading' };
    if (authFailure) return { kind: 'auth_failure' };
    if (!session) return isOnline ? { kind: 'unauthenticated' } : { kind: 'offline_blocked' };

    if (membershipQuery.isError) {
      const error = membershipQuery.error;
      const errorKind = classifyMembershipError(error, isOnline);
      if (errorKind === 'network') {
        const snapshot = readSnapshot(session.user.id);
        if (snapshot) return { kind: 'offline_unverified', ...snapshot };
        return { kind: 'retryable_error', message: 'Reconnect to verify shop access.' };
      }
      if (errorKind === 'auth') {
        return { kind: 'auth_failure' };
      }
      if (errorKind === 'authorization') {
        return {
          kind: 'retryable_error',
          message: 'Shop access was denied. Try again or sign out.',
        };
      }
      return { kind: 'retryable_error', message: 'Shop access could not be verified. Try again.' };
    }

    if (!isOnline) {
      const snapshot = readSnapshot(session.user.id);
      if (snapshot) return { kind: 'offline_unverified', ...snapshot };
      return { kind: 'retryable_error', message: 'Reconnect to verify shop access.' };
    }

    if (membershipQuery.data) {
      const result = resolveAccess(membershipQuery.data);
      if (result.kind === 'owner_ready' || result.kind === 'worker_ready') return result;
      return result.kind === 'revoked'
        ? { kind: 'revoked' }
        : result.kind === 'ambiguous'
          ? { kind: 'ambiguous' }
          : { kind: 'no_active_membership' };
    }

    return { kind: 'loading' };
  }, [
    authFailure,
    authLoading,
    clientState,
    isOnline,
    membershipQuery.data,
    membershipQuery.error,
    membershipQuery.isError,
    session,
  ]);

  useEffect(() => {
    if (!userId || !membershipQuery.data) return;
    const result = resolveAccess(membershipQuery.data);
    if (result.kind === 'owner_ready' || result.kind === 'worker_ready') {
      saveSnapshot(userId, result.membership.role, result.membership.shopId);
    } else {
      clearSnapshot(userId);
    }
  }, [membershipQuery.data, userId]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      void refetchMembership();
    };
    const handleOffline = () => setIsOnline(false);
    const handleFocus = () => void refetchMembership();
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('focus', handleFocus);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('focus', handleFocus);
    };
  }, [refetchMembership]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      if (clientState.kind !== 'ready') return 'configuration' as const;
      try {
        const { error } = await clientState.client.auth.signInWithPassword({ email, password });
        if (!error) return 'ok' as const;
        return classifySignInError(error, isOnline);
      } catch (error) {
        return classifySignInError(error, isOnline);
      }
    },
    [clientState, isOnline],
  );

  const signOut = useCallback(async () => {
    if (clientState.kind === 'ready') {
      try {
        const { error } = await clientState.client.auth.signOut({ scope: 'local' });
        if (error) throw error;
      } catch {
        setSignOutError('Could not sign out. Check your connection and try again.');
        return;
      }
      if (userId) clearSnapshot(userId);
      setSignOutError(null);
      queryClient.clear();
      setSession(null);
      return;
    }
    setSignOutError(null);
    queryClient.clear();
    setSession(null);
  }, [clientState, queryClient, userId]);

  const retry = useCallback(() => void refetchMembership(), [refetchMembership]);
  const value = useMemo(
    () => ({ access, session, signIn, signOut, signOutError, retry }),
    [access, retry, session, signIn, signOut, signOutError],
  );
  return <AccessContext.Provider value={value}>{children}</AccessContext.Provider>;
}
