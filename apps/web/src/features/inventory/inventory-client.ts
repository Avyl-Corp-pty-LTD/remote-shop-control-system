import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { Database } from '../../data/remote/database.types';
import { createSupabaseInventoryRpcPort } from '../../data/remote/inventory-rpc-port';
import type { ShopLocalDatabase } from '../../data/local/database';
import type { InventoryOperationAttemptRecord } from '../../data/local/database';
import {
  getInventoryAttempt,
  listOpenInventoryAttemptRecovery,
  recordInventoryAttemptTerminal,
  recordInventoryAttemptUnresolved,
  runInventoryAttempt,
} from '../../data/local/inventory-attempts';
import {
  createInventoryOperationTransport,
  type InventoryRpcPort,
} from '../../data/remote/inventory-transport';
import type { EmergencyReview } from './inventory-domain';
import { parseQuantityThousandths } from './inventory-domain';

const uuid = z.string().uuid();
const thousandths = z.string().regex(/^-?\d+$/u);
const resolvedQuantityThousandths = z.string().regex(/^[1-9][0-9]{0,11}$/u);
const resolutionCostCents = z.string().regex(/^(0|[1-9][0-9]{0,10})$/u);

export const stockProductRowSchema = z
  .object({
    productId: uuid,
    name: z.string(),
    unitCode: z.string(),
    unitMaxDecimals: z.number().int().min(0).max(3),
    isActive: z.boolean(),
    isSellable: z.boolean(),
    isInitialized: z.boolean(),
    expectedQuantityThousandths: thousandths,
    lowStockThresholdThousandths: thousandths.nullable(),
    thresholdVersion: z.number().int().nullable(),
    inTransitThousandths: thousandths,
    lastReceiptAt: z.string().nullable(),
  })
  .strict();
export type StockProductRow = z.infer<typeof stockProductRowSchema>;

export const receivingLineSchema = z
  .object({
    purchaseId: uuid,
    purchaseDate: z.string(),
    supplierName: z.string(),
    purchaseLineId: uuid,
    productId: uuid,
    productName: z.string(),
    unitCode: z.string(),
    unitMaxDecimals: z.number().int().min(0).max(3),
    orderedThousandths: thousandths,
    receivedThousandths: thousandths,
    remainingThousandths: thousandths,
    fulfilmentState: z.string(),
    isInitialized: z.boolean(),
    isActive: z.boolean(),
  })
  .strict();
export type ReceivingLine = z.infer<typeof receivingLineSchema>;

export const excessAttentionPageSchema = z
  .object({
    items: z.array(
      z
        .object({
          operationId: uuid,
          purchaseId: uuid,
          purchaseLineId: uuid,
          productId: uuid,
          productName: z.string(),
          supplierName: z.string(),
          recordedAt: z.string(),
          remainingThousandths: thousandths,
          submittedThousandths: thousandths,
          possibleExcessThousandths: thousandths,
          status: z.literal('unconfirmed_delivery_report'),
          recordedAsStock: z.literal(false),
        })
        .strict(),
    ),
    hasMore: z.boolean(),
    nextCursor: z.record(z.string(), z.unknown()).nullable().optional(),
    totalCount: z.string(),
  })
  .strict();
export type ExcessAttentionPage = z.infer<typeof excessAttentionPageSchema>;

export type InventorySubmitResult =
  | { readonly kind: 'recorded'; readonly code: string; readonly operationId: string }
  | { readonly kind: 'rejected'; readonly code: string; readonly operationId: string }
  | { readonly kind: 'needs_attention'; readonly code: string; readonly operationId: string }
  | { readonly kind: 'not_recorded'; readonly code: string; readonly operationId: string }
  | { readonly kind: 'unresolved'; readonly operationId: string }
  | { readonly kind: 'not_sent'; readonly message: string };

export const NOT_SENT_MESSAGE =
  'Nothing was recorded. Check the connection and sign in again, then retry.';
export const UNRESOLVED_MESSAGE = 'Checking whether this was recorded. Do not enter it again.';

export interface InventoryRecordContext {
  readonly db: ShopLocalDatabase;
  readonly client: SupabaseClient<Database>;
  readonly port: InventoryRpcPort;
  readonly shopId: string;
  readonly actorId: string;
  readonly deviceId: string;
  readonly membershipId: string;
  readonly shopSessionId: string;
  /** Checked before any durable attempt exists, so a missing session never leaves a SUBMITTED row. */
  readonly sessionAvailable: () => Promise<boolean>;
}

