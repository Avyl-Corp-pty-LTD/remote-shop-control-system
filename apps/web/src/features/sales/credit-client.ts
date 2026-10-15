import { z } from 'zod';
import { customerCreditPositionSchema } from '@avyl/domain';
import { classifyTransportFailure } from '@avyl/sync';
import {
  operationEnvelopeV1Schema,
  operationOutcomeSchema,
  saleCreatePayloadV3Schema,
  type OperationEnvelopeV1,
  type OperationOutcome,
} from '@avyl/sync-contracts';
import type { StartupCapabilities, StartupState } from '@avyl/sync';
import type { SafeAccountContext } from '../../startup/startup-coordinator';
import { authContextSchema, liveAuthIdentityMatches } from '../../data/local/auth-context';
import { localDatabase } from '../../data/local/database';
import {
  acquireCreditRecoveryClaim,
  clearCreditRecoveryClaim,
  readCreditRecoveryClaim,
  transitionCreditRecoveryClaim,
  type LocalCreditRecoveryPointer,
} from '../../data/local/credit-recovery-claim';
import {
  deletePendingCreditFence,
  enqueuePendingCreditFence,
  listPendingCreditFences,
} from '../../data/local/pending-credit-fence';
import { reserveOnlineOperationSequence } from '../../data/local/outbox-repository';
import { getSupabaseClient } from '../../data/remote/client';
import {
  createSupabaseOnlineCreditSaleTransport,
  type OperationTransportResult,
} from '../../data/remote/operation-transport';
import type { SaleRecordResult } from './sale-client';
import {
  classifyCreditOperationResult,
  type CreditSaleSubmission,
  type PreparedCreditSaleSubmission,
} from './credit-domain';

const safeCustomerSchema = z
  .object({
    customer_id: z.string().uuid(),
    name: z.string().min(1).max(120),
    surname: z.string().min(1).max(120),
    phone_e164: z.string().min(1).max(32).nullable(),
  })
  .strict();

export interface WorkerCreditCustomer {
  readonly customerId: string;
  readonly name: string;
  readonly surname: string;
  readonly phone: string | null;
}

const creditPositionSchema = customerCreditPositionSchema;

export type WorkerCreditPosition = z.infer<typeof creditPositionSchema>;

const reservationResponseSchema = z.union([
  z
    .object({
      kind: z.literal('reserved'),
      operationId: z.string().uuid(),
      replayed: z.boolean(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('in_progress'),
      operationId: z.string().uuid(),
    })
    .strict(),
  operationOutcomeSchema,
  z.object({ kind: z.literal('quota_exceeded'), code: z.string() }).strict(),
  z.object({ kind: z.literal('conflict'), code: z.string() }).strict(),
]);

export type CreditRecoveryPointer = LocalCreditRecoveryPointer;

const recoveryPointerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('reservation_request'), id: z.string().uuid() }).strict(),
  z.object({ kind: z.literal('operation'), id: z.string().uuid() }).strict(),
]);

const unavailableCreditResponseSchema = z
  .object({ ok: z.literal(false), code: z.string() })
  .strict();

export class CreditVerificationError extends Error {
  constructor() {
    super('Credit could not be checked.');
    this.name = 'CreditVerificationError';
  }
}

export class CreditPreparationResolutionError extends Error {
  constructor(readonly result: SaleRecordResult) {
    super('The credit operation already has a canonical result.');
    this.name = 'CreditPreparationResolutionError';
  }
}

export class CreditPreparationConflictError extends Error {
  constructor(readonly result: SaleRecordResult) {
    super('This operation ID is not reserved to the current account.');
    this.name = 'CreditPreparationConflictError';
  }
}

export class CreditRecoveryClaimConflictError extends Error {
  constructor(readonly activePointer: CreditRecoveryPointer | null) {
    super('Another credit sale already owns recovery for this account.');
    this.name = 'CreditRecoveryClaimConflictError';
  }
}

function accountChangedMessage(): string {
  return 'Account changed before this credit sale could be confirmed. Return to the original account to check this sale.';
}

const RECOVERY_FENCE_ATTEMPTS = 3;

type ReacquireAuthority = 'reservation_provenance' | 'existing_claim_only';

function samePointer(left: CreditRecoveryPointer | null, right: CreditRecoveryPointer): boolean {
  return left?.kind === right.kind && left.id === right.id;
}

function missingClaimResult(): SaleRecordResult {
  return {
    kind: 'credit_recovery_unavailable',
    message:
      'This credit sale can no longer be recovered from this screen. Return to the active credit sale or ask the Owner to check it.',
  };
}

function claimMismatchResult(current: CreditRecoveryPointer | null): SaleRecordResult {
  if (!current) return missingClaimResult();
  return {
    kind: 'credit_status_unknown',
    message: 'Another credit sale is already being checked on this account.',
    retrySameSale: false,
  };
}

