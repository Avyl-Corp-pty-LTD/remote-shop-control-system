import {
  cashDepositCancelPayloadV1Schema,
  cashDepositDecisionPayloadV1Schema,
  cashDepositDeliveryReportPayloadV1Schema,
  cashDepositEvidenceReviewPayloadV1Schema,
  cashDepositRequestPayloadV1Schema,
  bankDepositRecordPayloadV2Schema,
  operationOutcomeSchema,
  type OperationOutcome,
} from '@avyl/sync-contracts';
import type { StartupCapabilities, StartupState } from '@avyl/sync';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canonicalizeUuid } from '@avyl/sync';
import type { SafeAccountContext } from '../../startup/startup-coordinator';
import {
  getInventoryAttempt,
  markInventoryAttemptSubmitted,
  prepareInventoryAttempt,
  recordInventoryAttemptTerminal,
  recordInventoryAttemptUnresolved,
} from '../../data/local/inventory-attempts';
import type { ShopLocalDatabase } from '../../data/local/database';
import { localDatabase } from '../../data/local/database';
import type { Database, Json } from '../../data/remote/database.types';

type Client = SupabaseClient<Database>;
export type CashDepositType =
  | 'cash_deposit.request'
  | 'cash_deposit.decision'
  | 'cash_deposit.cancel'
  | 'cash_deposit.delivery_report'
  | 'cash_deposit.evidence_review'
  | 'bank_deposit.record';
type CashCustodyAttemptType =
  | 'cash_deposit.request'
  | 'cash_deposit.decision'
  | 'cash_deposit.cancel'
  | 'cash_deposit.delivery_report'
  | 'cash_deposit.evidence_review'
  | 'bank_deposit.record';

const payloadSchemas = {
  'cash_deposit.request': cashDepositRequestPayloadV1Schema,
  'cash_deposit.decision': cashDepositDecisionPayloadV1Schema,
  'cash_deposit.cancel': cashDepositCancelPayloadV1Schema,
  'cash_deposit.delivery_report': cashDepositDeliveryReportPayloadV1Schema,
  'cash_deposit.evidence_review': cashDepositEvidenceReviewPayloadV1Schema,
  'bank_deposit.record': bankDepositRecordPayloadV2Schema,
} as const;

const attemptPointerId = (input: {
  readonly shopId: string;
  readonly actorId: string;
  readonly operationType: CashCustodyAttemptType;
  readonly requestId: string;
}) =>
  `cash-custody-attempt:${input.shopId}:${input.actorId}:${input.operationType}:${input.requestId}`;

function sameAttemptPayload(
  attempt: Awaited<ReturnType<typeof getInventoryAttempt>>,
  input: {
    readonly operationType: CashDepositType;
    readonly payloadVersion: 1 | 2;
    readonly deviceId: string;
    readonly membershipId: string;
    readonly sessionId: string;
    readonly payload: Record<string, unknown>;
  },
) {
  return (
    !!attempt &&
    attempt.operationType === input.operationType &&
    attempt.payloadVersion === input.payloadVersion &&
    attempt.deviceId === input.deviceId &&
    attempt.membershipId === input.membershipId &&
    attempt.shopSessionId === input.sessionId &&
    JSON.stringify(attempt.envelope.payload) === JSON.stringify(input.payload)
  );
}

async function rotateAttemptPointer(
  db: ShopLocalDatabase,
  pointerId: string,
  expected: string,
): Promise<string> {
  return db.transaction('rw', db.syncMetadata, async () => {
    const current = await db.syncMetadata.get(pointerId);
    if (!current) throw new Error('cash_custody_attempt_pointer_missing');
    if (current.value !== expected) return canonicalizeUuid(String(current.value), 'attemptId');
    const attemptId = crypto.randomUUID();
    await db.syncMetadata.put({
      ...current,
      updatedAt: new Date().toISOString(),
      value: attemptId,
    });
    return attemptId;
  });
}

async function resolveAttemptId(input: {
  readonly db: ShopLocalDatabase;
  readonly shopId: string;
  readonly actorId: string;
  readonly operationType: CashDepositType;
  readonly payloadVersion: 1 | 2;
  readonly deviceId: string;
  readonly membershipId: string;
  readonly sessionId: string;
  readonly payload: Record<string, unknown>;
  readonly requestId: string;
}): Promise<string> {
  const pointerId = attemptPointerId(input);
  const attemptId = await input.db.transaction('rw', input.db.syncMetadata, async () => {
    const current = await input.db.syncMetadata.get(pointerId);
    if (current) return canonicalizeUuid(String(current.value), 'attemptId');
    const created = crypto.randomUUID();
    await input.db.syncMetadata.add({
      id: pointerId,
      shopId: input.shopId,
      updatedAt: new Date().toISOString(),
      value: created,
    });
    return created;
  });

  const prior = await getInventoryAttempt(input.db, {
    shopId: input.shopId,
    actorId: input.actorId,
    attemptId,
  });
  if (!prior) return attemptId;
  if (prior.state === 'CANCELLED_NEVER_SENT')
    return rotateAttemptPointer(input.db, pointerId, attemptId);
  if (sameAttemptPayload(prior, input)) return attemptId;
  if (prior.state === 'TERMINAL') return rotateAttemptPointer(input.db, pointerId, attemptId);
  const error = new Error('cash_custody_attempt_conflict');
  Object.assign(error, { reason: 'attempt_conflict' });
  throw error;
}

