import { z } from 'zod';
import { formatCents, parseRandsToCents } from '@avyl/domain';
import {
  operationEnvelopeV1Schema,
  operationOutcomeSchema,
  saleCreatePayloadV2Schema,
  type OperationEnvelopeV1,
  type OperationOutcome,
} from '@avyl/sync-contracts';
import type { StartupCapabilities } from '@avyl/sync';
import type { SafeAccountContext } from '../../startup/startup-coordinator';
import { localDatabase } from '../../data/local/database';
import { getSupabaseClient } from '../../data/remote/client';
import { reserveOnlineOperationSequence } from '../../data/local/outbox-repository';

const policySchema = z.object({
  ok: z.boolean(),
  code: z.string().optional(),
  enabled: z.boolean().optional(),
  ceilingCents: z.string().nullable().optional(),
  version: z.number().int().nonnegative().optional(),
});

export interface DigitalSalePolicy {
  readonly enabled: boolean;
  readonly ceilingCents: bigint | null;
  readonly version: number;
}

export async function readDigitalSalePolicy(shopId: string): Promise<DigitalSalePolicy> {
  const clientState = getSupabaseClient();
  if (clientState.kind !== 'ready')
    throw new Error('Digital sales require an internet connection.');
  const { data, error } = await clientState.client.rpc('digital_sale_policy', {
    p_shop_id: shopId,
  });
  const result = policySchema.safeParse(data);
  if (error || !result.success || !result.data.ok)
    throw new Error('Digital sale policy is unavailable. Connect and try again.');
  return {
    enabled: result.data.enabled === true,
    ceilingCents: result.data.ceilingCents ? BigInt(result.data.ceilingCents) : null,
    version: result.data.version ?? 0,
  };
}

export function parseDigitalAmount(value: string): bigint | null {
  try {
    const cents = parseRandsToCents(value.trim());
    return cents > 0n && cents <= 9_223_372_036_854_775_807n ? cents : null;
  } catch {
    return null;
  }
}

export type DigitalSaleResult =
  | { readonly kind: 'accepted'; readonly operationId: string; readonly saleId: string }
  | { readonly kind: 'rejected'; readonly operationId: string; readonly message: string }
  | { readonly kind: 'uncertain'; readonly operationId: string; readonly message: string };

export interface DigitalSaleAttempt {
  readonly operationId: string;
  readonly envelope: OperationEnvelopeV1;
}

export function digitalAttemptDetails(attempt: DigitalSaleAttempt) {
  const payload = saleCreatePayloadV2Schema.safeParse(attempt.envelope.payload);
  const line =
    payload.success && payload.data.lines[0]?.pricingMode === 'entered_at_sale'
      ? payload.data.lines[0]
      : undefined;
  return line ? { productId: line.productId, amountCents: line.unitPriceCents } : null;
}

export function makeDigitalSaleAttempt(input: {
  readonly operationId: string;
  readonly productId: string;
  readonly amountCents: bigint;
  readonly account: SafeAccountContext;
  readonly sessionId: string;
  readonly localSequence: number;
  readonly paymentMethod: 'cash' | 'card';
  readonly cardTerminalApproved?: boolean;
}): DigitalSaleAttempt {
  if (input.paymentMethod === 'card' && input.cardTerminalApproved !== true)
    throw new Error('Confirm that the external card terminal approved this amount.');
  const payload = saleCreatePayloadV2Schema.parse({
    saleId: crypto.randomUUID(),
    lines: [
      {
        lineId: crypto.randomUUID(),
        productId: input.productId,
        pricingMode: 'entered_at_sale',
        quantityThousandths: '1000',
        unitPriceCents: input.amountCents.toString(),
      },
    ],
    payments: [
      {
        paymentId: crypto.randomUUID(),
        method: input.paymentMethod,
        amountCents: input.amountCents.toString(),
        ...(input.paymentMethod === 'card' ? { terminalApproved: true as const } : {}),
      },
    ],
  });
  return {
    operationId: input.operationId,
    envelope: operationEnvelopeV1Schema.parse({
      envelopeVersion: 1,
      operationId: input.operationId,
      operationType: 'sale.create',
      payloadVersion: 2,
      shopId: input.account.shopId,
      actorId: input.account.userId,
      actorMembershipId: input.account.membershipId,
      deviceId: input.account.deviceId,
      localSequence: input.localSequence,
      shopSessionId: input.sessionId,
      clientCreatedAt: new Date().toISOString(),
      timezone: 'Africa/Johannesburg',
      dependencyIds: [],
      payload,
    }),
  };
}

