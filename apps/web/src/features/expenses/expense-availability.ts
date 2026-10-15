import type { StartupCapabilities } from '@avyl/sync';
import type { SafeAccountContext } from '../../startup/startup-coordinator';

export interface ExpenseAvailability {
  readonly enabled: boolean;
  readonly reason: string;
}

/**
 * UX gate for the Record Expense entry points. The durable Confirm re-checks
 * everything inside its own transaction and the server stays authoritative.
 */
export function workerExpenseAvailability(input: {
  readonly account: SafeAccountContext | null;
  readonly capabilities: StartupCapabilities;
  readonly startupState: string;
  readonly session: { readonly state: string; readonly stale: boolean } | null;
  readonly sessionCheckFailed?: boolean;
}): ExpenseAvailability {
  const { account, capabilities, startupState, session } = input;
  if (account?.role !== 'worker')
    return { enabled: false, reason: 'Expenses are recorded from a Worker account.' };
  if (
    !capabilities.canCreateOfflineOperation ||
    (startupState !== 'ONLINE_READY' && startupState !== 'OFFLINE_READY')
  )
    return { enabled: false, reason: 'Expense entry is not available right now.' };
  if (input.sessionCheckFailed || (startupState === 'ONLINE_READY' && session?.stale))
    return { enabled: false, reason: 'Check the shop status before recording an expense.' };
  if (session?.state === 'closing')
    return { enabled: false, reason: 'Expenses are paused while the shop is closing.' };
  if (session?.state !== 'active')
    return { enabled: false, reason: 'The shop must be open before an expense can be recorded.' };
  return { enabled: true, reason: 'Record cash taken from the till for a shop expense.' };
}