function resultFrom(attempt: InventoryOperationAttemptRecord): InventorySubmitResult {
  if (attempt.state !== 'TERMINAL') return { kind: 'unresolved', operationId: attempt.operationId };
  const code = attempt.resultCode ?? 'unknown';
  const operationId = attempt.operationId;
  switch (attempt.terminalOutcome) {
    case 'ACCEPTED':
      return { kind: 'recorded', code, operationId };
    case 'REJECTED':
      return { kind: 'rejected', code, operationId };
    case 'NEEDS_ATTENTION':
      return { kind: 'needs_attention', code, operationId };
    default:
      return { kind: 'not_recorded', code, operationId };
  }
}

async function submit(
  ctx: InventoryRecordContext,
  input: {
    readonly attemptId: string;
    readonly operationType:
      | 'purchase.record'
      | 'purchase.receive'
      | 'purchase.record_emergency'
      | 'inventory.opening_balance'
      | 'inventory.stock_receive'
      | 'inventory.costing.checkpoint_attest'
      | 'inventory.costing.declaration_save'
      | 'inventory.costing.activate'
      | 'inventory.cost_resolution';
    readonly payloadVersion: 1 | 2;
    readonly payload: Record<string, unknown>;
  },
): Promise<InventorySubmitResult> {
  // A retry never resends a frozen identity: a terminal attempt replays its stored result and a submitted
  // attempt stays unresolved until status is checked.
  const existing = await getInventoryAttempt(ctx.db, {
    shopId: ctx.shopId,
    actorId: ctx.actorId,
    attemptId: input.attemptId,
  });
  if (existing && existing.state !== 'PREPARED') return resultFrom(existing);
  if (!(await ctx.sessionAvailable())) return { kind: 'not_sent', message: NOT_SENT_MESSAGE };
  try {
    const attempt = await runInventoryAttempt(
      ctx.db,
      {
        shopId: ctx.shopId,
        actorId: ctx.actorId,
        attemptId: input.attemptId,
        deviceId: ctx.deviceId,
        membershipId: ctx.membershipId,
        shopSessionId: ctx.shopSessionId,
        operationType: input.operationType,
        payloadVersion: input.payloadVersion,
        payload: input.payload,
      },
      createInventoryOperationTransport(ctx.port),
    );
    return resultFrom(attempt);
  } catch {
    // Before SUBMITTED no network call was made. The PREPARED attempt stays discardable and recoverable.
    return { kind: 'not_sent', message: NOT_SENT_MESSAGE };
  }
}

export function submitOwnerPurchaseOrder(
  ctx: InventoryRecordContext,
  input: {
    readonly attemptId: string;
    readonly purchaseId: string;
    readonly supplierId: string;
    readonly purchaseDate: string;
    readonly lines: readonly {
      readonly lineId: string;
      readonly productId: string;
      readonly quantityThousandths: string;
      /** Total cost for the ordered quantity in cents; null records explicitly unknown cost. */
      readonly lineCostCents: string | null;
    }[];
  },
): Promise<InventorySubmitResult> {
  if (input.lines.length < 1 || input.lines.length > 100)
    throw new TypeError('Add between one and 100 products.');
  if (new Set(input.lines.map((line) => line.productId)).size !== input.lines.length)
    throw new TypeError('Each product can appear only once in a purchase order.');
  for (const line of input.lines) {
    if (!/^\d+$/u.test(line.quantityThousandths) || BigInt(line.quantityThousandths) <= 0n)
      throw new TypeError('Enter a valid ordered quantity for each product.');
    if (
      line.lineCostCents !== null &&
      (!/^\d+$/u.test(line.lineCostCents) || BigInt(line.lineCostCents) <= 0n)
    )
      throw new TypeError(
        'Known purchase line costs must be greater than zero; choose unknown when unavailable.',
      );
  }
  return submit(ctx, {
    attemptId: input.attemptId,
    operationType: 'purchase.record',
    payloadVersion: 1,
    payload: {
      purchaseId: input.purchaseId,
      supplierId: input.supplierId,
      purchaseDate: input.purchaseDate,
      lines: input.lines.map((line) => ({
        lineId: line.lineId,
        productId: line.productId,
        quantityThousandths: line.quantityThousandths,
        lineCostCents: line.lineCostCents,
      })),
    },
  });
}

