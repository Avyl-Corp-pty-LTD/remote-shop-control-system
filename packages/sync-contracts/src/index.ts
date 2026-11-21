import { z } from 'zod';
import { ENTERED_AT_SALE_QUANTITY_THOUSANDTHS, SALE_MAX_LINES } from '@avyl/domain';
import { workerExpensePolicyViolation } from './expense-policy';
import { containsIdLikeDigitSequence } from './privacy';
export { containsIdLikeDigitSequence } from './privacy';

export * from './owner-dashboard';
export * from './owner-reports';
export * from './owner-financial-readers';
export * from './owner-financial-position';
export * from './owner-shop-analytics';
export * from './owner-refund-compat';

export * from './expense-policy';
export * from './owner-operating-expense';

export const OPERATION_STATES = [
  'awaiting_dependencies',
  'accepted',
  'rejected',
  'needs_attention',
] as const;
export type OperationState = (typeof OPERATION_STATES)[number];

export type CanonicalJson =
  | null
  | boolean
  | number
  | string
  | CanonicalJson[]
  | { [key: string]: CanonicalJson };
const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

function quote(value: string): string {
  return JSON.stringify(value);
}

/** Serialize the deliberately narrow AVYL JSON subset to stable UTF-8 JSON text. */
export function canonicalJsonText(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new TypeError('JSON numbers must be safe integers.');
    return String(value);
  }
  if (typeof value === 'bigint') throw new TypeError('BigInt is not a JSON payload value.');
  if (value instanceof Date) throw new TypeError('Date objects are not JSON payload values.');
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(value, index))
        throw new TypeError('Sparse arrays are not JSON payload values.');
      items.push(canonicalJsonText(value[index]));
    }
    return `[${items.join(',')}]`;
  }
  if (typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null)
      throw new TypeError('Payload objects must be plain objects.');
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const key of keys) {
      if (!KEY_PATTERN.test(key))
        throw new TypeError('Object keys must use the AVYL ASCII key format.');
      if (record[key] === undefined) throw new TypeError('Undefined is not a JSON payload value.');
    }
    return `{${keys.map((key) => `${quote(key)}:${canonicalJsonText(record[key])}`).join(',')}}`;
  }
  throw new TypeError('Value is outside the AVYL canonical JSON subset.');
}

function utf8Length(value: string): number {
  return encodeURIComponent(value).replace(/%[0-9A-F]{2}/gi, 'x').length;
}

const payloadSchema = z.unknown().superRefine((value, ctx) => {
  try {
    if (utf8Length(canonicalJsonText(value)) > 65_536)
      ctx.addIssue({ code: 'custom', message: 'Payload exceeds 64 KiB.' });
  } catch (error) {
    ctx.addIssue({
      code: 'custom',
      message: error instanceof Error ? error.message : 'Invalid payload.',
    });
  }
});

const uuidSchema = z.string().uuid();
const offsetTimestampSchema = z.string().datetime({ offset: true });
const dependencyListSchema = z
  .array(uuidSchema)
  .max(16)
  .superRefine((ids, ctx) => {
    const normalized = ids.map((id) => id.toLowerCase());
    if (new Set(normalized).size !== normalized.length)
      ctx.addIssue({ code: 'custom', message: 'Dependencies must be unique.' });
  });

export const operationEnvelopeV1Schema = z
  .object({
    envelopeVersion: z.literal(1),
    operationId: uuidSchema,
    operationType: z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/),
    payloadVersion: z.number().int().min(1).max(2_147_483_647),
    shopId: uuidSchema,
    actorId: uuidSchema,
    deviceId: uuidSchema,
    localSequence: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    shopSessionId: uuidSchema,
    clientCreatedAt: offsetTimestampSchema,
    timezone: z.literal('Africa/Johannesburg'),
    dependencyIds: dependencyListSchema,
    payload: payloadSchema,
    clientAppVersion: z.string().max(128).optional(),
    /** Server-checked historical actor provenance; excluded from semantic hash. */
    actorMembershipId: uuidSchema.optional(),
  })
  .strict()
  .superRefine((envelope, ctx) => {
    if (
      envelope.dependencyIds.some((id) => id.toLowerCase() === envelope.operationId.toLowerCase())
    )
      ctx.addIssue({
        code: 'custom',
        path: ['dependencyIds'],
        message: 'Operation cannot depend on itself.',
      });
  });

export type OperationEnvelopeV1 = z.infer<typeof operationEnvelopeV1Schema>;

const resultMetadataSchema = z
  .object({
    entity_refs: z
      .array(
        z.object({ type: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/), id: uuidSchema }).strict(),
      )
      .max(16)
      .optional(),
  })
  .strict()
  .superRefine((metadata, ctx) => {
    try {
      if (utf8Length(canonicalJsonText(metadata)) > 2048)
        ctx.addIssue({ code: 'custom', message: 'Result metadata exceeds 2 KiB.' });
    } catch (error) {
      ctx.addIssue({
        code: 'custom',
        message: error instanceof Error ? error.message : 'Invalid result metadata.',
      });
    }
  });

