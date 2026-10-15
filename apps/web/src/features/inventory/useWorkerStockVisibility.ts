import { useEffect, useState } from 'react';
import { z } from 'zod';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import { workerStockVisibility, type WorkerStockVisibilityState } from './worker-stock-visibility';

const uuid = z.string().uuid();
const visibilitySchema = z
  .object({
    sessionId: uuid,
    state: z.enum(['open', 'active', 'closing', 'closed']),
    visibilityGeneration: z.number().int().positive(),
    postCount: z
      .object({
        countId: uuid,
        closingAttemptSeq: z.number().int().positive(),
        visibilityGeneration: z.number().int().positive(),
      })
      .strict()
      .nullable(),
  })
  .strict();

export type WorkerStockVisibilityAuthorization = {
  readonly state: WorkerStockVisibilityState;
  readonly sessionId: string | null;
  readonly sessionState: 'open' | 'active' | 'closing' | 'closed' | null;
  readonly visibilityGeneration: number | null;
  readonly closingAttemptSeq: number | null;
  readonly countId: string | null;
};

const hidden: WorkerStockVisibilityAuthorization = {
  state: 'HIDDEN_UNCONFIRMED',
  sessionId: null,
  sessionState: null,
  visibilityGeneration: null,
  closingAttemptSeq: null,
  countId: null,
};

/** Revalidation is shared by Worker stock surfaces; callers can request an immediate refresh after a canonical action. */
export function useWorkerStockVisibility(refreshToken = 0): WorkerStockVisibilityAuthorization {
  const { account, capabilities } = useAccess();
  const clientState = getSupabaseClient();
  const client = clientState.kind === 'ready' ? clientState.client : null;
  const canSync = capabilities?.canSync === true;
  const shopId = account?.shopId ?? null;
  const userId = account?.userId ?? null;
  const role = account?.role ?? null;
  const key = `${shopId ?? ''}:${userId ?? ''}:${role ?? ''}:${canSync}:${refreshToken}`;
  const [snapshot, setSnapshot] = useState<{
    key: string;
    authorization: WorkerStockVisibilityAuthorization;
  } | null>(null);
  useEffect(() => {
    if (!shopId || !userId || role !== 'worker' || !canSync || !client) {
      return;
    }
    let alive = true;
    let readSequence = 0;
    let subscribedShopId: string | null = null;
    let sessionChannel: ReturnType<typeof client.channel> | null = null;
    const read = (revoke = true) => {
      const sequence = ++readSequence;
      if (revoke && alive) setSnapshot({ key, authorization: hidden });
      void Promise.resolve(client.rpc('worker_sync_snapshot_v3', { p_shop_id: shopId }))
        .then(async ({ data, error }) => {
          if (!alive || sequence !== readSequence) return;
          if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
            setSnapshot({ key, authorization: hidden });
            return;
          }
          const inventory = (data as Record<string, unknown>).inventory;
          const rawVisibility =
            typeof inventory === 'object' && inventory !== null && 'visibility' in inventory
              ? (inventory as { visibility: unknown }).visibility
              : null;
          if (rawVisibility === 'blind') {
            setSnapshot({ key, authorization: { ...hidden, state: 'BLIND_CLOSING' } });
            return;
          }
          const parsed = visibilitySchema.safeParse(rawVisibility);
          if (!parsed.success) {
            setSnapshot({ key, authorization: hidden });
            return;
          }
          const record = parsed.data;
          if (shopId !== subscribedShopId) {
            if (sessionChannel) void client.removeChannel(sessionChannel);
            subscribedShopId = shopId;
            sessionChannel = client
              .channel(`worker-stock-visibility:${shopId}`)
              .on(
                'postgres_changes',
                {
                  event: 'INSERT',
                  schema: 'public',
                  table: 'shop_session_visibility_signals',
                  filter: `shop_id=eq.${shopId}`,
                },
                () => read(true),
              )
              .subscribe((status) => {
                if (status === 'SUBSCRIBED') read(true);
              });
          }
          const authorizedGeneration =
            record.state === 'closed' && record.postCount
              ? record.postCount.visibilityGeneration
              : record.visibilityGeneration;
          let postCountAuthorization: {
            sessionId: string;
            closingAttemptSeq: number;
            visibilityGeneration: number;
            countCommitted: true;
            revealReadSucceeded: true;
          } | null = null;
          if (record.postCount) {
            const proof = await client.rpc('get_stock_count_result', {
              p_shop_id: shopId,
              p_count_id: record.postCount.countId,
            });
            if (!alive || sequence !== readSequence) return;
            const proofBody =
              proof.data && typeof proof.data === 'object' && !Array.isArray(proof.data)
                ? (proof.data as Record<string, unknown>)
                : null;
            const proofMatches =
              !proof.error &&
              proofBody?.visibility === 'revealed_post_window' &&
              proofBody.countId === record.postCount.countId &&
              proofBody.sessionId === record.sessionId &&
              proofBody.closingAttemptSeq === record.postCount.closingAttemptSeq &&
              proofBody.visibilityGeneration === record.postCount.visibilityGeneration;
            if (proofMatches) {
              postCountAuthorization = {
                sessionId: record.sessionId,
                closingAttemptSeq: record.postCount.closingAttemptSeq,
                visibilityGeneration: record.postCount.visibilityGeneration,
                countCommitted: true,
                revealReadSucceeded: true,
              };
            }
          }
          const result = workerStockVisibility({
            online: true,
            canonicalReadSucceeded: true,
            sessionId: record.sessionId,
            sessionState: record.state,
            visibilityGeneration: authorizedGeneration,
            activeGrant:
              record.state === 'open' || record.state === 'active'
                ? { sessionId: record.sessionId, visibilityGeneration: record.visibilityGeneration }
                : null,
            latestClosingAttemptSeq: record.postCount?.closingAttemptSeq ?? null,
            postCountAuthorization,
          });
          setSnapshot({
            key,
            authorization: {
              state: result,
              sessionId: record.sessionId,
              sessionState: record.state,
              visibilityGeneration: authorizedGeneration,
              closingAttemptSeq: record.postCount?.closingAttemptSeq ?? null,
              countId:
                result === 'REVEALED_POST_WINDOW' ? (record.postCount?.countId ?? null) : null,
            },
          });
        })
        .catch(() => {
          if (alive && sequence === readSequence) setSnapshot({ key, authorization: hidden });
        });
    };
    read(false);
    const interval = window.setInterval(() => read(true), 10_000);
    const onResume = () => read();
    window.addEventListener('focus', onResume);
    window.addEventListener('online', onResume);
    return () => {
      alive = false;
      window.clearInterval(interval);
      if (sessionChannel) void client.removeChannel(sessionChannel);
      window.removeEventListener('focus', onResume);
      window.removeEventListener('online', onResume);
    };
  }, [shopId, userId, role, canSync, client, key, refreshToken]);
  return snapshot?.key === key ? snapshot.authorization : hidden;
}