export interface OpeningCostDeclarationInput {
  readonly productId: string;
  readonly expectedQuantityThousandths: string;
  readonly basis: 'known' | 'unknown';
  readonly valueMinor?: string;
  readonly evidence: string;
  readonly expectedRevisionId: string | null;
}

/** Saves one append-only, optimistic-concurrency declaration revision. */
export function submitOpeningCostDeclaration(
  ctx: InventoryRecordContext,
  input: { readonly attemptId: string; readonly declaration: OpeningCostDeclarationInput },
): Promise<InventorySubmitResult> {
  const d = input.declaration;
  if (!/^\d+$/u.test(d.expectedQuantityThousandths) || BigInt(d.expectedQuantityThousandths) <= 0n)
    throw new TypeError('Enter the current stock quantity before saving its cost declaration.');
  if (d.evidence.trim().length < 1 || d.evidence.trim().length > 500)
    throw new TypeError('Add evidence text between 1 and 500 characters.');
  if (d.basis === 'known' && (!d.valueMinor || !/^(0|[1-9][0-9]{0,10})$/u.test(d.valueMinor)))
    throw new TypeError(
      'Enter the total acquisition value in cents within the supported range, or choose unknown cost.',
    );
  if (d.basis === 'unknown' && d.valueMinor !== undefined)
    throw new TypeError('Unknown cost cannot include an amount.');
  return submit(ctx, {
    attemptId: input.attemptId,
    operationType: 'inventory.costing.declaration_save',
    payloadVersion: 1,
    payload: {
      productId: d.productId,
      expectedQuantityThousandths: d.expectedQuantityThousandths,
      basis: d.basis,
      ...(d.valueMinor === undefined ? {} : { valueMinor: d.valueMinor }),
      evidence: d.evidence.trim(),
      expectedRevisionId: d.expectedRevisionId,
    },
  });
}

/** Activates only after the server rechecks declarations, stock, session state, pending operations and release gates. */
export function submitCostingActivation(
  ctx: InventoryRecordContext,
  input: {
    readonly attemptId: string;
    readonly declarations: readonly OpeningCostDeclarationInput[];
  },
): Promise<InventorySubmitResult> {
  const declarations = input.declarations.map((d) => ({
    productId: d.productId,
    expectedQuantityThousandths: d.expectedQuantityThousandths,
    basis: d.basis,
    ...(d.basis === 'known' ? { valueMinor: d.valueMinor } : {}),
    evidence: d.evidence.trim(),
  }));
  return submit(ctx, {
    attemptId: input.attemptId,
    operationType: 'inventory.costing.activate',
    payloadVersion: 1,
    payload: { calculationContractVersion: 'luna.wac.bounded.v1', declarations },
  });
}

/**
 * The acquisition cost of one opening line (payload version 2, costing already active). The total is what was
 * paid for the whole quantity, in cents; zero must be stated explicitly as known_zero; unknown is a deliberate
 * choice. There is no default and a blank is never zero.
 */
export type OpeningLineCost =
  | { readonly basis: 'known'; readonly totalCostCents: string; readonly evidence: string }
  | { readonly basis: 'known_zero'; readonly evidence: string }
  | { readonly basis: 'unknown' };

const OPENING_EVIDENCE_MAX = 500;

function openingCostPayload(line: { productName?: string }, cost: OpeningLineCost) {
  const name = line.productName ?? 'this product';
  if (cost.basis === 'unknown') return { basis: 'unknown' as const };
  const evidence = cost.evidence.trim();
  if (evidence.length < 1 || evidence.length > OPENING_EVIDENCE_MAX || /\p{Cc}/u.test(evidence))
    throw new TypeError(`Add where the cost of ${name} comes from (up to 500 characters).`);
  if (cost.basis === 'known_zero')
    return { basis: 'known_zero' as const, totalCostCents: '0', evidence };
  if (!/^[1-9][0-9]{0,10}$/u.test(cost.totalCostCents))
    throw new TypeError(`Enter the total paid for ${name}, or choose Free or Cost unknown.`);
  return { basis: 'known' as const, totalCostCents: cost.totalCostCents, evidence };
}

