import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../data/remote/database.types';

const uuid = z.string().uuid();
const cents = z.string().regex(/^(0|[1-9][0-9]*)$/u);
const instant = z.string().datetime({ offset: true });
const objectRecord = z.record(z.string(), z.unknown());

const policyHistorySchema = z
  .object({
    version: z.number().int().positive(),
    kind: z.string(),
    actorUserId: uuid,
    subjectUserId: uuid.nullable().optional(),
    recordedAt: instant,
    snapshot: objectRecord,
  })
  .passthrough();

const workerAuthoritySchema = z
  .object({
    workerUserId: uuid,
    workerDisplayName: z.string().min(1).optional(),
    perRefundCents: cents,
    dailyCents: cents,
    enabled: z.boolean(),
  })
  .passthrough();

const workerRequestPayloadSchema = z
  .object({
    saleId: uuid,
    expectedRevision: z.number().int().nonnegative(),
    lines: z
      .array(
        z.object({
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
        }),
      )
      .min(1)
      .max(200),
    tenderInstruction: z.object({
      cashReversalCents: cents,
      cardReversalCents: cents,
      creditReversalCents: cents,
    }),
    reimbursementInstruction: z.object({ cashCents: cents, cardCents: cents }),
    stockEffectAck: z.enum(['none', 'defer_to_count']),
    reasonCode: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/u),
  })
  .passthrough();

export const ownerRefundPolicyReaderSchema = z.discriminatedUnion('available', [
  z.object({ available: z.literal(false), code: z.string() }).passthrough(),
  z
    .object({
      available: z.literal(true),
      version: z.number().int().positive(),
      effectiveAt: instant,
      returnWindowDays: z.number().int().nonnegative(),
      workerPerRefundCents: cents,
      workerDailyCents: cents,
      shopDailyCents: cents,
      allowedReasons: z.array(z.string()),
      allowedConditions: z.array(z.string()),
      requireReturn: z.boolean(),
      allowCardFundedCash: z.boolean(),
      ownerApprovalReasons: z.array(z.string()),
      blockedReasons: z.array(z.string()),
      repeatRefundThreshold: z.number().int().positive(),
      workers: z.array(workerAuthoritySchema),
      history: z.array(policyHistorySchema),
    })
    .passthrough(),
]);

export const workerRefundPolicyReaderSchema = z.discriminatedUnion('available', [
  z.object({ available: z.literal(false), code: z.string() }).passthrough(),
  z
    .object({
      available: z.literal(true),
      version: z.number().int().positive(),
      effectiveAt: instant,
      returnWindowDays: z.number().int().nonnegative(),
      perRefundCents: cents,
      dailyCents: cents,
      delegated: z.boolean(),
      allowedReasons: z.array(z.string()),
      allowedConditions: z.array(z.string()),
      requireReturn: z.boolean(),
      allowCardFundedCash: z.boolean(),
      ownerApprovalReasons: z.array(z.string()),
      blockedReasons: z.array(z.string()),
      repeatRefundThreshold: z.number().int().positive(),
    })
    .passthrough(),
]);

export const ownerRefundApprovalRequestSchema = z
  .object({
    requestId: uuid,
    saleId: uuid,
    workerUserId: uuid,
    policyVersion: z.number().int().positive(),
    businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
    payload: objectRecord,
    cashAmountCents: cents,
    escalationCode: z.string(),
    createdAt: instant,
    expiresAt: instant,
    decidedAt: instant.nullable().optional(),
    state: z.enum(['pending', 'approved', 'declined', 'expired', 'used']),
    decisionNote: z.string().nullable().optional(),
    workerDisplayName: z.string().min(1).optional(),
  })
  .passthrough();

const ownerRefundApprovalsSchema = z.array(ownerRefundApprovalRequestSchema);
const workerRefundRequestsSchema = z.array(
  ownerRefundApprovalRequestSchema
    .omit({ workerUserId: true })
    .extend({ payload: workerRequestPayloadSchema }),
);

export type OwnerRefundPolicyReader = z.infer<typeof ownerRefundPolicyReaderSchema>;
export const workerReturnWindowSchema = z.discriminatedUnion('available', [
  z.object({ available: z.literal(false), code: z.string() }).passthrough(),
  z
    .object({
      available: z.literal(true),
      code: z.literal('ok'),
      windowDays: z.number().int().positive(),
      saleDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
      returnDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
      lastVoluntaryDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
      withinWindow: z.boolean(),
      protectedReasons: z.array(z.string()),
    })
    .passthrough(),
]);

export type WorkerReturnWindow = z.infer<typeof workerReturnWindowSchema>;
export type WorkerRefundPolicyReader = z.infer<typeof workerRefundPolicyReaderSchema>;
export type OwnerRefundApprovalRequest = z.infer<typeof ownerRefundApprovalRequestSchema>;
export type WorkerRefundRequest = z.infer<(typeof workerRefundRequestsSchema)['element']>;

