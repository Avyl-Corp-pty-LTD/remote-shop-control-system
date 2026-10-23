import { operationEnvelopeV1Schema, operationOutcomeSchema } from '@avyl/sync-contracts';
import { z } from 'zod';
import type { OperationEnvelopeV1 } from '@avyl/sync-contracts';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from './database.types';

const uuid = z
  .string()
  .uuid()
  .refine((value) => value === value.toLowerCase());
const resolutionDomain = z.enum([
  'cash',
  'goods',
  'external_payment',
  'credit_receivable',
  'service',
  'unknown',
  'integrity',
  'none',
]);
const resolutionTier = z.enum(['verified', 'unresolved', 'acknowledged']);
const dispositionSchema = z
  .object({
    lineNo: z.number().int().positive(),
    domain: resolutionDomain,
    productId: uuid.nullable(),
    tier: resolutionTier,
    code: z.string().nullable(),
    classificationCode: z.string(),
    detail: z.string().nullable(),
    proofCountId: uuid.nullable(),
    proofDecisionLineId: uuid.nullable(),
  })
  .strict();

export const ownerResolutionSubjectSchema = z
  .object({
    subjectKind: z.enum(['operation', 'local_claim']),
    subjectId: uuid,
    resolutionSeq: z.number().int().nonnegative(),
    recordId: uuid.nullable(),
    recordKind: z.enum(['verify', 'acknowledge', 'withdraw']).nullable(),
    reasonCode: z.string().nullable(),
    note: z.string().nullable(),
    closesSubject: z.boolean(),
    ackActive: z.boolean(),
    classifierVersion: z.literal('rcss.resolution.exposure.v1').nullable(),
    dispositions: z.array(dispositionSchema),
    links: z.array(uuid),
  })
  .strict();
export type OwnerResolutionSubject = z.infer<typeof ownerResolutionSubjectSchema>;

export const localRecoveryClaimsPageSchema = z
  .object({
    claims: z.array(
      z
        .object({
          claimId: uuid,
          deviceId: uuid,
          originalOperationId: uuid,
          originalLocalSequence: z.number().int().positive(),
          operationType: z.string(),
          payloadVersion: z.number().int().positive(),
          parseStatus: z.enum(['parsed', 'unparseable']),
          actorProvenanceStatus: z.enum(['enrollment_verified', 'enrollment_unproven']),
          submittedBy: uuid,
          submittedRole: z.enum(['owner', 'worker']),
          recordedAt: z.string().datetime({ offset: true }),
        })
        .strict(),
    ),
    hasMore: z.boolean(),
    nextCursor: z
      .object({ recordedAt: z.string().datetime({ offset: true }), claimId: uuid })
      .strict()
      .nullable(),
  })
  .strict();
export type LocalRecoveryClaimsPage = z.infer<typeof localRecoveryClaimsPageSchema>;

export const workerResolutionObservationSchema = z
  .object({
    operationId: uuid,
    subjectKind: z.enum(['operation', 'local_claim']),
    subjectId: uuid,
    recordId: uuid,
    resolutionSeq: z.number().int().positive(),
    tier: z.enum(['verified', 'acknowledged', 'unresolved']),
    classifierVersion: z.literal('rcss.resolution.exposure.v1'),
    verifiedDomains: z.array(z.enum(['cash', 'inventory'])),
    verifiedProducts: z.array(uuid),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.subjectKind === 'operation' && value.subjectId !== value.operationId)
      context.addIssue({
        code: 'custom',
        path: ['subjectId'],
        message: 'Operation subject id must equal operationId.',
      });
  });
export type WorkerResolutionObservation = z.infer<typeof workerResolutionObservationSchema>;
export type ResolutionSubjectKey = `${WorkerResolutionObservation['subjectKind']}:${string}`;

export function resolutionSubjectKey(
  observation: Pick<WorkerResolutionObservation, 'subjectKind' | 'subjectId'>,
): ResolutionSubjectKey {
  return `${observation.subjectKind}:${observation.subjectId}`;
}

