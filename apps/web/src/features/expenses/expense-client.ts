import { physicalResolutionPolicy } from '@avyl/sync';
import type { StartupCapabilities, StartupState } from '@avyl/sync';
import type { WorkerExpenseCategoryCode } from '@avyl/sync-contracts';
import { localDatabase, type ExpenseAttemptRecord } from '../../data/local/database';
import { readAuthContext } from '../../data/local/auth-context';
import { getActorOperation, getActorResult } from '../../data/local/outbox-repository';
import {
  cancelExpenseAttempt,
  confirmExpenseAttempt,
  ExpenseAttemptConflictError,
  ExpenseAttemptInvalidError,
  ExpenseConfirmRefusedError,
  getExpenseAttempt,
  prepareExpenseAttempt,
} from '../../data/local/expense-attempts';
import { createSupabaseOperationTransport } from '../../data/remote/operation-transport';
import { getSupabaseClient } from '../../data/remote/client';
import { syncUntilBlocked } from '../../offline/sync-coordinator';
import type { SafeAccountContext } from '../../startup/startup-coordinator';

/**
 * Result of the durable Confirm and of later status reads. `saved_locally` is the
 * only state after which the Worker may take cash. Nothing here is ledger truth.
 */
export type ExpenseRecordResult =
  | { readonly kind: 'saved_locally'; readonly operationId: string }
  | { readonly kind: 'accepted'; readonly operationId: string }
  | {
      readonly kind: 'needs_owner_review';
      readonly operationId: string;
      readonly reasonCode: string | null;
    }
  | {
      readonly kind: 'not_saved';
      readonly message: string;
      readonly retrySameAttempt: boolean;
    };

export const EXPENSE_NOT_SAVED_MESSAGE =
  'This expense was not saved. Do not take cash from the till.';

function readyForExpense(state: StartupState): boolean {
  return state === 'ONLINE_READY' || state === 'OFFLINE_READY';
}

async function isCurrentWorker(account: SafeAccountContext): Promise<boolean> {
  const auth = await readAuthContext(localDatabase);
  return (
    auth.kind === 'valid' &&
    auth.context.status === 'authenticated' &&
    auth.context.operationalState === 'ready' &&
    auth.context.userId === account.userId &&
    auth.context.generation === account.authGeneration
  );
}

export type PrepareExpenseResult =
  | { readonly kind: 'prepared'; readonly attempt: ExpenseAttemptRecord }
  | { readonly kind: 'blocked'; readonly message: string };

/** Starts durable review. PREPARED has no cash, sequence, outbox or projection effect. */
export async function startExpenseReview(input: {
  readonly account: SafeAccountContext;
  readonly startupState: StartupState;
  readonly capabilities: StartupCapabilities;
  readonly session: { readonly id: string; readonly state: string; readonly stale: boolean };
  readonly attemptId: string;
  readonly categoryCode: WorkerExpenseCategoryCode;
  readonly note: string;
  readonly amountCents: string;
}): Promise<PrepareExpenseResult> {
  const { account, startupState, capabilities, session } = input;
  if (
    account.role !== 'worker' ||
    !readyForExpense(startupState) ||
    !capabilities.canCreateOfflineOperation
  )
    return {
      kind: 'blocked',
      message: 'AVYL cannot safely save an expense right now. Check shop access and try again.',
    };
  if (session.state !== 'active')
    return { kind: 'blocked', message: 'The shop must be open before an expense can be recorded.' };
  if (startupState === 'ONLINE_READY' && session.stale)
    return {
      kind: 'blocked',
      message: 'Shop status could not be confirmed. Check the connection and try again.',
    };
  try {
    const result = await prepareExpenseAttempt(localDatabase, {
      shopId: account.shopId,
      actorId: account.userId,
      attemptId: input.attemptId,
      membershipId: account.membershipId,
      sessionId: session.id,
      categoryCode: input.categoryCode,
      ...(input.categoryCode === 'other' ? { note: input.note } : {}),
      amountCents: input.amountCents,
    });
    return { kind: 'prepared', attempt: result.attempt };
  } catch (error) {
    if (error instanceof ExpenseAttemptConflictError)
      return { kind: 'blocked', message: 'This draft changed. Start the expense again.' };
    if (error instanceof ExpenseAttemptInvalidError)
      return { kind: 'blocked', message: error.message };
    return {
      kind: 'blocked',
      message: 'AVYL could not prepare this expense on the tablet. No cash has been taken.',
    };
  }
}

export async function discardExpenseDraft(
  account: SafeAccountContext,
  attemptId: string,
): Promise<boolean> {
  try {
    return await cancelExpenseAttempt(localDatabase, account.shopId, account.userId, attemptId);
  } catch {
    return false;
  }
}

