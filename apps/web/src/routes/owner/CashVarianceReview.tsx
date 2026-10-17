import { useEffect, useMemo, useRef, useState } from 'react';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import {
  acceptOwnerReviewState,
  clearOwnerReviewIntentState,
  invalidateOwnerModules,
  isDefinitiveReviewRpcError,
  ownerDashboardReads,
  ownerModulePrefix,
  ownerQueryKey,
  reviewCashVariance,
} from '../../data/remote/owner-dashboard';
import { formatOwnerMoney, formatOwnerTime } from './owner-formatters';
import { useOwnerOnlineGuard } from '../../features/owner/assert-owner-online';
import type { AttentionEnvelope } from '@avyl/sync-contracts';

type Props = {
  countId: string;
  sessionId: string;
  attemptSeq: number;
  referenceVarianceCents?: string | null | undefined;
  attention?: AttentionEnvelope;
  showEvidence?: boolean;
  onAttentionLifecycleChange?: ((outcome: 'accepted' | 'rejected') => void) | undefined;
  onReviewStarted?: (() => void) | undefined;
};

export function CashVarianceReview({
  countId,
  sessionId,
  attemptSeq,
  referenceVarianceCents,
  attention,
  showEvidence = false,
  onAttentionLifecycleChange,
  onReviewStarted,
}: Props) {
  const { account, capabilities } = useAccess();
  const shopId = account?.shopId ?? '';
  const generation = account?.authGeneration ?? -1;
  const intentScope = `${shopId}:${generation}`;
  const previousIntentScope = useRef(intentScope);
  const queryClient = useQueryClient();
  const assertOnline = useOwnerOnlineGuard();
  const subjectKey = ownerQueryKey(shopId, generation, 'cash-review-subject', { countId });
  const stateKey = ownerQueryKey(shopId, generation, 'cash-review-state', { countId });
  const clientState = getSupabaseClient();
  useEffect(() => {
    if (previousIntentScope.current !== intentScope) {
      clearOwnerReviewIntentState();
      previousIntentScope.current = intentScope;
    }
  }, [intentScope]);
  const subjectQuery = useQuery({
    queryKey: subjectKey,
    enabled: Boolean(
      shopId && capabilities.canAccessOwnerOnlineRoutes && clientState.kind === 'ready' && countId,
    ),
    queryFn: () => {
      if (clientState.kind !== 'ready') throw new Error('Cash evidence unavailable.');
      return ownerDashboardReads.cashVarianceSubject(clientState.client, shopId, countId);
    },
    retry: 1,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    networkMode: 'online',
  });
  const stateQuery = useQuery({
    queryKey: stateKey,
    enabled: Boolean(
      shopId && capabilities.canAccessOwnerOnlineRoutes && clientState.kind === 'ready' && countId,
    ),
    queryFn: async () => {
      if (clientState.kind !== 'ready') throw new Error('Cash review unavailable.');
      const value = await ownerDashboardReads.cashVarianceReviewState(
        clientState.client,
        shopId,
        countId,
      );
      return acceptOwnerReviewState(stateKey, value, queryClient.getQueryData(stateKey));
    },
    retry: 1,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    networkMode: 'online',
  });
  const mutationKey = ['owner-cash-review', shopId, generation, countId] as const;
  const mutation = useMutation({
    mutationKey,
    networkMode: 'always',
    retry: false,
    mutationFn: async (disposition: 'REVIEWED' | 'REOPENED') => {
      assertOnline();
      if (clientState.kind !== 'ready') throw new Error('owner_offline');
      const subject = subjectQuery.data;
      const reviewState = stateQuery.data;
      if (!subject || !reviewState || stateQuery.isError || !subject.reviewable)
        throw new Error('subject_unavailable');
      return reviewCashVariance(clientState.client, {
        shopId,
        generation,
        sessionId: subject.sessionId,
        closingAttemptSeq: subject.closingAttemptSeq,
        countId: subject.countId,
        disposition,
        expectedRevision: reviewState.revision,
      });
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: stateKey });
      await queryClient.refetchQueries({ queryKey: stateKey, type: 'active' });
      const lifecycle =
        result.outcome === 'ACCEPTED'
          ? 'accepted'
          : ['disposition_stale', 'already_reviewed', 'not_reviewed', 'subject_not_found'].includes(
                result.code,
              )
            ? 'rejected'
            : null;
      if (lifecycle) {
        void invalidateOwnerModules(queryClient, shopId, generation, [
          'cash',
          'attention',
          'home',
          'activity',
        ]).catch(() => undefined);
        if (result.code === 'subject_not_found') {
          await queryClient.invalidateQueries({ queryKey: subjectKey });
          await queryClient.refetchQueries({ queryKey: subjectKey, type: 'active' });
        }
        onAttentionLifecycleChange?.(lifecycle);
      }
      if (result.outcome === 'ACCEPTED') setMessage('Cash difference marked reviewed.');
      else
        setMessage(
          result.code === 'subject_not_found'
            ? 'This cash count is no longer eligible for review.'
            : 'Review state updated. Refreshing the canonical status.',
        );
    },
    onError: async (error) => {
      setMessage(
        error instanceof Error && error.message.includes('owner_offline')
          ? 'Connect to make this change.'
          : isDefinitiveReviewRpcError(error)
            ? 'That review could not be saved. Refresh the review status and try again.'
            : 'Review outcome is unknown. Refresh the review state before trying again.',
      );
      await queryClient.invalidateQueries({
        queryKey: ownerModulePrefix(shopId, generation, 'attention'),
      });
      await queryClient.invalidateQueries({ queryKey: stateKey });
    },
  });
  const [message, setMessage] = useState<string | null>(null);
  const [confirmReopen, setConfirmReopen] = useState(false);
  const sharedBusy = useIsMutating({ mutationKey }) > 0;
  const subject = subjectQuery.data;
  const state = stateQuery.data;
  const verified = Boolean(
    subject &&
    subject.countId === countId &&
    subject.sessionId === sessionId &&
    subject.closingAttemptSeq === attemptSeq &&
    (referenceVarianceCents === undefined || subject.varianceCents === referenceVarianceCents) &&
    (!attention ||
      (attention.canonicalRef.kind === 'cash_count' &&
        attention.canonicalRef.id === subject.countId &&
        attention.canonicalRef.sessionId === subject.sessionId &&
        attention.canonicalRef.attemptSeq === subject.closingAttemptSeq &&
        attention.params.amountCents === subject.varianceCents)),
  );
  const action = useMemo(() => {
    if (!state || !subject?.reviewable) return null;
    if (state.disposition === 'REVIEWED') return 'REOPENED' as const;
    if (state.disposition === null || state.disposition === 'REOPENED') return 'REVIEWED' as const;
    return null;
  }, [state, subject?.reviewable]);
  const unavailable = subjectQuery.isError || !verified;

  function evidence() {
    if (!subject || unavailable) return <p>Cash difference details are unavailable.</p>;
    if (!subject.reviewable) {
      const reason =
        subject.ineligibleReason === 'SUPERSEDED'
          ? 'Replaced by a newer count'
          : subject.ineligibleReason === 'NO_EXPECTED_BASIS'
            ? 'Not applicable — no expected amount'
            : 'Not applicable — counted cash matched expected';
      return <p>{reason}</p>;
    }
    return (
      <>
        <dl>
          <dt>Business day</dt>
          <dd>
            {subject.businessDate} · Session {subject.sessionOrdinal ?? 'legacy order'}
          </dd>
          <dt>Closing attempt</dt>
          <dd>
            {subject.closingAttemptSeq} ·{' '}
            {subject.attemptStatus === 'ABORTED_ATTEMPT'
              ? 'from a cancelled closing attempt'
              : subject.attemptStatus === 'CLOSED_SESSION'
                ? 'session closed'
                : 'current attempt'}
          </dd>
          <dt>Expected cash</dt>
          <dd>{formatOwnerMoney(subject.expectedCents)}</dd>
          <dt>Counted cash</dt>
          <dd>{formatOwnerMoney(subject.countedCents)}</dd>
          <dt>Difference</dt>
          <dd>{formatOwnerMoney(subject.varianceCents)}</dd>
          <dt>Recorded</dt>
          <dd>{formatOwnerTime(subject.recordedAt)}</dd>
        </dl>
      </>
    );
  }

  return (
    <section className="cash-variance-review" aria-label="Cash difference review">
      {showEvidence && evidence()}
      {subject && verified && subject.reviewable && state && (
        <p role={stateQuery.isError ? 'status' : undefined}>
          {stateQuery.isError ? 'Last confirmed review: ' : 'Review: '}
          {state.disposition === 'REVIEWED'
            ? 'Reviewed'
            : state.disposition === 'REOPENED'
              ? 'Reopened'
              : 'Not reviewed'}
        </p>
      )}
      {stateQuery.isError && (
        <p role="alert">
          Review status is unavailable.{' '}
          <button type="button" onClick={() => void stateQuery.refetch()}>
            Try again
          </button>
        </p>
      )}
      {showEvidence && subjectQuery.isError && (
        <p>
          <button type="button" onClick={() => void subjectQuery.refetch()}>
            Try again
          </button>
        </p>
      )}
      {verified &&
        action &&
        state &&
        !stateQuery.isError &&
        subject?.reviewable &&
        capabilities.canSync &&
        (action === 'REOPENED' ? (
          confirmReopen ? (
            <div role="group" aria-label="Confirm reopening cash review">
              <p>Reopen this cash difference review?</p>
              <button
                type="button"
                disabled={sharedBusy}
                onClick={() => {
                  setConfirmReopen(false);
                  onReviewStarted?.();
                  mutation.mutate(action);
                }}
              >
                Confirm reopen
              </button>
              <button type="button" disabled={sharedBusy} onClick={() => setConfirmReopen(false)}>
                Cancel
              </button>
            </div>
          ) : (
            <button type="button" disabled={sharedBusy} onClick={() => setConfirmReopen(true)}>
              Reopen review
            </button>
          )
        ) : (
          <button
            type="button"
            disabled={sharedBusy}
            onClick={() => {
              onReviewStarted?.();
              mutation.mutate(action);
            }}
          >
            Mark as reviewed
          </button>
        ))}
      {verified && subject && !subject.reviewable && !showEvidence && (
        <p>
          {subject.ineligibleReason === 'SUPERSEDED'
            ? 'Replaced by a newer count'
            : 'Not applicable'}
        </p>
      )}
      {message && (
        <p role="status" aria-live="polite">
          {message}
        </p>
      )}
    </section>
  );
}