async function operationClaimMatchesRequest(
  account: SafeAccountContext,
  operationId: string,
  reservationRequestId: string,
): Promise<boolean> {
  const clientState = getSupabaseClient();
  if (clientState.kind !== 'ready') return false;
  try {
    const { data, error } = await clientState.client
      .from('operations')
      .select('actor_user_id,operation_type,payload_version,reservation_request_id')
      .eq('shop_id', account.shopId)
      .eq('operation_id', operationId)
      .eq('actor_user_id', account.userId)
      .eq('operation_type', 'sale.create')
      .eq('payload_version', 3)
      .maybeSingle();
    return (
      !error &&
      data?.actor_user_id === account.userId &&
      data.operation_type === 'sale.create' &&
      data.payload_version === 3 &&
      data.reservation_request_id === reservationRequestId
    );
  } catch {
    return false;
  }
}

function normalizeSearchTerm(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/[^\p{L}\p{N} +().-]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 80);
}

/** Searches only the shop-scoped, Worker-safe directory projection. */
export async function searchWorkerCreditCustomers(
  shopId: string,
  rawSearch: string,
): Promise<readonly WorkerCreditCustomer[]> {
  const search = normalizeSearchTerm(rawSearch);
  if (search.length < 2) return [];
  const clientState = getSupabaseClient();
  if (clientState.kind !== 'ready') throw new CreditVerificationError();
  const client = clientState.client;
  const { data, error } = await client.rpc('search_worker_credit_customers', {
    p_shop_id: shopId,
    p_search: search,
  });
  if (error || !Array.isArray(data)) throw new CreditVerificationError();
  const byCustomer = new Map<string, WorkerCreditCustomer>();
  for (const raw of data) {
    const parsed = safeCustomerSchema.safeParse(raw);
    if (!parsed.success) throw new CreditVerificationError();
    byCustomer.set(parsed.data.customer_id, {
      customerId: parsed.data.customer_id,
      name: parsed.data.name,
      surname: parsed.data.surname,
      phone: parsed.data.phone_e164,
    });
  }
  return [...byCustomer.values()]
    .sort((left, right) =>
      `${left.name} ${left.surname}`.localeCompare(`${right.name} ${right.surname}`),
    )
    .slice(0, 12);
}

/** Reads the server-derived position; no credit decision is derived in the browser. */
export async function readWorkerCreditPosition(
  shopId: string,
  customerId: string,
): Promise<WorkerCreditPosition> {
  const clientState = getSupabaseClient();
  if (clientState.kind !== 'ready') throw new CreditVerificationError();
  const { data, error } = await clientState.client.rpc('get_customer_credit_position', {
    p_shop_id: shopId,
    p_customer_id: customerId,
  });
  if (error) throw new CreditVerificationError();
  const raw = data as unknown;
  const unavailable = unavailableCreditResponseSchema.safeParse(raw);
  if (unavailable.success) throw new CreditVerificationError();
  const parsed = creditPositionSchema.safeParse(raw);
  if (!parsed.success || parsed.data.shopId !== shopId || parsed.data.customerId !== customerId)
    throw new CreditVerificationError();
  return parsed.data;
}

