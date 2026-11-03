import { z } from 'zod';
import {
  operationEnvelopeV1Schema,
  operationOutcomeSchema,
  type OperationEnvelopeV1,
} from '@avyl/sync-contracts';
import { localDatabase } from '../../data/local/database';
import { reserveOnlineOperationSequence } from '../../data/local/outbox-repository';
import {
  authContextSchema,
  liveAuthIdentityMatches,
  readAuthContext,
} from '../../data/local/auth-context';
import { getSupabaseClient } from '../../data/remote/client';
import type { SafeAccountContext } from '../../startup/startup-coordinator';
import type { StartupCapabilities, StartupState } from '@avyl/sync';

const uuid = z.string().uuid();
const refundPayload = z
  .object({
    authorizationId: uuid.optional(),
    method: z.enum(['cash', 'card']).optional(),
    expectedAmountCents: z.string().regex(/^[1-9][0-9]{0,18}$/u).optional(),
    attemptId: uuid.optional(),
    outcome: z.enum(['executed', 'not_executed', 'uncertain']).optional(),
  })
  .strict();
const envelope = operationEnvelopeV1Schema.safeExtend({ payload: refundPayload });
const draftSchema = z
  .object({
    version: z.literal(1),
    shopId: uuid,
    actorId: uuid,
    authorizationId: uuid,
    method: z.enum(['cash', 'card']),
    attemptId: uuid.nullable(),
    command: z.enum(['sale.refund.attempt_start', 'sale.refund.attempt_report']),
    outcome: z.enum(['executed', 'not_executed', 'uncertain']).nullable(),
    envelope,
    state: z.enum(['ready', 'submitted', 'uncertain', 'accepted', 'rejected']),
    code: z.string().nullable(),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .refine((draft) => draft.envelope.operationType === draft.command)
  .refine((draft) => draft.envelope.shopId === draft.shopId && draft.envelope.actorId === draft.actorId);

export type WorkerRefundActionDraft = z.infer<typeof draftSchema>;
export type WorkerRefundActionResult =
  | { readonly kind: 'accepted'; readonly code: string; readonly attemptId: string | null; readonly recovered: boolean }
  | { readonly kind: 'rejected'; readonly code: string }
  | { readonly kind: 'uncertain' }
  | { readonly kind: 'blocked'; readonly message: string };

function draftKey(shopId: string, actorId: string, authorizationId: string, method: string) {
  return `worker_refund_action:${shopId}:${actorId}:${authorizationId}:${method}`;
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

async function saveDraft(draft: WorkerRefundActionDraft): Promise<void> {
  await localDatabase.syncMetadata.put({
    id: draftKey(draft.shopId, draft.actorId, draft.authorizationId, draft.method),
    shopId: draft.shopId,
    updatedAt: draft.updatedAt,
    value: draft,
  });
}

export async function readWorkerRefundAction(
  account: SafeAccountContext,
  authorizationId: string,
  method: 'cash' | 'card',
): Promise<WorkerRefundActionDraft | null> {
  const row = await localDatabase.syncMetadata.get(
    draftKey(account.shopId, account.userId, authorizationId, method),
  );
  const parsed = draftSchema.safeParse(row?.value);
  return parsed.success && parsed.data.shopId === account.shopId && parsed.data.actorId === account.userId
    ? parsed.data
    : null;
}

function rpcFor(command: WorkerRefundActionDraft['command']) {
  return command === 'sale.refund.attempt_start'
    ? 'sale_refund_attempt_start'
    : 'sale_refund_attempt_report';
}

export async function prepareWorkerRefundAction(input: {
  readonly account: SafeAccountContext;
  readonly startupState: StartupState;
  readonly capabilities: StartupCapabilities;
  readonly session: { readonly id: string; readonly state: string; readonly stale: boolean };
  readonly authorizationId: string;
  readonly method: 'cash' | 'card';
  readonly amountCents: string;
  readonly attemptId?: string;
  readonly outcome?: 'executed' | 'not_executed' | 'uncertain';
}): Promise<WorkerRefundActionDraft> {
  const { account, startupState, capabilities, session } = input;
  const command = input.attemptId ? 'sale.refund.attempt_report' : 'sale.refund.attempt_start';
  if (
    account.role !== 'worker' ||
    startupState !== 'ONLINE_READY' ||
    !capabilities.canCreateOfflineOperation ||
    session.state !== 'active' ||
    session.stale ||
    !uuid.safeParse(input.authorizationId).success ||
    !/^[1-9][0-9]{0,18}$/u.test(input.amountCents) ||
    BigInt(input.amountCents) > (1n << 63n) - 1n ||
    !(await isCurrentWorker(account))
  )
    throw new Error('refund_not_ready');
  if (command === 'sale.refund.attempt_report' && (!input.attemptId || !input.outcome))
    throw new Error('refund_attempt_report_invalid');
  if (command === 'sale.refund.attempt_start' && input.outcome)
    throw new Error('refund_attempt_start_invalid');

  const previous = await readWorkerRefundAction(account, input.authorizationId, input.method);
  if (previous && ['ready', 'submitted', 'uncertain'].includes(previous.state)) {
    if (previous.command !== command || previous.attemptId !== (input.attemptId ?? null) || previous.outcome !== (input.outcome ?? null))
      throw new Error('refund_recovery_exists');
    return previous;
  }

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
  const payload = command === 'sale.refund.attempt_start'
    ? { authorizationId: input.authorizationId, method: input.method, expectedAmountCents: input.amountCents }
    : { attemptId: input.attemptId!, outcome: input.outcome! };
  const operationEnvelope: OperationEnvelopeV1 = envelope.parse({
    envelopeVersion: 1,
    operationId: crypto.randomUUID(),
    operationType: command,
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
    payload,
  });
  const draft = draftSchema.parse({
    version: 1,
    shopId: account.shopId,
    actorId: account.userId,
    authorizationId: input.authorizationId,
    method: input.method,
    attemptId: input.attemptId ?? null,
    command,
    outcome: input.outcome ?? null,
    envelope: operationEnvelope,
    state: 'ready',
    code: null,
    updatedAt: new Date().toISOString(),
  });
  await saveDraft(draft);
  return draft;
}

type CanonicalStatus = { readonly state: string; readonly code: string };
async function canonicalStatus(account: SafeAccountContext, operationId: string): Promise<CanonicalStatus | null> {
  const state = getSupabaseClient();
  if (state.kind !== 'ready') return null;
  try {
    const { data, error } = await state.client
      .from('operations')
      .select('state,result_code,actor_user_id,operation_type,payload_version')
      .eq('shop_id', account.shopId)
      .eq('operation_id', operationId)
      .eq('actor_user_id', account.userId)
      .eq('payload_version', 1)
      .maybeSingle();
    if (error || !data || data.actor_user_id !== account.userId) return null;
    return { state: data.state, code: data.result_code ?? '' };
  } catch {
    return null;
  }
}

async function persistState(draft: WorkerRefundActionDraft, state: WorkerRefundActionDraft['state'], code: string | null) {
  await saveDraft(draftSchema.parse({ ...draft, state, code, updatedAt: new Date().toISOString() }));
}

function acceptedResult(code: string, entityAttemptId: string | null, recovered: boolean): WorkerRefundActionResult {
  return { kind: 'accepted', code, attemptId: entityAttemptId, recovered };
}

export async function submitWorkerRefundAction(input: {
  readonly account: SafeAccountContext;
  readonly startupState: StartupState;
  readonly capabilities: StartupCapabilities;
  readonly session: { readonly id: string; readonly state: string; readonly stale: boolean };
  readonly draft: WorkerRefundActionDraft;
}): Promise<WorkerRefundActionResult> {
  const { account, startupState, capabilities, session, draft } = input;
  if (
    account.role !== 'worker' || account.shopId !== draft.shopId || account.userId !== draft.actorId ||
    startupState !== 'ONLINE_READY' || !capabilities.canCreateOfflineOperation ||
    session.state !== 'active' || session.stale || session.id !== draft.envelope.shopSessionId ||
    !(await isCurrentWorker(account))
  ) return { kind: 'blocked', message: 'Reconnect with the same Worker account and an active shop session.' };

  if (draft.state === 'accepted') return acceptedResult(draft.code ?? '', null, true);
  if (draft.state === 'rejected') return { kind: 'rejected', code: draft.code ?? 'rejected' };
  const prior = draft.state === 'ready' ? null : await canonicalStatus(account, draft.envelope.operationId);
  if (prior?.state === 'accepted') {
    await persistState(draft, 'accepted', prior.code);
    // A recovered start never tells the Worker to hand money over again.
    return acceptedResult(prior.code, null, true);
  }
  if (prior?.state === 'rejected') {
    await persistState(draft, 'rejected', prior.code);
    return { kind: 'rejected', code: prior.code };
  }
  const state = getSupabaseClient();
  if (state.kind !== 'ready') return { kind: 'uncertain' };
  const submitted = draft.state === 'ready' ? draftSchema.parse({ ...draft, state: 'submitted', updatedAt: new Date().toISOString() }) : draft;
  if (submitted !== draft) await saveDraft(submitted);
  let raw: unknown;
  try {
    const rpc = rpcFor(submitted.command);
    const result = await state.client.rpc(rpc, { p_envelope: submitted.envelope });
    if (result.error) throw result.error;
    raw = result.data;
  } catch {
    const observed = await canonicalStatus(account, submitted.envelope.operationId);
    if (observed?.state === 'accepted') {
      await persistState(submitted, 'accepted', observed.code);
      return acceptedResult(observed.code, null, true);
    }
    if (observed?.state === 'rejected') {
      await persistState(submitted, 'rejected', observed.code);
      return { kind: 'rejected', code: observed.code };
    }
    await persistState(submitted, 'uncertain', null);
    return { kind: 'uncertain' };
  }
  const parsed = operationOutcomeSchema.safeParse(raw);
  if (!parsed.success || parsed.data.operationId !== submitted.envelope.operationId) {
    await persistState(submitted, 'uncertain', null);
    return { kind: 'uncertain' };
  }
  if (parsed.data.kind !== 'result') {
    await persistState(submitted, 'uncertain', null);
    return { kind: 'uncertain' };
  }
  if (parsed.data.state === 'accepted') {
    await persistState(submitted, 'accepted', parsed.data.code);
    const attemptId = parsed.data.metadata?.entity_refs?.find((ref) => ref.type === 'refund_attempt')?.id ?? null;
    return acceptedResult(parsed.data.code, attemptId, false);
  }
  if (parsed.data.state === 'rejected') {
    await persistState(submitted, 'rejected', parsed.data.code);
    return { kind: 'rejected', code: parsed.data.code };
  }
  await persistState(submitted, 'uncertain', null);
  return { kind: 'uncertain' };
}