export const operationResultSchema = z
  .object({
    kind: z.literal('result'),
    operationId: uuidSchema,
    state: z.enum(['awaiting_dependencies', 'accepted', 'rejected', 'needs_attention']),
    code: z.string().min(1),
    metadata: resultMetadataSchema,
    payloadHash: z.string().regex(/^[0-9a-f]{64}$/),
    receivedAt: offsetTimestampSchema,
    processedAt: offsetTimestampSchema,
    replayed: z.boolean(),
  })
  .strict();
export const operationConflictSchema = z
  .object({
    kind: z.literal('conflict'),
    operationId: uuidSchema,
    code: z.literal('operation_id_conflict'),
  })
  .strict();
export const operationOutcomeSchema = z.discriminatedUnion('kind', [
  operationResultSchema,
  operationConflictSchema,
]);
export type OperationOutcome = z.infer<typeof operationOutcomeSchema>;

export const centsStringSchema = z
  .string()
  .regex(/^-?(0|[1-9]\d{0,18})$/)
  .refine((value) => {
    if (!/^-?(0|[1-9]\d{0,18})$/.test(value)) return false;
    const amount = BigInt(value);
    return amount >= -(1n << 63n) && amount <= (1n << 63n) - 1n;
  });
export const quantityThousandthsStringSchema = z
  .string()
  .regex(/^(0|[1-9]\d{0,13})$/)
  .refine((value) => /^(0|[1-9]\d{0,13})$/.test(value) && BigInt(value) <= 99_999_999_999_999n);

const positiveCentsStringSchema = z
  .string()
  .regex(/^[1-9]\d{0,18}$/)
  .refine((value) => BigInt(value) <= (1n << 63n) - 1n);
const positiveQuantityThousandthsStringSchema = quantityThousandthsStringSchema.refine(
  (value) => /^(0|[1-9]\d{0,13})$/.test(value) && BigInt(value) > 0n,
);
const saleFixedLineV1Schema = z
  .object({
    lineId: z.string().uuid(),
    productId: z.string().uuid(),
    pricingMode: z.literal('fixed'),
    quantityThousandths: positiveQuantityThousandthsStringSchema,
    priceId: z.string().uuid(),
    expectedLineTotalCents: positiveCentsStringSchema,
  })
  .strict();
const saleEnteredLineV1Schema = z
  .object({
    lineId: z.string().uuid(),
    productId: z.string().uuid(),
    pricingMode: z.literal('entered_at_sale'),
    quantityThousandths: z.literal(ENTERED_AT_SALE_QUANTITY_THOUSANDTHS.toString() as '1000'),
    unitPriceCents: positiveCentsStringSchema,
  })
  .strict();
export const saleCreatePayloadV1Schema = z
  .object({
    saleId: z.string().uuid(),
    lines: z
      .array(z.discriminatedUnion('pricingMode', [saleFixedLineV1Schema, saleEnteredLineV1Schema]))
      .min(1)
      .max(SALE_MAX_LINES),
  })
  .strict()
  .superRefine((payload, ctx) => {
    const ids = payload.lines.map((line) => line.lineId.toLowerCase());
    if (new Set(ids).size !== ids.length)
      ctx.addIssue({ code: 'custom', path: ['lines'], message: 'Line IDs must be unique.' });
  });
export type SaleCreatePayloadV1 = z.infer<typeof saleCreatePayloadV1Schema>;
const salePaymentV2Schema = z.discriminatedUnion('method', [
  z
    .object({
      paymentId: z.string().uuid(),
      method: z.literal('cash'),
      amountCents: positiveCentsStringSchema,
    })
    .strict(),
  z
    .object({
      paymentId: z.string().uuid(),
      method: z.literal('card'),
      amountCents: positiveCentsStringSchema,
      terminalApproved: z.literal(true),
    })
    .strict(),
]);
export const saleCreatePayloadV2Schema = z
  .object({
    saleId: z.string().uuid(),
    lines: saleCreatePayloadV1Schema.shape.lines,
    payments: z.array(salePaymentV2Schema).min(1).max(2),
  })
  .strict()
  .superRefine(({ lines, payments }, ctx) => {
    const ids = payments.map(({ paymentId }) => paymentId.toLowerCase());
    const methods = payments.map(({ method }) => method);
    if (new Set(ids).size !== ids.length)
      ctx.addIssue({ code: 'custom', path: ['payments'], message: 'Payment IDs must be unique.' });
    if (new Set(methods).size !== methods.length)
      ctx.addIssue({
        code: 'custom',
        path: ['payments'],
        message: 'At most one payment per method.',
      });
    const lineIds = lines.map(({ lineId }) => lineId.toLowerCase());
    if (new Set(lineIds).size !== lineIds.length)
      ctx.addIssue({ code: 'custom', path: ['lines'], message: 'Line IDs must be unique.' });
  });