function rejectionMessage(code: string): string {
  switch (code) {
    case 'digital_sale_disabled':
      return 'Digital sale recording is disabled. Ask the Owner to enable it.';
    case 'digital_sale_ceiling_exceeded':
      return 'This amount exceeds the Owner’s current digital sale ceiling.';
    case 'digital_sale_online_only':
      return 'Digital sales require an internet connection.';
    case 'digital_sale_mixed_cart':
      return 'Digital services must be recorded in a digital-only sale.';
    case 'product_inactive':
    case 'digital_product_unavailable':
      return 'This digital service is no longer available. Refresh the catalogue.';
    case 'session_not_active':
      return 'The shop is no longer open for sales. This sale was not recorded.';
    default:
      return 'This digital sale was not recorded. Review the details before trying again.';
  }
}

function classifyOutcome(
  outcome: OperationOutcome,
): Exclude<DigitalSaleResult, { kind: 'accepted' }> | null {
  if (outcome.kind === 'conflict')
    return {
      kind: 'uncertain',
      operationId: outcome.operationId,
      message:
        'This sale identity has a conflicting result. Do not enter the sale again; ask the Owner to review it.',
    };
  if (outcome.state === 'accepted') return null;
  if (outcome.state === 'rejected')
    return {
      kind: 'rejected',
      operationId: outcome.operationId,
      message: rejectionMessage(outcome.code),
    };
  return {
    kind: 'uncertain',
    operationId: outcome.operationId,
    message:
      'LUNA could not confirm this sale. Check its status before continuing; do not enter it again.',
  };
}

export async function confirmRecordedDigitalSale(
  attempt: DigitalSaleAttempt,
): Promise<Extract<DigitalSaleResult, { kind: 'accepted' }> | null> {
  const payload = saleCreatePayloadV2Schema.parse(attempt.envelope.payload);
  const digitalLine = payload.lines[0];
  if (!digitalLine || digitalLine.pricingMode !== 'entered_at_sale') return null;
  const clientState = getSupabaseClient();
  if (clientState.kind !== 'ready') return null;
  const { data, error } = await clientState.client
    .from('sale_read_view')
    .select('sale_id,shop_id,operation_id,actor_user_id,recorded_at,total_cents')
    .eq('shop_id', attempt.envelope.shopId)
    .eq('operation_id', attempt.operationId)
    .eq('actor_user_id', attempt.envelope.actorId)
    .limit(2);
  if (error || !data || data.length !== 1 || !data[0]?.sale_id) return null;
  const row = data[0];
  const saleId = row.sale_id;
  if (!saleId || row.total_cents !== digitalLine.unitPriceCents) return null;
  const [{ data: lines, error: linesError }, { data: payments, error: paymentsError }] =
    await Promise.all([
      clientState.client
        .from('sale_line_read_view')
        .select('product_id,product_kind,line_total_cents')
        .eq('shop_id', attempt.envelope.shopId)
        .eq('sale_id', saleId),
      clientState.client
        .from('sale_payment_view')
        .select('method,amount_cents,terminal_approved')
        .eq('shop_id', attempt.envelope.shopId)
        .eq('sale_id', saleId)
        .eq('actor_user_id', attempt.envelope.actorId),
    ]);
  const payment = payments?.[0];
  if (
    linesError ||
    paymentsError ||
    lines?.length !== 1 ||
    lines[0]?.product_kind !== 'digital_service' ||
    lines[0]?.product_id !== digitalLine.productId ||
    lines[0]?.line_total_cents !== digitalLine.unitPriceCents ||
    payments?.length !== 1 ||
    payment?.amount_cents !== payload.payments[0]?.amountCents ||
    payment?.method !== payload.payments[0]?.method ||
    (payment?.method === 'card' && payment.terminal_approved !== true)
  )
    return null;
  return { kind: 'accepted', operationId: attempt.operationId, saleId };
}

