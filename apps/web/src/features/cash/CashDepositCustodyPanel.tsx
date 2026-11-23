import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { formatCents } from '@avyl/domain';
import { cashTextToCents } from './cash-count-client';
import { recoverCashDepositRequest, submitCashDepositAction } from './cash-deposit-client';
import { getSupabaseClient } from '../../data/remote/client';
import { ownerDashboardReads, ownerModulePrefix } from '../../data/remote/owner-dashboard';
import { useAccess } from '../../auth/useAccess';

type CustodyRead = Awaited<ReturnType<typeof ownerDashboardReads.cashDepositCustody>>;
type CustodyItem = CustodyRead['items'][number];

function dollars(cents: string) {
  try {
    return formatCents(cents);
  } catch {
    return 'Amount unavailable';
  }
}

const STATE_COPY: Record<CustodyItem['state'], string> = {
  REQUESTED: 'Waiting for Owner approval',
  APPROVED: 'Approved · waiting for handover',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
  HANDED_OVER: 'Handed to custodian',
  DELIVERY_REPORTED: 'Delivery reported · evidence to review',
  OWNER_REVIEWED: 'Evidence reviewed',
};
const STATE_TONE: Record<CustodyItem['state'], 'good' | 'warn' | 'bad' | 'neutral' | 'active'> = {
  REQUESTED: 'warn',
  APPROVED: 'active',
  REJECTED: 'neutral',
  CANCELLED: 'neutral',
  HANDED_OVER: 'active',
  DELIVERY_REPORTED: 'warn',
  OWNER_REVIEWED: 'good',
};
const timeFormat = new Intl.DateTimeFormat('en-ZA', {
  timeZone: 'Africa/Johannesburg',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
function when(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : timeFormat.format(date);
}

function cashInputFromCents(cents: string) {
  const amount = BigInt(cents);
  return `${amount / 100n}.${(amount % 100n).toString().padStart(2, '0')}`;
}

/** A request still moving through custody: cash may be about to leave, or have left, the till. */
const OPEN_CUSTODY_STATES: ReadonlySet<CustodyItem['state']> = new Set([
  'REQUESTED',
  'APPROVED',
  'HANDED_OVER',
]);

export function CashDepositCustodyPanel({
  sessionId,
  continueWithoutDeposit,
}: {
  readonly sessionId: string | null;
  /**
   * Worker closing only. A deposit is never required to close, so this is pure navigation to the next closing
   * step: it creates no request, deposit, expense or cash movement, and it claims nothing about the till.
   */
  readonly continueWithoutDeposit?: { readonly to: string };
}) {
  const { account, startupState, capabilities } = useAccess();
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState('');
  const [pendingRequestId, setPendingRequestId] = useState<string | null>(null);
  const [selectedCustodians, setSelectedCustodians] = useState<Record<string, string>>({});
  const [bankReference, setBankReference] = useState('');
  const [evidence, setEvidence] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const online = startupState === 'ONLINE_READY';

  const custodyQuery = useQuery({
    queryKey: ['cash-custody', account?.shopId, account?.authGeneration, sessionId],
    enabled: !!account && online,
    queryFn: async () => {
      if (!account || !online) throw new Error('cash_custody_offline');
      const ready = getSupabaseClient();
      if (ready.kind !== 'ready') throw new Error('cash_custody_client_unavailable');
      const [items, eligible] = await Promise.all([
        ownerDashboardReads.cashDepositCustody(ready.client, account.shopId),
        account.role === 'owner'
          ? ownerDashboardReads.cashDepositEligibleCustodians(ready.client, account.shopId)
          : Promise.resolve({ items: [] }),
      ]);
      return { read: items, custodians: eligible.items };
    },
  });
  const read = custodyQuery.data?.read ?? null;
  const custodians = custodyQuery.data?.custodians ?? [];
  const pendingRequestRecovery = useQuery({
    queryKey: ['cash-custody-recovery', account?.shopId, account?.userId, sessionId],
    enabled: !!account && account.role === 'worker' && online && !!sessionId && !pendingRequestId,
    queryFn: () => {
      if (!account || !sessionId || account.role !== 'worker') return Promise.resolve(null);
      return recoverCashDepositRequest({
        shopId: account.shopId,
        actorId: account.userId,
        sessionId,
      });
    },
  });
  const activePendingRequestId = pendingRequestId ?? pendingRequestRecovery.data?.requestId ?? null;
  const displayedAmount =
    amount ||
    (pendingRequestRecovery.data
      ? cashInputFromCents(pendingRequestRecovery.data.amountCents)
      : '');
  const refresh = useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: ['cash-custody', account?.shopId, account?.authGeneration],
      }),
    [queryClient, account?.shopId, account?.authGeneration],
  );

  async function act(
    item: CustodyItem | null,
    type: Parameters<typeof submitCashDepositAction>[0]['operationType'],
    payload: unknown,
    useSessionId?: string,
  ): Promise<{ readonly terminal: boolean; readonly accepted: boolean }> {
    if (!account || !online || busyId) return { terminal: false, accepted: false };
    const sid = useSessionId ?? item?.sessionId ?? sessionId;
    if (!sid) {
      setError('A real shop session is required for this cash custody action.');
      return { terminal: true, accepted: false };
    }
    const ready = getSupabaseClient();
    if (ready.kind !== 'ready') {
      setError('Reconnect before recording a cash custody action.');
      return { terminal: false, accepted: false };
    }
    const actionId = item?.requestId ?? 'new-request';
    setBusyId(actionId);
    setMessage(null);
    setError(null);
    try {
      const outcome = await submitCashDepositAction({
        client: ready.client,
        account,
        startupState,
        capabilities,
        sessionId: sid,
        operationType: type,
        payload,
      });
      if (outcome.kind !== 'result') {
        setError(outcome.code);
        return { terminal: true, accepted: false };
      }
      if (outcome.state !== 'accepted') {
        setError(outcome.code || 'cash_custody_action_rejected');
        return { terminal: true, accepted: false };
      }
      setMessage('Cash custody history updated. Bank settlement remains unconfirmed.');
      await refresh();
      if (account.role === 'owner') {
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: ownerModulePrefix(account.shopId, account.authGeneration, 'cash'),
          }),
          queryClient.invalidateQueries({
            queryKey: ownerModulePrefix(account.shopId, account.authGeneration, 'reports-cash-v5'),
          }),
        ]);
      }
      return { terminal: true, accepted: true };
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'cash_custody_action_failed');
      return { terminal: false, accepted: false };
    } finally {
      setBusyId(null);
    }
  }

  async function requestDeposit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cents = cashTextToCents(amount);
    if (!cents) {
      setError('Enter a positive amount.');
      return;
    }
    const requestId = activePendingRequestId ?? crypto.randomUUID();
    if (!pendingRequestId) setPendingRequestId(requestId);
    const result = await act(null, 'cash_deposit.request', {
      requestId,
      amountCents: cents,
    });
    if (result.terminal) setPendingRequestId(null);
    if (result.accepted) setAmount('');
  }

  if (!account) return null;
  // Only a completed read can show that nothing is open; a loading, failed or offline read proves nothing.
  // Cached data is not enough: a refetch in flight, or one that failed, leaves the last answer stale.
  // Offline, the query is disabled and keeps its last answer, which says nothing about now.
  const custodyChecked =
    online && custodyQuery.isSuccess && !custodyQuery.isFetching && read !== null;
  const hasOpenRequest = (read?.items ?? []).some(
    (item) => item.sessionId === sessionId && OPEN_CUSTODY_STATES.has(item.state),
  );
  const isOwner = account.role === 'owner';
  const eligible = isOwner
    ? custodians
    : custodians.filter((member) => member.userId !== account.userId);
  const person = (userId: string | null, role?: 'owner' | 'worker') => {
    if (!userId) return null;
    if (userId === account.userId) return 'You';
    const known = role ?? custodians.find((member) => member.userId === userId)?.role;
    const label = known === 'owner' ? 'Owner' : known === 'worker' ? 'Worker' : 'Shop member';
    return `${label} · ${userId.slice(0, 8)}`;
  };
  return (
    <section className="cash-custody" aria-labelledby="cash-custody-title">
      <h2 id="cash-custody-title">Bank deposit custody</h2>
      <p className="cash-custody-intro">
        Cash removed from till is recorded at physical handover. Delivery reported is a custodian
        claim. LUNA does not confirm bank settlement.
      </p>
      {!online && (
        <p role="alert">
          Connect to the internet to use cash custody. Offline actions are disabled.
        </p>
      )}
      {!sessionId && !isOwner && <p role="alert">No eligible current session is available.</p>}
      {message && (
        <p className="cash-custody-message" role="status">
          {message}
        </p>
      )}
      {(error || custodyQuery.error) && (
        <p className="cash-custody-error" role="alert">
          {error ?? 'Cash custody history could not be loaded. Reconnect and refresh.'}
        </p>
      )}

      {!isOwner && sessionId && (
        <form className="cash-custody-request" onSubmit={(event) => void requestDeposit(event)}>
          <label>
            Amount to request
            <input
              inputMode="decimal"
              value={displayedAmount}
              readOnly={!!activePendingRequestId}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
          <button type="submit" disabled={!online || !!busyId}>
            {activePendingRequestId ? 'Retry deposit request' : 'Request owner approval'}
          </button>
          {continueWithoutDeposit &&
            (!custodyChecked ? (
              <>
                <button className="cash-custody-no-deposit" disabled type="button">
                  No deposit — continue closing
                </button>
                <p className="cash-custody-no-deposit-note">
                  {custodyQuery.isFetching && online
                    ? 'Checking for an open deposit request…'
                    : 'Deposit requests could not be checked. Reconnect and refresh before continuing without a deposit.'}
                </p>
              </>
            ) : hasOpenRequest ? (
              <>
                <button className="cash-custody-no-deposit" disabled type="button">
                  No deposit — continue closing
                </button>
                <p className="cash-custody-no-deposit-note">
                  A deposit request is still open. Cancel it before handover, or finish it, before
                  continuing without a deposit.
                </p>
              </>
            ) : (
              <>
                <Link className="cash-custody-no-deposit" to={continueWithoutDeposit.to}>
                  No deposit — continue closing
                </Link>
                <p className="cash-custody-no-deposit-note">
                  Nothing is recorded and no cash is removed from the till. Any later deposit is a
                  separate handover.
                </p>
              </>
            ))}
        </form>
      )}

      {(read?.items ?? []).length === 0 ? (
        custodyQuery.isLoading ? (
          <p className="cash-custody-empty" role="status">
            Loading cash custody…
          </p>
        ) : custodyQuery.error ? null : (
          <p className="cash-custody-empty">No cash custody requests.</p>
        )
      ) : (
        <ol className="cash-custody-list">
          {read?.items.map((item) => {
            const latest = item.timeline.at(-1);
            const amountCents = item.amountCents;
            const onItem = (
              type: Parameters<typeof submitCashDepositAction>[0]['operationType'],
              payload: unknown,
            ) => void act(item, type, payload);
            return (
              <li key={item.requestId} className="cash-custody-item" data-state={item.state}>
                <h3 className="cash-custody-item-head">
                  <span className="cash-custody-amount">{dollars(amountCents)}</span>
                  <span
                    className="luna-ws-status cash-custody-state"
                    data-tone={STATE_TONE[item.state]}
                  >
                    {STATE_COPY[item.state]}
                  </span>
                </h3>
                <dl className="cash-custody-facts">
                  <div>
                    <dt>Requested by</dt>
                    <dd>{person(item.requesterUserId)}</dd>
                  </div>
                  <div>
                    <dt>Named custodian</dt>
                    <dd>
                      {person(item.custodianUserId) ?? 'Owner selection pending'}
                      {item.selfReported ? ' · self-reported delivery' : ''}
                    </dd>
                  </div>
                  <div>
                    <dt>Cash removed from till</dt>
                    <dd>{item.handoverAt ? `Yes · ${when(item.handoverAt)}` : 'No'}</dd>
                  </div>
                  <div>
                    <dt>Delivery reported</dt>
                    <dd>
                      {item.state === 'DELIVERY_REPORTED' || item.state === 'OWNER_REVIEWED'
                        ? 'Yes · custodian’s claim'
                        : 'No'}
                    </dd>
                  </div>
                  <div>
                    <dt>Bank settlement confirmed</dt>
                    <dd>No · not confirmed by LUNA</dd>
                  </div>
                  <div>
                    <dt>Request</dt>
                    <dd className="cash-custody-ref">{item.requestId.slice(0, 8)}</dd>
                  </div>
                </dl>
                {isOwner && item.state === 'REQUESTED' && (
                  <div className="cash-custody-actions">
                    <label>
                      Select eligible custodian
                      <select
                        value={selectedCustodians[item.requestId] ?? ''}
                        onChange={(event) =>
                          setSelectedCustodians((previous) => ({
                            ...previous,
                            [item.requestId]: event.target.value,
                          }))
                        }
                      >
                        <option value="">Select a same-shop member</option>
                        {eligible.map((member) => (
                          <option key={member.userId} value={member.userId}>
                            {member.userId === account.userId
                              ? 'You (Owner)'
                              : `${member.role === 'owner' ? 'Owner' : 'Worker'} · ${member.userId}`}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      className="cash-custody-primary"
                      disabled={!online || !!busyId || !selectedCustodians[item.requestId]}
                      onClick={() =>
                        onItem('cash_deposit.decision', {
                          requestId: item.requestId,
                          decision: 'approve',
                          amountCents: item.amountCents,
                          custodianUserId: selectedCustodians[item.requestId] ?? '',
                        })
                      }
                    >
                      Approve exact amount and custodian
                    </button>
                    <button
                      disabled={!online || !!busyId}
                      onClick={() =>
                        onItem('cash_deposit.decision', {
                          requestId: item.requestId,
                          decision: 'reject',
                          reason: 'Owner rejected request',
                        })
                      }
                    >
                      Reject
                    </button>
                  </div>
                )}
                {(item.state === 'REQUESTED' || item.state === 'APPROVED') &&
                  (isOwner || account.userId === item.requesterUserId) && (
                    <div className="cash-custody-actions">
                      <button
                        disabled={!online || !!busyId}
                        onClick={() =>
                          onItem('cash_deposit.cancel', {
                            requestId: item.requestId,
                            reason: 'Cancelled before physical handover',
                          })
                        }
                      >
                        Cancel before handover
                      </button>
                    </div>
                  )}
                {!isOwner &&
                  account.userId === item.requesterUserId &&
                  item.state === 'APPROVED' && (
                    <div className="cash-custody-actions">
                      <button
                        className="cash-custody-primary"
                        disabled={!online || !!busyId || !sessionId}
                        onClick={() =>
                          onItem('bank_deposit.record', {
                            depositId: item.requestId,
                            requestId: item.requestId,
                            custodianUserId: item.custodianUserId,
                            amountCents: item.amountCents,
                          })
                        }
                      >
                        Record physical handover · remove cash from till
                      </button>
                    </div>
                  )}
                {account.userId === item.custodianUserId && item.state === 'HANDED_OVER' && (
                  <form
                    className="cash-custody-actions cash-custody-delivery"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void (async () => {
                        const result = await act(item, 'cash_deposit.delivery_report', {
                          requestId: item.requestId,
                          bankReference: bankReference.trim() || null,
                          evidenceMetadata: evidence.trim() || null,
                        });
                        if (result.accepted) {
                          setBankReference('');
                          setEvidence('');
                        }
                      })();
                    }}
                  >
                    <label>
                      Bank reference (optional)
                      <input
                        value={bankReference}
                        onChange={(event) => setBankReference(event.target.value)}
                      />
                    </label>
                    <label>
                      Evidence description (optional)
                      <input
                        value={evidence}
                        onChange={(event) => setEvidence(event.target.value)}
                      />
                    </label>
                    <button
                      type="submit"
                      className="cash-custody-primary"
                      disabled={!online || !!busyId}
                    >
                      Report delivery to bank
                    </button>
                  </form>
                )}
                {isOwner && item.state === 'DELIVERY_REPORTED' && (
                  <div className="cash-custody-actions cash-custody-evidence">
                    {latest?.bankReference && <p>Bank reference: {latest.bankReference}</p>}
                    {latest?.evidenceMetadata && <p>Evidence: {latest.evidenceMetadata}</p>}
                    {!latest?.bankReference && !latest?.evidenceMetadata && (
                      <p>No bank reference or evidence description was given.</p>
                    )}
                    {item.selfReported && (
                      <p>Owner acted as custodian; delivery is self-reported.</p>
                    )}
                    <p className="cash-custody-note">
                      Evidence is a text description from the custodian; no bank document is
                      attached or verified.
                    </p>
                    <button
                      className="cash-custody-primary"
                      disabled={!online || !!busyId}
                      onClick={() =>
                        onItem('cash_deposit.evidence_review', {
                          requestId: item.requestId,
                          reviewOutcome: 'ACCEPTED',
                          reviewNote: null,
                        })
                      }
                    >
                      Review evidence
                    </button>
                    <button
                      disabled={!online || !!busyId}
                      onClick={() =>
                        onItem('cash_deposit.evidence_review', {
                          requestId: item.requestId,
                          reviewOutcome: 'INSUFFICIENT',
                          reviewNote: 'Evidence requires follow-up',
                        })
                      }
                    >
                      Mark evidence insufficient
                    </button>
                  </div>
                )}
                <details className="cash-custody-history">
                  <summary>Custody history</summary>
                  <ol>
                    {item.timeline.map((event) => (
                      <li key={event.eventId}>
                        <span className="cash-custody-event">
                          {event.type.charAt(0) +
                            event.type.slice(1).toLowerCase().replaceAll('_', ' ')}
                        </span>{' '}
                        · {person(event.actorUserId, event.actorRole)} · {when(event.recordedAt)}
                        {event.note ? ` · ${event.note}` : ''}
                      </li>
                    ))}
                  </ol>
                </details>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