export type SaleCreatePayloadV2 = z.infer<typeof saleCreatePayloadV2Schema>;
const salePaymentV3Schema = z.discriminatedUnion('method', [
  z
    .object({
      paymentId: z.string().uuid(),
      method: z.literal('cash'),
      amountCents: positiveCentsStringSchema,
    })
    .strict(),
  z
    .object({
      paymentId: z.string().uuid(),
      method: z.literal('card'),
      amountCents: positiveCentsStringSchema,
      terminalApproved: z.literal(true),
    })
    .strict(),
  z
    .object({
      paymentId: z.string().uuid(),
      method: z.literal('credit'),
      amountCents: positiveCentsStringSchema,
    })
    .strict(),
]);
export const saleCreatePayloadV3Schema = z
  .object({
    saleId: z.string().uuid(),
    lines: saleCreatePayloadV1Schema.shape.lines,
    payments: z.array(salePaymentV3Schema).min(1).max(2),
    customerId: z.string().uuid().optional(),
  })
  .strict()
  .superRefine(({ lines, payments, customerId }, ctx) => {
    const paymentIds = payments.map(({ paymentId }) => paymentId.toLowerCase());
    const methods = payments.map(({ method }) => method);
    const lineIds = lines.map(({ lineId }) => lineId.toLowerCase());
    if (new Set(paymentIds).size !== paymentIds.length)
      ctx.addIssue({ code: 'custom', path: ['payments'], message: 'Payment IDs must be unique.' });
    if (new Set(methods).size !== methods.length)
      ctx.addIssue({
        code: 'custom',
        path: ['payments'],
        message: 'At most one payment per method.',
      });
    if (new Set(lineIds).size !== lineIds.length)
      ctx.addIssue({ code: 'custom', path: ['lines'], message: 'Line IDs must be unique.' });
    if (methods.includes('credit') && !customerId)
      ctx.addIssue({
        code: 'custom',
        path: ['customerId'],
        message: 'Credit payments require a customer.',
      });
    if (
      !methods.includes('credit') ||
      methods.includes('card') ||
      (methods.length === 2 && !methods.includes('cash')) ||
      (methods.length === 1 && methods.includes('cash'))
    )
      ctx.addIssue({
        code: 'custom',
        path: ['payments'],
        message: 'V3 credit sales support credit only or cash plus credit.',
      });
  });
export type SaleCreatePayloadV3 = z.infer<typeof saleCreatePayloadV3Schema>;
export interface SaleCreateOperationV1 {
  readonly operationType: 'sale.create';
  readonly payloadVersion: 1;
  readonly payload: SaleCreatePayloadV1;
}
export const SALE_RESULT_CODES = [
  'sale_recorded',
  'invalid_payload',
  'product_not_found',
  'price_reference_invalid',
  'line_pricing_mode_mismatch',
  'quantity_invalid_for_unit',
  'line_amount_invalid',
  'amount_out_of_range',
  'sale_id_conflict',
  'line_id_conflict',
  'product_inactive',
  'price_superseded',
  'line_total_mismatch',
  'session_not_active',
  'product_not_sellable',
] as const;

const inventoryId = z.string().uuid();
const safeBusinessText = z
  .string()
  .transform((s) => s.trim().replace(/\s+/gu, ' '))
  .pipe(
    z
      .string()
      .min(1)
      .max(200)
      .refine(
        (s) => !/\p{Cc}/u.test(s) && !/\d{13,}/u.test(s) && !/\b\d{6}-?\d{4}-?\d{3}\b/u.test(s),
      ),
  );
export const expenseRecordPayloadV1Schema = z
  .object({
    expenseId: inventoryId,
    categoryCode: z.enum([
      'purchase_payment',
      'purchase_transport',
      'utilities',
      'repairs_maintenance',
      'supplies',
      'bank_charges',
      'other',
    ]),
    description: safeBusinessText,
    amountCents: positiveCentsStringSchema,
    paymentSource: z.enum(['till_cash', 'non_till']),
    purchaseId: inventoryId.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.categoryCode === 'purchase_payment' && !value.purchaseId)
      ctx.addIssue({
        code: 'custom',
        path: ['purchaseId'],
        message: 'Purchase payment requires purchaseId.',
      });
  });