export type RefundReaderErrorCode =
  | 'NOT_AUTHORIZED'
  | 'SIGN_IN_EXPIRED'
  | 'BACKEND_CAPABILITY_MISSING'
  | 'NETWORK_UNAVAILABLE'
  | 'INVALID_RESPONSE'
  | 'UNAVAILABLE';

export class RefundReaderError extends Error {
  readonly code: RefundReaderErrorCode;
  readonly diagnostic: string;

  constructor(code: RefundReaderErrorCode, diagnostic: string) {
    super(code);
    this.name = 'RefundReaderError';
    this.code = code;
    this.diagnostic = diagnostic;
  }
}

type Client = SupabaseClient<Database>;

function classifyError(
  error: { code?: string; message?: string },
  status?: number,
): RefundReaderErrorCode {
  const code = error.code ?? '';
  if (code === '42501' || status === 403) return 'NOT_AUTHORIZED';
  if (code === 'PGRST301' || code === 'PGRST303' || status === 401) return 'SIGN_IN_EXPIRED';
  if (code === 'PGRST202') return 'BACKEND_CAPABILITY_MISSING';
  if (
    code.startsWith('08') ||
    code === 'PGRST000' ||
    status === 0 ||
    status === 502 ||
    status === 503 ||
    status === 504
  )
    return 'NETWORK_UNAVAILABLE';
  return 'UNAVAILABLE';
}

async function readRpc<T>(
  name: string,
  request: PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
    status?: number;
  }>,
  schema: z.ZodType<T>,
): Promise<T> {
  let result: Awaited<typeof request>;
  try {
    result = await request;
  } catch {
    throw new RefundReaderError('NETWORK_UNAVAILABLE', `${name}:transport`);
  }
  if (result.error) {
    const code = classifyError(result.error, result.status);
    console.warn('refund_reader_failed', {
      reader: name,
      code: result.error.code ?? 'unknown',
      status: result.status ?? null,
    });
    throw new RefundReaderError(
      code,
      `${name}:${result.error.code ?? 'unknown'}:${result.status ?? 'unknown'}`,
    );
  }
  const parsed = schema.safeParse(result.data);
  if (!parsed.success) {
    const paths = parsed.error.issues.slice(0, 5).map((issue) => issue.path.join('.') || '(root)');
    console.warn('refund_reader_invalid_response', { reader: name, paths });
    throw new RefundReaderError('INVALID_RESPONSE', `${name}:schema:${paths.join(',')}`);
  }
  return parsed.data;
}

export const refundManagementReaders = {
  ownerPolicy(client: Client, shopId: string) {
    return readRpc(
      'owner_refund_policy_v1',
      client.rpc('owner_refund_policy_v1', { p_shop_id: shopId }),
      ownerRefundPolicyReaderSchema,
    );
  },
  ownerApprovals(client: Client, shopId: string) {
    return readRpc(
      'owner_refund_approval_queue_v1',
      client.rpc('owner_refund_approval_queue_v1', { p_shop_id: shopId }),
      ownerRefundApprovalsSchema,
    );
  },
  workerPolicy(client: Client, shopId: string) {
    return readRpc(
      'worker_refund_policy_v1',
      client.rpc('worker_refund_policy_v1', { p_shop_id: shopId }),
      workerRefundPolicyReaderSchema,
    );
  },
  /** Server-computed return-window explanation for one sale; the client never derives eligibility. */
  workerReturnWindow(client: Client, shopId: string, saleId: string) {
    return readRpc(
      'worker_refund_return_window_v1',
      client.rpc('worker_refund_return_window_v1', { p_shop_id: shopId, p_sale_id: saleId }),
      workerReturnWindowSchema,
    );
  },
  workerRequests(client: Client, shopId: string) {
    return readRpc(
      'worker_refund_request_status_v1',
      client.rpc('worker_refund_request_status_v1', { p_shop_id: shopId }),
      workerRefundRequestsSchema,
    );
  },
};

export function refundReaderMessage(
  error: unknown,
  subject: 'policy' | 'exceptions' | 'activity' | 'requests',
) {
  if (!(error instanceof RefundReaderError)) return `Could not check ${subject}. Try again.`;
  switch (error.code) {
    case 'NOT_AUTHORIZED':
      return 'You no longer have access to this shop’s refund information. Sign in again or contact the Owner.';
    case 'SIGN_IN_EXPIRED':
      return 'Your sign-in has expired. Sign in again to view refund information.';
    case 'BACKEND_CAPABILITY_MISSING':
      return 'Refund management is not enabled on this connected service yet. Ask the system administrator to update the local service.';
    case 'NETWORK_UNAVAILABLE':
      return `Could not connect to check ${subject}. Check the connection and retry.`;
    case 'INVALID_RESPONSE':
      return `The service returned refund information in an unexpected format. Retry or contact support.`;
    default:
      return `Could not check ${subject}. Try again.`;
  }
}
