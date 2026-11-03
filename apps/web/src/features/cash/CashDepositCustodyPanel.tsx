import { useCallback, useState } from 'react';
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

function cashInputFromCents(cents: string) {
  const amount = BigInt(cents);
  return `${amount / 100n}.${(amount % 100n).toString().padStart(2, '0')}`;
}

export function CashDepositCustodyPanel({ sessionId }: { readonly sessionId: string | null }) {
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
    queryKey: ['cash-custody', account?.shopId, account?.authGeneration],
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
  const activePendingRequestId =
    pendingRequestId ?? pendingRequestRecovery.data?.requestId ?? null;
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
  const isOwner = account.role === 'owner';
  const eligible = isOwner
    ? custodians
    : custodians.filter((member) => member.userId !== account.userId);
  return (
    <section aria-labelledby="cash-custody-title">
      <h2 id="cash-custody-title">Bank deposit custody</h2>
      <p>
        Cash removed from till is recorded at physical handover. Delivery reported is a custodian
        claim. Bank settlement is not confirmed in Sprint 3E.
      </p>
      {!online && (
        <p role="alert">
          Connect to the internet to use cash custody. Offline actions are disabled.
        </p>
      )}
      {!sessionId && !isOwner && <p role="alert">No eligible current session is available.</p>}
      {message && <p role="status">{message}</p>}
      {(error || custodyQuery.error) && (
        <p role="alert">
          {error ?? 'Cash custody history could not be loaded. Reconnect and refresh.'}
        </p>
      )}

      {!isOwner && sessionId && (
        <form onSubmit={(event) => void requestDeposit(event)}>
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
        </form>
      )}

      {(read?.items ?? []).length === 0 ? (
        <p>No cash custody requests.</p>
      ) : (
        <ol>
          {read?.items.map((item) => {
            const latest = item.timeline.at(-1);
            const amountCents = item.amountCents;
            const onItem = (
              type: Parameters<typeof submitCashDepositAction>[0]['operationType'],
              payload: unknown,
            ) => void act(item, type, payload);
            return (
              <li key={item.requestId}>
                <h3>
                  {dollars(amountCents)} · {item.state.replaceAll('_', ' ')}
                </h3>
                <dl>
                  <dt>Request</dt>
                  <dd>{item.requestId}</dd>
                  <dt>Requester</dt>
                  <dd>{item.requesterUserId}</dd>
                  <dt>Named custodian</dt>
                  <dd>
                    {item.custodianUserId ?? 'Owner selection pending'}
                    {item.selfReported ? ' · self-reported delivery' : ''}
                  </dd>
                  <dt>Session</dt>
                  <dd>{item.sessionId}</dd>
                  <dt>Cash removed from till</dt>
                  <dd>{item.handoverAt ? `Yes · ${item.handoverAt}` : 'No'}</dd>
                  <dt>Delivery reported</dt>
                  <dd>
                    {item.state === 'DELIVERY_REPORTED' || item.state === 'OWNER_REVIEWED'
                      ? 'Yes'
                      : 'No'}
                  </dd>
                  <dt>Bank settlement confirmed</dt>
                  <dd>No</dd>
                </dl>
                {isOwner && item.state === 'REQUESTED' && (
                  <div>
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
                            {member.role === 'owner' ? 'Owner' : 'Worker'} · {member.userId}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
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
                  )}
                {!isOwner &&
                  account.userId === item.requesterUserId &&
                  item.state === 'APPROVED' && (
                    <button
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
                  )}
                {account.userId === item.custodianUserId && item.state === 'HANDED_OVER' && (
                  <form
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
                    <button type="submit" disabled={!online || !!busyId}>
                      Report delivery to bank
                    </button>
                  </form>
                )}
                {isOwner && item.state === 'DELIVERY_REPORTED' && (
                  <div>
                    {latest?.bankReference && <p>Bank reference: {latest.bankReference}</p>}
                    {latest?.evidenceMetadata && <p>Evidence: {latest.evidenceMetadata}</p>}
                    {item.selfReported && (
                      <p>Owner acted as custodian; delivery is self-reported.</p>
                    )}
                    <button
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
                <details>
                  <summary>Custody history</summary>
                  <ol>
                    {item.timeline.map((event) => (
                      <li key={event.eventId}>
                        {event.type.replaceAll('_', ' ')} · {event.actorRole} · {event.actorUserId}{' '}
                        · {event.recordedAt}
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
