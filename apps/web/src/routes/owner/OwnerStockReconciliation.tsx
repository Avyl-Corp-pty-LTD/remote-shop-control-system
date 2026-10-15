import { useCallback, useEffect, useState } from 'react';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import { listOpenInventoryAttemptRecovery } from '../../data/local/inventory-attempts';
import { getSupabaseClient } from '../../data/remote/client';
import {
  decideStockReconciliation,
  loadStockReconciliation,
  recoverStockReconciliation,
  type StockReconciliationCount,
  type StockReconciliationLine,
} from '../../features/inventory/stock-reconciliation-client';
import { formatThousandths } from '../../features/inventory/inventory-domain';

function varianceLabel(line: StockReconciliationLine): string {
  const difference = BigInt(line.differenceThousandths);
  if (difference > 0n) return 'Counted more than expected';
  if (difference < 0n) return 'Counted less than expected';
  return 'Count matches expected';
}

function percentage(line: StockReconciliationLine): string | null {
  const expected = BigInt(line.expectedThousandths);
  const difference = BigInt(line.differenceThousandths);
  if (expected <= 0n || difference === 0n) return null;
  return `${((Number(difference) / Number(expected)) * 100).toFixed(1)}%`;
}

function statusLabel(state: StockReconciliationLine['state']): string {
  switch (state) {
    case 'zero_difference':
      return 'Count matches expected';
    case 'adjusted':
      return 'Adjusted';
    case 'not_adjusted':
      return 'Not adjusted';
    case 'pending_investigation':
      return 'Pending investigation · Needs Attention';
    case 'superseded':
      return 'Superseded by newer count evidence';
    case 'pending':
      return 'Needs review';
  }
}