export async function prepareWorkerCreditSale(input: {
  readonly account: SafeAccountContext;
  readonly startupState: StartupState;
  readonly capabilities: StartupCapabilities;
  readonly session: { readonly id: string; readonly state: string; readonly stale: boolean };
  readonly submission: CreditSaleSubmission;
}): Promise<PreparedCreditSaleSubmission> {
  const { account, startupState, capabilities, session, submission } = input;
  const payload = saleCreatePayloadV3Schema.parse(submission.payload);
  if (
    account.role !== 'worker' ||
    startupState !== 'ONLINE_READY' ||
    !capabilities.canCreateOfflineOperation ||
    session.state !== 'active' ||
    session.stale ||
    !payload.payments.some((payment) => payment.method === 'credit')
  )
    throw new CreditVerificationError();
  if (!(await isCurrentWorker(account))) throw new CreditVerificationError();
  const clientState = getSupabaseClient();
  if (clientState.kind !== 'ready') throw new CreditVerificationError();
  const requestPointer: CreditRecoveryPointer = {
    kind: 'reservation_request',
    id: submission.reservationRequestId,
  };
  const claim = await acquireCreditRecoveryClaim(account.shopId, account.userId, requestPointer);
  if (claim.kind === 'conflict') throw new CreditRecoveryClaimConflictError(claim.pointer);

  let reservationData: unknown;
  try {
    const { data, error } = await clientState.client.rpc('reserve_credit_sale_operation', {
      p_shop_id: account.shopId,
      p_reservation_request_id: submission.reservationRequestId,
      p_operation_type: 'sale.create',
      p_payload_version: 3,
    });
    if (error) throw error;
    reservationData = data;
  } catch {
    throw new CreditPreparationResolutionError({
      kind: 'credit_status_unknown',
      message:
        "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
      retrySameSale: false,
    });
  }
  const reservation = reservationResponseSchema.safeParse(reservationData);
  if (!reservation.success)
    throw new CreditPreparationResolutionError({
      kind: 'credit_status_unknown',
      message:
        "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
      retrySameSale: false,
    });
  if (!(await isCurrentWorker(account)))
    throw new CreditPreparationResolutionError({
      kind: 'account_changed',
      message: accountChangedMessage(),
    });
  if (reservation.data.kind === 'conflict') {
    await clearCreditRecoveryClaim(account.shopId, account.userId, requestPointer);
    throw new CreditPreparationConflictError({
      kind: 'credit_not_recorded',
      message: 'This credit sale was not sent from this account. Start a new sale.',
    });
  }
  if (reservation.data.kind === 'quota_exceeded') {
    await clearCreditRecoveryClaim(account.shopId, account.userId, requestPointer);
    throw new CreditPreparationConflictError({
      kind: 'credit_not_recorded',
      message:
        'A recent credit attempt is still being cleared. Wait before starting another credit sale, or ask the Owner for help.',
    });
  }
  if (reservation.data.kind === 'result') {
    const result = resultFromStatus(reservation.data.state, reservation.data.code);
    if (isTerminalCreditResult(result))
      await clearClaimIfCurrent(account, requestPointer, {
        kind: 'operation',
        id: reservation.data.operationId,
      });
    throw new CreditPreparationResolutionError(result);
  }
  if (reservation.data.kind === 'in_progress')
    throw new CreditPreparationResolutionError({
      kind: 'credit_status_unknown',
      message:
        "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
      retrySameSale: false,
    });
  if (reservation.data.kind !== 'reserved')
    throw new CreditPreparationResolutionError({
      kind: 'credit_status_unknown',
      message:
        "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
      retrySameSale: false,
    });
  const reserved = z
    .object({
      kind: z.literal('reserved'),
      operationId: z.string().uuid(),
      replayed: z.boolean(),
    })
    .safeParse(reservation.data);
  if (!reserved.success)
    throw new CreditPreparationResolutionError({
      kind: 'credit_status_unknown',
      message:
        "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
      retrySameSale: false,
    });
  const canonicalOperationId = reserved.data.operationId;

  const operationPointer: CreditRecoveryPointer = {
    kind: 'operation',
    id: canonicalOperationId,
  };
  const transition = await transitionCreditRecoveryClaim(
    account.shopId,
    account.userId,
    requestPointer,
    operationPointer,
  );
  // An idempotent success means another tab already made this operation primary.
  if (!transition.changed || transition.alreadyCurrent) {
    const result = await transitionConflictResult(
      account,
      operationPointer,
      transition.current,
      'reservation_provenance',
    );
    if (isTerminalCreditResult(result)) throw new CreditPreparationResolutionError(result);
    const current = await readCreditRecoveryClaim(account.shopId, account.userId);
    if (current && !samePointer(current, operationPointer))
      throw new CreditRecoveryClaimConflictError(current);
    throw new CreditPreparationResolutionError(result ?? unknownRecoveryResult());
  }

  return await finishReservedCreditSale();

  async function finishReservedCreditSale(): Promise<PreparedCreditSaleSubmission> {
    const localSequence = await reserveOnlineOperationSequence({
      db: localDatabase,
      shopId: account.shopId,
      sessionId: session.id,
      role: 'worker',
      authorization: {
        state: startupState,
        capabilities,
        userId: account.userId,
        membershipId: account.membershipId,
        deviceId: account.deviceId,
        authGeneration: account.authGeneration,
      },
    });
    const envelope: OperationEnvelopeV1 = operationEnvelopeV1Schema.parse({
      envelopeVersion: 1,
      operationId: canonicalOperationId,
      operationType: 'sale.create',
      payloadVersion: 3,
      shopId: account.shopId,
      actorId: account.userId,
      actorMembershipId: account.membershipId,
      deviceId: account.deviceId,
      localSequence,
      shopSessionId: session.id,
      clientCreatedAt: submission.clientCreatedAt,
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload,
    });
    return { ...submission, operationId: canonicalOperationId, payload, envelope };
  }
}

function creditRejectionMessage(code: string): string {
  switch (code) {
    case 'credit_limit_exceeded':
      return 'Available credit changed. This sale was not recorded. Review the amount and try again.';
    case 'credit_ban_active':
      return 'Credit is temporarily unavailable for this customer. This sale was not recorded.';
    case 'credit_overdue_outstanding':
      return 'Credit is unavailable while an overdue balance remains. This sale was not recorded.';
    case 'customer_unavailable':
      return 'This customer is no longer available for credit. This sale was not recorded.';
    case 'session_not_active':
      return 'This credit sale was not recorded. Sales are paused because the shop is no longer open.';
    case 'product_inactive':
      return 'This credit sale was not recorded. The product is no longer available. Start a new sale and remove or replace it.';
    case 'price_superseded':
      return 'This credit sale was not recorded. Product pricing changed. Start a new sale and review the current price before trying again.';
    case 'line_total_mismatch':
      return 'This credit sale was not recorded because the totals changed. Start a new sale and review the totals before trying again.';
    case 'client_abandoned':
    case 'reservation_expired':
      return 'This credit sale was not recorded. You can start a new sale.';
    case 'credit_policy_unconfigured':
      return 'Credit is not set up for this shop. This sale was not recorded. Ask the Owner for help.';
    default:
      return 'This credit sale was not recorded. Review the sale before trying again.';
  }
}

function resultFromStatus(state: string, code: string | null): SaleRecordResult {
  const resultClass = classifyCreditOperationResult(state, code);
  if (resultClass === 'accepted') return { kind: 'accepted' };
  if (resultClass === 'not_recorded')
    return { kind: 'credit_not_recorded', message: creditRejectionMessage(code ?? '') };
  if (resultClass === 'owner_review')
    return {
      kind: 'needs_owner_review',
      message: 'This credit sale needs Owner review. Do not enter it again.',
    };
  return {
    kind: 'credit_status_unknown',
    message:
      'AVYL is checking this credit sale. Do not enter it again while its status is unclear.',
    retrySameSale: true,
  };
}