async function recordUnknownIfStillSubmitted(
  db: ShopLocalDatabase,
  key: { readonly shopId: string; readonly actorId: string; readonly attemptId: string },
) {
  const current = await getInventoryAttempt(db, key);
  if (current?.state === 'SUBMITTED')
    await recordInventoryAttemptUnresolved(db, key, 'transport_outcome_unknown');
}

export interface RecoveredCashDepositRequest {
  readonly requestId: string;
  readonly amountCents: string;
}

/** Finds an online-only request whose response was uncertain, so the form can replay its frozen envelope. */
export async function recoverCashDepositRequest(input: {
  readonly db?: ShopLocalDatabase;
  readonly shopId: string;
  readonly actorId: string;
  readonly sessionId: string;
}): Promise<RecoveredCashDepositRequest | null> {
  const db = input.db ?? localDatabase;
  const shopId = canonicalizeUuid(input.shopId, 'shopId');
  const actorId = canonicalizeUuid(input.actorId, 'actorId');
  const sessionId = canonicalizeUuid(input.sessionId, 'sessionId');
  const rows = await db.inventoryOperationAttempts
    .where('[shopId+actorId+state]')
    .anyOf([
      [shopId, actorId, 'PREPARED'],
      [shopId, actorId, 'SUBMITTED'],
    ])
    .toArray();
  const row = rows
    .filter(
      (candidate) =>
        candidate.operationType === 'cash_deposit.request' && candidate.shopSessionId === sessionId,
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!row || typeof row.envelope.payload !== 'object' || row.envelope.payload === null)
    return null;
  const payload = row.envelope.payload as Record<string, unknown>;
  if (typeof payload.requestId !== 'string' || typeof payload.amountCents !== 'string') return null;
  return { requestId: payload.requestId, amountCents: payload.amountCents };
}

export async function submitCashDepositAction(input: {
  readonly client: Client;
  readonly db?: ShopLocalDatabase;
  readonly account: SafeAccountContext;
  readonly startupState: StartupState;
  readonly capabilities: StartupCapabilities;
  readonly sessionId: string;
  readonly operationType: CashDepositType;
  readonly payload: unknown;
}): Promise<OperationOutcome> {
  if (input.startupState !== 'ONLINE_READY') throw new Error('cash_custody_online_required');
  const payload = payloadSchemas[input.operationType].parse(input.payload) as Record<
    string,
    unknown
  >;
  const requestId = payload.requestId;
  if (typeof requestId !== 'string') throw new Error('cash_custody_request_id_required');
  const db = input.db ?? localDatabase;
  const shopId = canonicalizeUuid(input.account.shopId, 'shopId');
  const actorId = canonicalizeUuid(input.account.userId, 'actorId');
  const membershipId = canonicalizeUuid(input.account.membershipId, 'membershipId');
  const deviceId = canonicalizeUuid(input.account.deviceId, 'deviceId');
  const sessionId = canonicalizeUuid(input.sessionId, 'sessionId');
  const payloadVersion = input.operationType === 'bank_deposit.record' ? 2 : 1;
  const attemptId = await resolveAttemptId({
    db,
    shopId,
    actorId,
    operationType: input.operationType,
    payloadVersion,
    deviceId,
    membershipId,
    sessionId,
    payload,
    requestId: canonicalizeUuid(requestId, 'requestId'),
  });
  const prepared = await prepareInventoryAttempt(db, {
    shopId,
    actorId,
    attemptId,
    deviceId,
    membershipId,
    shopSessionId: sessionId,
    operationType: input.operationType,
    payloadVersion,
    payload,
  });
  const key = {
    shopId,
    actorId,
    attemptId: prepared.attempt.attemptId,
  };
  let attempt = prepared.attempt;
  if (attempt.state === 'PREPARED') {
    try {
      attempt = await markInventoryAttemptSubmitted(db, key);
    } catch (error) {
      const latest = await getInventoryAttempt(db, key);
      if (!latest || (latest.state !== 'SUBMITTED' && latest.state !== 'TERMINAL')) throw error;
      attempt = latest;
    }
  }
  if (attempt.state === 'CANCELLED_NEVER_SENT')
    throw new Error('cash_custody_attempt_was_never_sent');

  const rpc =
    input.operationType === 'bank_deposit.record' ? 'bank_deposit_record' : 'cash_deposit_command';
  try {
    const { data, error } = await input.client.rpc(rpc, {
      p_envelope: attempt.envelope as unknown as Json,
    });
    if (error) throw error;
    const outcome = operationOutcomeSchema.parse(data);
    if (outcome.kind === 'result' && outcome.state !== 'awaiting_dependencies') {
      if (attempt.state === 'SUBMITTED') {
        const terminalOutcome =
          outcome.state === 'accepted'
            ? 'ACCEPTED'
            : outcome.state === 'rejected'
              ? 'REJECTED'
              : 'NEEDS_ATTENTION';
        await recordInventoryAttemptTerminal(db, key, terminalOutcome, outcome.code);
      }
    } else if (attempt.state === 'SUBMITTED') {
      await recordInventoryAttemptUnresolved(db, key, outcome.code);
    }
    return outcome;
  } catch (error) {
    await recordUnknownIfStillSubmitted(db, key);
    throw error;
  }
}
