import { describe, expect, it } from 'vitest';
// node:crypto is injected only by this test; the exported package has no crypto dependency.
// @ts-expect-error Node's built-in module is available in the Vitest runtime, not package types.
import { createHash } from 'node:crypto';
import {
  buildSemanticHashInput,
  canonicalJsonText,
  centsStringSchema,
  createOperationTypeRegistry,
  operationEnvelopeV1Schema,
  operationOutcomeSchema,
  OPERATION_TYPE_REGISTRY,
  isOfflineEligibleOperation,
  quantityThousandthsStringSchema,
  resolvePayloadVersion,
  saleCreatePayloadV1Schema,
  saleCreatePayloadV2Schema,
  saleCreatePayloadV3Schema,
  expenseRecordPayloadV1Schema,
  bankDepositRecordPayloadV1Schema,
  bankDepositRecordPayloadV2Schema,
  cashDepositRequestPayloadV1Schema,
  cashDepositDecisionPayloadV1Schema,
  cashCountPayloadV1Schema,
  purchaseRecordPayloadV1Schema,
  purchaseReceivePayloadV1Schema,
  emergencyStockPayloadV1Schema,
  emergencyStockPayloadV2Schema,
  EMERGENCY_PURCHASE_V2_RESULT_CODES,
  PURCHASE_RECEIVE_RESULT_CODES,
  inventoryConvertPayloadV1Schema,
  inventoryWriteOffPayloadV1Schema,
  inventoryOpeningPayloadV1Schema,
  inventoryOpeningPayloadV2Schema,
  inventoryStockReceivePayloadV1Schema,
  inventoryCostResolutionPayloadV1Schema,
  OFFLINE_ELIGIBLE_OPERATIONS,
} from './index';
import { semanticHashGoldenVectors } from './golden-vectors';

const ids = {
  operationId: '4f2ecaa2-90f0-4b77-9f4a-857102ae93bc',
  shopId: '4f2ecaa2-90f0-4b77-9f4a-857102ae93bd',
  actorId: '4f2ecaa2-90f0-4b77-9f4a-857102ae93be',
  deviceId: '4f2ecaa2-90f0-4b77-9f4a-857102ae93bf',
  shopSessionId: '4f2ecaa2-90f0-4b77-9f4a-857102ae93c0',
};
const valid = {
  envelopeVersion: 1,
  ...ids,
  operationType: 'system.probe',
  payloadVersion: 1,
  localSequence: 1,
  clientCreatedAt: '2026-01-01T12:00:00+02:00',
  timezone: 'Africa/Johannesburg',
  dependencyIds: [],
  payload: { note: 'synthetic test fixture' },
};