function legacyPendingCreditSaleKey(shopId: string, actorId: string): string {
  return `avyl-credit-sale-status:${shopId}:${actorId}`;
}

/**
 * The IndexedDB row is authoritative. Only an actor/shop-scoped legacy request
 * token can be imported; a bare legacy operation ID is not claim authority.
 */
export async function readPendingCreditSale(
  shopId: string,
  actorId: string,
): Promise<CreditRecoveryPointer | null> {
  const current = await readCreditRecoveryClaim(shopId, actorId);
  if (current) return current;
  let legacy: CreditRecoveryPointer | null = null;
  const key = legacyPendingCreditSaleKey(shopId, actorId);
  try {
    const raw = globalThis.localStorage?.getItem(key) ?? null;
    if (raw) {
      const parsed = recoveryPointerSchema.safeParse(JSON.parse(raw) as unknown);
      if (parsed.success) legacy = parsed.data;
    }
  } catch {
    return null;
  }
  // A legacy request token retains actor-scoped reservation provenance. A
  // legacy operation ID alone does not authorize a new primary claim.
  if (!legacy || legacy.kind === 'operation') return null;
  const result = await acquireCreditRecoveryClaim(shopId, actorId, legacy);
  if (result.kind === 'acquired') {
    try {
      if (globalThis.localStorage?.getItem(key) === JSON.stringify(legacy))
        globalThis.localStorage.removeItem(key);
    } catch {
      // IndexedDB owns the migrated claim; the legacy hint is non-authoritative.
    }
  }
  return result.pointer;
}

async function clearPendingCreditSale(
  shopId: string,
  actorId: string,
  pointer: CreditRecoveryPointer,
): Promise<void> {
  await clearCreditRecoveryClaim(shopId, actorId, pointer);
}

async function clearClaimIfCurrent(
  account: SafeAccountContext,
  ...candidates: readonly CreditRecoveryPointer[]
): Promise<void> {
  const current = await readCreditRecoveryClaim(account.shopId, account.userId);
  if (current && candidates.some((candidate) => samePointer(current, candidate)))
    await clearPendingCreditSale(account.shopId, account.userId, current);
}

async function transitionConflictResult(
  account: SafeAccountContext,
  operationPointer: CreditRecoveryPointer,
  current: CreditRecoveryPointer | null,
  reacquireAuthority: ReacquireAuthority,
): Promise<SaleRecordResult> {
  // Re-read the durable claim before any server mutation. Another tab may have
  // already made this exact operation the primary recovery claim.
  const latest = await readCreditRecoveryClaim(account.shopId, account.userId);
  if (samePointer(latest, operationPointer))
    return await convergeOnPrimaryOperation(account, operationPointer);

  // A bare operation pointer can continue only while its exact durable claim
  // still exists. Request-token recovery has server-established reservation
  // provenance and is the only transition-conflict path allowed to reacquire.
  if (reacquireAuthority === 'existing_claim_only') return missingClaimResult();

  let conflictingClaim = latest;
  if (!latest) {
    const retained = await acquireCreditRecoveryClaim(
      account.shopId,
      account.userId,
      operationPointer,
    );
    if (retained.kind === 'acquired' || samePointer(retained.pointer, operationPointer))
      return await convergeOnPrimaryOperation(account, operationPointer);
    // Another operation won the empty slot after our read. Keep that winner
    // intact, then clean up only this losing server-issued operation.
    conflictingClaim = retained.pointer;
  }

  const fenced = await fenceUnclaimedCreditOperation(account, operationPointer.id);
  if (fenced && isTerminalCreditResult(fenced)) {
    await clearClaimIfCurrent(account, operationPointer);
    return fenced;
  }
  const afterFence = await readCreditRecoveryClaim(account.shopId, account.userId);
  if (samePointer(afterFence, operationPointer))
    return await convergeOnPrimaryOperation(account, operationPointer);
  if (!afterFence) {
    const retained = await acquireCreditRecoveryClaim(
      account.shopId,
      account.userId,
      operationPointer,
    );
    if (retained.kind === 'acquired' || samePointer(retained.pointer, operationPointer))
      return await convergeOnPrimaryOperation(account, operationPointer);
    await enqueuePendingCreditFence(account.shopId, account.userId, operationPointer.id);
    return claimMismatchResult(retained.pointer);
  }
  if (!samePointer(afterFence, operationPointer))
    await enqueuePendingCreditFence(account.shopId, account.userId, operationPointer.id);
  return claimMismatchResult(afterFence ?? conflictingClaim ?? current);
}

async function convergeOnPrimaryOperation(
  account: SafeAccountContext,
  operationPointer: CreditRecoveryPointer,
): Promise<SaleRecordResult> {
  await deletePendingCreditFence(account.shopId, account.userId, operationPointer.id);
  return unknownRecoveryResult();
}

