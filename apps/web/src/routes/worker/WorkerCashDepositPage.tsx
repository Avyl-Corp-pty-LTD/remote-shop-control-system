import { CashDepositCustodyPanel } from '../../features/cash/CashDepositCustodyPanel';
import { useAccess } from '../../auth/useAccess';
import { useShopSession } from '../../features/sessions/useShopSession';
import { WorkerShell } from './WorkerShell';

export default function WorkerCashDepositPage() {
  const { startupState } = useAccess();
  const session = useShopSession({ includeClosed: true });
  return (
    <WorkerShell
      connection={startupState === 'ONLINE_READY' && !session.stale ? 'online' : 'offline'}
      roleLabel="Worker"
      expenseEnabled={false}
      expenseUnavailableReason="Use the approved cash deposit flow for till cash."
      saleEnabled={false}
      saleUnavailableReason="Complete the cash custody action first."
      sessionLabel={session.session?.state ?? 'No current session'}
      shopName="Shop"
    >
      <main className="worker-home">
        <p className="worker-eyebrow">CASH CUSTODY</p>
        <h1>Bank deposit</h1>
        {session.stale && (
          <p role="alert">Refresh shop status before starting a cash custody action.</p>
        )}
        <CashDepositCustodyPanel sessionId={session.stale ? null : (session.session?.id ?? null)} />
      </main>
    </WorkerShell>
  );
}