/**
 * Records initial quantities as one canonical Owner operation; an empty list and duplicate products fail closed.
 * With costAware (the shop's costing is active) the operation is version 2: every stocked line must carry its
 * explicit cost, a zero line carries none, and quantity and cost are recorded together by the server.
 * Without it the operation is version 1 and no cost field is ever sent.
 */
export function submitOpeningStock(
  ctx: InventoryRecordContext,
  input: {
    readonly attemptId: string;
    readonly openingId: string;
    /** True when costing is active: the operation is version 2 and each stocked line states its cost. */
    readonly costAware?: boolean;
    readonly lines: readonly {
      readonly productId: string;
      readonly productName?: string;
      readonly unitCode: string;
      readonly unitMaxDecimals: number;
      readonly quantityText: string;
      readonly cost?: OpeningLineCost;
      /** A stable line id, so a retry of the same draft resends the identical request. */
      readonly lineId?: string;
    }[];
  },
): Promise<InventorySubmitResult> {
  if (input.lines.length === 0) throw new TypeError('Choose at least one product.');
  if (new Set(input.lines.map((line) => line.productId)).size !== input.lines.length)
    throw new TypeError('A product can only be included once.');
  const lines = input.lines.map((line) => {
    const quantityThousandths = parseQuantityThousandths(line.quantityText, line.unitMaxDecimals);
    if (quantityThousandths === null)
      throw new TypeError(`Enter a valid quantity for ${line.productName ?? 'this product'}.`);
    const base = {
      lineId: line.lineId ?? crypto.randomUUID(),
      productId: line.productId,
      quantityThousandths,
    };
    if (!input.costAware) {
      if (line.cost !== undefined)
        throw new TypeError('A cost can only be recorded once costing is active.');
      return base;
    }
    if (quantityThousandths === '0') {
      if (line.cost !== undefined)
        throw new TypeError(`${line.productName ?? 'A product'} has no stock, so it has no cost.`);
      return base;
    }
    if (line.cost === undefined)
      throw new TypeError(
        `Say what ${line.productName ?? 'this product'} cost: the total paid, Free, or Cost unknown.`,
      );
    return { ...base, cost: openingCostPayload(line, line.cost) };
  });
  return submit(ctx, {
    attemptId: input.attemptId,
    operationType: 'inventory.opening_balance',
    payloadVersion: input.costAware ? 2 : 1,
    payload: { openingId: input.openingId, lines },
  });
}

export interface StockReceiveLineInput {
  readonly productId: string;
  readonly productName?: string;
  readonly unitMaxDecimals: number;
  readonly quantityText: string;
  /** A stable id so a retry of the same draft resends the identical request. */
  readonly lineId: string;
  /** The Owner states every line's cost; a Worker's lines are always unknown (enforced by the server too). */
  readonly cost?: OpeningLineCost;
}

/**
 * Receive stock: add quantity to existing, initialized products, with each line's acquisition cost stated as the
 * total paid, free (known R0.00) or unknown. No supplier, no purchase order, no payment: acquisition cost is not
 * cash. Online only. A Worker's receipt carries unknown cost by contract.
 */
export function submitStockReceive(
  ctx: InventoryRecordContext,
  input: {
    readonly attemptId: string;
    readonly receiptId: string;
    readonly role: 'owner' | 'worker';
    readonly lines: readonly StockReceiveLineInput[];
  },
): Promise<InventorySubmitResult> {
  if (input.lines.length < 1 || input.lines.length > 100)
    throw new TypeError('Add between one and 100 products.');
  if (new Set(input.lines.map((line) => line.productId)).size !== input.lines.length)
    throw new TypeError('A product can only be included once.');
  const lines = input.lines.map((line) => {
    const name = line.productName ?? 'this product';
    const quantityThousandths = parseQuantityThousandths(line.quantityText, line.unitMaxDecimals);
    if (quantityThousandths === null || quantityThousandths === '0')
      throw new TypeError(`Enter a quantity above zero for ${name}.`);
    if (input.role === 'worker') {
      if (line.cost !== undefined && line.cost.basis !== 'unknown')
        throw new TypeError('A Worker records the quantity received; the Owner adds the cost.');
      return {
        lineId: line.lineId,
        productId: line.productId,
        quantityThousandths,
        cost: { basis: 'unknown' as const },
      };
    }
    if (line.cost === undefined)
      throw new TypeError(`Say what ${name} cost: the total paid, Free, or Cost unknown.`);
    return {
      lineId: line.lineId,
      productId: line.productId,
      quantityThousandths,
      cost: openingCostPayload({ productName: name }, line.cost),
    };
  });
  return submit(ctx, {
    attemptId: input.attemptId,
    operationType: 'inventory.stock_receive',
    payloadVersion: 1,
    payload: { receiptId: input.receiptId, lines },
  });
}

