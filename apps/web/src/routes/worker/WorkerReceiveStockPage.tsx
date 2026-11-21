import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAccess } from '../../auth/useAccess';
import { localDatabase } from '../../data/local/database';
import { getSupabaseClient } from '../../data/remote/client';
import { createSupabaseInventoryRpcPort } from '../../data/remote/inventory-rpc-port';
import { useShopSession } from '../../features/sessions/useShopSession';
import {
  createRecordContext,
  loadReceivingLines,
  loadStockProducts,
  listPendingStockReceiveAttempts,
  NOT_SENT_MESSAGE,
  submitStockReceive,
  replayPendingStockReceive,
  type StockProductRow,
} from '../../features/inventory/inventory-client';
import { useOnline } from '../../features/inventory/use-online';
import {
  ReceiveStockPanel,
  type StockReceiveOutcome,
  type StockReceiveSubmission,
} from '../owner/ReceiveStockPanel';
import { WorkerShell } from './WorkerShell';

/**
 * Worker → Receive stock: record that stock arrived, without any purchase order. A Worker states quantities only: the
 * cost of what arrived is the Owner's to add, so every Worker receipt is recorded with unknown cost and shows up for
 * the Owner in Activity and Attention, attributed to the Worker. No cost is shown to the Worker.
 */
export default function WorkerReceiveStockPage() {
  const { account } = useAccess();
  const sessionState = useShopSession({ includeClosed: false });
  const session = sessionState.session;
  const online = useOnline();
  const shopId = account?.shopId;
  const [products, setProducts] = useState<StockProductRow[] | null>(null);
  const [productsState, setProductsState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [waitingOrders, setWaitingOrders] = useState(0);

  const refresh = useCallback(() => {
    const state = getSupabaseClient();
    setProductsState('loading');
    if (!shopId || state.kind !== 'ready') {
      setProductsState('failed');
      return;
    }
    loadStockProducts(state.client, shopId)
      .then((rows) => {
        setProducts(rows);
        setProductsState('loaded');
      })
      .catch(() => {
        setProducts(null);
        setProductsState('failed');
      });
  }, [shopId]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    refresh();
  }, [refresh]);
  // Earlier purchase orders that still expect stock can be finished from the legacy screen.
  useEffect(() => {
    const state = getSupabaseClient();
    if (!shopId || state.kind !== 'ready') return;
    let live = true;
    loadReceivingLines(state.client, shopId)
      .then((lines) => {
        if (live)
          setWaitingOrders(
            new Set(
              lines
                .filter((line) => BigInt(line.remainingThousandths) > 0n)
                .map((line) => line.purchaseId),
            ).size,
          );
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [shopId]);

  async function submit(input: StockReceiveSubmission): Promise<StockReceiveOutcome> {
    const state = getSupabaseClient();
    if (state.kind !== 'ready' || !account || !session)
      return { kind: 'not_sent', message: NOT_SENT_MESSAGE };
    const outcome = await submitStockReceive(
      createRecordContext({
        db: localDatabase,
        client: state.client,
        shopId: account.shopId,
        actorId: account.userId,
        deviceId: account.deviceId,
        membershipId: account.membershipId,
        shopSessionId: session.id,
      }),
      {
        attemptId: input.attemptId,
        receiptId: input.receiptId,
        role: 'worker',
        lines: input.lines,
      },
    );
    if (outcome.kind === 'recorded') return { kind: 'recorded' };
    if (outcome.kind === 'unresolved') return { kind: 'unresolved' };
    if (outcome.kind === 'not_sent') return { kind: 'not_sent', message: outcome.message };
    return { kind: 'refused', code: outcome.code };
  }

  const restorePendingStockReceipts = useCallback(() => {
    if (!account || account.role !== 'worker') return Promise.resolve([] as string[]);
    return listPendingStockReceiveAttempts({
      db: localDatabase,
      shopId: account.shopId,
      actorId: account.userId,
    });
  }, [account]);

  const recoverStockReceipt = useCallback(
    async (attemptId: string): Promise<StockReceiveOutcome> => {
      const state = getSupabaseClient();
      if (!account || account.role !== 'worker' || state.kind !== 'ready')
        return { kind: 'not_sent', message: NOT_SENT_MESSAGE };
      const result = await replayPendingStockReceive(
        {
          db: localDatabase,
          shopId: account.shopId,
          actorId: account.userId,
          port: createSupabaseInventoryRpcPort(state.client),
        },
        attemptId,
      );
      if (result.kind === 'recorded') return { kind: 'recorded' };
      if (result.kind === 'unresolved') return { kind: 'unresolved' };
      if (result.kind === 'not_sent') return { kind: 'not_sent', message: result.message };
      return { kind: 'refused', code: result.code };
    },
    [account],
  );

  return (
    <WorkerShell>
      <section className="inventory-page" aria-labelledby="receive-stock-title">
        <h1 id="receive-stock-title">Receive stock</h1>
        {!session ? (
          <p role="alert" className="inventory-alert">
            The shop is not open yet. <Link to="/worker">Go back</Link> and open it first.
          </p>
        ) : null}
        <ReceiveStockPanel
          online={online}
          onRetryProducts={refresh}
          products={products}
          productsState={productsState}
          role="worker"
          restorePending={restorePendingStockReceipts}
          recover={recoverStockReceipt}
          submit={submit}
        />
        {waitingOrders > 0 ? (
          <p role="status">
            {waitingOrders} earlier {waitingOrders === 1 ? 'order is' : 'orders are'} still
            expecting stock. <Link to="/worker/receive-orders">Finish earlier orders</Link>
          </p>
        ) : null}
        <p>
          <Link to="/worker/operations">Back to actions</Link>
        </p>
      </section>
    </WorkerShell>
  );
}