export type ResolutionVerifyPayload = {
  subjectKind: 'operation' | 'local_claim';
  subjectId: string;
  expectedResolutionSeq: number;
  reasonCode:
    | 'initial_review'
    | 'recheck_after_count_decision'
    | 'recheck_after_new_operation'
    | 'recheck_other';
};
export type ResolutionAcknowledgePayload = {
  subjectKind: 'operation' | 'local_claim';
  subjectId: string;
  expectedResolutionSeq: number;
  reasonCode:
    | 'investigated_cause_unknown'
    | 'owner_believes_effect_occurred'
    | 'owner_believes_effect_did_not_occur'
    | 'corrected_by_separate_command'
    | 'awaiting_external_information'
    | 'other_reviewed';
  note: string | null;
  linkedOperationIds: string[];
};
export type ResolutionWithdrawPayload = {
  subjectKind: 'operation' | 'local_claim';
  subjectId: string;
  expectedResolutionSeq: number;
  reasonCode: 'acknowledgement_entered_in_error' | 'new_information';
  note: string | null;
};
export type ResolutionCommand =
  | {
      readonly kind: 'verify';
      readonly envelope: OperationEnvelopeV1 & { operationType: 'resolution.verify' };
      readonly payload: ResolutionVerifyPayload;
    }
  | {
      readonly kind: 'acknowledge';
      readonly envelope: OperationEnvelopeV1 & { operationType: 'resolution.acknowledge' };
      readonly payload: ResolutionAcknowledgePayload;
    }
  | {
      readonly kind: 'withdraw';
      readonly envelope: OperationEnvelopeV1 & { operationType: 'resolution.withdraw' };
      readonly payload: ResolutionWithdrawPayload;
    };

export const RESOLUTION_COMMAND_TIMEOUT_MS = 7_000;

export class ResolutionApiError extends Error {
  readonly code: string;
  readonly provenance: 'database' | 'client';
  readonly databaseMessage: string | null;
  readonly kind:
    | 'concurrent_state_changed'
    | 'expected_sequence_conflict'
    | 'cancelled_or_timed_out'
    | 'lock_wait_timeout'
    | 'request_failed';
  readonly canRetryWithSameEnvelope: boolean;
  constructor(
    code: string,
    options: { provenance?: 'database' | 'client'; databaseMessage?: string } = {},
  ) {
    const concurrentChange = code === '40001';
    const sequenceConflict = code === 'resolution_seq_stale';
    const cancelled = code === '57014';
    const lockTimeout = code === '55P03';
    const requestTimeout = code === 'request_timeout';
    super(
      concurrentChange
        ? 'Canonical state changed while resolving. Refresh the resolution, then retry the same command envelope.'
        : sequenceConflict
          ? 'The resolution sequence changed. Refresh the subject and create a new command with its current sequence.'
          : cancelled || requestTimeout
            ? 'The resolution request was cancelled or timed out. Check its status before retrying the same command envelope.'
            : lockTimeout
              ? 'The resolution waited for a locked record until its database deadline. Check its status before retrying the same command envelope.'
              : 'Operation resolution is unavailable.',
    );
    this.name = 'ResolutionApiError';
    this.code = code;
    this.provenance = options.provenance ?? 'database';
    this.databaseMessage =
      this.provenance === 'database' ? (options.databaseMessage ?? null) : null;
    this.kind = concurrentChange
      ? 'concurrent_state_changed'
      : sequenceConflict
        ? 'expected_sequence_conflict'
        : lockTimeout
          ? 'lock_wait_timeout'
          : cancelled || requestTimeout
            ? 'cancelled_or_timed_out'
            : 'request_failed';
    this.canRetryWithSameEnvelope = concurrentChange || cancelled || lockTimeout || requestTimeout;
  }
}

type Client = SupabaseClient<Database>;
async function parseRpc<T>(
  result: PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>,
  schema: z.ZodType<T>,
): Promise<T> {
  const { data, error } = await result;
  if (error)
    throw new ResolutionApiError(error.code ?? 'request_failed', {
      provenance: 'database',
      databaseMessage: error.message,
    });
  return schema.parse(data);
}

