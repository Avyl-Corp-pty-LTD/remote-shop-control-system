/**
 * Presentation gates for Worker actions, shared by Home, Operations and Customers & Credit so the
 * three surfaces can never disagree. These are the same conditions Worker Home used before the
 * redesign; each focused page still runs its own checks, and the server decides in the end.
 */

export interface WorkerGateSession {
  readonly loading: boolean;
  readonly stale: boolean;
  readonly session: { readonly state: string } | null;
}

export interface WorkerGateInput {
  readonly role: string | null | undefined;
  readonly canCreateOfflineOperation: boolean;
  readonly startupState: string;
  readonly session: WorkerGateSession;
}

export interface WorkerGate {
  readonly enabled: boolean;
  readonly reason: string;
}

export function repaymentGate(input: WorkerGateInput): WorkerGate {
  const { session, startupState } = input;
  const sessionCheckFailed = session.stale && !session.session && !session.loading;
  const enabled =
    input.role === 'worker' &&
    input.canCreateOfflineOperation &&
    startupState === 'ONLINE_READY' &&
    !session.loading &&
    !session.stale &&
    session.session?.state === 'active';
  const reason =
    startupState !== 'ONLINE_READY'
      ? 'Credit repayments need an internet connection. Nothing is saved offline.'
      : sessionCheckFailed || session.stale
        ? 'Check the shop status before recording a repayment.'
        : session.session?.state !== 'active'
          ? 'The shop must be actively trading before a repayment can be recorded.'
          : 'Record cash received toward a customer’s outstanding credit debt.';
  return { enabled, reason };
}

export function registrationGate(
  input: Pick<WorkerGateInput, 'role' | 'startupState'>,
): WorkerGate {
  const enabled = input.role === 'worker' && input.startupState === 'ONLINE_READY';
  return {
    enabled,
    reason: enabled
      ? 'Register a customer for credit after checking their ID.'
      : input.role !== 'worker'
        ? 'Customers are registered from a Worker account.'
        : 'Registering a customer needs an internet connection. Nothing is saved offline.',
  };
}

/** Receiving deliveries and emergency purchases: online, in an active, freshly read session. */
export function procurementGate(
  input: Pick<WorkerGateInput, 'startupState' | 'session'>,
): WorkerGate {
  const { session, startupState } = input;
  const enabled =
    startupState === 'ONLINE_READY' &&
    !session.loading &&
    !session.stale &&
    session.session?.state === 'active';
  const reason =
    startupState !== 'ONLINE_READY'
      ? 'Connect to receive stock or record an emergency purchase.'
      : session.loading || session.stale
        ? 'Shop session status is unavailable. Check the shop status first.'
        : session.session?.state === 'closing'
          ? 'Receiving and local purchases are unavailable while the shop is closing.'
          : session.session?.state === 'open'
            ? 'Start trading before receiving stock or recording an emergency purchase.'
            : 'Open and start the shop session before using these actions.';
  return { enabled, reason };
}

/** Closing-mode counts and deposit custody: online and the fresh session is closing. */
export function closingGate(input: Pick<WorkerGateInput, 'startupState' | 'session'>): WorkerGate {
  const { session, startupState } = input;
  const enabled =
    startupState === 'ONLINE_READY' && !session.stale && session.session?.state === 'closing';
  const reason =
    startupState !== 'ONLINE_READY'
      ? 'Connect to the internet before counting or closing.'
      : session.loading || session.stale
        ? 'Shop session status is unavailable. Check the shop status first.'
        : 'Available after Start closing.';
  return { enabled, reason };
}