/** Lists only this actor's unresolved stock receipts; recovery metadata contains no financial payload. */
export async function listPendingStockReceiveAttempts(
  ctx: Pick<InventoryRecordContext, 'db' | 'shopId' | 'actorId'>,
): Promise<string[]> {
  const rows = await listOpenInventoryAttemptRecovery(ctx.db, ctx.shopId);
  const pending: string[] = [];
  for (const row of rows) {
    if (row.originActorId !== ctx.actorId || row.operationType !== 'inventory.stock_receive')
      continue;
    const attempt = await getInventoryAttempt(ctx.db, {
      shopId: ctx.shopId,
      actorId: ctx.actorId,
      attemptId: row.attemptId,
    });
    if (attempt?.state === 'SUBMITTED' && attempt.operationType === 'inventory.stock_receive')
      pending.push(attempt.attemptId);
  }
  return pending;
}

/** Replays the exact durable envelope for one actor-scoped SUBMITTED receipt. Never uses the current form. */
export async function replayPendingStockReceive(
  ctx: Pick<InventoryRecordContext, 'db' | 'actorId' | 'shopId' | 'port'>,
  attemptId: string,
): Promise<InventorySubmitResult> {
  const key = { shopId: ctx.shopId, actorId: ctx.actorId, attemptId };
  const attempt = await getInventoryAttempt(ctx.db, key);
  if (!attempt || attempt.operationType !== 'inventory.stock_receive')
    return { kind: 'not_sent', message: 'The saved receipt could not be found for this account.' };
  if (attempt.state === 'TERMINAL') return resultFrom(attempt);
  if (attempt.state !== 'SUBMITTED')
    return { kind: 'not_sent', message: 'This saved receipt was never sent.' };
  try {
    const outcome = await createInventoryOperationTransport(ctx.port)(attempt.envelope);
    if (outcome.kind === 'canonical')
      await recordInventoryAttemptTerminal(ctx.db, key, outcome.outcome, outcome.code);
    else if (outcome.kind === 'no_commit')
      await recordInventoryAttemptTerminal(ctx.db, key, 'NOT_RECORDED', outcome.code);
    else await recordInventoryAttemptUnresolved(ctx.db, key, outcome.code);
  } catch {
    // A concurrent tab may already have closed the attempt, or local storage may be unavailable.
    // Re-read the canonical local state before reporting uncertainty.
  }
  const current = await getInventoryAttempt(ctx.db, key);
  return current ? resultFrom(current) : { kind: 'unresolved', operationId: attempt.operationId };
}

/** Replays the exact durable envelope for one Owner cost-resolution attempt. */
export async function replayPendingUnknownCostResolution(
  ctx: Pick<InventoryRecordContext, 'db' | 'actorId' | 'shopId' | 'port'>,
  attemptId: string,
): Promise<InventorySubmitResult> {
  const key = { shopId: ctx.shopId, actorId: ctx.actorId, attemptId };
  const attempt = await getInventoryAttempt(ctx.db, key);
  if (!attempt || attempt.operationType !== 'inventory.cost_resolution')
    return {
      kind: 'not_sent',
      message: 'The saved cost resolution could not be found for this account.',
    };
  if (attempt.state === 'TERMINAL') return resultFrom(attempt);
  if (attempt.state !== 'SUBMITTED')
    return { kind: 'not_sent', message: 'This saved cost resolution was never sent.' };
  try {
    const outcome = await createInventoryOperationTransport(ctx.port)(attempt.envelope);
    if (outcome.kind === 'canonical')
      await recordInventoryAttemptTerminal(ctx.db, key, outcome.outcome, outcome.code);
    else if (outcome.kind === 'no_commit')
      await recordInventoryAttemptTerminal(ctx.db, key, 'NOT_RECORDED', outcome.code);
    else await recordInventoryAttemptUnresolved(ctx.db, key, outcome.code);
  } catch {
    // Keep the frozen attempt available for another exact replay after a transport failure.
  }
  const current = await getInventoryAttempt(ctx.db, key);
  return current ? resultFrom(current) : { kind: 'unresolved', operationId: attempt.operationId };
}

