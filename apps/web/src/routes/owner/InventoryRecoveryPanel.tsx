import { useEffect, useState } from 'react';
import { useAccess } from '../../auth/useAccess';
import { localDatabase, type InventoryAttemptRecoveryRecord } from '../../data/local/database';
import {
  closeNeverSentInventoryAttempt,
  listOpenInventoryAttemptRecovery,
  recordInventoryAttemptTerminal,
} from '../../data/local/inventory-attempts';
import { getSupabaseClient } from '../../data/remote/client';
import type { InventorySubmitResult } from '../../features/inventory/inventory-client';

const OPERATION_LABEL: Record<InventoryAttemptRecoveryRecord['operationType'], string> = {
  'purchase.record': 'Purchase order',
  'purchase.receive': 'Receive expected delivery',
  'purchase.record_emergency': 'Emergency purchase',
  'inventory.stock_receive': 'Stock received',
  'inventory.cost_resolution': 'Stock cost resolved',
  'stock.count_submit': 'Stock count',
  'cash.count': 'Cash count',
  'stock.reconciliation_decide': 'Stock reconciliation',
  'inventory.opening_balance': 'Opening stock',
  'inventory.costing.checkpoint_attest': 'Costing checkpoint',
  'inventory.costing.declaration_save': 'Opening cost declaration',
  'inventory.costing.activate': 'Costing activation',
  'cash_deposit.request': 'Cash deposit request',
  'cash_deposit.decision': 'Cash deposit approval',
  'cash_deposit.cancel': 'Cash deposit cancellation',
  'cash_deposit.delivery_report': 'Cash deposit delivery report',
  'cash_deposit.evidence_review': 'Cash deposit evidence review',
  'bank_deposit.record': 'Cash deposit handover',
};

/**
 * Owner recovery for unfinished inventory attempts on this device. Shows safe metadata only. A PREPARED
 * attempt was never sent and may be closed. A SUBMITTED attempt may already have been recorded, so it is
 * never closed here: its canonical status is checked, and it is never resent.
 */