async function readCreditSaleStatus(
  account: SafeAccountContext,
  pointer: CreditRecoveryPointer,
): Promise<SaleRecordResult | null> {
  // A request token is actor-scoped idempotency identity. Never replay it under a
  // different live actor, where it could create that actor's separate reservation.
  if (pointer.kind === 'reservation_request' && !(await isCurrentWorker(account)))
    return {
      kind: 'account_changed',
      message: accountChangedMessage(),
    };
  const currentClaim = await readCreditRecoveryClaim(account.shopId, account.userId);
  if (!samePointer(currentClaim, pointer)) {
    if (
      pointer.kind === 'reservation_request' &&
      currentClaim?.kind === 'operation' &&
      (await operationClaimMatchesRequest(account, currentClaim.id, pointer.id))
    )
      return await readCreditSaleStatus(account, currentClaim);
    return claimMismatchResult(currentClaim);
  }
  const clientState = getSupabaseClient();
  if (clientState.kind !== 'ready') return null;
  let operationId = pointer.id;
  if (pointer.kind === 'reservation_request') {
    try {
      const { data, error } = await clientState.client.rpc('reserve_credit_sale_operation', {
        p_shop_id: account.shopId,
        p_reservation_request_id: pointer.id,
        p_operation_type: 'sale.create',
        p_payload_version: 3,
      });
      if (error) return null;
      const reservation = reservationResponseSchema.safeParse(data as unknown);
      if (!reservation.success) return null;
      if (!(await isCurrentWorker(account)))
        return { kind: 'account_changed', message: accountChangedMessage() };
      if (reservation.data.kind === 'quota_exceeded' || reservation.data.kind === 'conflict') {
        await clearPendingCreditSale(account.shopId, account.userId, pointer);
        return {
          kind: 'credit_not_recorded',
          message: 'This credit sale was not recorded. Start a new sale when ready.',
        };
      }
      if (reservation.data.kind === 'result') {
        const result = resultFromStatus(reservation.data.state, reservation.data.code);
        if (isTerminalCreditResult(result))
          await clearClaimIfCurrent(account, pointer, {
            kind: 'operation',
            id: reservation.data.operationId,
          });
        return result;
      }
      operationId = reservation.data.operationId;
      const transition = await transitionCreditRecoveryClaim(
        account.shopId,
        account.userId,
        pointer,
        { kind: 'operation', id: operationId },
      );
      const operationPointer: CreditRecoveryPointer = { kind: 'operation', id: operationId };
      if (transition.alreadyCurrent)
        return await transitionConflictResult(
          account,
          operationPointer,
          transition.current,
          'reservation_provenance',
        );
      if (!transition.changed && !samePointer(transition.current, operationPointer))
        return await transitionConflictResult(
          account,
          operationPointer,
          transition.current,
          'reservation_provenance',
        );
      if (!transition.changed) {
        if (samePointer(transition.current, operationPointer))
          await deletePendingCreditFence(account.shopId, account.userId, operationId);
        const observed = await readCanonicalOperationResult(account, operationId);
        if (observed) {
          await clearClaimIfCurrent(account, pointer, operationPointer);
          return observed;
        }
      }
      return {
        kind: 'credit_status_unknown',
        message:
          "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
        retrySameSale: false,
      };
    } catch {
      return null;
    }
  }
  try {
    const { data, error } = await clientState.client
      .from('operations')
      .select(
        'state,result_code,actor_user_id,operation_type,payload_version,reservation_request_id',
      )
      .eq('shop_id', account.shopId)
      .eq('operation_id', operationId)
      .eq('actor_user_id', account.userId)
      .eq('operation_type', 'sale.create')
      .eq('payload_version', 3)
      .maybeSingle();
    if (!(await isCurrentWorker(account)))
      return { kind: 'account_changed', message: accountChangedMessage() };
    if (error || !data) return null;
    if (data.actor_user_id !== account.userId) return null;
    if (data.state === 'reserved' && data.reservation_request_id) {
      const { data: reservationData, error: reservationError } = await clientState.client.rpc(
        'reserve_credit_sale_operation',
        {
          p_shop_id: account.shopId,
          p_reservation_request_id: data.reservation_request_id,
          p_operation_type: 'sale.create',
          p_payload_version: 3,
        },
      );
      if (reservationError) return null;
      const reservation = reservationResponseSchema.safeParse(reservationData as unknown);
      if (!reservation.success || reservation.data.kind !== 'result') return null;
      return resultFromStatus(reservation.data.state, reservation.data.code);
    }
    return resultFromStatus(data.state, data.result_code);
  } catch {
    return null;
  }
}

function isTerminalCreditResult(result: SaleRecordResult): boolean {
  return (
    result.kind === 'accepted' ||
    result.kind === 'credit_not_recorded' ||
    result.kind === 'needs_owner_review'
  );
}

async function readCanonicalOperationResult(
  account: SafeAccountContext,
  operationId: string,
): Promise<SaleRecordResult | null> {
  const clientState = getSupabaseClient();
  if (clientState.kind !== 'ready') return null;
  try {
    const { data, error } = await clientState.client
      .from('operations')
      .select('state,result_code,actor_user_id,operation_type,payload_version')
      .eq('shop_id', account.shopId)
      .eq('operation_id', operationId)
      .eq('actor_user_id', account.userId)
      .eq('operation_type', 'sale.create')
      .eq('payload_version', 3)
      .maybeSingle();
    if (error || !(await isCurrentWorker(account)) || !data) return null;
    if (
      data.actor_user_id !== account.userId ||
      data.operation_type !== 'sale.create' ||
      data.payload_version !== 3
    )
      return null;
    const result = resultFromStatus(data.state, data.result_code);
    return isTerminalCreditResult(result) ? result : null;
  } catch {
    return null;
  }
}

