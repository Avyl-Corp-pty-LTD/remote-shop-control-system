import { useEffect, useState } from 'react';
import { useAccess } from '../../auth/useAccess';
import { getSupabaseClient } from '../../data/remote/client';
import { loadStockProducts, type StockProductRow } from '../../features/inventory/inventory-client';
import {
  EXPECTED_STOCK_CAPTION,
  formatThousandths,
  STOCK_STATE_LABEL,
  stockStateFor,
} from '../../features/inventory/inventory-domain';
import { WorkerShell } from './WorkerShell';
import { mayRenderWorkerExpected } from '../../features/inventory/worker-stock-visibility';
import { useWorkerStockVisibility } from '../../features/inventory/useWorkerStockVisibility';

export default function WorkerStockPage() {
  const { account } = useAccess();
  const [rows, setRows] = useState<StockProductRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const visibility = useWorkerStockVisibility();
  const canShowExpected = mayRenderWorkerExpected(visibility.state);

  useEffect(() => {
    const state = getSupabaseClient();
    const task =
      account && state.kind === 'ready'
        ? loadStockProducts(state.client, account.shopId)
        : Promise.reject(new Error('Stock is unavailable.'));
    task.then(setRows).catch(() => setFailed(true));
  }, [account]);

  return (
    <WorkerShell
      shopName={account?.shopName ?? 'Your shop'}
      sessionLabel="Stock"
      connection="online"
    >
      <main className="inventory-page" aria-labelledby="stock-title">
        <h1 id="stock-title">Stock</h1>
        {canShowExpected ? <p className="inventory-caption">{EXPECTED_STOCK_CAPTION}</p> : null}
        {failed ? (
          <p role="alert" className="inventory-alert">
            Stock could not be loaded. Check the connection and try again.
          </p>
        ) : rows === null ? (
          <p>Loading stock…</p>
        ) : rows.length === 0 ? (
          <p>No physical products yet.</p>
        ) : (
          <ul className="inventory-list">
            {rows.map((row) => {
              const state = canShowExpected ? stockStateFor(row) : null;
              return (
                <li
                  key={row.productId}
                  className={`inventory-item${state ? ` inventory-item-${state}` : ''}`}
                >
                  <div className="inventory-item-name">
                    <strong>{row.name}</strong>
                    {!row.isActive ? (
                      <span className="inventory-badge">Inactive · not for sale</span>
                    ) : null}
                  </div>
                  {state ? (
                    <div className="inventory-item-state">{STOCK_STATE_LABEL[state]}</div>
                  ) : null}
                  {canShowExpected ? (
                    <div className="inventory-item-quantity">
                      {row.isInitialized
                        ? `${formatThousandths(row.expectedQuantityThousandths, row.unitMaxDecimals)} ${row.unitCode}`
                        : 'No opening stock yet'}
                    </div>
                  ) : null}
                  {canShowExpected && row.inTransitThousandths !== '0' ? (
                    <div className="inventory-item-transit">
                      {formatThousandths(row.inTransitThousandths, row.unitMaxDecimals)}{' '}
                      {row.unitCode} still expected (not stock)
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </main>
    </WorkerShell>
  );
}