const offlineSafeBusinessText = safeBusinessText.refine(
  (s) => !containsIdLikeDigitSequence(s),
  'ID-like digit sequences are not allowed.',
);
/** Expense categories representable without authoritative purchase/payment state. */
export const OFFLINE_EXPENSE_CATEGORY_CODES = [
  'purchase_transport',
  'utilities',
  'repairs_maintenance',
  'supplies',
  'bank_charges',
  'other',
] as const;
/**
 * The offline-eligible expense subset: no purchase linkage, the stricter
 * ID-like description guard, and server execution only while the original
 * session is still ACTIVE.
 */
export const expenseRecordPayloadV2Schema = z
  .object({
    expenseId: inventoryId,
    categoryCode: z.enum(OFFLINE_EXPENSE_CATEGORY_CODES),
    description: offlineSafeBusinessText,
    amountCents: positiveCentsStringSchema,
    paymentSource: z.enum(['till_cash', 'non_till']),
  })
  .strict();
export type ExpenseRecordPayloadV2 = z.infer<typeof expenseRecordPayloadV2Schema>;
export const bankDepositRecordPayloadV1Schema = z
  .object({
    depositId: inventoryId,
    amountCents: positiveCentsStringSchema,
    bankedOn: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((value) => {
        const d = new Date(`${value}T00:00:00.000Z`);
        return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
      }),
  })
  .strict();
/** Approved physical removal from a till. This operation does not assert bank delivery. */
export const bankDepositRecordPayloadV2Schema = z
  .object({
    depositId: inventoryId,
    requestId: inventoryId,
    custodianUserId: inventoryId,
    amountCents: positiveCentsStringSchema,
  })
  .strict();
export const cashDepositRequestPayloadV1Schema = z
  .object({
    requestId: inventoryId,
    amountCents: positiveCentsStringSchema,
  })
  .strict();
export const cashDepositDecisionPayloadV1Schema = z.discriminatedUnion('decision', [
  z
    .object({
      requestId: inventoryId,
      decision: z.literal('approve'),
      amountCents: positiveCentsStringSchema,
      custodianUserId: inventoryId,
    })
    .strict(),
  z
    .object({
      requestId: inventoryId,
      decision: z.literal('reject'),
      reason: z.string().trim().min(1).max(200),
    })
    .strict(),
]);
export const cashDepositCancelPayloadV1Schema = z
  .object({ requestId: inventoryId, reason: z.string().trim().min(1).max(200) })
  .strict();
export const cashDepositDeliveryReportPayloadV1Schema = z
  .object({
    requestId: inventoryId,
    bankReference: z.string().trim().min(1).max(120).nullable(),
    evidenceMetadata: z.string().trim().min(1).max(500).nullable(),
  })
  .strict();
export const cashDepositEvidenceReviewPayloadV1Schema = z
  .object({
    requestId: inventoryId,
    reviewOutcome: z.enum(['ACCEPTED', 'INSUFFICIENT']),
    reviewNote: z.string().trim().min(1).max(200).nullable(),
  })
  .strict();
export const cashCountPayloadV1Schema = z
  .object({
    countId: inventoryId,
    countedCents: z
      .string()
      .regex(/^(0|[1-9]\d{0,18})$/)
      .refine((value) => BigInt(value) <= (1n << 63n) - 1n),
    supersedesCountId: inventoryId.optional(),
  })
  .strict();
const positiveQuantity = positiveQuantityThousandthsStringSchema;
const lineCost = positiveCentsStringSchema;
const purchaseRecordLineV1 = z
  .object({
    lineId: inventoryId,
    productId: inventoryId,
    quantityThousandths: positiveQuantity,
    lineCostCents: lineCost.nullable(),
  })
  .strict();
export const purchaseRecordPayloadV1Schema = z
  .object({
    purchaseId: inventoryId,
    supplierId: inventoryId,
    purchaseDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .refine((value) => {
        const parsed = new Date(`${value}T00:00:00.000Z`);
        return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
      }),
    lines: z.array(purchaseRecordLineV1).min(1).max(100),
  })
  .strict();
