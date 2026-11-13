import { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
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
import { useOwnerOnlineGuard } from '../../features/owner/assert-owner-online';
import { invalidateOwnerModules } from '../../data/remote/owner-dashboard';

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
  const { account, capabilities } = useAccess();
  const assertOnline = useOwnerOnlineGuard();
  const queryClient = useQueryClient();
  const shopId = account?.shopId ?? null;
  const [counts, setCounts] = useState<StockReconciliationCount[] | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [message, setMessage] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [recoveryCount, setRecoveryCount] = useState(0);

  const refresh = useCallback(async () => {
    const supabase = getSupabaseClient();
    setLoadState('loading');
    setCounts(null);
    if (!shopId || supabase.kind !== 'ready') {
      setLoadState('failed');
      throw new Error('Reconciliation is unavailable.');
    }
    try {
      const [nextCounts, recoveries] = await Promise.all([
        loadStockReconciliation(supabase.client, shopId),
        listOpenInventoryAttemptRecovery(localDatabase, shopId),
      ]);
      setCounts(nextCounts);
      setRecoveryCount(
        recoveries.filter((item) => item.operationType === 'stock.reconciliation_decide').length,
      );
      setLoadState('loaded');
    } catch (error) {
      setLoadState('failed');
      throw error;
    }
  }, [shopId]);

  useEffect(() => {
    void Promise.resolve()
      .then(refresh)
      .catch(() => {
        setLoadState('failed');
        setMessage('Reconciliation could not be loaded. Reconnect and try again.');
      });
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
      // runInventoryAttempt persists local envelopes before its transport call.
      assertOnline();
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
      const successMessage =
        outcome.state === 'accepted'
          ? decision === 'approve'
            ? 'Adjustment recorded.'
            : 'Marked Not adjusted.'
          : outcome.state === 'unknown'
            ? 'The result is not confirmed. Check the saved operation status before making another decision.'
            : `Decision not recorded (${outcome.code ?? outcome.state}).`;
      setMessage(successMessage);
      if (
        outcome.state === 'accepted' ||
        outcome.state === 'rejected' ||
        outcome.state === 'needs_attention'
      ) {
        const modules =
          outcome.state === 'accepted'
            ? ['stock', 'attention', 'home', 'activity']
            : ['attention', 'home', 'activity'];
        void invalidateOwnerModules(
          queryClient,
          account.shopId,
          account.authGeneration,
          modules,
        ).catch(() => undefined);
        try {
          await refresh();
        } catch {
          setMessage("Saved, but couldn't refresh.");
        }
      }
    } catch (error) {
      setMessage(
        error instanceof Error && error.message.includes('owner_offline')
          ? 'Connect to make this change.'
          : error instanceof Error
            ? error.message
            : 'Decision could not be recorded.',
      );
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
      {message ? (
        <p role="status">
          {message}
          {message === "Saved, but couldn't refresh." && (
            <button
              type="button"
              onClick={() =>
                void refresh()
                  .then(() => setMessage('Stock refreshed.'))
                  .catch(() => setMessage("Saved, but couldn't refresh."))
              }
            >
              Refresh
            </button>
          )}
        </p>
      ) : null}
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
          disabled={busyKey === 'recovery' || !capabilities.canSync}
          onClick={() => void checkRecoveries()}
        >
          Check saved decision status
        </button>
      ) : null}
      {counts === null ? (
        loadState === 'failed' ? (
          <p role="alert">
            Count results are unavailable. No count decision can be made until the reader succeeds.{' '}
            <button
              type="button"
              onClick={() => void refresh().catch(() => setLoadState('failed'))}
            >
              Retry count results
            </button>
          </p>
        ) : (
          <p role="status">Loading count results…</p>
        )
      ) : counts.length === 0 ? (
        <div className="luna-ws-inline-state" data-kind="empty">
          <p>No submitted counts.</p>
          <p className="inventory-caption">
            Counts that Workers submit while closing the shop appear here for a decision. No count
            does not mean stock is reconciled.
          </p>
        </div>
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
                <li className="inventory-item luna-stock-count-line" key={line.productId}>
                  <div className="luna-stock-count-head">
                    <strong>{line.productName}</strong>
                    <p
                      className="luna-ws-status"
                      data-tone={line.state === 'pending' ? 'warn' : 'neutral'}
                    >
                      {statusLabel(line.state)}
                    </p>
                  </div>
                  <dl className="luna-stock-count-facts">
                    <div className="luna-fp-row">
                      <dt>Expected (system record)</dt>
                      <dd>
                        {formatThousandths(line.expectedThousandths, line.unitMaxDecimals)}{' '}
                        {line.unitCode}
                      </dd>
                    </div>
                    <div className="luna-fp-row">
                      <dt>Counted (physical)</dt>
                      <dd>
                        {formatThousandths(line.countedThousandths, line.unitMaxDecimals)}{' '}
                        {line.unitCode}
                      </dd>
                    </div>
                    <div className="luna-fp-row">
                      <dt>Difference</dt>
                      <dd>
                        {formatThousandths(line.differenceThousandths, line.unitMaxDecimals)}{' '}
                        {line.unitCode}
                      </dd>
                    </div>
                  </dl>
                  <p className="luna-stock-count-variance">
                    {varianceLabel(line)}
                    {ratio === null ? '' : ` · ${ratio}`}
                  </p>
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
                        disabled={busyKey !== null || !capabilities.canSync}
                        onClick={() => void decide(count, line, 'approve')}
                      >
                        Approve adjustment
                      </button>
                      <button
                        type="button"
                        className="inventory-touch"
                        disabled={busyKey !== null || !capabilities.canSync}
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