describe('operation envelope V1', () => {
  it('accepts a complete strict envelope and rejects unknown keys', () => {
    expect(operationEnvelopeV1Schema.safeParse(valid).success).toBe(true);
    expect(operationEnvelopeV1Schema.safeParse({ ...valid, local_schema_version: 1 }).success).toBe(
      false,
    );
    expect(
      operationEnvelopeV1Schema.safeParse({ ...valid, clientPayloadHash: 'nope' }).success,
    ).toBe(false);
  });
  it('validates UUIDs, actor guard shape, offset timestamps, timezone, and safe sequence', () => {
    expect(
      operationEnvelopeV1Schema.safeParse({ ...valid, localSequence: Number.MAX_SAFE_INTEGER })
        .success,
    ).toBe(true);
    for (const update of [
      { operationId: 'nope' },
      { actorId: 'nope' },
      { clientCreatedAt: '2026-01-01T12:00:00' },
      { timezone: 'UTC' },
      { localSequence: Number.MAX_SAFE_INTEGER + 1 },
      { localSequence: 0 },
    ])
      expect(operationEnvelopeV1Schema.safeParse({ ...valid, ...update }).success).toBe(false);
  });
  it('limits dependencies, rejects duplicates and self dependency', () => {
    const many = Array.from(
      { length: 17 },
      (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    );
    expect(operationEnvelopeV1Schema.safeParse({ ...valid, dependencyIds: many }).success).toBe(
      false,
    );
    expect(
      operationEnvelopeV1Schema.safeParse({ ...valid, dependencyIds: [many[0], many[0]] }).success,
    ).toBe(false);
    expect(
      operationEnvelopeV1Schema.safeParse({ ...valid, dependencyIds: [valid.operationId] }).success,
    ).toBe(false);
  });
  it('rejects canonical values outside the AVYL subset and oversized payloads', () => {
    for (const payload of [
      { a: 1.1 },
      { a: Number.MAX_SAFE_INTEGER + 1 },
      { a: 1n },
      { a: new Date() },
      { a: undefined },
      { é: 1 },
    ])
      expect(operationEnvelopeV1Schema.safeParse({ ...valid, payload }).success).toBe(false);
    expect(
      operationEnvelopeV1Schema.safeParse({ ...valid, payload: { text: 'x'.repeat(65_537) } })
        .success,
    ).toBe(false);
  });
});

describe('operation type grammar', () => {
  const validNames = [
    'sale.create',
    'purchase.record',
    'purchase.receive',
    'purchase.record_emergency',
    'inventory.convert',
    'inventory.write_off',
    'inventory.opening_balance',
    'expense.record',
    'bank_deposit.record',
    'cash.count',
    'group_with_under.score_2.action_more',
  ];
  const invalidNames = [
    'Bank.deposit',
    'bank-deposit.record',
    '_bank.record',
    '1bank.record',
    'bank..record',
    'bank.',
    'bank deposit.record',
    'bank/deposit.record',
  ];

  it('accepts canonical existing and Sprint 8 names, preserving multi-segment names', () => {
    for (const name of validNames) {
      expect(() =>
        createOperationTypeRegistry({ [name]: { minPayloadVersion: 1, maxPayloadVersion: 1 } }),
      ).not.toThrow();
      expect(
        operationEnvelopeV1Schema.safeParse({
          envelopeVersion: 1,
          operationId: '51000000-0000-4000-8000-000000000001',
          operationType: name,
          payloadVersion: 1,
          shopId: '52000000-0000-4000-8000-000000000001',
          actorId: '53000000-0000-4000-8000-000000000001',
          deviceId: '54000000-0000-4000-8000-000000000001',
          localSequence: 1,
          shopSessionId: '55000000-0000-4000-8000-000000000001',
          clientCreatedAt: '2026-10-06T12:00:00+02:00',
          timezone: 'Africa/Johannesburg',
          dependencyIds: [],
          payload: {},
        }).success,
      ).toBe(true);
    }
  });

  it('rejects uppercase, punctuation, malformed separators and whitespace', () => {
    for (const name of invalidNames) {
      expect(() =>
        createOperationTypeRegistry({ [name]: { minPayloadVersion: 1, maxPayloadVersion: 1 } }),
      ).toThrow();
      expect(
        operationEnvelopeV1Schema.safeParse({
          envelopeVersion: 1,
          operationId: '51000000-0000-4000-8000-000000000001',
          operationType: name,
          payloadVersion: 1,
          shopId: '52000000-0000-4000-8000-000000000001',
          actorId: '53000000-0000-4000-8000-000000000001',
          deviceId: '54000000-0000-4000-8000-000000000001',
          localSequence: 1,
          shopSessionId: '55000000-0000-4000-8000-000000000001',
          clientCreatedAt: '2026-10-06T12:00:00+02:00',
          timezone: 'Africa/Johannesburg',
          dependencyIds: [],
          payload: {},
        }).success,
      ).toBe(false);
    }
  });
});

describe('canonical JSON and semantic identity', () => {
  it('pins canonical semantic text and SHA-256 golden vectors', () => {
    for (const vector of semanticHashGoldenVectors) {
      const text = canonicalJsonText(buildSemanticHashInput(vector.input));
      expect(text).toBe(vector.canonicalText);
      expect(createHash('sha256').update(text, 'utf8').digest('hex')).toBe(vector.sha256);
    }
  });

  it('keeps object ordering, dependency ordering and excluded diagnostics out of semantic identity', () => {
    const vector = semanticHashGoldenVectors[0];
    const reversedPayload = {
      numbers: [0, -17, [{ a: 'nested', b: true }]],
      A: null,
      z: vector.input.payload.z,
    };
    const reordered = buildSemanticHashInput({ ...vector.input, payload: reversedPayload });
    const reversedDeps = buildSemanticHashInput({
      ...vector.input,
      dependencyIds: [...vector.input.dependencyIds].reverse(),
    });
    const hash = (input: unknown) =>
      createHash('sha256').update(canonicalJsonText(input), 'utf8').digest('hex');
    expect(hash(reordered)).toBe(vector.sha256);
    expect(hash(reversedDeps)).toBe(vector.sha256);
    const excludedDiagnosticsA = {
      clientCreatedAt: '2026-01-01T00:00:00+02:00',
      timezone: 'Africa/Johannesburg',
      clientAppVersion: '1.0',
      semantic: buildSemanticHashInput(vector.input),
    };
    const excludedDiagnosticsB = {
      clientCreatedAt: '2026-01-01T00:00:00Z',
      timezone: 'Africa/Johannesburg',
      clientAppVersion: '2.0',
      semantic: buildSemanticHashInput(vector.input),
    };
    expect(hash(excludedDiagnosticsA.semantic)).toBe(hash(excludedDiagnosticsB.semantic));
  });

  it('matches the SQL golden vector and deterministically sorts ASCII keys', () => {
    expect(canonicalJsonText({ z: 'a\n"', A: null, n: 10, a: [true, 'x'] })).toBe(
      String.raw`{"A":null,"a":[true,"x"],"n":10,"z":"a\n\""}`,
    );
  });
  it('distinguishes null and absent values', () => {
    expect(canonicalJsonText({})).not.toBe(canonicalJsonText({ value: null }));
    expect(canonicalJsonText(Number.MAX_SAFE_INTEGER)).toBe('9007199254740991');
    expect(canonicalJsonText(-Number.MAX_SAFE_INTEGER)).toBe('-9007199254740991');
  });
  it('normalizes dependency order while retaining array payload order', () => {
    const base = {
      operationType: 'system.probe',
      payloadVersion: 1,
      shopId: ids.shopId,
      shopSessionId: ids.shopSessionId,
      deviceId: ids.deviceId,
      localSequence: 5,
      payload: { values: [2, 1] },
    };
    expect(
      canonicalJsonText(
        buildSemanticHashInput({ ...base, dependencyIds: [ids.actorId, ids.operationId] }),
      ),
    ).toBe(
      canonicalJsonText(
        buildSemanticHashInput({ ...base, dependencyIds: [ids.operationId, ids.actorId] }),
      ),
    );
  });
});

describe('typed values and outcomes', () => {
  it('declares online credit sale support without enabling it for offline sync', () => {
    expect(OPERATION_TYPE_REGISTRY['sale.create']).toEqual({
      minPayloadVersion: 1,
      maxPayloadVersion: 3,
    });
    expect(resolvePayloadVersion(OPERATION_TYPE_REGISTRY, 'sale.create', 1)).toBe('supported');
    expect(resolvePayloadVersion(OPERATION_TYPE_REGISTRY, 'sale.create', 3)).toBe('supported');
    expect(
      isOfflineEligibleOperation({ operationType: 'sale.create', payloadVersion: 3, payload: {} }),
    ).toBe(false);
  });
  it('accepts bounded integer cents strings and thousandths strings', () => {
    expect(centsStringSchema.safeParse('9223372036854775807').success).toBe(true);
    expect(centsStringSchema.safeParse('9223372036854775808').success).toBe(false);
    expect(centsStringSchema.safeParse('1.2').success).toBe(false);
    expect(quantityThousandthsStringSchema.safeParse('99999999999999').success).toBe(true);
    expect(quantityThousandthsStringSchema.safeParse('100000000000000').success).toBe(false);
    expect(quantityThousandthsStringSchema.safeParse('1.25').success).toBe(false);
  });
  it('parses strict result/conflict outcomes and resolves payload support ranges', () => {
    expect(
      operationOutcomeSchema.safeParse({
        kind: 'conflict',
        operationId: ids.operationId,
        code: 'operation_id_conflict',
      }).success,
    ).toBe(true);
    expect(
      operationOutcomeSchema.safeParse({
        kind: 'result',
        operationId: ids.operationId,
        state: 'accepted',
        code: 'probe_accepted',
        metadata: { entity_refs: [{ type: 'sale', id: ids.operationId }] },
        payloadHash: 'a'.repeat(64),
        receivedAt: '2026-01-01T12:00:00Z',
        processedAt: '2026-01-01T12:00:01Z',
        replayed: false,
      }).success,
    ).toBe(true);
    expect(
      operationOutcomeSchema.safeParse({
        kind: 'result',
        operationId: ids.operationId,
        state: 'accepted',
        code: 'probe_accepted',
        metadata: { customerIdNumber: 'not allowed' },
        payloadHash: 'a'.repeat(64),
        receivedAt: '2026-01-01T12:00:00Z',
        processedAt: '2026-01-01T12:00:01Z',
        replayed: false,
      }).success,
    ).toBe(false);
    const registry = createOperationTypeRegistry({
      'system.probe': { minPayloadVersion: 2, maxPayloadVersion: 3 },
    });
    expect(resolvePayloadVersion(registry, 'system.probe', 1)).toBe('unsupported_payload_version');
    expect(resolvePayloadVersion(registry, 'system.probe', 4)).toBe('payload_version_unsupported');
    expect(resolvePayloadVersion(registry, 'unknown.type', 1)).toBe('unsupported_operation_type');
  });
});

describe('sale.create payload V1', () => {
  const payload = {
    saleId: '42000000-0000-4000-8000-000000000001',
    lines: [
      {
        lineId: '43000000-0000-4000-8000-000000000001',
        productId: '44000000-0000-4000-8000-000000000001',
        pricingMode: 'fixed',
        quantityThousandths: '1500',
        priceId: '45000000-0000-4000-8000-000000000001',
        expectedLineTotalCents: '3000',
      },
    ],
  };
  it('accepts strict fixed and entered-at-sale lines and rejects malformed shape', () => {
    expect(saleCreatePayloadV1Schema.safeParse(payload).success).toBe(true);
    expect(
      saleCreatePayloadV1Schema.safeParse({
        saleId: payload.saleId,
        lines: [
          {
            lineId: '43000000-0000-4000-8000-000000000002',
            productId: '44000000-0000-4000-8000-000000000002',
            pricingMode: 'entered_at_sale',
            quantityThousandths: '1000',
            unitPriceCents: '250',
          },
        ],
      }).success,
    ).toBe(true);
    expect(saleCreatePayloadV1Schema.safeParse({ ...payload, extra: true }).success).toBe(false);
    expect(
      saleCreatePayloadV1Schema.safeParse({
        ...payload,
        lines: [{ ...payload.lines[0], name: 'x' }],
      }).success,
    ).toBe(false);
    expect(
      saleCreatePayloadV1Schema.safeParse({
        ...payload,
        lines: [{ ...payload.lines[0], quantityThousandths: '0' }],
      }).success,
    ).toBe(false);
    expect(saleCreatePayloadV1Schema.safeParse({ ...payload, lines: [] }).success).toBe(false);
  });
});

describe('Sprint 8 cash payload contracts', () => {
  const id = '42000000-0000-4000-8000-000000000001';
  const baseLine = {
    lineId: id,
    productId: id,
    pricingMode: 'entered_at_sale' as const,
    quantityThousandths: '1000' as const,
    unitPriceCents: '250',
  };
  it('validates v2 payment allocation structures and card approval', () => {
    expect(
      saleCreatePayloadV2Schema.safeParse({
        saleId: id,
        lines: [baseLine],
        payments: [{ paymentId: id, method: 'cash', amountCents: '250' }],
      }).success,
    ).toBe(true);
    expect(
      saleCreatePayloadV2Schema.safeParse({
        saleId: id,
        lines: [baseLine],
        payments: [
          { paymentId: id, method: 'cash', amountCents: '100' },
          {
            paymentId: '42000000-0000-4000-8000-000000000002',
            method: 'card',
            amountCents: '150',
            terminalApproved: true,
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      saleCreatePayloadV2Schema.safeParse({
        saleId: id,
        lines: [baseLine],
        payments: [{ paymentId: id, method: 'card', amountCents: '250' }],
      }).success,
    ).toBe(false);
    expect(
      saleCreatePayloadV2Schema.safeParse({
        saleId: id,
        lines: [baseLine],
        payments: [{ paymentId: id, method: 'cash', amountCents: 250 }],
      }).success,
    ).toBe(false);
  });
  it('limits v3 credit payments to credit only or cash plus credit', () => {
    const payment = (method: 'cash' | 'card' | 'credit', suffix: string) =>
      method === 'card'
        ? {
            paymentId: `42000000-0000-4000-8000-${suffix}`,
            method,
            amountCents: '100',
            terminalApproved: true as const,
          }
        : {
            paymentId: `42000000-0000-4000-8000-${suffix}`,
            method,
            amountCents: '100',
          };
    const base = { saleId: id, customerId: id, lines: [baseLine] };
    expect(
      saleCreatePayloadV3Schema.safeParse({
        ...base,
        payments: [payment('credit', '000000000001')],
      }).success,
    ).toBe(true);
    expect(
      saleCreatePayloadV3Schema.safeParse({
        ...base,
        payments: [payment('cash', '000000000002'), payment('credit', '000000000003')],
      }).success,
    ).toBe(true);
    for (const payments of [
      [payment('card', '000000000004'), payment('credit', '000000000005')],
      [
        payment('cash', '000000000006'),
        payment('card', '000000000007'),
        payment('credit', '000000000008'),
      ],
      [payment('credit', '000000000009'), payment('credit', '000000000010')],
    ]) {
      expect(saleCreatePayloadV3Schema.safeParse({ ...base, payments }).success).toBe(false);
    }
  });
  it('validates expense privacy, purchase semantics, deposits and zero counts', () => {
    expect(
      expenseRecordPayloadV1Schema.safeParse({
        expenseId: id,
        categoryCode: 'purchase_payment',
        description: '  shop   purchase ',
        amountCents: '100',
        paymentSource: 'till_cash',
        purchaseId: id,
      }).success,
    ).toBe(true);
    expect(
      expenseRecordPayloadV1Schema.safeParse({
        expenseId: id,
        categoryCode: 'purchase_payment',
        description: 'purchase',
        amountCents: '100',
        paymentSource: 'till_cash',
      }).success,
    ).toBe(false);
    expect(
      expenseRecordPayloadV1Schema.safeParse({
        expenseId: id,
        categoryCode: 'other',
        description: '1234567890123',
        amountCents: '100',
        paymentSource: 'non_till',
      }).success,
    ).toBe(false);
    expect(
      bankDepositRecordPayloadV1Schema.safeParse({
        depositId: id,
        amountCents: '100',
        bankedOn: '2026-02-30',
      }).success,
    ).toBe(false);
    expect(cashCountPayloadV1Schema.safeParse({ countId: id, countedCents: '0' }).success).toBe(
      true,
    );
    expect(cashCountPayloadV1Schema.safeParse({ countId: id, countedCents: '-1' }).success).toBe(
      false,
    );
    expect(
      bankDepositRecordPayloadV2Schema.safeParse({
        depositId: id,
        requestId: id,
        custodianUserId: id,
        amountCents: '125',
      }).success,
    ).toBe(true);
    expect(
      bankDepositRecordPayloadV2Schema.safeParse({
        depositId: id,
        amountCents: '125',
        bankedOn: '2026-01-01',
      }).success,
    ).toBe(false);
    expect(
      cashDepositRequestPayloadV1Schema.safeParse({
        requestId: id,
        amountCents: '125',
      }).success,
    ).toBe(true);
    expect(
      cashDepositDecisionPayloadV1Schema.safeParse({
        requestId: id,
        decision: 'approve',
        amountCents: '125',
        custodianUserId: id,
      }).success,
    ).toBe(true);
    expect(
      cashDepositDecisionPayloadV1Schema.safeParse({
        requestId: id,
        decision: 'approve',
        amountCents: '126',
        custodianUserId: id,
        reason: 'extra',
      }).success,
    ).toBe(false);
  });
  it('registers exactly the new operation version ranges', () => {
    expect(OPERATION_TYPE_REGISTRY['bank_deposit.record']).toEqual({
      minPayloadVersion: 1,
      maxPayloadVersion: 2,
    });
    for (const type of [
      'cash_deposit.request',
      'cash_deposit.decision',
      'cash_deposit.cancel',
      'cash_deposit.delivery_report',
      'cash_deposit.evidence_review',
    ])
      expect(OPERATION_TYPE_REGISTRY[type]).toEqual({ minPayloadVersion: 1, maxPayloadVersion: 1 });
    const custodyOperations = [
      ['cash_deposit.request', 1],
      ['cash_deposit.decision', 1],
      ['cash_deposit.cancel', 1],
      ['cash_deposit.delivery_report', 1],
      ['cash_deposit.evidence_review', 1],
      ['bank_deposit.record', 2],
    ] as const;
    for (const [operationType, payloadVersion] of custodyOperations)
      expect(isOfflineEligibleOperation({ operationType, payloadVersion, payload: {} })).toBe(
        false,
      );
    expect(OPERATION_TYPE_REGISTRY['expense.record']).toEqual({
      minPayloadVersion: 1,
      maxPayloadVersion: 2,
    });
    expect(resolvePayloadVersion(OPERATION_TYPE_REGISTRY, 'sale.create', 2)).toBe('supported');
  });
});

it('runs without application or platform-specific globals as dependencies', () => {
  for (const name of ['window', 'document', 'localStorage']) expect(name in globalThis).toBe(false);
});

describe('Sprint 7 inventory payload contracts', () => {
  const a = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c1';
  const b = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c2';
  const c = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c3';
  const d = '4f2ecaa2-90f0-4b77-9f4a-857102ae93c4';
  const valid = [
    [
      'purchase.record',
      purchaseRecordPayloadV1Schema,
      {
        purchaseId: a,
        supplierId: b,
        purchaseDate: '2026-10-06',
        lines: [
          { lineId: c, productId: d, quantityThousandths: '1000', lineCostCents: '500' },
          {
            lineId: '4f2ecaa2-90f0-4b77-9f4a-857102ae93c5',
            productId: d,
            quantityThousandths: '2000',
            lineCostCents: '900',
          },
        ],
      },
    ],
    [
      'purchase.receive',
      purchaseReceivePayloadV1Schema,
      {
        receiptId: a,
        purchaseId: b,
        lines: [{ receiptLineId: c, purchaseLineId: d, quantityThousandths: '1000' }],
      },
    ],
    [
      'purchase.record_emergency',
      emergencyStockPayloadV1Schema,
      {
        purchaseId: a,
        receiptId: b,
        supplierName: 'Local Supply',
        lines: [
          {
            purchaseLineId: c,
            receiptLineId: d,
            productId: '4f2ecaa2-90f0-4b77-9f4a-857102ae93c5',
            quantityThousandths: '1000',
            lineCostCents: null,
          },
        ],
      },
    ],
    [
      'inventory.convert',
      inventoryConvertPayloadV1Schema,
      {
        conversionId: a,
        inputs: [
          { lineId: b, productId: c, quantityThousandths: '1000', declaredLossThousandths: '100' },
        ],
        outputs: [
          {
            lineId: d,
            productId: '4f2ecaa2-90f0-4b77-9f4a-857102ae93c5',
            quantityThousandths: '900',
          },
        ],
      },
    ],
    [
      'inventory.write_off',
      inventoryWriteOffPayloadV1Schema,
      {
        writeOffId: a,
        lines: [{ lineId: b, productId: c, quantityThousandths: '1000', reasonCode: 'damaged' }],
      },
    ],
    [
      'inventory.opening_balance',
      inventoryOpeningPayloadV1Schema,
      { openingId: a, lines: [{ lineId: b, productId: c, quantityThousandths: '1000' }] },
    ],
  ] as const;

  it.each(valid)(
    '%s accepts valid payload and rejects unknown top-level fields',
    (_name, schema, payload) => {
      expect(schema.safeParse(payload).success).toBe(true);
      expect(schema.safeParse({ ...payload, unexpected: true }).success).toBe(false);
      expect(schema.safeParse({}).success).toBe(false);
    },
  );

  it('registers the emergency purchase at versions one and two (Sprint 11.4)', () => {
    expect(OPERATION_TYPE_REGISTRY['purchase.record_emergency']).toEqual({
      minPayloadVersion: 1,
      maxPayloadVersion: 2,
    });
  });

  it('accepts explicitly unknown ordinary purchase line costs and registers costing operations', () => {
    expect(
      purchaseRecordPayloadV1Schema.safeParse({
        purchaseId: a,
        supplierId: b,
        purchaseDate: '2026-10-06',
        lines: [{ lineId: c, productId: d, quantityThousandths: '10000', lineCostCents: null }],
      }).success,
    ).toBe(true);
    expect(
      purchaseRecordPayloadV1Schema.safeParse({
        purchaseId: a,
        supplierId: b,
        purchaseDate: '2026-10-06',
        lines: [{ lineId: c, productId: d, quantityThousandths: '10000', lineCostCents: '0' }],
      }).success,
    ).toBe(false);
    for (const operationType of [
      'inventory.costing.checkpoint_attest',
      'inventory.costing.declaration_save',
      'inventory.costing.activate',
    ])
      expect(OPERATION_TYPE_REGISTRY[operationType]).toEqual({
        minPayloadVersion: 1,
        maxPayloadVersion: 1,
      });
  });

  it('registers all Sprint 7 operation payloads at version 1 only', () => {
    for (const operationType of [
      'purchase.record',
      'purchase.receive',
      'inventory.convert',
      'inventory.write_off',
    ])
      expect(OPERATION_TYPE_REGISTRY[operationType]).toEqual({
        minPayloadVersion: 1,
        maxPayloadVersion: 1,
      });
    // Opening stock gained a cost-aware version 2; version 1 stays valid.
    expect(OPERATION_TYPE_REGISTRY['inventory.opening_balance']).toEqual({
      minPayloadVersion: 1,
      maxPayloadVersion: 2,
    });
  });

  it('stock receive v1 needs a positive quantity and an explicit cost on every line, and is online-only', () => {
    expect(OPERATION_TYPE_REGISTRY['inventory.stock_receive']).toEqual({
      minPayloadVersion: 1,
      maxPayloadVersion: 1,
    });
    expect(
      OFFLINE_ELIGIBLE_OPERATIONS.some((o) => o.operationType === 'inventory.stock_receive'),
    ).toBe(false);
    const line = { lineId: a, productId: c, quantityThousandths: '1000' };
    const ok = (lines: unknown[]) =>
      inventoryStockReceivePayloadV1Schema.safeParse({ receiptId: a, lines }).success;
    expect(
      ok([{ ...line, cost: { basis: 'known', totalCostCents: '500', evidence: 'Invoice 9' } }]),
    ).toBe(true);
    expect(
      ok([
        { ...line, cost: { basis: 'known_zero', totalCostCents: '0', evidence: 'Free sample' } },
      ]),
    ).toBe(true);
    expect(ok([{ ...line, cost: { basis: 'unknown' } }])).toBe(true);
    expect(ok([line])).toBe(false); // a blank is never zero
    expect(ok([{ ...line, quantityThousandths: '0', cost: { basis: 'unknown' } }])).toBe(false);
    expect(ok([{ ...line, cost: { basis: 'known', totalCostCents: '0', evidence: 'x' } }])).toBe(
      false,
    );
    expect(
      ok([
        { ...line, cost: { basis: 'unknown' } },
        { ...line, cost: { basis: 'unknown' } },
      ]),
    ).toBe(false);
    expect(
      inventoryStockReceivePayloadV1Schema.safeParse({ receiptId: a, lines: [], supplierId: a })
        .success,
    ).toBe(false);
  });

  it('cost resolution v1 is strict, bounded by unknown stock, and online-only', () => {
    expect(OPERATION_TYPE_REGISTRY['inventory.cost_resolution']).toEqual({
      minPayloadVersion: 1,
      maxPayloadVersion: 1,
    });
    expect(
      OFFLINE_ELIGIBLE_OPERATIONS.some((o) => o.operationType === 'inventory.cost_resolution'),
    ).toBe(false);
    const payload = {
      resolutionId: a,
      productId: c,
      expectedPosition: {
        entryCount: '4',
        costedThousandths: '1000',
        uncostedThousandths: '2000',
        valueSubminor: '500000000',
      },
      resolveQuantityThousandths: '2000',
      totalCostCents: '30000',
      basis: 'known',
      evidence: 'Invoice 42',
    };
    expect(inventoryCostResolutionPayloadV1Schema.safeParse(payload).success).toBe(true);
    expect(
      inventoryCostResolutionPayloadV1Schema.safeParse({
        ...payload,
        resolveQuantityThousandths: '2001',
      }).success,
    ).toBe(false);
    expect(
      inventoryCostResolutionPayloadV1Schema.safeParse({ ...payload, totalCostCents: '0' }).success,
    ).toBe(false);
    expect(
      inventoryCostResolutionPayloadV1Schema.safeParse({
        ...payload,
        basis: 'known_zero',
        totalCostCents: '30000',
      }).success,
    ).toBe(false);
    expect(
      inventoryCostResolutionPayloadV1Schema.safeParse({ ...payload, reason: 'extra' }).success,
    ).toBe(false);
  });

  it('opening stock v2 requires an explicit cost per stocked line and none on a zero line', () => {
    const line = { lineId: a, productId: c, quantityThousandths: '1000' };
    const ok = (lines: unknown[]) =>
      inventoryOpeningPayloadV2Schema.safeParse({ openingId: a, lines }).success;
    expect(
      ok([{ ...line, cost: { basis: 'known', totalCostCents: '25000', evidence: 'Invoice 1' } }]),
    ).toBe(true);
    expect(
      ok([
        { ...line, cost: { basis: 'known_zero', totalCostCents: '0', evidence: 'Free sample' } },
      ]),
    ).toBe(true);
    expect(ok([{ ...line, cost: { basis: 'unknown' } }])).toBe(true);
    expect(ok([{ lineId: a, productId: c, quantityThousandths: '0' }])).toBe(true);
    // A blank is never zero; zero must be explicit.
    expect(ok([line])).toBe(false);
    expect(ok([{ ...line, cost: { basis: 'known', totalCostCents: '0', evidence: 'x' } }])).toBe(
      false,
    );
    expect(ok([{ ...line, cost: { basis: 'known', totalCostCents: '', evidence: 'x' } }])).toBe(
      false,
    );
    expect(ok([{ ...line, cost: { basis: 'known', totalCostCents: '100' } }])).toBe(false);
    expect(ok([{ ...line, cost: { basis: 'known', totalCostCents: '100', evidence: '  ' } }])).toBe(
      false,
    );
    expect(
      ok([{ ...line, cost: { basis: 'known_zero', totalCostCents: '5', evidence: 'x' } }]),
    ).toBe(false);
    expect(ok([{ ...line, cost: { basis: 'unknown', totalCostCents: '100' } }])).toBe(false);
    expect(
      ok([{ lineId: a, productId: c, quantityThousandths: '0', cost: { basis: 'unknown' } }]),
    ).toBe(false);
    // Parity with the server validator: unique ids, spaces trimmed, characters (not UTF-16 units) counted.
    const dup = [
      { ...line, cost: { basis: 'unknown' } },
      { ...line, cost: { basis: 'unknown' } },
    ];
    expect(ok(dup)).toBe(false);
    expect(
      ok([{ ...line, cost: { basis: 'known', totalCostCents: '100', evidence: ' invoice ' } }]),
    ).toBe(true);
    expect(
      ok([
        { ...line, cost: { basis: 'known', totalCostCents: '100', evidence: '😀'.repeat(251) } },
      ]),
    ).toBe(true);
    expect(
      ok([
        { ...line, cost: { basis: 'known', totalCostCents: '100', evidence: '😀'.repeat(501) } },
      ]),
    ).toBe(false);
    expect(
      inventoryOpeningPayloadV1Schema.safeParse({
        openingId: a,
        lines: [{ ...line, cost: { basis: 'unknown' } }],
      }).success,
    ).toBe(false);
  });

  it('rejects malformed identifiers, missing data, bad amounts and invalid dates', () => {
    expect(
      purchaseRecordPayloadV1Schema.safeParse({
        purchaseId: a,
        supplierId: b,
        purchaseDate: '2026-02-30',
        lines: [],
      }).success,
    ).toBe(false);
    expect(
      purchaseRecordPayloadV1Schema.safeParse({
        purchaseId: 'bad',
        supplierId: b,
        purchaseDate: '2026-10-06',
        lines: [{ lineId: c, productId: d, quantityThousandths: '1000', lineCostCents: '500' }],
      }).success,
    ).toBe(false);
    expect(
      purchaseReceivePayloadV1Schema.safeParse({
        receiptId: a,
        purchaseId: b,
        lines: [{ receiptLineId: c, purchaseLineId: d, quantityThousandths: '1.5' }],
      }).success,
    ).toBe(false);
    expect(
      inventoryOpeningPayloadV1Schema.safeParse({
        openingId: a,
        lines: [{ lineId: b, productId: c, quantityThousandths: '0' }],
      }).success,
    ).toBe(false);
    expect(
      inventoryWriteOffPayloadV1Schema.safeParse({
        writeOffId: a,
        lines: [{ lineId: b, productId: c, quantityThousandths: '1000', reasonCode: 'unknown' }],
      }).success,
    ).toBe(false);
  });

  it('enforces emergency supplier-name limits and conversion declared-loss/identity rules', () => {
    const emergency = valid[2][2];
    for (const supplierName of ['', 'x'.repeat(121), 'bad\u0001name', '1234567890123'])
      expect(emergencyStockPayloadV1Schema.safeParse({ ...emergency, supplierName }).success).toBe(
        false,
      );
    const conversion = valid[3][2];
    expect(
      inventoryConvertPayloadV1Schema.safeParse({
        ...conversion,
        inputs: [{ ...conversion.inputs[0], declaredLossThousandths: '1001' }],
      }).success,
    ).toBe(false);
    expect(
      inventoryConvertPayloadV1Schema.safeParse({
        ...conversion,
        inputs: [{ ...conversion.inputs[0], declaredLossThousandths: '-1' }],
      }).success,
    ).toBe(false);
    expect(
      inventoryConvertPayloadV1Schema.safeParse({
        ...conversion,
        outputs: [{ ...conversion.outputs[0], declaredLossThousandths: '0' }],
      }).success,
    ).toBe(false);
    expect(
      inventoryConvertPayloadV1Schema.safeParse({
        ...conversion,
        outputs: [{ ...conversion.outputs[0], productId: c }],
      }).success,
    ).toBe(false);
  });
});

describe('emergency purchase v2 contract (Sprint 11.4)', () => {
  const base = {
    purchaseId: '8f2c4b0e-1c3a-4d5e-9f60-7a8b9c0d1e2f',
    receiptId: '9a3d5c1f-2d4b-4e6f-8a71-8b9c0d1e2f30',
    supplierName: 'Corner Supply',
    reason: 'urgent_restock',
    paymentSource: 'till_cash',
    paymentAmountCents: '1200',
    lines: [
      {
        purchaseLineId: '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
        receiptLineId: '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e',
        productId: '4f2ecaa2-90f0-4b77-9f4a-857102ae93c5',
        quantityThousandths: '2000',
        lineCostCents: '1200',
      },
    ],
  };

  it('accepts exact cents and an explicit unknown line cost', () => {
    expect(emergencyStockPayloadV2Schema.safeParse(base).success).toBe(true);
    const unknown = {
      ...base,
      paymentSource: 'non_till',
      lines: [{ ...base.lines[0]!, lineCostCents: null }],
    };
    expect(emergencyStockPayloadV2Schema.safeParse(unknown).success).toBe(true);
  });

  it('rejects a zero or numeric cost, free-text reason, missing paid amount and extra fields', () => {
    expect(
      emergencyStockPayloadV2Schema.safeParse({
        ...base,
        lines: [{ ...base.lines[0]!, lineCostCents: '0' }],
      }).success,
    ).toBe(false);
    expect(
      emergencyStockPayloadV2Schema.safeParse({
        ...base,
        lines: [{ ...base.lines[0]!, lineCostCents: 1200 }],
      }).success,
    ).toBe(false);
    expect(emergencyStockPayloadV2Schema.safeParse({ ...base, reason: 'free text' }).success).toBe(
      false,
    );
    const withoutAmount: Partial<typeof base> = { ...base };
    delete withoutAmount.paymentAmountCents;
    expect(emergencyStockPayloadV2Schema.safeParse(withoutAmount).success).toBe(false);
    expect(emergencyStockPayloadV2Schema.safeParse({ ...base, note: 'extra' }).success).toBe(false);
  });

  it('exposes the v2 outcome codes and the receive codes for the new frozen refusals', () => {
    expect(EMERGENCY_PURCHASE_V2_RESULT_CODES).toContain('purchase_payment_amount_mismatch');
    expect(EMERGENCY_PURCHASE_V2_RESULT_CODES).toContain('inventory_not_initialized');
    expect(PURCHASE_RECEIVE_RESULT_CODES).toContain('quantity_exceeds_remaining');
    expect(PURCHASE_RECEIVE_RESULT_CODES).toContain('inventory_not_initialized');
  });
});