export const purchaseReceivePayloadV1Schema = z
  .object({
    receiptId: inventoryId,
    purchaseId: inventoryId,
    lines: z
      .array(
        z
          .object({
            receiptLineId: inventoryId,
            purchaseLineId: inventoryId,
            quantityThousandths: positiveQuantity,
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
const supplierNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((s) => !/\p{Cc}/u.test(s), 'Control characters are not allowed.')
  .refine((s) => !/\d{13,}/u.test(s), 'Long digit sequences are not allowed.');
export const emergencyStockPayloadV1Schema = z
  .object({
    purchaseId: inventoryId,
    receiptId: inventoryId,
    supplierName: supplierNameSchema,
    lines: z
      .array(
        z
          .object({
            purchaseLineId: inventoryId,
            receiptLineId: inventoryId,
            productId: inventoryId,
            quantityThousandths: positiveQuantity,
            lineCostCents: lineCost.nullable(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
export const inventoryConvertPayloadV1Schema = z
  .object({
    conversionId: inventoryId,
    inputs: z
      .array(
        z
          .object({
            lineId: inventoryId,
            productId: inventoryId,
            quantityThousandths: positiveQuantity,
            declaredLossThousandths: quantityThousandthsStringSchema,
          })
          .strict(),
      )
      .min(1)
      .max(10),
    outputs: z
      .array(
        z
          .object({
            lineId: inventoryId,
            productId: inventoryId,
            quantityThousandths: positiveQuantity,
          })
          .strict(),
      )
      .min(1)
      .max(10),
  })
  .strict()
  .superRefine(({ inputs, outputs }, ctx) => {
    const allIds = [...inputs, ...outputs].map((line) => line.lineId.toLowerCase());
    if (new Set(allIds).size !== allIds.length)
      ctx.addIssue({ code: 'custom', path: ['inputs'], message: 'Line IDs must be unique.' });
    const inputProducts = new Set(inputs.map((line) => line.productId.toLowerCase()));
    if (
      inputProducts.size !== inputs.length ||
      outputs.some((line) => inputProducts.has(line.productId.toLowerCase())) ||
      new Set(outputs.map((line) => line.productId.toLowerCase())).size !== outputs.length
    )
      ctx.addIssue({
        code: 'custom',
        path: ['outputs'],
        message: 'Conversion products must be unique and in one role.',
      });
    if (
      inputs.some((line) => BigInt(line.declaredLossThousandths) > BigInt(line.quantityThousandths))
    )
      ctx.addIssue({
        code: 'custom',
        path: ['inputs'],
        message: 'Declared loss cannot exceed input quantity.',
      });
  });
export const inventoryWriteOffPayloadV1Schema = z
  .object({
    writeOffId: inventoryId,
    lines: z
      .array(
        z
          .object({
            lineId: inventoryId,
            productId: inventoryId,
            quantityThousandths: positiveQuantity,
            reasonCode: z.enum(['damaged', 'expired', 'lost']),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
export const inventoryOpeningPayloadV1Schema = z
  .object({
    openingId: inventoryId,
    lines: z
      .array(
        z
          .object({
            lineId: inventoryId,
            productId: inventoryId,
            quantityThousandths: positiveQuantity,
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

/**
 * Opening stock, payload version 2 (cost-aware). Every stocked line states its acquisition cost explicitly:
 * a known total paid for the whole line (with source evidence), an explicit known R0.00 (with evidence), or an
 * explicit unknown. A blank is never read as zero, a zero-quantity line carries no cost, and the strict shapes
 * match the server validator exactly. Only valid after costing is activated.
 */
const openingCostEvidence = z.string().refine(
  (value) => {
    // Mirrors the server validator: spaces around the text are trimmed (and the trimmed text is stored), the
    // trimmed length is 1 to 500 characters (not UTF-16 units), and no control character is allowed.
    const trimmed = value.replace(/^ +| +$/gu, '');
    const length = Array.from(trimmed).length;
    return length >= 1 && length <= 500 && !/\p{Cc}/u.test(value);
  },
  { message: 'Evidence must be 1 to 500 characters of plain text.' },
);
export const inventoryOpeningLineCostV2Schema = z.discriminatedUnion('basis', [
  z
    .object({
      basis: z.literal('known'),
      totalCostCents: z.string().regex(/^[1-9][0-9]{0,10}$/u),
      evidence: openingCostEvidence,
    })
    .strict(),
  z
    .object({
      basis: z.literal('known_zero'),
      totalCostCents: z.literal('0'),
      evidence: openingCostEvidence,
    })
    .strict(),
  z.object({ basis: z.literal('unknown') }).strict(),
]);
export const inventoryOpeningPayloadV2Schema = z
  .object({
    openingId: inventoryId,
    lines: z
      .array(
        z.union([
          z
            .object({
              lineId: inventoryId,
              productId: inventoryId,
              quantityThousandths: positiveQuantity,
              cost: inventoryOpeningLineCostV2Schema,
            })
            .strict(),
          z
            .object({
              lineId: inventoryId,
              productId: inventoryId,
              quantityThousandths: z.literal('0'),
            })
            .strict(),
        ]),
      )
      .min(1)
      .max(100),
  })
  .strict()
  .superRefine(({ lines }, ctx) => {
    // The server requires distinct line ids and distinct products.
    const lineIds = lines.map((line) => line.lineId.toLowerCase());
    const productIds = lines.map((line) => line.productId.toLowerCase());
    if (new Set(lineIds).size !== lineIds.length || new Set(productIds).size !== productIds.length)
      ctx.addIssue({
        code: 'custom',
        path: ['lines'],
        message: 'Line IDs and products must be unique.',
      });
  });

/**
 * Receive stock, payload version 1 (inventory.stock_receive): quantity added to existing, initialized products. Every
 * line states its acquisition cost explicitly (the same three shapes as opening v2); there is no supplier, no
 * purchase order and no payment. Online only. A Worker's lines must be `unknown` (the server enforces it).
 */
export const inventoryStockReceivePayloadV1Schema = z
  .object({
    receiptId: inventoryId,
    lines: z
      .array(
        z
          .object({
            lineId: inventoryId,
            productId: inventoryId,
            quantityThousandths: positiveQuantity,
            cost: inventoryOpeningLineCostV2Schema,
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict()
  .superRefine(({ lines }, ctx) => {
    const lineIds = lines.map((line) => line.lineId.toLowerCase());
    const productIds = lines.map((line) => line.productId.toLowerCase());
    if (new Set(lineIds).size !== lineIds.length || new Set(productIds).size !== productIds.length)
      ctx.addIssue({
        code: 'custom',
        path: ['lines'],
        message: 'Line IDs and products must be unique.',
      });
  });

/** Owner's prospective cost resolution for stock currently on hand with unknown cost. */
export const inventoryCostResolutionPayloadV1Schema = z
  .object({
    resolutionId: inventoryId,
    productId: inventoryId,
    expectedPosition: z
      .object({
        entryCount: z.string().regex(/^(0|[1-9][0-9]*)$/u),
        costedThousandths: z.string().regex(/^(0|[1-9][0-9]*)$/u),
        uncostedThousandths: z.string().regex(/^(0|[1-9][0-9]*)$/u),
        valueSubminor: z.string().regex(/^(0|[1-9][0-9]*)$/u),
      })
      .strict(),
    resolveQuantityThousandths: z.string().regex(/^[1-9][0-9]{0,11}$/u),
    totalCostCents: z.string().regex(/^(0|[1-9][0-9]{0,10})$/u),
    basis: z.enum(['known', 'known_zero']),
    evidence: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .refine((value) => !/\p{Cc}/u.test(value)),
  })
  .strict()
  .superRefine((payload, ctx) => {
    if (payload.basis === 'known' && payload.totalCostCents === '0')
      ctx.addIssue({
        code: 'custom',
        path: ['totalCostCents'],
        message: 'Known cost must be positive.',
      });
    if (payload.basis === 'known_zero' && payload.totalCostCents !== '0')
      ctx.addIssue({
        code: 'custom',
        path: ['totalCostCents'],
        message: 'Free stock must be zero.',
      });
    if (
      BigInt(payload.resolveQuantityThousandths) >
      BigInt(payload.expectedPosition.uncostedThousandths)
    )
      ctx.addIssue({
        code: 'custom',
        path: ['resolveQuantityThousandths'],
        message: 'Cannot exceed unknown stock.',
      });
  });

/** Controlled emergency reasons (Sprint 11.4). Free text is not part of the contract. */
export const EMERGENCY_REASON_CODES = [
  'urgent_restock',
  'unexpected_shortage',
  'supplier_unavailable',
  'local_top_up',
] as const;
export type EmergencyReasonCode = (typeof EMERGENCY_REASON_CODES)[number];
export const EMERGENCY_PAYMENT_SOURCES = ['till_cash', 'non_till'] as const;
export type EmergencyPaymentSource = (typeof EMERGENCY_PAYMENT_SOURCES)[number];

/**
 * purchase.record_emergency v2 (Sprint 11.4): Worker and Owner, online-only. Exact cents and
 * thousandths travel as strings; unknown line cost is an explicit JSON null, never zero.
 */
export const emergencyStockPayloadV2Schema = z
  .object({
    purchaseId: inventoryId,
    receiptId: inventoryId,
    supplierName: supplierNameSchema,
    reason: z.enum(EMERGENCY_REASON_CODES),
    paymentSource: z.enum(EMERGENCY_PAYMENT_SOURCES),
    paymentAmountCents: positiveCentsStringSchema,
    lines: z
      .array(
        z
          .object({
            purchaseLineId: inventoryId,
            receiptLineId: inventoryId,
            productId: inventoryId,
            quantityThousandths: positiveQuantity,
            lineCostCents: lineCost.nullable(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
export type EmergencyStockPayloadV2 = z.infer<typeof emergencyStockPayloadV2Schema>;

export const PURCHASE_RECORD_RESULT_CODES = [
  'purchase_recorded',
  'invalid_payload',
  'not_authorized',
  'supplier_not_found',
  'product_not_found',
  'product_not_physical',
  'quantity_invalid_for_unit',
  'amount_out_of_range',
  'entity_id_conflict',
  'session_not_current',
] as const;
export const PURCHASE_RECEIVE_RESULT_CODES = [
  'receipt_recorded',
  'invalid_payload',
  'not_authorized',
  'purchase_not_found',
  'purchase_line_not_found',
  'product_not_found',
  'product_not_physical',
  'quantity_invalid_for_unit',
  'entity_id_conflict',
  'session_not_active',
  'inventory_not_initialized',
  'quantity_exceeds_remaining',
] as const;
/** Sprint 11.4 emergency v2 outcomes (v1 codes above remain for historical replay). */
export const EMERGENCY_PURCHASE_V2_RESULT_CODES = [
  'emergency_purchase_recorded',
  'invalid_payload',
  'not_authorized',
  'actor_membership_revoked',
  'product_not_found',
  'product_not_physical',
  'quantity_invalid_for_unit',
  'inventory_not_initialized',
  'purchase_payment_amount_mismatch',
  'amount_out_of_range',
  'entity_id_conflict',
  'session_not_active',
  'session_not_current',
  'session_unresolved',
  'unsupported_payload_version',
] as const;
export const EMERGENCY_STOCK_RESULT_CODES = [
  'emergency_stock_recorded',
  'invalid_payload',
  'not_authorized',
  'product_not_found',
  'product_not_physical',
  'quantity_invalid_for_unit',
  'amount_out_of_range',
  'entity_id_conflict',
  'session_not_active',
] as const;
export const INVENTORY_CONVERT_RESULT_CODES = [
  'conversion_recorded',
  'invalid_payload',
  'not_authorized',
  'product_not_found',
  'product_not_physical',
  'quantity_invalid_for_unit',
  'conversion_invalid',
  'entity_id_conflict',
  'session_not_active',
] as const;
export const INVENTORY_WRITE_OFF_RESULT_CODES = [
  'write_off_recorded',
  'invalid_payload',
  'not_authorized',
  'product_not_found',
  'product_not_physical',
  'quantity_invalid_for_unit',
  'entity_id_conflict',
  'session_not_active',
] as const;
export const INVENTORY_OPENING_RESULT_CODES = [
  'opening_recorded',
  'invalid_payload',
  'not_authorized',
  'product_not_found',
  'product_not_physical',
  'quantity_invalid_for_unit',
  'opening_already_initialized',
  'entity_id_conflict',
  'session_not_active',
  'session_not_current',
] as const;

export interface OperationTypeVersionRange {
  readonly minPayloadVersion: number;
  readonly maxPayloadVersion: number;
}
export type OperationTypeRegistry = Readonly<Record<string, OperationTypeVersionRange>>;
export function createOperationTypeRegistry(
  entries: Record<string, OperationTypeVersionRange>,
): OperationTypeRegistry {
  for (const [code, range] of Object.entries(entries)) {
    if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(code))
      throw new TypeError(`Invalid operation type: ${code}`);
    if (
      !Number.isSafeInteger(range.minPayloadVersion) ||
      !Number.isSafeInteger(range.maxPayloadVersion) ||
      range.minPayloadVersion < 1 ||
      range.maxPayloadVersion < range.minPayloadVersion
    )
      throw new RangeError(`Invalid payload version range for ${code}.`);
  }
  return Object.freeze(
    Object.fromEntries(
      Object.entries(entries).map(([code, range]) => [code, Object.freeze({ ...range })]),
    ),
  );
}

export type PayloadVersionResolution =
  | 'supported'
  | 'unsupported_payload_version'
  | 'payload_version_unsupported'
  | 'unsupported_operation_type';
export function resolvePayloadVersion(
  registry: OperationTypeRegistry,
  operationType: string,
  version: number,
): PayloadVersionResolution {
  const supported = registry[operationType];
  if (!supported) return 'unsupported_operation_type';
  if (version < supported.minPayloadVersion) return 'unsupported_payload_version';
  if (version > supported.maxPayloadVersion) return 'payload_version_unsupported';
  return 'supported';
}

/** Production operation payload ranges declared by the typed client contract. */
export const OPERATION_TYPE_REGISTRY = createOperationTypeRegistry({
  'sale.create': { minPayloadVersion: 1, maxPayloadVersion: 3 },
  'expense.record': { minPayloadVersion: 1, maxPayloadVersion: 2 },
  'bank_deposit.record': { minPayloadVersion: 1, maxPayloadVersion: 2 },
  'cash_deposit.request': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'cash_deposit.decision': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'cash_deposit.cancel': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'cash_deposit.delivery_report': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'cash_deposit.evidence_review': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'cash.count': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'purchase.record': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'purchase.receive': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'purchase.record_emergency': { minPayloadVersion: 1, maxPayloadVersion: 2 },
  'inventory.costing.checkpoint_attest': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'inventory.costing.declaration_save': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'inventory.costing.activate': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'inventory.convert': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'inventory.write_off': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'inventory.opening_balance': { minPayloadVersion: 1, maxPayloadVersion: 2 },
  'inventory.stock_receive': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'inventory.cost_resolution': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'stock.count_submit': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'stock.reconciliation_decide': { minPayloadVersion: 1, maxPayloadVersion: 1 },
  'credit.repayment.record': { minPayloadVersion: 1, maxPayloadVersion: 1 },
});

export interface OfflineEligibleOperation {
  readonly operationType: string;
  readonly payloadVersion: number;
}
/**
 * Sprint 10 offline eligibility, distinct from the known-operation registry: a
 * known type is not offline-eligible merely because it has an envelope.
 * sale.create v2 is the cash/card-only sale version; expense.record v2 is the
 * offline expense subset. Everything else requires connectivity.
 */
export const OFFLINE_ELIGIBLE_OPERATIONS: readonly OfflineEligibleOperation[] = Object.freeze([
  Object.freeze({ operationType: 'sale.create', payloadVersion: 2 }),
  Object.freeze({ operationType: 'expense.record', payloadVersion: 2 }),
]);
const offlinePayloadSchemas: Readonly<Record<string, z.ZodType>> = Object.freeze({
  'sale.create@2': saleCreatePayloadV2Schema,
  'expense.record@2': expenseRecordPayloadV2Schema,
});
/**
 * Mirrors private.offline_operation_eligible plus the Sprint 11.3 expense
 * policy: type, version and payload content must all qualify, an expense v2
 * must carry no dependencies, and a Worker binding additionally requires the
 * Worker v2 policy (till cash, the five Worker categories, canonical
 * description). A missing role applies the structural v2 contract only.
 */
export function isOfflineEligibleOperation(operation: {
  readonly operationType: string;
  readonly payloadVersion: number;
  readonly payload: unknown;
  readonly dependencyIds?: readonly string[];
  readonly role?: 'owner' | 'worker';
}): boolean {
  const schema = offlinePayloadSchemas[`${operation.operationType}@${operation.payloadVersion}`];
  if (schema === undefined || !schema.safeParse(operation.payload).success) return false;
  if (operation.operationType !== 'expense.record') return true;
  if ((operation.dependencyIds?.length ?? 0) > 0) return false;
  if (operation.role !== 'worker') return true;
  const payload = operation.payload as {
    categoryCode: string;
    description: string;
    paymentSource: string;
  };
  return workerExpensePolicyViolation(payload) === null;
}

/** Offline sales require catalogue context; a valid payload alone cannot establish physical stock. */
export function isOfflineEligibleWithProductKinds(
  operation: {
    readonly operationType: string;
    readonly payloadVersion: number;
    readonly payload: unknown;
    readonly dependencyIds?: readonly string[];
    readonly role?: 'owner' | 'worker';
  },
  productKinds: ReadonlyMap<string, 'physical' | 'digital_service'>,
): boolean {
  if (!isOfflineEligibleOperation(operation)) return false;
  if (operation.operationType !== 'sale.create') return true;
  const parsed = saleCreatePayloadV2Schema.safeParse(operation.payload);
  return (
    parsed.success &&
    parsed.data.lines.every((line) => productKinds.get(line.productId.toLowerCase()) === 'physical')
  );
}

/** Stable Needs Attention codes produced by the Sprint 10 late/revoked server semantics. */
export const OFFLINE_NEEDS_ATTENTION_CODES = [
  'actor_membership_revoked',
  'session_not_active',
  'session_unresolved',
] as const;
export type OfflineNeedsAttentionCode = (typeof OFFLINE_NEEDS_ATTENTION_CODES)[number];

/** Result of public.register_device_actor; enrollment confers no business authority. */
export const deviceActorEnrollmentSchema = z
  .object({
    kind: z.literal('device_actor'),
    shopId: uuidSchema,
    deviceId: uuidSchema,
    actorId: uuidSchema,
    firstSeenAt: offsetTimestampSchema,
    replayed: z.boolean(),
  })
  .strict();
export type DeviceActorEnrollment = z.infer<typeof deviceActorEnrollmentSchema>;

export interface SemanticHashInput {
  readonly operationType: string;
  readonly payloadVersion: number;
  readonly shopId: string;
  readonly shopSessionId: string;
  readonly deviceId: string;
  readonly localSequence: number;
  readonly dependencyIds: readonly string[];
  readonly payload: unknown;
}
export function buildSemanticHashInput(input: SemanticHashInput): CanonicalJson {
  const dependencies = [...input.dependencyIds].map((id) => id.toLowerCase()).sort();
  return {
    hashVersion: 1,
    operationType: input.operationType,
    payloadVersion: input.payloadVersion,
    shopId: input.shopId.toLowerCase(),
    sessionId: input.shopSessionId.toLowerCase(),
    deviceId: input.deviceId.toLowerCase(),
    localSequence: input.localSequence,
    dependencyIds: dependencies,
    payload: JSON.parse(canonicalJsonText(input.payload)) as CanonicalJson,
  };
}
export * from './owner-financial-performance';
