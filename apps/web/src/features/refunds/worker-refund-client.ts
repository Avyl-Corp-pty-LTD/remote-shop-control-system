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
const refundAuthorizationPayloadSchema = z
  .object({
    saleId: uuid,
    expectedRevision: z.number().int().nonnegative(),
    lines: z
      .array(
        z
          .object({
            sourceType: z.enum(['sale_line', 'replacement_line']),
            sourceLineId: uuid,
            reverseQuantityThousandths: z.string().regex(/^[1-9][0-9]{0,13}$/u),
            returnDisposition: z.enum([
              'returned_sellable',
              'returned_damaged',
              'returned_expired',
              'not_returned',
              'digital',
            ]),
          })
          .strict(),
      )
      .min(1)
      .max(200),
    tenderInstruction: z
      .object({
        cashReversalCents: z.string().regex(/^(0|[1-9][0-9]*)$/u),
        cardReversalCents: z.string().regex(/^(0|[1-9][0-9]*)$/u),
        creditReversalCents: z.string().regex(/^(0|[1-9][0-9]*)$/u),
      })
      .strict(),
    reimbursementInstruction: z
      .object({
        cashCents: z.string().regex(/^(0|[1-9][0-9]*)$/u),
        cardCents: z.string().regex(/^(0|[1-9][0-9]*)$/u),
      })
      .strict(),
    stockEffectAck: z.enum(['none', 'defer_to_count']),
    reasonCode: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u),
  })
  .strict();
