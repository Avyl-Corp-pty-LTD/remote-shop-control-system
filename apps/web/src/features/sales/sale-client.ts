import { physicalResolutionPolicy } from '@avyl/sync';
import type { StartupCapabilities, StartupState } from '@avyl/sync';
import {
  enqueueOperation,
  getActorOperation,
  getActorResult,
} from '../../data/local/outbox-repository';
import { localDatabase } from '../../data/local/database';
import { readAuthContext } from '../../data/local/auth-context';
import { createSupabaseOperationTransport } from '../../data/remote/operation-transport';
import { getSupabaseClient } from '../../data/remote/client';
import { syncUntilBlocked } from '../../offline/sync-coordinator';
import type { SafeAccountContext } from '../../startup/startup-coordinator';
import type { SalePaymentMethod, SaleSubmission } from './sale-domain';

export type SaleRecordResult =
  | { readonly kind: 'accepted' }
  | { readonly kind: 'saved_locally' }
  | { readonly kind: 'needs_owner_review'; readonly message?: string }
  | { readonly kind: 'not_saved'; readonly message: string; readonly retrySameSale: boolean }
  | { readonly kind: 'credit_not_recorded'; readonly message: string }
  | { readonly kind: 'credit_recovery_unavailable'; readonly message: string }
  | {
      readonly kind: 'credit_status_unknown';
      readonly message: string;
      readonly retrySameSale: boolean;
    }
  | { readonly kind: 'account_changed'; readonly message?: string };

function readyForSale(state: StartupState): boolean {
  return state === 'ONLINE_READY' || state === 'OFFLINE_READY';
}

function cardWasApproved(sale: SaleSubmission): boolean {
  return (
    sale.paymentMethod === 'card' &&
    sale.payload.payments.some((payment) => payment.method === 'card' && payment.terminalApproved)
  );
}

const APPROVED_CARD_SAVE_FAILURE =
  'AVYL could not safely save this card sale. Do not process the card payment again. Ask the Owner for help.';

function preserveCardPhysicalTruth(
  result: SaleRecordResult,
  paymentMethod: SalePaymentMethod,
): SaleRecordResult {
  if (paymentMethod !== 'card') return result;
  if (result.kind === 'needs_owner_review')
    return {
      ...result,
      message:
        result.message ??
        'This card payment may already have been approved. Do not process the card payment again. Ask the Owner to review the sale.',
    };
  if (result.kind === 'account_changed')
    return {
      ...result,
      message:
        'This sale remains tied to the account that created it. Do not enter it again. Do not process the card payment again.',
    };
  return result;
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

async function readSaleStatus(
  account: SafeAccountContext,
  operationId: string,
): Promise<SaleRecordResult> {
  if (!(await isCurrentWorker(account))) return { kind: 'account_changed' };
  const operation = await getActorOperation(
    localDatabase,
    account.shopId,
    account.userId,
    operationId,
  );
  if (!operation) {
    if (!(await isCurrentWorker(account))) return { kind: 'account_changed' };
    return { kind: 'needs_owner_review' };
  }
  if (operation.deliveryState === 'LOCAL_RECOVERY') return { kind: 'needs_owner_review' };
  if (operation.businessOutcome === 'ACCEPTED') return { kind: 'accepted' };
  if (operation.businessOutcome !== 'NONE') {
    if (!(await isCurrentWorker(account))) return { kind: 'account_changed' };
    const result = await getActorResult(localDatabase, account.shopId, account.userId, operationId);
    if (
      physicalResolutionPolicy(
        'sale.create',
        operation.businessOutcome,
        result?.resultCode ?? null,
      ) === 'unresolved_physical'
    )
      return { kind: 'needs_owner_review' };
  }
  return { kind: 'saved_locally' };
}

/** Reads the canonical actor-scoped outbox result for the sale status screen. */
export async function readWorkerSaleStatus(
  account: SafeAccountContext,
  operationId: string,
  paymentMethod: SalePaymentMethod,
): Promise<SaleRecordResult> {
  return preserveCardPhysicalTruth(await readSaleStatus(account, operationId), paymentMethod);
}

function startOnlineSaleSync(
  account: SafeAccountContext,
  stillCurrent: () => Promise<boolean>,
): void {
  // Let the durable-save result resolve to the Worker before any sync work starts.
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
      // Preserve unexpected coordinator/storage faults in diagnostics; the queued row remains authoritative.
      console.error('The background sale sync pass failed.', error);
    });
  }, 0);
}