export async function submitOwnerResolution(client: Client, command: ResolutionCommand) {
  const envelope = operationEnvelopeV1Schema.parse({
    ...command.envelope,
    payload: command.payload,
  }) as Json;
  try {
    const request =
      command.kind === 'verify'
        ? client.rpc('resolution_verify', { p_envelope: envelope })
        : command.kind === 'acknowledge'
          ? client.rpc('resolution_acknowledge', { p_envelope: envelope })
          : client.rpc('resolution_withdraw', { p_envelope: envelope });
    const result = await request.abortSignal(AbortSignal.timeout(RESOLUTION_COMMAND_TIMEOUT_MS));
    if (result.error)
      throw new ResolutionApiError(result.error.code ?? 'request_failed', {
        provenance: 'database',
        databaseMessage: result.error.message,
      });
    return operationOutcomeSchema.parse(result.data);
  } catch (error) {
    if (error instanceof ResolutionApiError) throw error;
    if (
      typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      (error.name === 'AbortError' || error.name === 'TimeoutError')
    ) {
      throw new ResolutionApiError('request_timeout', { provenance: 'client' });
    }
    throw error;
  }
}

export async function submitWorkerRecoveryClaim(
  client: Client,
  submitEnvelope: OperationEnvelopeV1 & { operationType: 'recovery.claim_submit' },
  claimedEnvelope: OperationEnvelopeV1,
  deviceRecoveryCode: string,
) {
  const canonicalSubmit = operationEnvelopeV1Schema.parse({
    ...submitEnvelope,
    payload: {
      claimEnvelope: operationEnvelopeV1Schema.parse(claimedEnvelope),
      deviceRecoveryCode,
    },
  }) as Json;
  return parseRpc(
    client.rpc('recovery_claim_submit', { p_envelope: canonicalSubmit }),
    operationOutcomeSchema,
  );
}

export const operationResolutionReads = {
  subject(
    client: Client,
    shopId: string,
    subjectKind: 'operation' | 'local_claim',
    subjectId: string,
  ) {
    return parseRpc(
      client.rpc('owner_resolution_subject', {
        p_shop_id: shopId,
        p_subject_kind: subjectKind,
        p_subject_id: subjectId,
      }),
      ownerResolutionSubjectSchema.nullable(),
    );
  },
  claims(
    client: Client,
    shopId: string,
    limit = 50,
    cursor: LocalRecoveryClaimsPage['nextCursor'] = null,
  ) {
    return parseRpc(
      client.rpc('owner_local_recovery_claims_page', {
        p_shop_id: shopId,
        p_limit: limit,
        p_cursor: cursor as Json,
      }),
      localRecoveryClaimsPageSchema,
    );
  },
  workerObservations(client: Client, shopId: string, deviceId: string, operationIds: string[]) {
    return parseRpc(
      client.rpc('worker_resolution_observations', {
        p_shop_id: shopId,
        p_device_id: deviceId,
        p_operation_ids: operationIds,
      }),
      z.array(workerResolutionObservationSchema),
    );
  },
};

export type ResolutionObservationMerge =
  | { readonly kind: 'stored'; readonly value: WorkerResolutionObservation }
  | { readonly kind: 'ignored'; readonly value: WorkerResolutionObservation | null }
  | {
      readonly kind: 'integrity_alarm';
      readonly code: 'resolution_observation_conflict' | 'resolution_regression_observed';
      readonly value: WorkerResolutionObservation | null;
    };

export function mergeResolutionObservation(
  storedValue: unknown | null,
  incomingValue: unknown,
): ResolutionObservationMerge {
  const incoming = workerResolutionObservationSchema.parse(incomingValue);
  if (!storedValue) return { kind: 'stored', value: incoming };
  const previous = workerResolutionObservationSchema.parse(storedValue);
  if (
    incoming.operationId !== previous.operationId ||
    incoming.subjectKind !== previous.subjectKind ||
    incoming.subjectId !== previous.subjectId
  )
    throw new TypeError('Observation subject identity mismatch.');
  if (incoming.resolutionSeq < previous.resolutionSeq) return { kind: 'ignored', value: previous };
  if (incoming.resolutionSeq === previous.resolutionSeq) {
    if (incoming.recordId !== previous.recordId)
      return { kind: 'integrity_alarm', code: 'resolution_observation_conflict', value: previous };
    return { kind: 'ignored', value: previous };
  }
  const domains = new Set(incoming.verifiedDomains);
  const products = new Set(incoming.verifiedProducts);
  if (
    previous.verifiedDomains.some((domain) => !domains.has(domain)) ||
    previous.verifiedProducts.some((id) => !products.has(id))
  )
    return { kind: 'integrity_alarm', code: 'resolution_regression_observed', value: previous };
  return { kind: 'stored', value: incoming };
}