export function InventoryRecoveryPanel({
  replayCostResolution,
}: {
  readonly replayCostResolution?: (attemptId: string) => Promise<InventorySubmitResult>;
}) {
  const { account } = useAccess();
  const [entries, setEntries] = useState<InventoryAttemptRecoveryRecord[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState<string | null>(null);
  const [replaying, setReplaying] = useState<string | null>(null);

  const refresh = () => {
    if (!account) return Promise.resolve();
    return listOpenInventoryAttemptRecovery(localDatabase, account.shopId).then(setEntries);
  };

  useEffect(() => {
    void refresh();
    // refresh reads the account-scoped local index once per account change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account?.shopId]);

  async function closeNeverSent(entry: InventoryAttemptRecoveryRecord) {
    if (!account) return;
    setConfirming(null);
    try {
      await closeNeverSentInventoryAttempt(
        localDatabase,
        { shopId: entry.shopId, actorId: entry.originActorId, attemptId: entry.attemptId },
        { userId: account.userId, isSameShopOwner: true },
      );
      setMessage('Closed. Nothing was recorded for that entry, and it cannot be sent again.');
      await refresh();
    } catch {
      setMessage('This entry can no longer be closed. Check its status instead.');
      await refresh();
    }
  }

  async function checkStatus(entry: InventoryAttemptRecoveryRecord) {
    const state = getSupabaseClient();
    if (!account || state.kind !== 'ready') return;
    const { data, error } = await state.client
      .from('operations')
      .select('state,result_code')
      .eq('shop_id', entry.shopId)
      .eq('operation_id', entry.operationId)
      .maybeSingle();
    if (error) {
      setStatuses({
        ...statuses,
        [entry.attemptId]: 'Status could not be checked. Try again later.',
      });
      return;
    }
    if (!data) {
      setStatuses({
        ...statuses,
        [entry.attemptId]:
          'The server has no record yet. Do not enter it again; check again later.',
      });
      return;
    }
    if (
      data.state === 'accepted' ||
      data.state === 'rejected' ||
      data.state === 'needs_attention'
    ) {
      await recordInventoryAttemptTerminal(
        localDatabase,
        { shopId: entry.shopId, actorId: entry.originActorId, attemptId: entry.attemptId },
        data.state === 'accepted'
          ? 'ACCEPTED'
          : data.state === 'needs_attention'
            ? 'NEEDS_ATTENTION'
            : 'REJECTED',
        data.result_code ?? 'unknown',
      );
      setStatuses({
        ...statuses,
        [entry.attemptId]: `Canonical result confirmed: ${data.state}.`,
      });
      window.dispatchEvent(new Event('avyl:inventory-attempt-resolved'));
      await refresh();
      return;
    }
    setStatuses({
      ...statuses,
      [entry.attemptId]: `Still unresolved on the server: ${data.state}.`,
    });
  }

  async function replayCost(entry: InventoryAttemptRecoveryRecord) {
    if (!replayCostResolution || !account || entry.originActorId !== account.userId) return;
    setReplaying(entry.attemptId);
    try {
      const result = await replayCostResolution(entry.attemptId);
      if (result.kind === 'recorded') {
        setStatuses({ ...statuses, [entry.attemptId]: 'Cost resolution recorded.' });
        window.dispatchEvent(new Event('avyl:inventory-attempt-resolved'));
        await refresh();
      } else if (result.kind === 'unresolved') {
        setStatuses({
          ...statuses,
          [entry.attemptId]: 'Still checking. You can safely retry this same saved request.',
        });
      } else if (result.kind === 'rejected' || result.kind === 'needs_attention') {
        setStatuses({ ...statuses, [entry.attemptId]: `Resolved with result: ${result.code}.` });
        window.dispatchEvent(new Event('avyl:inventory-attempt-resolved'));
        await refresh();
      } else if (result.kind === 'not_recorded') {
        setStatuses({ ...statuses, [entry.attemptId]: `Not recorded: ${result.code}.` });
        window.dispatchEvent(new Event('avyl:inventory-attempt-resolved'));
        await refresh();
      } else {
        setStatuses({ ...statuses, [entry.attemptId]: result.message });
      }
    } catch {
      setStatuses({
        ...statuses,
        [entry.attemptId]: 'Replay could not be completed. Retry the same saved request later.',
      });
    } finally {
      setReplaying(null);
    }
  }

  return (
    <section aria-labelledby="recovery-title" className="inventory-recovery">
      <h2 id="recovery-title">Unfinished inventory entries on this device</h2>
      {message ? <p role="status">{message}</p> : null}
      <p className="inventory-caption">
        Stock work started on this device that has not been confirmed by LUNA.
      </p>
      {entries === null ? (
        <p role="status">Checking…</p>
      ) : entries.length === 0 ? (
        <p>None.</p>
      ) : null}
      <ul className="inventory-list">
        {(entries ?? []).map((entry) => (
          <li key={entry.attemptId} className="inventory-item inventory-item-attention">
            <strong>{OPERATION_LABEL[entry.operationType]}</strong> ·{' '}
            {entry.state === 'PREPARED' ? 'Not sent' : 'Sent, outcome unknown'} · started{' '}
            {entry.createdAt.slice(0, 16).replace('T', ' ')}
            {entry.state === 'PREPARED' && confirming === entry.attemptId ? (
              <div role="group" aria-label="Confirm closing this entry">
                <p>
                  This entry was never sent. Closing it records nothing and it cannot be sent later.
                </p>
                <button
                  type="button"
                  className="inventory-touch"
                  onClick={() => closeNeverSent(entry)}
                >
                  Confirm: close, never sent
                </button>
                <button
                  type="button"
                  className="inventory-touch"
                  onClick={() => setConfirming(null)}
                >
                  Keep entry
                </button>
              </div>
            ) : entry.state === 'PREPARED' ? (
              <button
                type="button"
                className="inventory-touch"
                onClick={() => setConfirming(entry.attemptId)}
              >
                Close: never sent
              </button>
            ) : entry.operationType === 'inventory.cost_resolution' &&
              replayCostResolution &&
              account?.role === 'owner' &&
              entry.originActorId === account.userId ? (
              <>
                <button
                  type="button"
                  className="inventory-touch"
                  disabled={replaying !== null}
                  onClick={() => void replayCost(entry)}
                >
                  {replaying === entry.attemptId
                    ? 'Retrying saved request…'
                    : 'Retry saved request'}
                </button>
                <button
                  type="button"
                  className="inventory-touch"
                  disabled={replaying !== null}
                  onClick={() => void checkStatus(entry)}
                >
                  Check status
                </button>
              </>
            ) : (
              <button type="button" className="inventory-touch" onClick={() => checkStatus(entry)}>
                Check status
              </button>
            )}
            {statuses[entry.attemptId] ? <p>{statuses[entry.attemptId]}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
