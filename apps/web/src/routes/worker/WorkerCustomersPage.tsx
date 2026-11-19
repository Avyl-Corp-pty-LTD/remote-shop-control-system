import { HandCoins, UserRoundPlus } from 'lucide-react';
import { useAccess } from '../../auth/useAccess';
import { useShopSession } from '../../features/sessions/useShopSession';
import { WorkerShell } from './WorkerShell';
import { WorkerActionGroup, WorkerActionTile, WorkerPageHeader } from './WorkerWorkspace';
import { registrationGate, repaymentGate } from './worker-availability';

/**
 * Customers & Credit organises the two existing Worker customer workflows. It adds no reader and no
 * business rule: identity checks, credit positions and repayment allocation stay on their pages.
 */
export default function WorkerCustomersPage() {
  const { account, capabilities, startupState } = useAccess();
  const session = useShopSession({ includeClosed: true });
  const gateInput = {
    role: account?.role,
    canCreateOfflineOperation: capabilities.canCreateOfflineOperation,
    startupState,
    session,
  };
  const registration = registrationGate(gateInput);
  const repayment = repaymentGate(gateInput);

  return (
    <WorkerShell surface="branded">
      <div className="worker-luna-workspace" aria-labelledby="worker-customers-title" role="region">
        <WorkerPageHeader
          eyebrow="CUSTOMERS"
          title="Customers & Credit"
          titleId="worker-customers-title"
        >
          <p>Register credit customers and record cash they pay toward their credit.</p>
        </WorkerPageHeader>
        <WorkerActionGroup id="worker-customer-actions" title="Customer tasks">
          <WorkerActionTile
            available={registration.enabled}
            description="Check the customer’s ID, then register them for credit."
            icon={UserRoundPlus}
            id="worker-register-customer"
            title="Register customer"
            to="/worker/register-customer"
            unavailableReason={registration.reason}
          />
          <WorkerActionTile
            available={repayment.enabled}
            description={repayment.reason}
            icon={HandCoins}
            id="worker-credit-repayment"
            title="Credit repayment"
            to="/worker/repayment"
            unavailableReason={repayment.reason}
          />
        </WorkerActionGroup>
      </div>
    </WorkerShell>
  );
}
