import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAccess } from '../../auth/useAccess';
import { localDatabase, type SessionProjection } from '../../data/local/database';
import { getSupabaseClient } from '../../data/remote/client';
import { useOwnerOnlineGuard } from '../owner/assert-owner-online';

const RPC_BY_ACTION = {
  open: 'open_shop_session',
  activate: 'activate_shop_session',
  begin_closing: 'begin_shop_closing_v2',
  resume: 'resume_shop_trading',
  close: 'close_shop_session',
} as const;
export type SessionAction = keyof typeof RPC_BY_ACTION;
type NonResumeSessionAction = Exclude<SessionAction, 'resume'>;
type SessionRun = {
  (action: 'resume', sessionId: string, expectedClosingAttemptSeq: number): void;
  (action: NonResumeSessionAction, sessionId?: string): void;
};
type SessionRunAsync = {
  (action: 'resume', sessionId: string, expectedClosingAttemptSeq: number): Promise<unknown>;
  (action: NonResumeSessionAction, sessionId?: string): Promise<unknown>;
};

export function useShopSession(options: { readonly includeClosed?: boolean } = {}) {
  const includeClosed = options.includeClosed ?? false;
  const { capabilities, account } = useAccess();
  const clientState = getSupabaseClient();
  const queryClient = useQueryClient();
  const [offlineProjection, setOfflineProjection] = useState<SessionProjection | null>(null);
  const isOnline = capabilities.canSync;
  const assertOnline = useOwnerOnlineGuard();
  const shopId = capabilities.canViewOperationalProjection ? (account?.shopId ?? null) : null;
  const role = capabilities.canViewOperationalProjection ? (account?.role ?? null) : null;

  useEffect(() => {
    if (!shopId || !capabilities.canViewOperationalProjection) return;
    let alive = true;
    const load = () => {
      void localDatabase.sessions
        .where('shopId')
        .equals(shopId)
        .toArray()
        .then((rows) => {
          const candidates = includeClosed ? rows : rows.filter((row) => row.state !== 'closed');
          candidates.sort((left, right) => right.openedAt.localeCompare(left.openedAt));
          if (alive) setOfflineProjection(candidates[0] ?? null);
        });
    };
    const onProjectionChanged = () => {
      load();
      void queryClient.invalidateQueries({ queryKey: ['shop-session', shopId] });
    };
    load();
    window.addEventListener('avyl:projection-changed', onProjectionChanged);
    return () => {
      alive = false;
      window.removeEventListener('avyl:projection-changed', onProjectionChanged);
    };
  }, [shopId, capabilities.canViewOperationalProjection, queryClient, includeClosed]);

  const sessionQuery = useQuery({
    queryKey: ['shop-session', shopId, includeClosed],
    enabled: Boolean(shopId && capabilities.canSync && clientState.kind === 'ready'),
    queryFn: async () => {
      if (!shopId || clientState.kind !== 'ready') return null;
      const baseQuery = clientState.client.from('shop_sessions').select('*').eq('shop_id', shopId);
      const stateQuery = includeClosed ? baseQuery : baseQuery.neq('state', 'closed');
      const { data, error } = await stateQuery
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      const projection: SessionProjection | null = data
        ? {
            id: data.id,
            shopId: data.shop_id,
            state: data.state,
            businessDate: data.business_date,
            openedAt: data.opened_at,
            updatedAt: new Date().toISOString(),
            serverSyncedAt: new Date().toISOString(),
          }
        : null;
      return projection;
    },
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    staleTime: 0,
  });
  const historyQuery = useQuery({
    queryKey: ['shop-session-history', sessionQuery.data?.id],
    enabled: Boolean(sessionQuery.data?.id && capabilities.canSync),
    queryFn: async () => {
      if (!sessionQuery.data || clientState.kind !== 'ready') return [];
      const { data, error } = await clientState.client
        .from('shop_session_state_history')
        .select('*')
        .eq('session_id', sessionQuery.data.id)
        .order('seq');
      if (error) throw error;
      return data ?? [];
    },
  });
  const transition = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: async ({
      action,
      sessionId,
      expectedClosingAttemptSeq,
    }: {
      action: SessionAction;
      sessionId?: string;
      expectedClosingAttemptSeq?: number;
    }) => {
      assertOnline();
      if (!capabilities.canSync || clientState.kind !== 'ready' || !shopId)
        throw new Error('owner_offline');
      if (action === 'open') {
        const { data, error } = await clientState.client.rpc('open_shop_session', {
          p_session_id: crypto.randomUUID(),
          p_shop_id: shopId,
        });
        if (error) throw error;
        return data;
      }
      const targetSessionId = sessionId ?? sessionQuery.data?.id;
      if (!targetSessionId) throw new Error('No current session is available.');
      const name = RPC_BY_ACTION[action];
      const args =
        action === 'begin_closing'
          ? { p_session_id: targetSessionId, p_blind_contract: 3 }
          : action === 'resume'
            ? {
                p_session_id: targetSessionId,
                p_expected_closing_attempt_seq: expectedClosingAttemptSeq,
              }
            : { p_session_id: targetSessionId };
      const { data, error } = await clientState.client.rpc(name, args);
      if (error) throw error;
      return data;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['shop-session', shopId] });
    },
  });
  const errorMessage = useMemo(() => {
    if (!transition.error) return null;
    const message = transition.error.message;
    if (message.includes('owner_offline')) return 'Connect to make this change.';
    if (message.includes('Reconnect before changing the session.')) return message;
    if (message.includes('attempt_stale'))
      return 'A new closing attempt started. Review it before resuming.';
    if (message.includes('session_already_open'))
      return 'A session is already open. Refresh to see its state.';
    if (message.includes('illegal_transition'))
      return 'The session changed. Refresh and try again.';
    if (message.includes('close_blocked')) return 'The session cannot close yet.';
    if (message.includes('not_authorized')) return 'Shop access is no longer active.';
    return 'The session could not be updated. Check your connection and try again.';
  }, [transition.error]);
  const run = ((action: SessionAction, sessionId?: string, expectedClosingAttemptSeq?: number) =>
    transition.mutate({
      action,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(expectedClosingAttemptSeq === undefined ? {} : { expectedClosingAttemptSeq }),
    })) as SessionRun;
  const runAsync = ((
    action: SessionAction,
    sessionId?: string,
    expectedClosingAttemptSeq?: number,
  ) =>
    transition.mutateAsync({
      action,
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(expectedClosingAttemptSeq === undefined ? {} : { expectedClosingAttemptSeq }),
    })) as SessionRunAsync;
  return {
    role,
    isOnline,
    session:
      sessionQuery.data ??
      (sessionQuery.isError || !capabilities.canSync
        ? offlineProjection?.shopId === shopId
          ? offlineProjection
          : null
        : null),
    stale: !capabilities.canSync || sessionQuery.isError,
    history: historyQuery.data ?? [],
    loading: sessionQuery.isLoading,
    error: errorMessage,
    run,
    runAsync,
    busy: transition.isPending,
  };
}