async function readExpenseStatus(
  account: SafeAccountContext,
  operationId: string,
): Promise<ExpenseRecordResult> {
  const operation = await getActorOperation(
    localDatabase,
    account.shopId,
    account.userId,
    operationId,
  );
  if (!operation || operation.deliveryState === 'LOCAL_RECOVERY')
    return { kind: 'needs_owner_review', operationId, reasonCode: null };
  if (operation.businessOutcome === 'ACCEPTED') return { kind: 'accepted', operationId };
  if (operation.businessOutcome !== 'NONE') {
    const result = await getActorResult(localDatabase, account.shopId, account.userId, operationId);
    if (
      physicalResolutionPolicy(
        'expense.record',
        operation.businessOutcome,
        result?.resultCode ?? null,
      ) === 'unresolved_physical'
    )
      return { kind: 'needs_owner_review', operationId, reasonCode: result?.resultCode ?? null };
  }
  return { kind: 'saved_locally', operationId };
}

/** Reads the canonical actor-scoped outbox state; used to upgrade the result screen. */
export async function readWorkerExpenseStatus(
  account: SafeAccountContext,
  operationId: string,
): Promise<ExpenseRecordResult | { readonly kind: 'account_changed' }> {
  if (!(await isCurrentWorker(account))) return { kind: 'account_changed' };
  return readExpenseStatus(account, operationId);
}

function startOnlineExpenseSync(
  account: SafeAccountContext,
  stillCurrent: () => Promise<boolean>,
): void {
  // Let the durable-save result reach the Worker before any sync work starts.
  setTimeout(() => {
    void (async () => {
      if (!(await stillCurrent())) return;
      const clientState = getSupabaseClient();
      if (clientState.kind !== 'ready') return;
      await syncUntilBlocked(
        {
          db: localDatabase,
          transport: createSupabaseOperationTransport(clientState.client),
          expectedAuthGeneration: account.authGeneration,
          isCurrent: stillCurrent,
        },
        {
          shopId: account.shopId,
          actorId: account.userId,
          deviceId: account.deviceId,
          membershipId: account.membershipId,
        },
      );
    })().catch((error: unknown) => {
      console.error('The background expense sync pass failed.', error);
    });
  }, 0);
}

/**
 * The durable Confirm boundary: only after this resolves with `saved_locally` may
 * the Worker take cash. Any failure means no outbox row, no sequence and no
 * projection, and the Worker is told not to take cash.
 */
export async function confirmWorkerExpense(input: {
  readonly account: SafeAccountContext;
  readonly startupState: StartupState;
  readonly capabilities: StartupCapabilities;
  readonly attemptId: string;
}): Promise<ExpenseRecordResult> {
  const { account, startupState, capabilities, attemptId } = input;
  if (
    account.role !== 'worker' ||
    !readyForExpense(startupState) ||
    !capabilities.canCreateOfflineOperation
  )
    return { kind: 'not_saved', message: EXPENSE_NOT_SAVED_MESSAGE, retrySameAttempt: true };
  let operationId: string;
  try {
    const confirmed = await confirmExpenseAttempt(localDatabase, {
      shopId: account.shopId,
      actorId: account.userId,
      attemptId,
      authorization: {
        state: startupState,
        capabilities,
        userId: account.userId,
        membershipId: account.membershipId,
        deviceId: account.deviceId,
        authGeneration: account.authGeneration,
      },
    });
    operationId = confirmed.operation.operationId;
  } catch (error) {
    if (error instanceof ExpenseConfirmRefusedError) {
      if (error.reason === 'session_not_active')
        return {
          kind: 'not_saved',
          message: `The shop is no longer open. ${EXPENSE_NOT_SAVED_MESSAGE}`,
          retrySameAttempt: false,
        };
      if (error.reason === 'membership_changed')
        return {
          kind: 'not_saved',
          message: `This expense was started under an old account. ${EXPENSE_NOT_SAVED_MESSAGE}`,
          retrySameAttempt: false,
        };
      if (error.reason === 'attempt_missing')
        return {
          kind: 'not_saved',
          message: `This expense draft is no longer available. ${EXPENSE_NOT_SAVED_MESSAGE}`,
          retrySameAttempt: false,
        };
    }
    return { kind: 'not_saved', message: EXPENSE_NOT_SAVED_MESSAGE, retrySameAttempt: true };
  }
  let status: ExpenseRecordResult;
  try {
    status = await readExpenseStatus(account, operationId);
  } catch {
    // The durable save succeeded, so never invite a second expense because a read failed.
    status = { kind: 'saved_locally', operationId };
  }
  if (startupState === 'ONLINE_READY' && status.kind === 'saved_locally')
    startOnlineExpenseSync(account, () => isCurrentWorker(account));
  return status;
}

export async function loadExpenseAttempt(
  account: SafeAccountContext,
  attemptId: string,
): Promise<ExpenseAttemptRecord | undefined> {
  return getExpenseAttempt(localDatabase, account.shopId, account.userId, attemptId);
}
