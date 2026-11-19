import { CashDepositCustodyPanel } from '../../features/cash/CashDepositCustodyPanel';
import { useShopSession } from '../../features/sessions/useShopSession';
import { WorkerShell } from './WorkerShell';

export default function WorkerCashDepositPage() {
  const session = useShopSession({ includeClosed: true });
  return (
    <WorkerShell>
      <section aria-labelledby="cash-deposit-title" className="worker-home">
        <p className="worker-eyebrow">CASH CUSTODY</p>
        <h1 id="cash-deposit-title">Bank deposit</h1>
        {session.stale && (
          <p role="alert">Refresh shop status before starting a cash custody action.</p>
        )}
        <CashDepositCustodyPanel sessionId={session.stale ? null : (session.session?.id ?? null)} />
      </section>
    </WorkerShell>
  );
}
