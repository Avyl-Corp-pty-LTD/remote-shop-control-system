import { z } from 'zod';
import { ENTERED_AT_SALE_QUANTITY_THOUSANDTHS, SALE_MAX_LINES } from '@avyl/domain';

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
    operationType: z.string().regex(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*)+$/),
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
  (value) => BigInt(value) > 0n,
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
    if (!/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*)+$/.test(code))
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
  'sale.create': { minPayloadVersion: 1, maxPayloadVersion: 1 },
});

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
