import { z } from 'zod';
import { operationEnvelopeV1Schema, operationOutcomeSchema } from '@avyl/sync-contracts';
import type { OperationOutcome } from '@avyl/sync-contracts';
import type { StartupCapabilities, StartupState } from '@avyl/sync';
import { localDatabase } from '../../data/local/database';
import {
  authContextSchema,
  liveAuthIdentityMatches,
  readAuthContext,
} from '../../data/local/auth-context';
import { reserveOnlineOperationSequence } from '../../data/local/outbox-repository';
import { getSupabaseClient } from '../../data/remote/client';
import type { SafeAccountContext } from '../../startup/startup-coordinator';

const uuidSchema = z.string().uuid();
const repaymentPayloadSchema = z
  .object({
    repaymentId: uuidSchema,
    customerId: uuidSchema,
    method: z.literal('cash'),
    amountCents: z.string().regex(/^[1-9]\d{0,18}$/u),
  })
  .strict();
const repaymentEnvelopeSchema = operationEnvelopeV1Schema.safeExtend({
  payload: repaymentPayloadSchema,
});
const draftSchema = z
  .object({
    schemaVersion: z.literal(1),
    shopId: uuidSchema,
    actorId: uuidSchema,
    customer: z
      .object({ id: uuidSchema, name: z.string().min(1), surname: z.string().min(1) })
      .strict(),
    sessionId: uuidSchema,
    amountCents: z.string().regex(/^[1-9]\d{0,18}$/u),
    envelope: repaymentEnvelopeSchema,
    state: z.enum(['ready', 'submitted', 'uncertain', 'rejected', 'recorded']),
    resultCode: z.string().nullable(),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .refine(
    (draft) =>
      draft.envelope.operationId !== '' &&
      draft.envelope.operationType === 'credit.repayment.record' &&
      draft.envelope.payloadVersion === 1 &&
      draft.envelope.shopId === draft.shopId &&
      draft.envelope.actorId === draft.actorId &&
      draft.envelope.shopSessionId === draft.sessionId &&
      BigInt(draft.envelope.payload.amountCents) === BigInt(draft.amountCents) &&
      draft.envelope.payload.customerId === draft.customer.id &&
      draft.envelope.payload.repaymentId !== undefined,
  );

export type WorkerCreditRepaymentDraft = z.infer<typeof draftSchema>;
export type WorkerCreditRepaymentResult =
  | { readonly kind: 'recorded'; readonly operationId: string; readonly repaymentId: string }
  | { readonly kind: 'rejected'; readonly operationId: string; readonly code: string }
  | { readonly kind: 'uncertain'; readonly operationId: string }
  | { readonly kind: 'blocked'; readonly message: string };

function draftKey(shopId: string, actorId: string): string {
  return `worker_credit_repayment:${shopId}:${actorId}`;
}

async function isCurrentWorker(account: SafeAccountContext): Promise<boolean> {
  const auth = await readAuthContext(localDatabase);
  const parsed = auth.kind === 'valid' ? authContextSchema.safeParse(auth.context) : null;
  return Boolean(
    account.role === 'worker' &&
    parsed?.success &&
    parsed.data.status === 'authenticated' &&
    parsed.data.operationalState === 'ready' &&
    parsed.data.userId === account.userId &&
    parsed.data.generation === account.authGeneration &&
    liveAuthIdentityMatches(account.userId),
  );
}

async function saveDraft(draft: WorkerCreditRepaymentDraft): Promise<void> {
  await localDatabase.syncMetadata.put({
    id: draftKey(draft.shopId, draft.actorId),
    shopId: draft.shopId,
    updatedAt: draft.updatedAt,
    value: draft,
  });
}

export async function readWorkerCreditRepaymentDraft(
  account: SafeAccountContext,
): Promise<WorkerCreditRepaymentDraft | null> {
  const row = await localDatabase.syncMetadata.get(draftKey(account.shopId, account.userId));
  const parsed = draftSchema.safeParse(row?.value);
  if (
    !parsed.success ||
    parsed.data.shopId !== account.shopId ||
    parsed.data.actorId !== account.userId
  )
    return null;
  return parsed.data;
}

export async function clearWorkerCreditRepaymentDraft(account: SafeAccountContext): Promise<void> {
  await localDatabase.syncMetadata.delete(draftKey(account.shopId, account.userId));
}

export async function prepareWorkerCreditRepayment(input: {
  readonly account: SafeAccountContext;
  readonly startupState: StartupState;
  readonly capabilities: StartupCapabilities;
  readonly session: { readonly id: string; readonly state: string; readonly stale: boolean };
  readonly customer: {
    readonly customerId: string;
    readonly name: string;
    readonly surname: string;
  };
  readonly amountCents: string;
}): Promise<WorkerCreditRepaymentDraft> {
  const { account, startupState, capabilities, session, customer, amountCents } = input;
  if (
    account.role !== 'worker' ||
    startupState !== 'ONLINE_READY' ||
    !capabilities.canCreateOfflineOperation ||
    session.state !== 'active' ||
    session.stale ||
    !/^[1-9]\d{0,18}$/u.test(amountCents) ||
    BigInt(amountCents) > (1n << 63n) - 1n ||
    !uuidSchema.safeParse(customer.customerId).success ||
    !customer.name.trim() ||
    !customer.surname.trim() ||
    !(await isCurrentWorker(account))
  )
    throw new Error('repayment_not_ready');

  const previous = await readWorkerCreditRepaymentDraft(account);
  if (previous) throw new Error('repayment_recovery_exists');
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
  const operationId = crypto.randomUUID();
  const repaymentId = crypto.randomUUID();
  const envelope = repaymentEnvelopeSchema.parse({
    envelopeVersion: 1,
    operationId,
    operationType: 'credit.repayment.record',
    payloadVersion: 1,
    shopId: account.shopId,
    actorId: account.userId,
    actorMembershipId: account.membershipId,
    deviceId: account.deviceId,
    localSequence,
    shopSessionId: session.id,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload: { repaymentId, customerId: customer.customerId, method: 'cash', amountCents },
  });
  const draft = draftSchema.parse({
    schemaVersion: 1,
    shopId: account.shopId,
    actorId: account.userId,
    customer: {
      id: customer.customerId,
      name: customer.name.trim(),
      surname: customer.surname.trim(),
    },
    sessionId: session.id,
    amountCents,
    envelope,
    state: 'ready',
    resultCode: null,
    updatedAt: new Date().toISOString(),
  });
  await saveDraft(draft);
  return draft;
}

type OperationStatus = { readonly state: string; readonly code: string };

function operationStatusResult(
  outcome: OperationOutcome,
  operationId: string,
): WorkerCreditRepaymentResult {
  if (outcome.kind === 'conflict' || outcome.operationId !== operationId)
    return { kind: 'uncertain', operationId };
  if (
    outcome.state === 'accepted' &&
    ['repayment_recorded', 'repayment_replayed'].includes(outcome.code)
  )
    return {
      kind: 'recorded',
      operationId,
      repaymentId: String(outcome.metadata?.entity_refs?.[0]?.id ?? ''),
    };
  if (outcome.state === 'rejected') return { kind: 'rejected', operationId, code: outcome.code };
  if (outcome.state === 'needs_attention' && outcome.code === 'session_not_active')
    return { kind: 'rejected', operationId, code: outcome.code };
  return { kind: 'uncertain', operationId };
}

async function readCanonicalStatus(
  account: SafeAccountContext,
  operationId: string,
): Promise<OperationStatus | null> {
  const clientState = getSupabaseClient();
  if (clientState.kind !== 'ready') return null;
  try {
    const { data, error } = await clientState.client
      .from('operations')
      .select('state,result_code,actor_user_id,operation_type,payload_version')
      .eq('shop_id', account.shopId)
      .eq('operation_id', operationId)
      .eq('actor_user_id', account.userId)
      .eq('operation_type', 'credit.repayment.record')
      .eq('payload_version', 1)
      .maybeSingle();
    if (
      error ||
      !data ||
      data.actor_user_id !== account.userId ||
      data.operation_type !== 'credit.repayment.record' ||
      data.payload_version !== 1
    )
      return null;
    return { state: data.state, code: data.result_code ?? '' };
  } catch {
    return null;
  }
}

function statusResult(
  status: OperationStatus | null,
  operationId: string,
): WorkerCreditRepaymentResult {
  if (!status) return { kind: 'uncertain', operationId };
  if (
    status.state === 'accepted' &&
    ['repayment_recorded', 'repayment_replayed'].includes(status.code)
  )
    return { kind: 'recorded', operationId, repaymentId: '' };
  if (status.state === 'rejected') return { kind: 'rejected', operationId, code: status.code };
  if (status.state === 'needs_attention' && status.code === 'session_not_active')
    return { kind: 'rejected', operationId, code: status.code };
  return { kind: 'uncertain', operationId };
}

async function persistResult(
  draft: WorkerCreditRepaymentDraft,
  result: WorkerCreditRepaymentResult,
): Promise<void> {
  if (result.kind === 'blocked') return;
  const updated = draftSchema.parse({
    ...draft,
    state: result.kind === 'recorded' ? 'recorded' : result.kind,
    resultCode: result.kind === 'rejected' ? result.code : null,
    updatedAt: new Date().toISOString(),
  });
  await saveDraft(updated);
}

export async function checkWorkerCreditRepayment(
  account: SafeAccountContext,
  draft: WorkerCreditRepaymentDraft,
): Promise<WorkerCreditRepaymentResult> {
  if (!(await isCurrentWorker(account)))
    return { kind: 'blocked', message: 'Return to the account that started this repayment.' };
  const result = statusResult(
    await readCanonicalStatus(account, draft.envelope.operationId),
    draft.envelope.operationId,
  );
  if (result.kind !== 'uncertain') await persistResult(draft, result);
  return result;
}

export async function recordWorkerCreditRepayment(input: {
  readonly account: SafeAccountContext;
  readonly startupState: StartupState;
  readonly capabilities: StartupCapabilities;
  readonly session: { readonly id: string; readonly state: string; readonly stale: boolean };
  readonly draft: WorkerCreditRepaymentDraft;
}): Promise<WorkerCreditRepaymentResult> {
  const { account, startupState, capabilities, session, draft } = input;
  if (
    account.role !== 'worker' ||
    account.shopId !== draft.shopId ||
    account.userId !== draft.actorId ||
    startupState !== 'ONLINE_READY' ||
    !capabilities.canCreateOfflineOperation ||
    session.state !== 'active' ||
    session.stale ||
    session.id !== draft.sessionId ||
    !repaymentEnvelopeSchema.safeParse(draft.envelope).success ||
    !(await isCurrentWorker(account))
  )
    return {
      kind: 'blocked',
      message:
        'The same Worker account and active shop session are required. This repayment draft is still saved.',
    };

  if (draft.state === 'recorded')
    return {
      kind: 'recorded',
      operationId: draft.envelope.operationId,
      repaymentId: String(draft.envelope.payload.repaymentId),
    };
  if (draft.state === 'rejected')
    return {
      kind: 'rejected',
      operationId: draft.envelope.operationId,
      code: draft.resultCode ?? 'rejected',
    };

  if (draft.state !== 'ready') {
    const observed = statusResult(
      await readCanonicalStatus(account, draft.envelope.operationId),
      draft.envelope.operationId,
    );
    if (observed.kind !== 'uncertain') {
      await persistResult(draft, observed);
      return observed;
    }
  }

  const clientState = getSupabaseClient();
  if (clientState.kind !== 'ready')
    return { kind: 'uncertain', operationId: draft.envelope.operationId };
  const submitted = draftSchema.parse({
    ...draft,
    state: 'submitted',
    resultCode: null,
    updatedAt: new Date().toISOString(),
  });
  await saveDraft(submitted);
  let result: WorkerCreditRepaymentResult;
  try {
    const { data, error } = await clientState.client.rpc('record_credit_repayment', {
      p_envelope: submitted.envelope,
    });
    if (error) throw error;
    const outcome = operationOutcomeSchema.safeParse(data as unknown);
    result = outcome.success
      ? operationStatusResult(outcome.data, submitted.envelope.operationId)
      : statusResult(
          await readCanonicalStatus(account, submitted.envelope.operationId),
          submitted.envelope.operationId,
        );
  } catch {
    result = statusResult(
      await readCanonicalStatus(account, submitted.envelope.operationId),
      submitted.envelope.operationId,
    );
  }
  await persistResult(submitted, result);
  return result;
}