/** Saves one immutable sale envelope, then asks the canonical sync lane to deliver it when online. */
export async function recordWorkerSale(input: {
  readonly account: SafeAccountContext;
  readonly startupState: StartupState;
  readonly capabilities: StartupCapabilities;
  readonly session: { readonly id: string; readonly state: string; readonly stale: boolean };
  readonly sale: SaleSubmission;
}): Promise<SaleRecordResult> {
  const { account, startupState, capabilities, session, sale } = input;
  const approvedCard = cardWasApproved(sale);
  if (
    account.role !== 'worker' ||
    !readyForSale(startupState) ||
    !capabilities.canCreateOfflineOperation
  )
    return approvedCard
      ? { kind: 'needs_owner_review', message: APPROVED_CARD_SAVE_FAILURE }
      : {
          kind: 'not_saved',
          message: 'AVYL cannot safely save this sale right now. Check shop access and try again.',
          retrySameSale: true,
        };
  if (session.state !== 'active')
    return approvedCard
      ? {
          kind: 'needs_owner_review',
          message:
            'The shop is no longer open for sales. This sale was not recorded. ' +
            APPROVED_CARD_SAVE_FAILURE,
        }
      : {
          kind: 'not_saved',
          message: 'The shop is no longer open for sales. This sale was not recorded.',
          retrySameSale: true,
        };
  if (startupState === 'ONLINE_READY' && session.stale)
    return approvedCard
      ? {
          kind: 'needs_owner_review',
          message:
            'Shop status could not be confirmed. This card sale was not safely saved. ' +
            APPROVED_CARD_SAVE_FAILURE,
        }
      : {
          kind: 'not_saved',
          message:
            'Shop status could not be confirmed. Check the connection before recording this sale.',
          retrySameSale: true,
        };

  try {
    await enqueueOperation(localDatabase, {
      operationId: sale.operationId,
      operationType: 'sale.create',
      payloadVersion: 2,
      shopId: account.shopId,
      actorId: account.userId,
      shopSessionId: session.id,
      clientCreatedAt: sale.clientCreatedAt,
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload: sale.payload,
      authorization: {
        state: startupState,
        capabilities,
        userId: account.userId,
        membershipId: account.membershipId,
        deviceId: account.deviceId,
        authGeneration: account.authGeneration,
      },
    });
  } catch (error) {
    const operationConflict =
      error instanceof Error && error.message.startsWith('Operation ID conflict:');
    return operationConflict
      ? approvedCard
        ? { kind: 'needs_owner_review', message: APPROVED_CARD_SAVE_FAILURE }
        : { kind: 'needs_owner_review' }
      : approvedCard
        ? { kind: 'needs_owner_review', message: APPROVED_CARD_SAVE_FAILURE }
        : {
            kind: 'not_saved',
            message: 'This sale was not saved on the tablet. Try saving this same sale again.',
            retrySameSale: true,
          };
  }

  let initialStatus: SaleRecordResult;
  try {
    initialStatus = preserveCardPhysicalTruth(
      await readSaleStatus(account, sale.operationId),
      sale.paymentMethod,
    );
  } catch {
    // The outbox write succeeded, so do not invite a second sale if its local status read failed.
    initialStatus = approvedCard
      ? { kind: 'needs_owner_review', message: APPROVED_CARD_SAVE_FAILURE }
      : { kind: 'needs_owner_review' };
  }
  if (startupState === 'ONLINE_READY' && initialStatus.kind === 'saved_locally')
    startOnlineSaleSync(account, () => isCurrentWorker(account));
  return initialStatus;
}
