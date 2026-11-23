import { CashDepositCustodyPanel } from '../../features/cash/CashDepositCustodyPanel';
import { useShopSession } from '../../features/sessions/useShopSession';
import { WorkerClosingJourney } from './WorkerClosingJourney';
import { WorkerShell } from './WorkerShell';
import { WorkerPageHeader } from './WorkerWorkspace';
import { Link } from 'react-router-dom';

export default function WorkerCashDepositPage() {
  const session = useShopSession({ includeClosed: true });
  return (
    <WorkerShell>
      <div className="worker-luna-workspace worker-count worker-count-custody">
        <WorkerPageHeader
          eyebrow={session.session?.state === 'closing' ? 'CLOSING MODE' : 'CASH CUSTODY'}
          title="Bank deposit custody"
          titleId="cash-deposit-title"
        >
          <p>Use this only when cash is physically handed over for the bank.</p>
        </WorkerPageHeader>
        <WorkerClosingJourney current="deposit" />
        {session.stale && (
          <p className="worker-luna-notice worker-luna-notice-warn" role="alert">
            Refresh shop status before starting a cash custody action.
          </p>
        )}
        <CashDepositCustodyPanel
          continueWithoutDeposit={{ to: '/worker/cash-count' }}
          sessionId={session.stale ? null : (session.session?.id ?? null)}
        />
        <p className="worker-count-back">
          <Link to="/worker/operations#closing">Back to closing</Link>
        </p>
      </div>
    </WorkerShell>
  );
}