export async function submitDigitalSale(attempt: DigitalSaleAttempt): Promise<DigitalSaleResult> {
  const clientState = getSupabaseClient();
  if (clientState.kind !== 'ready')
    return {
      kind: 'uncertain',
      operationId: attempt.operationId,
      message: 'Digital sales require an internet connection.',
    };
  try {
    const { data, error } = await clientState.client.rpc('record_digital_sale', {
      p_envelope: attempt.envelope as never,
    });
    if (error)
      return {
        kind: 'uncertain',
        operationId: attempt.operationId,
        message:
          'LUNA could not confirm this sale. Check its status before continuing; do not enter it again.',
      };
    const result = operationOutcomeSchema.safeParse(data);
    if (result.success && result.data.operationId === attempt.operationId) {
      const classified = classifyOutcome(result.data);
      if (classified) return classified;
      try {
        const confirmed = await confirmRecordedDigitalSale(attempt);
        return (
          confirmed ?? {
            kind: 'uncertain',
            operationId: attempt.operationId,
            message:
              'LUNA accepted the operation but the sale record could not be confirmed. Check this same sale before continuing.',
          }
        );
      } catch {
        return {
          kind: 'uncertain',
          operationId: attempt.operationId,
          message:
            'LUNA accepted the operation but the sale record could not be confirmed. Check this same sale before continuing.',
        };
      }
    }
    const wrapperResult = z.object({ ok: z.literal(false), code: z.string() }).safeParse(data);
    if (wrapperResult.success)
      return {
        kind: 'rejected',
        operationId: attempt.operationId,
        message: rejectionMessage(wrapperResult.data.code),
      };
    return {
      kind: 'uncertain',
      operationId: attempt.operationId,
      message:
        'LUNA returned an unclear result. Check this sale before continuing; do not enter it again.',
    };
  } catch {
    return {
      kind: 'uncertain',
      operationId: attempt.operationId,
      message:
        'LUNA could not confirm this sale. Check its status before continuing; do not enter it again.',
    };
  }
}

export async function prepareDigitalSaleAttempt(input: {
  readonly account: SafeAccountContext;
  readonly startupState: 'ONLINE_READY' | string;
  readonly capabilities: StartupCapabilities;
  readonly sessionId: string;
  readonly productId: string;
  readonly amountCents: bigint;
  readonly paymentMethod: 'cash' | 'card';
  readonly cardTerminalApproved?: boolean;
  readonly operationId?: string;
}): Promise<DigitalSaleAttempt> {
  const localSequence = await reserveOnlineOperationSequence({
    db: localDatabase,
    shopId: input.account.shopId,
    sessionId: input.sessionId,
    role: 'worker',
    authorization: {
      state: input.startupState as 'ONLINE_READY',
      capabilities: input.capabilities,
      userId: input.account.userId,
      membershipId: input.account.membershipId,
      deviceId: input.account.deviceId,
      authGeneration: input.account.authGeneration,
    },
  });
  return makeDigitalSaleAttempt({
    operationId: input.operationId ?? crypto.randomUUID(),
    productId: input.productId,
    amountCents: input.amountCents,
    account: input.account,
    sessionId: input.sessionId,
    localSequence,
    paymentMethod: input.paymentMethod,
    ...(input.cardTerminalApproved !== undefined
      ? { cardTerminalApproved: input.cardTerminalApproved }
      : {}),
  });
}

export function digitalCeilingLabel(policy: DigitalSalePolicy): string {
  return policy.ceilingCents === null ? 'Not configured' : formatCents(policy.ceilingCents);
}