export function OwnerStockReconciliation() {
  const { account } = useAccess();
  const shopId = account?.shopId ?? null;
  const [counts, setCounts] = useState<StockReconciliationCount[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [recoveryCount, setRecoveryCount] = useState(0);

  const refresh = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!shopId || supabase.kind !== 'ready') return;
    const [nextCounts, recoveries] = await Promise.all([
      loadStockReconciliation(supabase.client, shopId),
      listOpenInventoryAttemptRecovery(localDatabase, shopId),
    ]);
    setCounts(nextCounts);
    setRecoveryCount(
      recoveries.filter((item) => item.operationType === 'stock.reconciliation_decide').length,
    );
  }, [shopId]);

  useEffect(() => {
    void Promise.resolve()
      .then(refresh)
      .catch(() => setMessage('Reconciliation could not be loaded. Reconnect and try again.'));
  }, [refresh]);

  async function decide(
    count: StockReconciliationCount,
    line: StockReconciliationLine,
    decision: 'approve' | 'reject',
  ) {
    const supabase = getSupabaseClient();
    if (!account || supabase.kind !== 'ready') return;
    const key = `${count.countId}:${line.productId}`;
    setBusyKey(key);
    setMessage(null);
    try {
      const outcome = await decideStockReconciliation({
        client: supabase.client,
        db: localDatabase,
        shopId: account.shopId,
        actorId: account.userId,
        membershipId: account.membershipId,
        deviceId: account.deviceId,
        attemptId: crypto.randomUUID(),
        decisionId: crypto.randomUUID(),
        decisionLineId: crypto.randomUUID(),
        count,
        line,
        decision,
      });
      setMessage(
        outcome.state === 'accepted'
          ? decision === 'approve'
            ? 'Adjustment recorded.'
            : 'Marked Not adjusted.'
          : outcome.state === 'unknown'
            ? 'The result is not confirmed. Check the saved operation status before making another decision.'
            : `Decision not recorded (${outcome.code ?? outcome.state}).`,
      );
      if (
        outcome.state === 'accepted' ||
        outcome.state === 'rejected' ||
        outcome.state === 'needs_attention'
      )
        await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Decision could not be recorded.');
    } finally {
      setBusyKey(null);
    }
  }

  async function checkRecoveries() {
    const supabase = getSupabaseClient();
    if (!account || supabase.kind !== 'ready') return;
    setBusyKey('recovery');
    try {
      const recoveries = await listOpenInventoryAttemptRecovery(localDatabase, account.shopId);
      const decisionAttempts = recoveries.filter(
        (item) => item.operationType === 'stock.reconciliation_decide',
      );
      for (const item of decisionAttempts) {
        await recoverStockReconciliation({
          client: supabase.client,
          db: localDatabase,
          shopId: account.shopId,
          actorId: item.originActorId,
          attemptId: item.attemptId,
        });
      }
      await refresh();
      setMessage('Saved decision status checked. No operation was resent.');
    } catch {
      setMessage('Decision status could not be checked. Try again when connected.');
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <section aria-labelledby="stock-reconciliation-title">
      <h2 id="stock-reconciliation-title">Stock count reconciliation</h2>
      <p className="inventory-caption">
        Review differences recorded by the Worker. A count difference does not identify its cause.
      </p>
      {message ? <p role="status">{message}</p> : null}
      {recoveryCount > 0 ? (
        <p role="status">
          {recoveryCount} saved decision result{recoveryCount === 1 ? '' : 's'} need a status check.
          No decision will be resent.
        </p>
      ) : null}
      {recoveryCount > 0 ? (
        <button
          type="button"
          className="inventory-touch"
          disabled={busyKey === 'recovery'}
          onClick={() => void checkRecoveries()}
        >
          Check saved decision status
        </button>
      ) : null}
      {counts === null ? (
        <p>Loading count results…</p>
      ) : counts.length === 0 ? (
        <p>No submitted counts.</p>
      ) : null}
      {(counts ?? []).map((count) => (
        <article
          className="inventory-item"
          key={count.countId}
          aria-label={`Stock count attempt ${count.closingAttemptSeq}`}
        >
          <h3>Closing attempt {count.closingAttemptSeq}</h3>
          <p className="inventory-caption">
            Count recorded {count.recordedAt.slice(0, 16).replace('T', ' ')}
          </p>
          <ul className="inventory-list">
            {count.lines.map((line) => {
              const ratio = percentage(line);
              return (
                <li className="inventory-item" key={line.productId}>
                  <strong>{line.productName}</strong>
                  <div>
                    Expected {formatThousandths(line.expectedThousandths, line.unitMaxDecimals)} ·
                    Counted {formatThousandths(line.countedThousandths, line.unitMaxDecimals)} ·
                    Difference {formatThousandths(line.differenceThousandths, line.unitMaxDecimals)}{' '}
                    {line.unitCode}
                  </div>
                  <div>
                    {varianceLabel(line)}
                    {ratio === null ? '' : ` · ${ratio}`}
                  </div>
                  <p>{statusLabel(line.state)}</p>
                  {line.unresolvedOperations.map((operation) => (
                    <div className="inventory-caption" key={operation.operationId}>
                      <p>Related unsynced or rejected Sale operation</p>
                      <p>
                        Quantity:{' '}
                        {operation.quantityProvenanceStatus === 'unparseable'
                          ? 'unknown'
                          : `${formatThousandths(
                              operation.derivedPhysicalQuantityThousandths ?? '0',
                              line.unitMaxDecimals,
                            )} ${line.unitCode}`}
                      </p>
                      <p>Operation status: {operation.currentState}</p>
                    </div>
                  ))}
                  {line.state === 'pending' ? (
                    <div className="inventory-actions" aria-label={`Decide ${line.productName}`}>
                      <button
                        type="button"
                        className="inventory-touch"
                        disabled={busyKey !== null}
                        onClick={() => void decide(count, line, 'approve')}
                      >
                        Approve adjustment
                      </button>
                      <button
                        type="button"
                        className="inventory-touch"
                        disabled={busyKey !== null}
                        onClick={() => void decide(count, line, 'reject')}
                      >
                        Reject · Not adjusted
                      </button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </article>
      ))}
    </section>
  );
}