export type UnknownCostPosition = {
  readonly entryCount: string;
  readonly costedThousandths: string;
  readonly uncostedThousandths: string;
  readonly valueSubminor: string;
};

const unknownCostStockSchema = z
  .object({
    definitionVersion: z.literal(1),
    costingActive: z.boolean(),
    productsTruncated: z.boolean(),
    products: z
      .array(
        z
          .object({
            productId: uuid,
            name: z.string().min(1).max(120),
            unitCode: z.string().min(1).max(24),
            unitMaxDecimals: z.number().int().min(0).max(3),
            onHandThousandths: z.string().regex(/^(0|[1-9][0-9]{0,11})$/u),
            costedThousandths: z.string().regex(/^(0|[1-9][0-9]{0,11})$/u),
            uncostedThousandths: z.string().regex(/^(0|[1-9][0-9]{0,11})$/u),
            valueSubminor: z.string().regex(/^(0|[1-9][0-9]{0,16})$/u),
            entryCount: z.string().regex(/^(0|[1-9][0-9]{0,18})$/u),
          })
          .strict(),
      )
      .max(200),
    recentResolutions: z
      .array(
        z
          .object({
            resolutionId: uuid,
            productId: uuid,
            productName: z.string().min(1).max(120),
            unitCode: z.string().min(1).max(24),
            resolvedThousandths: resolvedQuantityThousandths,
            totalCostCents: resolutionCostCents,
            basis: z.enum(['known', 'known_zero']),
            evidence: z.string().max(500),
            recordedAt: z.string().min(1).max(50),
            recordedByRole: z.literal('owner'),
            recordedByUserId: uuid,
          })
          .strict(),
      )
      .max(20),
  })
  .strict();
export type UnknownCostStockRead = z.infer<typeof unknownCostStockSchema>;

export async function loadUnknownCostStock(
  client: SupabaseClient<Database>,
  shopId: string,
): Promise<UnknownCostStockRead> {
  const { data, error } = await client.rpc('owner_unknown_cost_stock_v1', { p_shop_id: shopId });
  if (error) throw error;
  return unknownCostStockSchema.parse(data);
}

export function submitUnknownCostResolution(
  ctx: InventoryRecordContext,
  input: {
    readonly attemptId: string;
    readonly resolutionId: string;
    readonly productId: string;
    readonly expectedPosition: UnknownCostPosition;
    readonly resolveQuantityThousandths: string;
    readonly totalCostCents: string;
    readonly basis: 'known' | 'known_zero';
    readonly evidence: string;
  },
): Promise<InventorySubmitResult> {
  const evidence = input.evidence.trim();
  if (!/^[1-9][0-9]{0,11}$/u.test(input.resolveQuantityThousandths))
    throw new TypeError('Enter a quantity above zero.');
  if (input.basis === 'known_zero') {
    if (input.totalCostCents !== '0') throw new TypeError('Free stock must have a total of R0.00.');
  } else if (!/^[1-9][0-9]{0,10}$/u.test(input.totalCostCents)) {
    throw new TypeError('Enter the total paid, or choose “It was free (R0.00)”.');
  }
  if (!evidence || evidence.length > 500 || /\p{Cc}/u.test(evidence))
    throw new TypeError('Add a reason or source for this cost (up to 500 characters).');
  return submit(ctx, {
    attemptId: input.attemptId,
    operationType: 'inventory.cost_resolution',
    payloadVersion: 1,
    payload: {
      resolutionId: input.resolutionId,
      productId: input.productId,
      expectedPosition: input.expectedPosition,
      resolveQuantityThousandths: input.resolveQuantityThousandths,
      totalCostCents: input.totalCostCents,
      basis: input.basis,
      evidence,
    },
  });
}

/** Ordinary receiving. Ids are chosen by the caller and kept with the attempt so a retry resends the same payload. */
export function submitReceive(
  ctx: InventoryRecordContext,
  input: {
    readonly attemptId: string;
    readonly receiptId: string;
    readonly purchaseId: string;
    readonly lines: readonly { readonly purchaseLineId: string; readonly thousandths: string }[];
    readonly receiptLineIds: Readonly<Record<string, string>>;
  },
): Promise<InventorySubmitResult> {
  return submit(ctx, {
    attemptId: input.attemptId,
    operationType: 'purchase.receive',
    payloadVersion: 1,
    payload: {
      receiptId: input.receiptId,
      purchaseId: input.purchaseId,
      lines: input.lines.map((line) => ({
        receiptLineId: input.receiptLineIds[line.purchaseLineId],
        purchaseLineId: line.purchaseLineId,
        quantityThousandths: line.thousandths,
      })),
    },
  });
}