const refundPayload = z
  .object({
    authorizationId: uuid.optional(),
    method: z.enum(['cash', 'card']).optional(),
    expectedAmountCents: z
      .string()
      .regex(/^[1-9][0-9]{0,18}$/u)
      .optional(),
    attemptId: uuid.optional(),
    outcome: z.enum(['executed', 'not_executed', 'uncertain']).optional(),
    // Optional free-text payout reference the backend stores on the attempt report (max 120).
    externalReference: z.string().min(1).max(120).optional(),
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
    command: z.enum([
      'sale.refund.attempt_start',
      'sale.refund.attempt_report',
      'sale.refund.finalize',
    ]),
    outcome: z.enum(['executed', 'not_executed', 'uncertain']).nullable(),
    envelope,
    state: z.enum(['ready', 'submitted', 'uncertain', 'accepted', 'rejected']),
    code: z.string().nullable(),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .refine((draft) => draft.envelope.operationType === draft.command)
  .refine(
    (draft) => draft.envelope.shopId === draft.shopId && draft.envelope.actorId === draft.actorId,
  );

export type WorkerRefundActionDraft = z.infer<typeof draftSchema>;
export type WorkerRefundActionResult =
  | {
      readonly kind: 'accepted';
      readonly code: string;
      readonly attemptId: string | null;
      readonly recovered: boolean;
    }
  | { readonly kind: 'rejected'; readonly code: string }
  | { readonly kind: 'uncertain' }
  | { readonly kind: 'blocked'; readonly message: string };

const authorizationDraftSchema = z
  .object({
    version: z.literal(1),
    shopId: uuid,
    actorId: uuid,
    saleId: uuid,
    envelope: operationEnvelopeV1Schema.safeExtend({ payload: z.unknown() }),
    state: z.enum(['ready', 'submitted', 'uncertain', 'awaiting_approval', 'accepted', 'rejected']),
    code: z.string().nullable(),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type WorkerRefundAuthorizationDraft = z.infer<typeof authorizationDraftSchema>;

function authorizationDraftKey(shopId: string, actorId: string, saleId: string) {
  return `worker_refund_authorization:${shopId}:${actorId}:${saleId}`;
}

export async function prepareWorkerRefundAuthorization(input: {
  readonly account: SafeAccountContext;
  readonly startupState: StartupState;
  readonly capabilities: StartupCapabilities;
  readonly session: { readonly id: string; readonly state: string; readonly stale: boolean };
  readonly saleId: string;
  readonly payload: unknown;
}): Promise<WorkerRefundAuthorizationDraft> {
  const { account, startupState, capabilities, session } = input;
  if (
    account.role !== 'worker' ||
    startupState !== 'ONLINE_READY' ||
    !capabilities.canCreateOfflineOperation ||
    session.state !== 'active' ||
    session.stale ||
    !uuid.safeParse(input.saleId).success ||
    !(await isCurrentWorker(account))
  )
    throw new Error('refund_not_ready');
  const payload = refundAuthorizationPayloadSchema.parse(input.payload);
  const existing = await localDatabase.syncMetadata.get(
    authorizationDraftKey(account.shopId, account.userId, input.saleId),
  );
  const prior = authorizationDraftSchema.safeParse(existing?.value);
  if (
    prior.success &&
    prior.data.state === 'awaiting_approval' &&
    JSON.stringify(prior.data.envelope.payload) !== JSON.stringify(input.payload)
  )
    throw new Error('refund_recovery_exists');
  if (prior.success && ['ready', 'submitted', 'uncertain'].includes(prior.data.state)) {
    if (JSON.stringify(prior.data.envelope.payload) !== JSON.stringify(input.payload))
      throw new Error('refund_recovery_exists');
    return prior.data;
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
  const operationEnvelope: OperationEnvelopeV1 = operationEnvelopeV1Schema
    .safeExtend({ payload: z.unknown() })
    .parse({
      envelopeVersion: 1,
      operationId: crypto.randomUUID(),
      operationType: 'sale.refund.authorize',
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
  const draft = authorizationDraftSchema.parse({
    version: 1,
    shopId: account.shopId,
    actorId: account.userId,
    saleId: input.saleId,
    envelope: operationEnvelope,
    state: 'ready',
    code: null,
    updatedAt: new Date().toISOString(),
  });
  await localDatabase.syncMetadata.put({
    id: authorizationDraftKey(account.shopId, account.userId, input.saleId),
    shopId: account.shopId,
    updatedAt: draft.updatedAt,
    value: draft,
  });
  return draft;
}

export async function submitWorkerRefundAuthorization(input: {
  readonly account: SafeAccountContext;
  readonly startupState: StartupState;
  readonly draft: WorkerRefundAuthorizationDraft;
}): Promise<WorkerRefundActionResult> {
  const { account, startupState, draft } = input;
  if (
    account.role !== 'worker' ||
    account.shopId !== draft.shopId ||
    account.userId !== draft.actorId ||
    startupState !== 'ONLINE_READY' ||
    !(await isCurrentWorker(account))
  )
    return { kind: 'blocked', message: 'Reconnect as the same Worker before continuing.' };
  const current = getSupabaseClient();
  if (current.kind !== 'ready') return { kind: 'uncertain' };
  const key = authorizationDraftKey(draft.shopId, draft.actorId, draft.saleId);
  const save = async (state: WorkerRefundAuthorizationDraft['state'], code: string | null) => {
    const next = authorizationDraftSchema.parse({
      ...draft,
      state,
      code,
      updatedAt: new Date().toISOString(),
    });
    await localDatabase.syncMetadata.put({
      id: key,
      shopId: draft.shopId,
      updatedAt: next.updatedAt,
      value: next,
    });
    return next;
  };
  if (draft.state === 'accepted')
    return {
      kind: 'accepted',
      code: draft.code ?? 'refund_authorized',
      attemptId: null,
      recovered: true,
    };
  if (draft.state === 'rejected') return { kind: 'rejected', code: draft.code ?? 'rejected' };
  if (draft.state === 'awaiting_approval')
    return {
      kind: 'blocked',
      message: 'Submit the same approved request with a fresh action identity.',
    };
  const submitted = draft.state === 'ready' ? await save('submitted', null) : draft;
  try {
    const { data, error } = await current.client.rpc('sale_refund_authorize', {
      p_envelope: submitted.envelope as never,
    });
    if (error) throw error;
    const parsed = operationOutcomeSchema.safeParse(data);
    if (
      !parsed.success ||
      parsed.data.kind !== 'result' ||
      parsed.data.operationId !== submitted.envelope.operationId
    ) {
      await save('uncertain', null);
      return { kind: 'uncertain' };
    }
    if (parsed.data.state === 'accepted') {
      const state =
        parsed.data.code === 'refund_approval_pending' ? 'awaiting_approval' : 'accepted';
      await save(state, parsed.data.code);
      return { kind: 'accepted', code: parsed.data.code, attemptId: null, recovered: false };
    }
    await save('rejected', parsed.data.code);
    return { kind: 'rejected', code: parsed.data.code };
  } catch {
    await save('uncertain', null);
    return { kind: 'uncertain' };
  }
}

function draftKey(
  shopId: string,
  actorId: string,
  authorizationId: string,
  method: string,
  command?: string,
) {
  const suffix = command === 'sale.refund.finalize' ? ':finalize' : '';
  return `worker_refund_action:${shopId}:${actorId}:${authorizationId}:${method}${suffix}`;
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
    id: draftKey(draft.shopId, draft.actorId, draft.authorizationId, draft.method, draft.command),
    shopId: draft.shopId,
    updatedAt: draft.updatedAt,
    value: draft,
  });
}

export async function readWorkerRefundAction(
  account: SafeAccountContext,
  authorizationId: string,
  method: 'cash' | 'card',
  command?: 'sale.refund.finalize',
): Promise<WorkerRefundActionDraft | null> {
  const row = await localDatabase.syncMetadata.get(
    draftKey(account.shopId, account.userId, authorizationId, method, command),
  );
  const parsed = draftSchema.safeParse(row?.value);
  return parsed.success &&
    parsed.data.shopId === account.shopId &&
    parsed.data.actorId === account.userId
    ? parsed.data
    : null;
}

function rpcFor(command: WorkerRefundActionDraft['command']) {
  if (command === 'sale.refund.attempt_start') return 'sale_refund_attempt_start';
  if (command === 'sale.refund.finalize') return 'sale_refund_finalize';
  return 'sale_refund_attempt_report';
}

export async function prepareWorkerRefundAction(input: {
  readonly account: SafeAccountContext;
  readonly startupState: StartupState;
  readonly capabilities: StartupCapabilities;
  readonly session: { readonly id: string; readonly state: string; readonly stale: boolean };
  readonly authorizationId: string;
  readonly method: 'cash' | 'card';
  readonly amountCents: string;
  readonly taskAction?: 'start' | 'report' | 'finalize';
  readonly attemptId?: string;
  readonly outcome?: 'executed' | 'not_executed' | 'uncertain';
  /** Optional payout reference for an outcome report. Blank means none; never required. */
  readonly externalReference?: string;
}): Promise<WorkerRefundActionDraft> {
  const { account, startupState, capabilities, session } = input;
  const taskAction = input.taskAction ?? (input.attemptId ? 'report' : 'start');
  const command =
    taskAction === 'finalize'
      ? 'sale.refund.finalize'
      : taskAction === 'report'
        ? 'sale.refund.attempt_report'
        : 'sale.refund.attempt_start';
  if (
    account.role !== 'worker' ||
    startupState !== 'ONLINE_READY' ||
    !capabilities.canCreateOfflineOperation ||
    session.state !== 'active' ||
    session.stale ||
    !uuid.safeParse(input.authorizationId).success ||
    !(command === 'sale.refund.finalize'
      ? input.amountCents === '0'
      : /^[1-9][0-9]{0,18}$/u.test(input.amountCents)) ||
    (input.amountCents !== '0' && BigInt(input.amountCents) > (1n << 63n) - 1n) ||
    !(await isCurrentWorker(account))
  )
    throw new Error('refund_not_ready');
  if (command === 'sale.refund.attempt_report' && (!input.attemptId || !input.outcome))
    throw new Error('refund_attempt_report_invalid');
  const externalReference = input.externalReference?.trim() ?? '';
  if (externalReference && command !== 'sale.refund.attempt_report')
    throw new Error('refund_attempt_start_invalid');
  if (externalReference.length > 120) throw new Error('refund_reference_invalid');
  if (
    command !== 'sale.refund.attempt_report' &&
    (input.outcome || (command === 'sale.refund.finalize' && input.attemptId))
  )
    throw new Error('refund_attempt_start_invalid');

  const previous = await readWorkerRefundAction(
    account,
    input.authorizationId,
    input.method,
    command === 'sale.refund.finalize' ? command : undefined,
  );
  if (previous && ['ready', 'submitted', 'uncertain'].includes(previous.state)) {
    if (
      previous.command !== command ||
      previous.attemptId !== (input.attemptId ?? null) ||
      previous.outcome !== (input.outcome ?? null)
    )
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
  const payload =
    command === 'sale.refund.attempt_start'
      ? {
          authorizationId: input.authorizationId,
          method: input.method,
          expectedAmountCents: input.amountCents,
        }
      : command === 'sale.refund.finalize'
        ? { authorizationId: input.authorizationId }
        : {
            attemptId: input.attemptId!,
            outcome: input.outcome!,
            ...(externalReference ? { externalReference } : {}),
          };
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
async function canonicalStatus(
  account: SafeAccountContext,
  operationId: string,
): Promise<CanonicalStatus | null> {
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

async function persistState(
  draft: WorkerRefundActionDraft,
  state: WorkerRefundActionDraft['state'],
  code: string | null,
) {
  await saveDraft(
    draftSchema.parse({ ...draft, state, code, updatedAt: new Date().toISOString() }),
  );
}

function acceptedResult(
  code: string,
  entityAttemptId: string | null,
  recovered: boolean,
): WorkerRefundActionResult {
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
    account.role !== 'worker' ||
    account.shopId !== draft.shopId ||
    account.userId !== draft.actorId ||
    startupState !== 'ONLINE_READY' ||
    !capabilities.canCreateOfflineOperation ||
    session.state !== 'active' ||
    session.stale ||
    session.id !== draft.envelope.shopSessionId ||
    !(await isCurrentWorker(account))
  )
    return {
      kind: 'blocked',
      message: 'Reconnect with the same Worker account and an active shop session.',
    };

  if (draft.state === 'accepted') return acceptedResult(draft.code ?? '', null, true);
  if (draft.state === 'rejected') return { kind: 'rejected', code: draft.code ?? 'rejected' };
  const prior =
    draft.state === 'ready' ? null : await canonicalStatus(account, draft.envelope.operationId);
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
  const submitted =
    draft.state === 'ready'
      ? draftSchema.parse({ ...draft, state: 'submitted', updatedAt: new Date().toISOString() })
      : draft;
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
    const attemptId =
      parsed.data.metadata?.entity_refs?.find((ref) => ref.type === 'refund_attempt')?.id ?? null;
    return acceptedResult(parsed.data.code, attemptId, false);
  }
  if (parsed.data.state === 'rejected') {
    await persistState(submitted, 'rejected', parsed.data.code);
    return { kind: 'rejected', code: parsed.data.code };
  }
  await persistState(submitted, 'uncertain', null);
  return { kind: 'uncertain' };
}
