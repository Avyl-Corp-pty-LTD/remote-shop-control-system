import { z } from 'zod';
import { operationEnvelopeV1Schema, operationOutcomeSchema } from '@avyl/sync-contracts';
import { localDatabase } from '../../data/local/database';
import {
  authContextSchema,
  liveAuthIdentityMatches,
  readAuthContext,
} from '../../data/local/auth-context';
import { getSupabaseClient } from '../../data/remote/client';
import type { SafeAccountContext } from '../../startup/startup-coordinator';
import type { StartupState } from '@avyl/sync';
import type { OwnerSaleRefundPreviewV1 } from '@avyl/sync-contracts';

const uuid = z.string().uuid();
const refundLine = z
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
  .strict();
const payloadByOperation = {
  'sale.refund.authorize': z
    .object({
      saleId: uuid,
      expectedRevision: z.number().int().nonnegative(),
      lines: z.array(refundLine).min(1).max(200),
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
    .strict(),
  'sale.refund.cancel': z
    .object({ authorizationId: uuid, reasonCode: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u) })
    .strict(),
  'sale.refund.finalize': z.object({ authorizationId: uuid }).strict(),
} as const;
const commandEnvelope = operationEnvelopeV1Schema.safeExtend({ payload: z.unknown() });
const draftSchema = z
  .object({
    version: z.literal(1),
    action: z.enum(['sale.refund.authorize', 'sale.refund.cancel', 'sale.refund.finalize']),
    targetId: uuid,
    shopId: uuid,
    actorId: uuid,
    envelope: commandEnvelope,
    state: z.enum(['ready', 'submitted', 'uncertain', 'accepted', 'rejected']),
    code: z.string().nullable(),
    entityId: uuid.nullable(),
    updatedAt: z.string().datetime({ offset: true }),
  })
  .strict()
  .refine((draft) => draft.envelope.operationType === draft.action);

export type OwnerRefundActionDraft = z.infer<typeof draftSchema>;
export type OwnerRefundActionResult =
  | {
      readonly kind: 'accepted';
      readonly operationId: string;
      readonly code: string;
      readonly entityId: string | null;
      readonly recovered: boolean;
    }
  | { readonly kind: 'rejected'; readonly code: string }
  | { readonly kind: 'uncertain' }
  | { readonly kind: 'blocked'; readonly message: string };

function storageId(
  shopId: string,
  actorId: string,
  action: OwnerRefundActionDraft['action'],
  targetId: string,
) {
  return `owner_refund_action:${shopId}:${actorId}:${action}:${targetId}`;
}

function lastSaleKey(shopId: string, actorId: string) {
  return `owner_refund_last_sale:${shopId}:${actorId}`;
}

export async function rememberOwnerRefundSale(
  account: SafeAccountContext,
  saleId: string,
): Promise<void> {
  if (!uuid.safeParse(saleId).success) return;
  await localDatabase.syncMetadata.put({
    id: lastSaleKey(account.shopId, account.userId),
    shopId: account.shopId,
    updatedAt: new Date().toISOString(),
    value: { saleId },
  });
}

export async function readLastOwnerRefundSale(account: SafeAccountContext): Promise<string | null> {
  const row = await localDatabase.syncMetadata.get(lastSaleKey(account.shopId, account.userId));
  const saleId = z.object({ saleId: uuid }).safeParse(row?.value);
  return saleId.success ? saleId.data.saleId : null;
}

async function isCurrentOwner(account: SafeAccountContext): Promise<boolean> {
  const read = await readAuthContext(localDatabase);
  const parsed = read.kind === 'valid' ? authContextSchema.safeParse(read.context) : null;
  return Boolean(
    account.role === 'owner' &&
    parsed?.success &&
    parsed.data.status === 'authenticated' &&
    parsed.data.operationalState === 'ready' &&
    parsed.data.userId === account.userId &&
    parsed.data.generation === account.authGeneration &&
    liveAuthIdentityMatches(account.userId),
  );
}

export async function readOwnerRefundAction(input: {
  account: SafeAccountContext;
  action: OwnerRefundActionDraft['action'];
  targetId: string;
}): Promise<OwnerRefundActionDraft | null> {
  const row = await localDatabase.syncMetadata.get(
    storageId(input.account.shopId, input.account.userId, input.action, input.targetId),
  );
  const parsed = draftSchema.safeParse(row?.value);
  return parsed.success &&
    parsed.data.shopId === input.account.shopId &&
    parsed.data.actorId === input.account.userId
    ? parsed.data
    : null;
}

async function retireOwnerRefundAction(
  input: {
    account: SafeAccountContext;
    targetId: string;
  },
  resolution:
    | {
        readonly kind: 'authorization_terminal';
        readonly authorizationId: string;
        readonly operationId: string;
        readonly state: 'cancelled' | 'completed';
      }
    | { readonly kind: 'operation_rejected'; readonly operationId: string },
): Promise<boolean> {
  const draft = await readOwnerRefundAction({ ...input, action: 'sale.refund.authorize' });
  if (!draft || draft.envelope.operationId !== resolution.operationId) return false;
  if (
    resolution.kind === 'authorization_terminal' &&
    (draft.entityId === null || draft.entityId === resolution.authorizationId) &&
    (draft.state === 'ready' ||
      draft.state === 'submitted' ||
      draft.state === 'uncertain' ||
      draft.state === 'accepted')
  ) {
    await localDatabase.syncMetadata.delete(
      storageId(input.account.shopId, input.account.userId, draft.action, input.targetId),
    );
    return true;
  } else if (resolution.kind === 'operation_rejected' && draft.state === 'rejected') {
    await localDatabase.syncMetadata.delete(
      storageId(input.account.shopId, input.account.userId, draft.action, input.targetId),
    );
    return true;
  }
  return false;
}

export async function reconcileOwnerRefundAuthorizationDraft(input: {
  account: SafeAccountContext;
  saleId: string;
  preview: OwnerSaleRefundPreviewV1;
}): Promise<OwnerRefundActionDraft | null> {
  const draft = await readOwnerRefundAction({
    account: input.account,
    action: 'sale.refund.authorize',
    targetId: input.saleId,
  });
  if (!draft) return null;
  if (draft.state === 'rejected') {
    const retired = await retireOwnerRefundAction(
      { account: input.account, targetId: input.saleId },
      { kind: 'operation_rejected', operationId: draft.envelope.operationId },
    );
    return retired ? null : draft;
  }
  const auth = input.preview.authorizationHistory.find(
    (item) =>
      item.operationId === draft.envelope.operationId ||
      (draft.entityId !== null && item.authorizationId === draft.entityId),
  );
  if (!auth) return draft;
  if (auth.state === 'cancelled' || auth.state === 'completed') {
    const retired = await retireOwnerRefundAction(
      { account: input.account, targetId: input.saleId },
      {
        kind: 'authorization_terminal',
        authorizationId: auth.authorizationId,
        operationId: auth.operationId,
        state: auth.state,
      },
    );
    return retired ? null : draft;
  }
  if (draft.state !== 'accepted' || draft.entityId !== auth.authorizationId)
    return saveState(draft, 'accepted', 'refund_authorized', auth.authorizationId);
  return draft;
}

export async function prepareOwnerRefundAction(input: {
  account: SafeAccountContext;
  startupState: StartupState;
  session: { readonly id: string; readonly state: string; readonly stale: boolean };
  action: OwnerRefundActionDraft['action'];
  targetId: string;
  payload: unknown;
}): Promise<OwnerRefundActionDraft> {
  const { account, startupState, session } = input;
  const payload = payloadByOperation[input.action].parse(input.payload);
  if (
    account.role !== 'owner' ||
    startupState !== 'ONLINE_READY' ||
    session.state !== 'active' ||
    session.stale ||
    !uuid.safeParse(input.targetId).success ||
    !(await isCurrentOwner(account))
  )
    throw new Error('refund_owner_not_ready');
  const existing = await readOwnerRefundAction(input);
  if (
    existing &&
    ['ready', 'submitted', 'uncertain', 'accepted'].includes(existing.state) &&
    input.action === 'sale.refund.authorize'
  ) {
    const samePayload = JSON.stringify(existing.envelope.payload) === JSON.stringify(payload);
    if (!samePayload) throw new Error('refund_recovery_exists');
    if (['ready', 'submitted', 'uncertain'].includes(existing.state)) return existing;
    throw new Error('refund_authorization_still_resolved');
  }
  if (existing && ['ready', 'submitted', 'uncertain'].includes(existing.state)) {
    const samePayload = JSON.stringify(existing.envelope.payload) === JSON.stringify(payload);
    if (!samePayload) throw new Error('refund_recovery_exists');
    return existing;
  }
  const envelope = commandEnvelope.parse({
    envelopeVersion: 1,
    operationId: crypto.randomUUID(),
    operationType: input.action,
    payloadVersion: 1,
    shopId: account.shopId,
    actorId: account.userId,
    actorMembershipId: account.membershipId,
    deviceId: account.deviceId,
    localSequence: Date.now(),
    shopSessionId: session.id,
    clientCreatedAt: new Date().toISOString(),
    timezone: 'Africa/Johannesburg',
    dependencyIds: [],
    payload,
  });
  const draft = draftSchema.parse({
    version: 1,
    action: input.action,
    targetId: input.targetId,
    shopId: account.shopId,
    actorId: account.userId,
    envelope,
    state: 'ready',
    code: null,
    entityId: null,
    updatedAt: new Date().toISOString(),
  });
  await localDatabase.syncMetadata.put({
    id: storageId(account.shopId, account.userId, input.action, input.targetId),
    shopId: account.shopId,
    updatedAt: draft.updatedAt,
    value: draft,
  });
  return draft;
}

async function saveState(
  draft: OwnerRefundActionDraft,
  state: OwnerRefundActionDraft['state'],
  code: string | null,
  entityId: string | null,
) {
  const next = draftSchema.parse({
    ...draft,
    state,
    code,
    entityId,
    updatedAt: new Date().toISOString(),
  });
  await localDatabase.syncMetadata.put({
    id: storageId(draft.shopId, draft.actorId, draft.action, draft.targetId),
    shopId: draft.shopId,
    updatedAt: next.updatedAt,
    value: next,
  });
  return next;
}

async function canonicalStatus(
  account: SafeAccountContext,
  operationId: string,
  action: OwnerRefundActionDraft['action'],
) {
  const current = getSupabaseClient();
  if (current.kind !== 'ready') return null;
  try {
    const { data, error } = await current.client
      .from('operations')
      .select('state,result_code,result_metadata,actor_user_id,operation_type,payload_version')
      .eq('shop_id', account.shopId)
      .eq('operation_id', operationId)
      .eq('actor_user_id', account.userId)
      .eq('operation_type', action)
      .eq('payload_version', 1)
      .maybeSingle();
    if (error || !data || data.actor_user_id !== account.userId) return null;
    if (data.operation_type !== action) return null;
    const metadata = data.result_metadata as {
      entity_refs?: Array<{ type?: string; id?: string }>;
    } | null;
    const entityId =
      metadata?.entity_refs?.find((ref) => ref.type === 'refund_authorization')?.id ?? null;
    return { state: data.state, code: data.result_code ?? '', entityId };
  } catch {
    return null;
  }
}

const rpcName = {
  'sale.refund.authorize': 'sale_refund_authorize',
  'sale.refund.cancel': 'sale_refund_cancel',
  'sale.refund.finalize': 'sale_refund_finalize',
} as const;

export async function submitOwnerRefundAction(input: {
  account: SafeAccountContext;
  startupState: StartupState;
  session: { readonly id: string; readonly state: string; readonly stale: boolean };
  draft: OwnerRefundActionDraft;
}): Promise<OwnerRefundActionResult> {
  const { account, startupState, session, draft } = input;
  if (
    account.role !== 'owner' ||
    account.shopId !== draft.shopId ||
    account.userId !== draft.actorId ||
    startupState !== 'ONLINE_READY' ||
    !(await isCurrentOwner(account))
  )
    return { kind: 'blocked', message: 'Reconnect as the same Owner with an active shop session.' };
  if (draft.state === 'accepted')
    return {
      kind: 'accepted',
      operationId: draft.envelope.operationId,
      code: draft.code ?? '',
      entityId: draft.entityId,
      recovered: true,
    };
  if (draft.state === 'rejected') return { kind: 'rejected', code: draft.code ?? 'rejected' };
  if (draft.state !== 'ready') {
    const prior = await canonicalStatus(account, draft.envelope.operationId, draft.action);
    if (prior?.state === 'accepted') {
      const saved = await saveState(draft, 'accepted', prior.code, prior.entityId);
      return {
        kind: 'accepted',
        operationId: draft.envelope.operationId,
        code: prior.code,
        entityId: saved.entityId,
        recovered: true,
      };
    }
    if (prior?.state === 'rejected') {
      await saveState(draft, 'rejected', prior.code, null);
      return { kind: 'rejected', code: prior.code };
    }
  }
  if (session.state !== 'active' || session.stale || session.id !== draft.envelope.shopSessionId)
    return {
      kind: 'blocked',
      message:
        'The saved operation is unresolved. Resume only with its original active session; do not make a replacement authorization.',
    };
  const current = getSupabaseClient();
  if (current.kind !== 'ready') return { kind: 'uncertain' };
  const submitted =
    draft.state === 'ready' ? await saveState(draft, 'submitted', null, null) : draft;
  let raw: unknown;
  try {
    const { data, error } = await current.client.rpc(rpcName[draft.action], {
      p_envelope: draft.envelope as never,
    });
    if (error) throw error;
    raw = data;
  } catch {
    const prior = await canonicalStatus(account, draft.envelope.operationId, draft.action);
    if (prior?.state === 'accepted') {
      await saveState(submitted, 'accepted', prior.code, null);
      return {
        kind: 'accepted',
        operationId: draft.envelope.operationId,
        code: prior.code,
        entityId: null,
        recovered: true,
      };
    }
    if (prior?.state === 'rejected') {
      await saveState(submitted, 'rejected', prior.code, null);
      return { kind: 'rejected', code: prior.code };
    }
    await saveState(submitted, 'uncertain', null, null);
    return { kind: 'uncertain' };
  }
  const parsed = operationOutcomeSchema.safeParse(raw);
  if (
    !parsed.success ||
    parsed.data.operationId !== draft.envelope.operationId ||
    parsed.data.kind !== 'result'
  ) {
    await saveState(submitted, 'uncertain', null, null);
    return { kind: 'uncertain' };
  }
  if (parsed.data.state === 'accepted') {
    const entity = parsed.data.metadata?.entity_refs?.find(
      (ref) => ref.type === 'refund_authorization',
    );
    await saveState(submitted, 'accepted', parsed.data.code, entity?.id ?? null);
    return {
      kind: 'accepted',
      operationId: draft.envelope.operationId,
      code: parsed.data.code,
      entityId: entity?.id ?? null,
      recovered: false,
    };
  }
  if (parsed.data.state === 'rejected') {
    await saveState(submitted, 'rejected', parsed.data.code, null);
    return { kind: 'rejected', code: parsed.data.code };
  }
  await saveState(submitted, 'uncertain', null, null);
  return { kind: 'uncertain' };
}