function retryableFenceFailure(error: unknown): boolean {
  if (typeof error === 'object' && error !== null) {
    const failure = error as { status?: unknown; code?: unknown; name?: unknown };
    if (failure.code === '42501' || failure.status === 403 || failure.status === 409) return false;
    const status = typeof failure.status === 'number' ? failure.status : undefined;
    const timedOut =
      failure.name === 'AbortError' ||
      failure.code === 'ETIMEDOUT' ||
      failure.code === 'ECONNABORTED';
    const classified = classifyTransportFailure({
      ...(status === undefined ? {} : { status }),
      ...(status === undefined ? { networkFailure: true } : {}),
      timedOut,
    });
    return classified.retryable || classified.refreshAuth;
  }
  return true;
}

/** Fences only a server-issued operation ID already returned to this actor. */
async function fenceUnclaimedCreditOperation(
  account: SafeAccountContext,
  operationId: string,
): Promise<SaleRecordResult | null> {
  const clientState = getSupabaseClient();
  if (clientState.kind !== 'ready') return null;
  for (let attempt = 0; attempt < RECOVERY_FENCE_ATTEMPTS; attempt += 1) {
    if (!(await isCurrentWorker(account)))
      return { kind: 'account_changed', message: accountChangedMessage() };
    try {
      const { data, error } = await clientState.client.rpc('resolve_credit_sale', {
        p_shop_id: account.shopId,
        p_operation_id: operationId,
      });
      if (!error) {
        const outcome = operationOutcomeSchema.safeParse(data as unknown);
        if (outcome.success && outcome.data.operationId === operationId) {
          if (outcome.data.kind !== 'conflict') {
            const result = resultFromCanonicalOutcome(outcome.data);
            if (result && isTerminalCreditResult(result)) return result;
            return null;
          }
          return await readCanonicalOperationResult(account, operationId);
        }
        const observed = await readCanonicalOperationResult(account, operationId);
        if (observed) return observed;
        if (attempt + 1 >= RECOVERY_FENCE_ATTEMPTS) return null;
      } else {
        const observed = await readCanonicalOperationResult(account, operationId);
        if (observed) return observed;
        if (!retryableFenceFailure(error) || attempt + 1 >= RECOVERY_FENCE_ATTEMPTS) return null;
      }
    } catch (error) {
      const observed = await readCanonicalOperationResult(account, operationId);
      if (observed) return observed;
      if (!retryableFenceFailure(error) || attempt + 1 >= RECOVERY_FENCE_ATTEMPTS) return null;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
  }
  return null;
}

function unknownRecoveryResult(): SaleRecordResult {
  return {
    kind: 'credit_status_unknown',
    message:
      "We couldn't confirm what happened to this credit sale. Check the sale before continuing.",
    retrySameSale: false,
  };
}

export async function readWorkerCreditSaleStatus(
  account: SafeAccountContext,
  pointer: CreditRecoveryPointer,
): Promise<SaleRecordResult | null> {
  const result = await readWorkerCreditSaleStatusCore(account, pointer);
  try {
    if (await isCurrentWorker(account)) await processPendingCreditFences(account);
  } catch {
    // Cleanup is opportunistic; it must not hide the primary sale status result.
  }
  return result;
}

async function readWorkerCreditSaleStatusCore(
  account: SafeAccountContext,
  pointer: CreditRecoveryPointer,
): Promise<SaleRecordResult | null> {
  if (!(await isCurrentWorker(account)))
    return {
      kind: 'account_changed',
      message: accountChangedMessage(),
    };
  const result = await readCreditSaleStatus(account, pointer);
  if (!(await isCurrentWorker(account)))
    return { kind: 'account_changed', message: accountChangedMessage() };
  if (result && isTerminalCreditResult(result)) {
    if (pointer.kind === 'reservation_request') {
      const current = await readCreditRecoveryClaim(account.shopId, account.userId);
      if (
        current?.kind === 'operation' &&
        (await operationClaimMatchesRequest(account, current.id, pointer.id))
      ) {
        await clearPendingCreditSale(account.shopId, account.userId, current);
        return result;
      }
    }
    await clearPendingCreditSale(account.shopId, account.userId, pointer);
  }
  return result;
}

function resultFromTransport(result: OperationTransportResult): SaleRecordResult | null {
  if (result.kind === 'outcome') return resultFromCanonicalOutcome(result.outcome);
  return null;
}

function resultFromCanonicalOutcome(outcome: OperationOutcome): SaleRecordResult | null {
  if (outcome.kind === 'conflict') return null;
  return resultFromStatus(outcome.state, outcome.code);
}

/** Retries cleanup-only work for this actor; this never submits a sale or allocates a sequence. */
export async function processPendingCreditFences(
  account: SafeAccountContext,
): Promise<{ readonly cleared: number; readonly retained: number }> {
  if (account.role !== 'worker' || !(await isCurrentWorker(account)))
    return { cleared: 0, retained: 0 };
  const pending = await listPendingCreditFences(account.shopId, account.userId);
  const clientState = getSupabaseClient();
  if (clientState.kind !== 'ready') return { cleared: 0, retained: pending.length };

  let cleared = 0;
  let retained = 0;
  for (const entry of pending) {
    if (
      entry.shopId !== account.shopId ||
      entry.actorId !== account.userId ||
      !(await isCurrentWorker(account))
    ) {
      retained += 1;
      continue;
    }

    const primary = await readCreditRecoveryClaim(account.shopId, account.userId);
    if (samePointer(primary, { kind: 'operation', id: entry.operationId })) {
      await deletePendingCreditFence(account.shopId, account.userId, entry.operationId);
      cleared += 1;
      continue;
    }

    let canonical = await readCanonicalOperationResult(account, entry.operationId);
    if (!canonical && (await isCurrentWorker(account))) {
      try {
        const { data, error } = await clientState.client.rpc('resolve_credit_sale', {
          p_shop_id: account.shopId,
          p_operation_id: entry.operationId,
        });
        if (!error) {
          const outcome = operationOutcomeSchema.safeParse(data as unknown);
          if (outcome.success && outcome.data.operationId === entry.operationId) {
            canonical = resultFromCanonicalOutcome(outcome.data);
            if (!canonical || !isTerminalCreditResult(canonical))
              canonical = await readCanonicalOperationResult(account, entry.operationId);
          }
        }
      } catch {
        // Keep the exact cleanup marker for a later online recovery trigger.
      }
    }

    if (canonical && isTerminalCreditResult(canonical) && (await isCurrentWorker(account))) {
      if (await deletePendingCreditFence(account.shopId, account.userId, entry.operationId))
        cleared += 1;
      else retained += 1;
    } else retained += 1;
  }
  return { cleared, retained };
}

async function isCurrentWorker(account: SafeAccountContext): Promise<boolean> {
  const raw = await localDatabase.authContexts.get('current');
  const auth = authContextSchema.safeParse(raw);
  return (
    auth.success &&
    auth.data.status === 'authenticated' &&
    auth.data.operationalState === 'ready' &&
    auth.data.userId === account.userId &&
    auth.data.generation === account.authGeneration &&
    liveAuthIdentityMatches(account.userId)
  );
}

export async function recordWorkerCreditSale(input: {
  readonly account: SafeAccountContext;
  readonly startupState: StartupState;
  readonly capabilities: StartupCapabilities;
  readonly session: { readonly id: string; readonly state: string; readonly stale: boolean };
  readonly submission: PreparedCreditSaleSubmission;
}): Promise<SaleRecordResult> {
  const { account, startupState, capabilities, session, submission } = input;
  const validatedEnvelope = operationEnvelopeV1Schema.safeParse(submission.envelope);
  const payload = saleCreatePayloadV3Schema.safeParse(submission.payload);
  if (
    account.role !== 'worker' ||
    startupState !== 'ONLINE_READY' ||
    !capabilities.canCreateOfflineOperation ||
    session.state !== 'active' ||
    session.stale ||
    !validatedEnvelope.success ||
    !payload.success ||
    validatedEnvelope.data.operationId !== submission.operationId ||
    validatedEnvelope.data.operationType !== 'sale.create' ||
    validatedEnvelope.data.payloadVersion !== 3 ||
    validatedEnvelope.data.actorId !== account.userId ||
    validatedEnvelope.data.actorMembershipId !== account.membershipId ||
    validatedEnvelope.data.shopId !== account.shopId ||
    validatedEnvelope.data.deviceId !== account.deviceId ||
    validatedEnvelope.data.shopSessionId !== session.id ||
    JSON.stringify(validatedEnvelope.data.payload) !== JSON.stringify(payload.data)
  )
    return {
      kind: 'not_saved',
      message: 'Credit needs an internet connection and an open shop. This sale was not recorded.',
      retrySameSale: true,
    };
  if (!(await isCurrentWorker(account)))
    return {
      kind: 'account_changed',
      message: accountChangedMessage(),
    };
  const clientState = getSupabaseClient();
  if (clientState.kind !== 'ready')
    return {
      kind: 'not_saved',
      message: 'Credit needs an internet connection. This sale was not recorded.',
      retrySameSale: true,
    };
  const transport = createSupabaseOnlineCreditSaleTransport(clientState.client);
  let authorization;
  try {
    authorization = await transport.resolveAuthorization();
  } catch {
    authorization = null;
  }
  if (!authorization || authorization.actorId !== account.userId)
    return {
      kind: 'not_saved',
      message: 'Shop access could not be confirmed. This credit sale was not sent.',
      retrySameSale: true,
    };
  const operationPointer: CreditRecoveryPointer = {
    kind: 'operation',
    id: submission.operationId,
  };
  const claim = await acquireCreditRecoveryClaim(account.shopId, account.userId, operationPointer);
  if (claim.kind === 'conflict') {
    const currentClaim = await readCreditRecoveryClaim(account.shopId, account.userId);
    if (samePointer(currentClaim, operationPointer))
      throw new CreditRecoveryClaimConflictError(currentClaim);

    const observed = await readWorkerCreditSaleStatus(account, operationPointer);
    if (observed && isTerminalCreditResult(observed)) return observed;
    const latestClaim = await readCreditRecoveryClaim(account.shopId, account.userId);
    if (
      !samePointer(latestClaim, operationPointer) &&
      !(await readCanonicalOperationResult(account, operationPointer.id))
    )
      await enqueuePendingCreditFence(account.shopId, account.userId, operationPointer.id);
    throw new CreditRecoveryClaimConflictError(claim.pointer);
  }
  const transportResult = await transport.submit(validatedEnvelope.data, authorization);
  if (!(await isCurrentWorker(account)))
    return { kind: 'account_changed', message: accountChangedMessage() };
  if (transportResult.kind === 'blocked_actor') {
    return {
      kind: 'not_saved',
      message: 'Shop access changed. This credit sale was not sent. Resolve it before continuing.',
      retrySameSale: false,
    };
  }
  const directResult = resultFromTransport(transportResult);
  if (directResult) {
    if (isTerminalCreditResult(directResult))
      await clearPendingCreditSale(account.shopId, account.userId, operationPointer);
    return directResult;
  }

  if (!(await isCurrentWorker(account)))
    return {
      kind: 'account_changed',
      message: accountChangedMessage(),
    };
  const observed = await readCreditSaleStatus(account, operationPointer);
  if (observed) {
    if (isTerminalCreditResult(observed))
      await clearPendingCreditSale(account.shopId, account.userId, operationPointer);
    return observed;
  }
  return {
    kind: 'credit_status_unknown',
    message:
      'AVYL could not confirm whether this credit sale was recorded. Do not enter it again. You can check or retry this same sale.',
    retrySameSale: true,
  };
}

/** Resolves uncertainty while preserving an operation already held as primary. */
async function resolveWorkerCreditSaleCore(
  account: SafeAccountContext,
  pointer: CreditRecoveryPointer,
): Promise<SaleRecordResult | null> {
  if (!(await isCurrentWorker(account)))
    return {
      kind: 'account_changed',
      message: accountChangedMessage(),
    };
  const currentClaim = await readCreditRecoveryClaim(account.shopId, account.userId);
  if (!samePointer(currentClaim, pointer)) {
    if (
      pointer.kind === 'reservation_request' &&
      currentClaim?.kind === 'operation' &&
      (await operationClaimMatchesRequest(account, currentClaim.id, pointer.id))
    )
      return await resolveWorkerCreditSaleCore(account, currentClaim);
    if (pointer.kind === 'operation')
      // An operation ID identifies a server operation, but does not authorize
      // this actor to adopt it as their primary recovery claim. Only an exact
      // shop/actor scoped durable claim can enter operation-pointer Resolve.
      return missingClaimResult();
    return claimMismatchResult(currentClaim);
  }
  if (pointer.kind === 'operation')
    return await transitionConflictResult(account, pointer, currentClaim, 'existing_claim_only');
  // A reservation request token is actor-scoped. Never replay it under a
  // different live actor, where it could create that actor's separate reservation.
  const clientState = getSupabaseClient();
  if (clientState.kind !== 'ready') return null;
  if (pointer.kind === 'reservation_request') {
    let data: unknown;
    try {
      const response = await clientState.client.rpc('reserve_credit_sale_operation', {
        p_shop_id: account.shopId,
        p_reservation_request_id: pointer.id,
        p_operation_type: 'sale.create',
        p_payload_version: 3,
      });
      if (response.error) return null;
      data = response.data;
    } catch {
      return null;
    }
    const reservation = reservationResponseSchema.safeParse(data);
    if (!reservation.success) return null;
    if (!(await isCurrentWorker(account)))
      return { kind: 'account_changed', message: accountChangedMessage() };
    if (reservation.data.kind === 'quota_exceeded' || reservation.data.kind === 'conflict') {
      await clearPendingCreditSale(account.shopId, account.userId, pointer);
      return {
        kind: 'credit_not_recorded',
        message: 'This credit sale was not recorded. Start a new sale when ready.',
      };
    }
    if (reservation.data.kind === 'result') {
      const result = resultFromStatus(reservation.data.state, reservation.data.code);
      if (isTerminalCreditResult(result))
        await clearClaimIfCurrent(account, pointer, {
          kind: 'operation',
          id: reservation.data.operationId,
        });
      return result;
    }
    const resolvedPointer: CreditRecoveryPointer = {
      kind: 'operation',
      id: reservation.data.operationId,
    };
    const transition = await transitionCreditRecoveryClaim(
      account.shopId,
      account.userId,
      pointer,
      resolvedPointer,
    );
    return await transitionConflictResult(
      account,
      resolvedPointer,
      transition.current,
      'reservation_provenance',
    );
  }
  return claimMismatchResult(currentClaim);
}

export async function resolveWorkerCreditSale(
  account: SafeAccountContext,
  pointer: CreditRecoveryPointer,
): Promise<SaleRecordResult | null> {
  const result = await resolveWorkerCreditSaleCore(account, pointer);
  try {
    // A bare operation pointer with no matching claim is unavailable. Do not
    // let Resolve's opportunistic queue drain turn that rejected pointer into
    // a cleanup attempt for the same operation.
    if (
      !(pointer.kind === 'operation' && result?.kind === 'credit_recovery_unavailable') &&
      (await isCurrentWorker(account))
    )
      await processPendingCreditFences(account);
  } catch {
    // Cleanup is opportunistic; it must not hide the primary Resolve result.
  }
  return result;
}