/** Emergency purchase v2. The review must already be ok; ids are kept with the attempt. */
export function submitEmergency(
  ctx: InventoryRecordContext,
  input: {
    readonly attemptId: string;
    readonly purchaseId: string;
    readonly receiptId: string;
    readonly review: Extract<EmergencyReview, { ok: true }>;
    readonly lineIds: Readonly<
      Record<string, { readonly purchaseLineId: string; readonly receiptLineId: string }>
    >;
  },
): Promise<InventorySubmitResult> {
  const review = input.review;
  return submit(ctx, {
    attemptId: input.attemptId,
    operationType: 'purchase.record_emergency',
    payloadVersion: 2,
    payload: {
      purchaseId: input.purchaseId,
      receiptId: input.receiptId,
      supplierName: review.supplierName,
      reason: review.reason,
      paymentSource: review.paymentSource,
      paymentAmountCents: review.paymentAmountCents,
      lines: review.lines.map((line) => ({
        purchaseLineId: input.lineIds[line.productId]!.purchaseLineId,
        receiptLineId: input.lineIds[line.productId]!.receiptLineId,
        productId: line.productId,
        quantityThousandths: line.thousandths,
        lineCostCents: line.lineCostCents,
      })),
    },
  });
}

export async function loadStockProducts(
  client: SupabaseClient<Database>,
  shopId: string,
): Promise<StockProductRow[]> {
  const { data, error } = await client.rpc('list_stock_products', { p_shop_id: shopId });
  if (error) throw error;
  return z.array(stockProductRowSchema).parse(data);
}

export async function loadReceivingLines(
  client: SupabaseClient<Database>,
  shopId: string,
): Promise<ReceivingLine[]> {
  const { data, error } = await client.rpc('list_receiving_lines', { p_shop_id: shopId });
  if (error) throw error;
  return z.array(receivingLineSchema).parse(data);
}

export async function loadExcessAttention(
  client: SupabaseClient<Database>,
  shopId: string,
  cursor: Record<string, unknown> | null = null,
  limit = 25,
): Promise<ExcessAttentionPage> {
  const { data, error } = await client.rpc('list_excess_delivery_attention', {
    p_shop_id: shopId,
    p_limit: limit,
    p_cursor: cursor as never,
  });
  if (error) throw error;
  return excessAttentionPageSchema.parse(data);
}

export async function setLowStockThreshold(
  client: SupabaseClient<Database>,
  shopId: string,
  productId: string,
  thresholdText: string | null,
): Promise<{ readonly code: string; readonly version: number }> {
  const { data, error } = await client.rpc('set_product_low_stock_threshold', {
    p_shop_id: shopId,
    p_product_id: productId,
    // An explicit JSON null clears the threshold; the argument is never omitted.
    p_threshold: thresholdText as unknown as string,
  });
  if (error) throw error;
  const body = data as { code: string; version: number };
  return { code: body.code, version: body.version };
}

export function createRecordContext(input: {
  readonly db: ShopLocalDatabase;
  readonly client: SupabaseClient<Database>;
  readonly shopId: string;
  readonly actorId: string;
  readonly deviceId: string;
  readonly membershipId: string;
  readonly shopSessionId: string;
}): InventoryRecordContext {
  return {
    ...input,
    shopId: input.shopId,
    port: createSupabaseInventoryRpcPort(input.client),
    sessionAvailable: async () => {
      const { data } = await input.client.auth.getSession();
      return data.session !== null;
    },
  };
}

export async function loadEmergencyCostAttention(client: SupabaseClient<Database>, shopId: string) {
  const { data, error } = await client.rpc('list_emergency_cost_attention', { p_shop_id: shopId });
  if (error) throw error;
  return z
    .array(
      z.object({
        purchaseId: uuid,
        purchaseLineId: uuid,
        operationId: uuid,
        supplierName: z.string(),
        productName: z.string(),
        recordedAt: z.string(),
      }),
    )
    .parse(data);
}
